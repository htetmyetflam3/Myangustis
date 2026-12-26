"""Font-specific PDF text decoding — ONE decoder per ``/Font`` resource.

Why this module exists
----------------------
A PDF page selects fonts by *resource name* (``/F1``, ``/F2``, ...) with the
``Tf`` operator, and every shown string must be decoded with the rules of the
font that is active at that moment. Two resources on the same page routinely

  * point at the SAME embedded font program, and
  * declare COMPLETELY DIFFERENT encodings.

The classic case (and the bug this module fixes) is a Burmese book whose pages
carry::

    /F1  Type0 /Identity-H  -> Myanmar, content codes are CIDs/glyph ids
    /F2  TrueType /WinAnsiEncoding -> Latin, content codes are character codes

both descending from one embedded ``Zawgyi-One`` subset. Decoding the whole
page with a single document-wide "glyph id -> Unicode" map (the reverse of the
embedded ``cmap``) silently reinterprets Latin character codes as glyph ids:
``G`` (0x47) renders as ``d``, ``S`` (0x53) as ``p`` — ``God of Slaughter``
comes out as ``dod of plaughter``. No cleanup rule can repair that, because the
damage happens during extraction.

So decoding is resolved per font resource:

  ``page -> /Resources -> /Font -> {name: FontDecoder}``

and :mod:`pdf_extract` tracks the ``Tf`` operator while walking the content
stream so every ``Tj`` / ``TJ`` / ``'`` / ``"`` string is handed to the decoder
of the font that is actually selected — including when the active font was set
in an earlier ``BT...ET`` block and simply persists.

Decoding order
--------------
Simple fonts (``/Type1``, ``/TrueType``, ``/Type3``, ``/MMType1``):

  1. the font's OWN ``/ToUnicode`` map (when it is usable and the document
     strategy does not distrust ToUnicode maps),
  2. the font's declared ``/Encoding``: ``/WinAnsiEncoding``,
     ``/MacRomanEncoding``, ``/StandardEncoding`` or an encoding dictionary
     with ``/BaseEncoding`` + ``/Differences`` (glyph names),
  3. this resource's reversed embedded ``cmap`` if available,
  4. the raw byte when no resource-local mapping is available.

The legacy page lane first bridges selected resources through their own
ToUnicode or Differences and their selected legacy layout.

Composite fonts (``/Type0``):

  1. CID -> GID through ``/CIDToGIDMap``, then the reversed ``cmap`` of the
     font's OWN embedded program. A glyph the program itself names is that
     character; nothing else may overrule it,
  2. the font's OWN ``/ToUnicode`` map (same trust rule) — used for glyphs the
     program does not name, i.e. pre-shaped ligature glyphs that are GSUB
     output rather than cmap entries,
  3. ``[XXXX]`` placeholder. Production never uses another font's mapping.

The order matters. A ``/ToUnicode`` table is written from the producer's
*string*, so on shaped text it can describe characters that were never drawn
(one dot-below glyph reported as ``U+102D U+102F``) or contradict the program
outright (a ``ခ`` glyph reported as ``ြ ေ``). Trusting it first corrupted every
mark in the page; trusting the program first is what the ``font-cmap`` lane
name has always promised.

Code widths come from the ``/Encoding`` CMap (``/Identity-H`` and embedded CMap
streams: ``codespacerange`` + ``cidrange`` / ``cidchar``), never assumed.

The module deliberately knows nothing about :mod:`pdf_extract`; the few stream
primitives it needs are injected through :class:`FontResourceLoader`, which
keeps the import graph acyclic (``pdf_fonts`` <- ``pdf_extract``).
"""

import hashlib
import re
import struct
import unicodedata
from collections import OrderedDict

from myangustis_parser.normalize.detector import contains_myanmar
from myangustis_parser.extract.ttf_gsub import resolve_shaped_glyphs
from myangustis_parser.extract.pdf_visual import match_visual_unicode_glyphs
from myangustis_parser.resources import maps
from myangustis_parser.resources.font_names import (is_legacy_font_name,
    is_unresolved_legacy_font, legacy_layout_for_font, legacy_font_family, normalise_font_name)


# ═══════════════════════════════════════════════════════════════════════════
#  1. Minimal PDF object syntax (shared by object bodies and content streams)
# ═══════════════════════════════════════════════════════════════════════════

class ResourceCache(OrderedDict):
    """Bounded least-recently-used cache, matching the JS resource cache."""
    def __init__(self, limit):
        super().__init__()
        self.limit = limit

    def __getitem__(self, key):
        value = super().__getitem__(key)
        self.move_to_end(key)
        return value

    def get(self, key, default=None):
        return self[key] if key in self else default

    def __setitem__(self, key, value):
        if key in self:
            super().__delitem__(key)
        super().__setitem__(key, value)
        if len(self) > self.limit:
            self.popitem(last=False)


class Name(str):
    """A PDF ``/Name`` (kept distinct from a string object)."""
    __slots__ = ()

    def __repr__(self):  # pragma: no cover - debugging aid
        return f"/{str(self)}"


class Keyword(str):
    """A bare PDF keyword / content-stream operator (``Tj``, ``R``, ``true``)."""
    __slots__ = ()


class HexString(bytes):
    """A string written as ``<48656C6C6F>``.

    Identical to a literal string as far as a font decoder is concerned — the
    font decides how wide a character code is. The distinction is kept only so
    that text shown before any ``Tf`` (no active font at all) can still be
    read the way this parser always read it: hex in two-byte CIDs.
    """
    __slots__ = ()


class Ref(tuple):
    """An indirect reference ``n g R``."""
    __slots__ = ()

    def __new__(cls, num, gen=0):
        return super().__new__(cls, (int(num), int(gen)))

    @property
    def num(self):
        return self[0]

    @property
    def gen(self):
        return self[1]

    def __repr__(self):  # pragma: no cover - debugging aid
        return f"{self[0]} {self[1]} R"


_TOKEN_RE = re.compile(
    rb"[\s\x00]*(?:"
    rb"(?P<comment>%[^\r\n]*)"
    rb"|(?P<name>/[^\s\x00()<>\[\]{}/%]*)"
    rb"|(?P<num>[+-]*(?:\d+\.\d*|\.\d+|\d+))"
    rb"|(?P<dopen><<)"
    rb"|(?P<dclose>>>)"
    rb"|(?P<hex><[^>]*>)"
    rb"|(?P<aopen>\[)"
    rb"|(?P<aclose>\])"
    rb"|(?P<lit>\()"
    rb"|(?P<popen>\{)"
    rb"|(?P<pclose>\})"
    rb"|(?P<kw>[A-Za-z'\"*][A-Za-z0-9'\"*]*)"
    rb"|(?P<other>[^\s\x00])"
    rb")"
)

_LIT_SPECIAL_RE = re.compile(rb"[()\\\r]")

_ESCAPES = {
    0x6E: b"\n",   # \n
    0x72: b"\r",   # \r
    0x74: b"\t",   # \t
    0x62: b"\b",   # \b
    0x66: b"\f",   # \f
    0x28: b"(",
    0x29: b")",
    0x5C: b"\\",
}


def scan_literal_string(data, i):
    """Scan a literal ``(...)`` string body starting at ``i`` (after the ``(``).

    Returns ``(raw_bytes, end_index)``. Implements the full PDF escape set —
    ``\\(``, ``\\)``, ``\\\\``, ``\\n \\r \\t \\b \\f``, three-digit octal
    ``\\ddd``, backslash-newline line continuations — and nested balanced
    parentheses. A bare end-of-line inside the string becomes a line feed, as
    the specification requires.
    """
    depth = 1
    out = bytearray()
    n = len(data)
    while i < n:
        m = _LIT_SPECIAL_RE.search(data, i)
        if m is None:
            out += data[i:]
            return bytes(out), n
        out += data[i:m.start()]
        c = m.group()
        i = m.end()
        if c == b"(":
            depth += 1
            out += b"("
        elif c == b")":
            depth -= 1
            if depth == 0:
                return bytes(out), i
            out += b")"
        elif c == b"\r":
            # EOL inside a string is a single line feed (\r, \r\n -> \n)
            if i < n and data[i:i + 1] == b"\n":
                i += 1
            out += b"\n"
        else:  # backslash
            if i >= n:
                break
            b = data[i]
            i += 1
            if b in _ESCAPES:
                out += _ESCAPES[b]
            elif 0x30 <= b <= 0x37:                      # octal \ddd
                val = b - 0x30
                for _ in range(2):
                    if i < n and 0x30 <= data[i] <= 0x37:
                        val = val * 8 + (data[i] - 0x30)
                        i += 1
                    else:
                        break
                out += bytes([val & 0xFF])
            elif b == 0x0A:                              # line continuation
                pass
            elif b == 0x0D:
                if i < n and data[i:i + 1] == b"\n":
                    i += 1
            else:
                out += bytes([b])                        # \x -> x
    return bytes(out), n


def _hex_to_bytes(text):
    """``<48656C 6C6F>`` -> ``b'Hello'`` (odd trailing digit padded with 0)."""
    digits = re.sub(rb"[^0-9A-Fa-f]", b"", text)
    if len(digits) % 2:
        digits += b"0"
    try:
        return bytes.fromhex(digits.decode("ascii"))
    except ValueError:                                   # pragma: no cover
        return b""


class Lexer:
    """Token scanner over PDF syntax. Also used for content streams."""

    __slots__ = ("data", "pos")

    def __init__(self, data, pos=0):
        self.data = data
        self.pos = pos

    def next_token(self):
        """Return ``(kind, value)`` or ``None`` at end of data.

        ``kind`` is one of ``obj`` (a complete simple object), ``kw``,
        ``aopen``, ``aclose``, ``dopen``, ``dclose``.
        """
        data = self.data
        while True:
            m = _TOKEN_RE.match(data, self.pos)
            if not m or m.end() == m.start():
                return None
            self.pos = m.end()
            kind = m.lastgroup
            if kind == "comment":
                continue
            if kind == "name":
                return "obj", Name(_decode_name(m.group("name")[1:]))
            if kind == "num":
                raw = m.group("num")
                try:
                    if b"." in raw:
                        return "obj", float(raw.lstrip(b"+"))
                    return "obj", int(raw.lstrip(b"+"))
                except ValueError:
                    return "obj", 0
            if kind == "hex":
                return "obj", HexString(_hex_to_bytes(m.group("hex")[1:-1]))
            if kind == "lit":
                s, end = scan_literal_string(data, self.pos)
                self.pos = end
                return "obj", s
            if kind == "kw":
                kw = m.group("kw").decode("latin-1")
                if kw == "true":
                    return "obj", True
                if kw == "false":
                    return "obj", False
                if kw == "null":
                    return "obj", None
                return "kw", Keyword(kw)
            if kind in ("aopen", "aclose", "dopen", "dclose"):
                return kind, None
            if kind in ("popen", "pclose"):
                continue                                  # PostScript proc
            return "kw", Keyword(m.group(kind).decode("latin-1"))


_NAME_ESC_RE = re.compile(rb"#([0-9A-Fa-f]{2})")


def _decode_name(raw):
    """``Times#20New`` -> ``Times New``."""
    raw = _NAME_ESC_RE.sub(lambda m: bytes([int(m.group(1), 16)]), raw)
    return raw.decode("latin-1")


def _collapse_refs(stack):
    """Fold trailing ``n g R`` triples on an operand stack into a :class:`Ref`."""
    if len(stack) >= 3 and isinstance(stack[-1], Keyword) and stack[-1] == "R":
        gen, num = stack[-2], stack[-3]
        if isinstance(num, int) and isinstance(gen, int):
            del stack[-3:]
            stack.append(Ref(num, gen))
            return True
    return False


def parse_object(data, pos=0):
    """Parse the FIRST complete object in ``data``; return it (or ``None``)."""
    lex = Lexer(data, pos)
    stack = []
    containers = []
    while True:
        tok = lex.next_token()
        if tok is None:
            break
        kind, value = tok
        if kind == "aopen":
            containers.append(("a", len(stack)))
            continue
        if kind == "dopen":
            containers.append(("d", len(stack)))
            continue
        if kind in ("aclose", "dclose"):
            if not containers:
                continue
            ctype, mark = containers.pop()
            items = stack[mark:]
            del stack[mark:]
            if ctype == "a":
                stack.append(items)
            else:
                d = {}
                for i in range(0, len(items) - 1, 2):
                    key = items[i]
                    if isinstance(key, Name):
                        d[str(key)] = items[i + 1]
                stack.append(d)
        elif kind == "kw":
            stack.append(value)
            _collapse_refs(stack)
            if not containers and value in ("stream", "endobj"):
                break
        else:
            stack.append(value)
        if not containers and stack and not isinstance(stack[-1], Keyword):
            # a complete top-level object (refs need their trailing R first)
            if len(stack) == 1 and not isinstance(stack[0], int):
                return stack[0]
            if isinstance(stack[-1], Ref):
                return stack[-1]
    for item in stack:
        if not isinstance(item, Keyword):
            return item
    return None


# ═══════════════════════════════════════════════════════════════════════════
#  2. Encodings for simple fonts
# ═══════════════════════════════════════════════════════════════════════════

def _codec_encoding(codec, undefined=None, overrides=None):
    """Build ``{code: char}`` for codes 0x20..0xFF from a Python codec."""
    table = {}
    for code in range(0x20, 0x100):
        try:
            table[code] = bytes([code]).decode(codec)
        except UnicodeDecodeError:
            if undefined is not None:
                table[code] = undefined
    if overrides:
        table.update(overrides)
    return table


# WinAnsiEncoding is cp1252. The PDF specification adds one rule the codec has
# no notion of: every code above 40 (octal) that cp1252 leaves undefined shows
# the bullet glyph.
WIN_ANSI_ENCODING = _codec_encoding("cp1252", undefined="\u2022")

# MacRomanEncoding is Mac OS Roman with two PDF-specific slots: 0xDB is
# "currency" (the codec has the later Euro assignment) and 0xF0 is the
# unencoded Apple logo.
MAC_ROMAN_ENCODING = _codec_encoding(
    "mac_roman", overrides={0xDB: "\u00A4", 0xF0: "\uF8FF"})

# StandardEncoding: ASCII, except 0x27/0x60 which are the typographic quotes,
# plus Adobe's own upper region.
_STANDARD_HIGH = {
    0xA1: "\u00A1", 0xA2: "\u00A2", 0xA3: "\u00A3", 0xA4: "\u2044",
    0xA5: "\u00A5", 0xA6: "\u0192", 0xA7: "\u00A7", 0xA8: "\u00A4",
    0xA9: "'", 0xAA: "\u201C", 0xAB: "\u00AB", 0xAC: "\u2039",
    0xAD: "\u203A", 0xAE: "\uFB01", 0xAF: "\uFB02", 0xB1: "\u2013",
    0xB2: "\u2020", 0xB3: "\u2021", 0xB4: "\u00B7", 0xB6: "\u00B6",
    0xB7: "\u2022", 0xB8: "\u201A", 0xB9: "\u201E", 0xBA: "\u201D",
    0xBB: "\u00BB", 0xBC: "\u2026", 0xBD: "\u2030", 0xBF: "\u00BF",
    0xC1: "\u0060", 0xC2: "\u00B4", 0xC3: "\u02C6", 0xC4: "\u02DC",
    0xC5: "\u00AF", 0xC6: "\u02D8", 0xC7: "\u02D9", 0xC8: "\u00A8",
    0xCA: "\u02DA", 0xCB: "\u00B8", 0xCD: "\u02DD", 0xCE: "\u02DB",
    0xCF: "\u02C7", 0xD0: "\u2014", 0xE1: "\u00C6", 0xE3: "\u00AA",
    0xE8: "\u0141", 0xE9: "\u00D8", 0xEA: "\u0152", 0xEB: "\u00BA",
    0xF1: "\u00E6", 0xF5: "\u0131", 0xF8: "\u0142", 0xF9: "\u00F8",
    0xFA: "\u0153", 0xFB: "\u00DF",
}
STANDARD_ENCODING = {c: chr(c) for c in range(0x20, 0x7F)}
STANDARD_ENCODING[0x27] = "\u2019"
STANDARD_ENCODING[0x60] = "\u2018"
STANDARD_ENCODING.update(_STANDARD_HIGH)


# Glyph names, in code order, for the two encodings whose character values are
# taken from the codecs above. Pairing the two gives the Adobe Glyph List
# subset that ``/Differences`` arrays draw on, without duplicating any
# character values by hand.
_WIN_ANSI_NAMES = """
 space exclam quotedbl numbersign dollar percent ampersand quotesingle
 parenleft parenright asterisk plus comma hyphen period slash
 zero one two three four five six seven eight nine
 colon semicolon less equal greater question at
 A B C D E F G H I J K L M N O P Q R S T U V W X Y Z
 bracketleft backslash bracketright asciicircum underscore grave
 a b c d e f g h i j k l m n o p q r s t u v w x y z
 braceleft bar braceright asciitilde .notdef
 Euro .notdef quotesinglbase florin quotedblbase ellipsis dagger daggerdbl
 circumflex perthousand Scaron guilsinglleft OE .notdef Zcaron .notdef
 .notdef quoteleft quoteright quotedblleft quotedblright bullet endash emdash
 tilde trademark scaron guilsinglright oe .notdef zcaron Ydieresis
 space exclamdown cent sterling currency yen brokenbar section
 dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron
 degree plusminus twosuperior threesuperior acute mu paragraph periodcentered
 cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown
 Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla
 Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis
 Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply
 Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls
 agrave aacute acircumflex atilde adieresis aring ae ccedilla
 egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis
 eth ntilde ograve oacute ocircumflex otilde odieresis divide
 oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis
""".split()

_MAC_ROMAN_HIGH_NAMES = """
 Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute
 agrave acircumflex adieresis atilde aring ccedilla eacute egrave
 ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute
 ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis
 dagger degree cent sterling section bullet paragraph germandbls
 registered copyright trademark acute dieresis notequal AE Oslash
 infinity plusminus lessequal greaterequal yen mu partialdiff summation
 product pi integral ordfeminine ordmasculine Omega ae oslash
 questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft
 guillemotright ellipsis space Agrave Atilde Otilde OE oe
 endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge
 ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl
 daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute
 Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex
 apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde
 macron breve dotaccent ring cedilla hungarumlaut ogonek caron
""".split()


def _build_glyph_names():
    table = {}
    for i, name in enumerate(_WIN_ANSI_NAMES):
        ch = WIN_ANSI_ENCODING.get(0x20 + i)
        if name != ".notdef" and ch is not None:
            table.setdefault(name, ch)
    for i, name in enumerate(_MAC_ROMAN_HIGH_NAMES):
        ch = MAC_ROMAN_ENCODING.get(0x80 + i)
        if name != ".notdef" and ch is not None:
            table.setdefault(name, ch)
    # Names that live only in StandardEncoding.
    table.setdefault("Lslash", "\u0141")
    table.setdefault("lslash", "\u0142")
    table.setdefault("nbspace", "\u00A0")
    return table


GLYPH_NAME_TO_UNICODE = _build_glyph_names()

BASE_ENCODINGS = {
    "WinAnsiEncoding": WIN_ANSI_ENCODING,
    "MacRomanEncoding": MAC_ROMAN_ENCODING,
    "StandardEncoding": STANDARD_ENCODING,
    "PDFDocEncoding": WIN_ANSI_ENCODING,
    # MacExpertEncoding is an expert-set font encoding; its glyphs have no
    # single Unicode mapping. Standard is the closest safe approximation.
    "MacExpertEncoding": STANDARD_ENCODING,
}

_UNI_NAME_RE = re.compile(r"^uni([0-9A-Fa-f]{4,6}|(?:[0-9A-Fa-f]{4}){2,})$")
_U_NAME_RE = re.compile(r"^u([0-9A-Fa-f]{4,6})$")


def glyph_name_to_unicode(name):
    """Resolve a PostScript glyph name to text, or ``None``.

    Handles the Adobe Glyph List subset used by the standard encodings, the
    algorithmic ``uniXXXX`` / ``uXXXXX`` forms, single-character names, and
    ``name.variant`` suffixes (``a.sc`` -> ``a``).
    """
    if not name or name == ".notdef":
        return None
    hit = GLYPH_NAME_TO_UNICODE.get(name)
    if hit is not None:
        return hit
    m = _UNI_NAME_RE.match(name)
    if m:
        hex_part = m.group(1)
        if len(hex_part) in (5, 6):
            cp = int(hex_part, 16)
            return chr(cp) if 0 <= cp <= 0x10FFFF and not 0xD800 <= cp <= 0xDFFF else None
        try:
            return bytes.fromhex(hex_part).decode("utf-16-be")
        except (ValueError, UnicodeDecodeError):
            return None
    m = _U_NAME_RE.match(name)
    if m:
        cp = int(m.group(1), 16)
        return chr(cp) if 0 <= cp <= 0x10FFFF and not 0xD800 <= cp <= 0xDFFF else None
    if "." in name:
        return glyph_name_to_unicode(name.split(".", 1)[0])
    if len(name) == 1:
        return name
    return None


def build_simple_encoding(encoding_obj, resolve):
    """Build ``{code: text}`` for a simple font's ``/Encoding`` entry.

    Returns ``(table, declared)``. ``declared`` is False when the font names no
    encoding at all — such fonts keep using the document-level fallback map,
    because they are the symbolic/legacy faces whose codes mean whatever the
    embedded program says they mean.
    """
    encoding_obj = resolve(encoding_obj)
    if isinstance(encoding_obj, Name):
        base = BASE_ENCODINGS.get(str(encoding_obj))
        if base is None:
            return {}, False
        return dict(base), True
    if isinstance(encoding_obj, dict):
        base_name = resolve(encoding_obj.get("BaseEncoding"))
        base = BASE_ENCODINGS.get(str(base_name)) if isinstance(base_name, Name) else None
        declared = base is not None
        table = dict(base if base is not None else STANDARD_ENCODING)
        diffs = resolve(encoding_obj.get("Differences"))
        if isinstance(diffs, list):
            code = 0
            for item in diffs:
                item = resolve(item)
                if isinstance(item, (int, float)):
                    code = int(item)
                elif isinstance(item, Name):
                    ch = glyph_name_to_unicode(str(item))
                    if ch is not None:
                        table[code] = ch
                    else:
                        table.pop(code, None)
                    code += 1
            declared = True
        return table, declared
    return {}, False


# ═══════════════════════════════════════════════════════════════════════════
#  3. CMaps: code -> CID for composite (Type0) fonts
# ═══════════════════════════════════════════════════════════════════════════

class CMapEncoding:
    """Code spaces and width-sensitive code-to-CID mappings for one font."""

    __slots__ = ("widths", "spaces", "single", "single_by_width", "ranges", "identity")

    def __init__(self, identity=True):
        self.identity = identity
        self.widths = set()
        self.spaces = []
        self.single = {}
        self.single_by_width = {}
        self.ranges = []

    def code_lengths(self):
        return sorted(self.widths) if self.widths else [2]

    def cid_for(self, code, width=None):
        if self.identity:
            return code
        cid = (self.single_by_width.get(width, {}).get(code)
               if width is not None and self.single_by_width else self.single.get(code))
        if cid is not None:
            return cid
        for lo, hi, base, range_width in self.ranges:
            if (width is None or width == range_width) and lo <= code <= hi:
                return base + (code - lo)
        return code

    def _in_space(self, code, width):
        if not self.spaces:
            return width in self.widths if self.widths else width == 2
        return any(w == width and lo <= code <= hi for w, lo, hi in self.spaces)

    def iter_codes(self, data):
        """Yield (code, CID or None for invalid bytes, source width)."""
        lengths = self.code_lengths()
        i = 0
        while i < len(data):
            for width in lengths:
                if i + width <= len(data):
                    code = int.from_bytes(data[i:i + width], "big")
                    if self._in_space(code, width):
                        yield code, self.cid_for(code, width), width
                        i += width
                        break
            else:
                # A truncated or out-of-space byte must not be padded into a
                # different CID. Keep it visible as its own unknown code.
                yield data[i], None, 1
                i += 1


_CODESPACE_RE = re.compile(
    rb"begincodespacerange(.*?)endcodespacerange", re.DOTALL)
_CIDRANGE_RE = re.compile(rb"begincidrange(.*?)endcidrange", re.DOTALL)
_CIDCHAR_RE = re.compile(rb"begincidchar(.*?)endcidchar", re.DOTALL)
_HEXPAIR_RE = re.compile(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>")
_HEXNUM_RE = re.compile(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\d+)")
_HEXINT_RE = re.compile(rb"<([0-9A-Fa-f]+)>\s*(\d+)")


def parse_cmap_stream(data):
    """Parse an embedded CMap, retaining code width and code-space bounds."""
    enc = CMapEncoding(identity=False)
    for m in _CODESPACE_RE.finditer(data):
        for p in _HEXPAIR_RE.finditer(m.group(1)):
            lo, hi = p.group(1), p.group(2)
            if len(lo) != len(hi) or len(lo) % 2 or not 2 <= len(lo) <= 8:
                continue
            width = len(lo) // 2
            enc.widths.add(width)
            enc.spaces.append((width, int(lo, 16), int(hi, 16)))
    for m in _CIDRANGE_RE.finditer(data):
        for p in _HEXNUM_RE.finditer(m.group(1)):
            lo, hi = p.group(1), p.group(2)
            if len(lo) != len(hi) or len(lo) % 2 or not 2 <= len(lo) <= 8:
                continue
            enc.ranges.append((int(lo, 16), int(hi, 16), int(p.group(3)), len(lo) // 2))
    for m in _CIDCHAR_RE.finditer(data):
        for p in _HEXINT_RE.finditer(m.group(1)):
            raw = p.group(1)
            if len(raw) % 2 or not 2 <= len(raw) <= 8:
                continue
            width, code, cid = len(raw) // 2, int(raw, 16), int(p.group(2))
            enc.single_by_width.setdefault(width, {})[code] = cid
            enc.single[code] = cid
    if not enc.widths:
        enc.widths.add(2)
    if not enc.ranges and not enc.single:
        enc.identity = True
    return enc


# ═══════════════════════════════════════════════════════════════════════════
#  4. Document-level decoding strategy + per-resource decoders
# ═══════════════════════════════════════════════════════════════════════════

# Sentinel meaning "the content-stream code IS the Unicode code point".
# Used for Identity-H / direct encoding (most Burmese PDFs — Zawgyi-One and
# modern Unicode fonts alike). Decoding then needs no font and no CMap.
IDENTITY = object()


class CmapIdentityMap(dict):
    """Font-cmap glyph map with the two decode truths for these books:

    - code 0x0000 is the .notdef glyph = tab/space -> decode as a space;
    - an unmapped code that is a valid code point comes from the few fonts
      that encode with EXACT Unicode code points -> decode as chr(code).

    Every other unmapped code stays a [XXXX] placeholder (real gap).
    """


# ---------------------------------------------------------------------------
# Legacy (pre-Unicode) Myanmar layouts
# ---------------------------------------------------------------------------
# These faces predate Unicode Myanmar: the producer typed on an ASCII keyboard
# and the font simply drew Myanmar shapes in the Latin slots, so byte 110 ('n')
# paints ``န``.  Nothing in the PDF records that fact, so a code page has to
# supply it.
#
# A code page is keyed by the byte of the ORIGINAL font, not by a subset's
# private numbering.  That distinction is the whole point: a PDF embeds many
# independently renumbered subsets of one face, and a table keyed to one
# subset is wrong for all the others.  The bridge from a subset's codes back
# to these source bytes is the subset's own /ToUnicode map (see
# ``FontDecoder._legacy_lookup``).
#
# This is the same category of data as WinAnsiEncoding: a reusable property of
# a font layout, valid for any document that uses it.  Several unrelated
# typefaces share one layout (Arlarwade and Amyanmar have no glyph outlines in
# common yet agree on ~80% of this table), because they implement the same
# keyboard, so the registry stays small.
AYAR_LEGACY_CODE_PAGE = {
    32: ' ', 34: '\u104b', 35: '\u100d', 36: '\u100e', 39: '\u104a', 40: '(',
    41: ')', 42: '\u100f', 45: '\u2014', 46: '\u1037', 48: '\u1040', 49: '\u1041',
    50: '\u1042', 51: '\u1043', 52: '\u1044', 53: '\u1045', 54: '\u1046', 55: '\u101b',
    56: '\u1048', 57: '\u1049', 59: '\u1038', 62: '\u1037', 64: '\u100c', 65: '\u1021',
    66: '\u1018', 68: '\u101d', 71: '\u1003', 74: '\u1015', 75: '\u1001', 77: '\u1036',
    78: '\u1014', 79: '\u103e\u102f', 80: '\u1016', 82: '\u101b', 83: '\u1006', 84: '\u1011',
    85: '\u1025', 87: '\u103d\u103e', 88: '\u103d', 90: '\u1008', 92: '\u103a', 94: '\u102e',
    96: '\u1017', 97: '\u102c', 98: '\u1017', 99: '\u1004', 100: '\u1012', 101: '\u1031',
    102: '\u104f', 103: '\u1002', 105: '\u102d', 106: '\u104d', 107: '\u1000', 108: '\u101c',
    109: '\u1019', 110: '\u1014', 111: '\u102f', 112: '\u1015', 113: '\u101e', 114: '\u101b',
    115: '\u1005', 116: '\u1010', 117: '\u102f', 118: '\u100a', 119: '\u1040', 120: '\u103e',
    121: '\u101a', 122: '\u1007', 165: '\u103b', 168: '\u1030', 174: '\u103c', 180: '\u1032',
    181: '\u1039\u1019', 182: '\u1000', 187: '\u1039\u1012', 193: '\u103b\u103d', 194: '\u103c',
    200: '\u1024', 206: '\u101d', 207: '\u1037', 210: '\u104c', 223: '\u101d',
    229: '\u102b', 231: '\u1004\u103a\u1039', 402: '\u1001', 710: '\u1009', 8220: '\u103c',
    8221: '\u103c', 8249: '\u100f\u1039\u100d',

    # ── slots recovered from the document itself ─────────────────────────
    # These bytes were either absent (so they fell through to the
    # document-wide map and decoded as an unrelated letter, a different one
    # per font resource) or mapped to a plain consonant where the face
    # actually draws a STACK. 13,810 of 830,730 lookups on mm-grammar.pdf
    # hit them.
    #
    # Each value was read off the surrounding text and then verified by the
    # word it produces across 445 pages -- the count in the comment is that
    # word's occurrences, which were ZERO before. See
    # .bin/python/derive_codepage.py (marks each unknown slot, learns a
    # character model from the same document, scores every candidate) and
    # audit_codepage.py.
    0x68: '\u101f',              # ဟ    ဟု 780, ဟူသော 690
    0x44: '\u1013',              # ဓ    သာဓက 1164
    0x26: '\u104e',              # ၎    ၎င်း 219
    0x48: '\u103e',              # ှ    မြှုပ် 68
    0x59: '\u103b\u103e',        # ျှ   မည်မျှ 67
    0xc5: '\u102b\u103a',        # ါ်   ခေါ်သည် 441
    0x45: '\u1027',              # ဧ    ဧကဝုစ် 19, ဧရိယာ
    0x49: '\u1023',              # ဣ    ဣတ္ထိလိင် 7
    0x4c: '\u1020',              # ဠ    ပါဠိ 40
    0x51: '\u103f',              # ဿ    ပြဿနာ 5
    0x46: '\u100b', 0x21: '\u100b',   # ဋ   ပိဋကတ် 10
    0xf8: '\u1030',              # ူ    ဖြူ, လှူ
    0x7b: '\u2018', 0x7d: '\u2019',   # the quotation marks before ဟု
    # stacked consonants -- the table had only ္မ and ္ဒ, so 2,672 stacks
    # (64% of every stack in the book) were being flattened or lost
    0xdf: '\u1039\u1005',        # ္စ   ပစ္စည်း 795
    0x7c: '\u1039\u1010',        # ္တ   ကတ္တား 329
    0xee: '\u1039\u1010',        # ္တ   မန္တလေး 83
    0xca: '\u1039\u1011',        # ္ထ   ဣတ္ထိ, စတုတ္ထ, ဝတ္ထု 89
    0xac: '\u1039\u101c',        # ္လ   ပုလ္လိင် 51
    0xce: '\u1039\u1013',        # ္ဓ   သမ္ဗန္ဓ 488
    0x60: '\u1039\u1017',        # ္ဗ   သမ္ဗန္ဓ 488
    8226: '\u100f\u1039\u100f',  # ဏ္ဏ  ဟိရဏ္ဏ, သုဝဏ္ဏ, ပုဏ္ဏား 13

    # ── the book's own notation, not Myanmar letters at all ──────────────
    # Why neither the language model nor the glyph vote could ever find
    # these: both only ever proposed Myanmar characters.
    0x2b: '+',                  # joins word parts: မီးရထား (မီး+ရထား)
    0x3d: '=',                  # term = definition: စားသည်= ပြုခြင်းပြကြိယာ
    0xc9: '_',                  # the fill-in-the-blank rule in the exercises
    0x2f: '/',                  # alternatives: ထိအောင်/တိုင်အောင်

    # ── Pali stacks, several of them TWO letters under one code ──────────
    # The face has a single glyph for a whole cluster, so one byte expands
    # to ပာရာပြိုးတစ်လုံးထက်. Which one it is shows in the base it follows:
    # a byte seen after exactly one consonant is that consonant's subjoined
    # form; a cluster like ္ဌ follows many bases because the Pali word
    # does. Verified by the word each produces (all were 0 before).
    0xa9: '\u1039\u1002',        # ္ဂ    ပုဂ္ဂလ 34, ပုဂ္ဂိုလ် 21, နိဂ္ဂဟိတ်   (only ever after ဂ)
    0xcd: '\u1039\u1006',        # ္ဆ    တိရစ္ဆာန် 20, ဝိစ္ဆာ          (only ever after စ)
    0xa4: '\u100f\u1039\u100c',  # ဏ္ဌ   သဏ္ဌာန် 36, ပုံသဏ္ဌာန် 14   -- two letters, one byte
    0x2122: '\u100b\u1039\u100c',# ဋ္ဌ   အဓိဋ္ဌာန် 3, ပြဋ္ဌာန်း, ဆဋ္ဌမ, ကမ္မဋ္ဌာန်း
    0xab: '\u1039\u1007',        # ္ဇ    ဝိဇ္ဇာ 4, ဝိသဇ္ဇနီ, အာဝဇ္ဇန်း
    0xb1: '\u1039\u1018',        # ္ဘ    ကမ္ဘာ 9
    0x7e: '\u1039\u1014',        # ္န    ပိန္နဲ 2, ကိန္နရာ, ကိန္နရီ
    0xdb: '\u1039\u1008',        # ္ဈ    မဇ္ဈိမ
    0xc7: '\u1004\u103a\u1039\u102e',  # င်္ီ: အင်္ကျီ 4, သူ့အင်္ကျီသည်, ပင်နီအင်္ကျီ; သိင်္ဂီ
    0xcc: '\u1039\u1003',        # ္ဃ    အနဂ္ဃ -- the book's own table says ဂ+ဃ, not ဂ+ဂ
    0xf1: '\u1029',              # ဩ     အံ့ဩခြင်း

    # ── the subjoined twin of a consonant that also has a full-size code ──
    # The face carries TWO codes for these letters: the normal one and the
    # stacked one. Both were mapped to the full-size letter, so every
    # doubled cluster came out flat (ကက for က္က). The book's own
    # spelling table is the proof -- it prints rows like "က+က=က္က  သာဓက။
    # တက္ကသိုလ်၊ ဥက္ကဋ္ဌ။", and those rows only read correctly once
    # these three are right.
    0xb6: '\u1039\u1000',        # ္က    တက္ကသိုလ် 6, ဥက္ကဋ္ဌ 4
    0x4a: '\u1039\u1015',        # ္ပ    အဓိပ္ပာယ် 323, ကပ္ပိယ, သပ္ပာယ် 6
    0x192: '\u1039\u1001',       # ္ခ    အက္ခရာ 261, လက္ခဏာ 12, စက္ခု 4, နက္ခတ်
    # a second, heavier pair of quotation marks (headings and cited terms)
    0x3c: '\u2018', 0x2030: '\u2019',   # ‘က၀ဂ်’ဟု အမည်တွင်သည်။
    # 0xE7 (231) above was mapped to the empty string and silently DROPPED
    # 502 times: it is a second kinzi. ဝါစင်္ဂ 116, သင်္ချာ 170.
    0xc4: '\u1039\u1016',        # ္ဖ    ဇာတိပ္ဖိုလ်, သမ္ဖပ္ပလာပ
    # read straight off the book's own spelling table, which prints each
    # stack next to the letters that form it and an example word
    0xa1: '\u100b\u1039\u100b',  # ဋ္ဋ   row "ဋ+ဋ=", example ၀ဋ္ဋ
    0xa3: '\u100d\u1039\u100d',  # ဍ္ဍ   row "ဍ+ဍ=", example ခိဍ္ဍာ
    0xa2: '\u100d\u1039\u100e',  # ဍ္ဎ   row "ဍ+ဎ=", examples ဂုဏဝုဍ္ဎိ, အာယု၀ဍ္ဎန
    0x153: '\u103f',             # ဿ    row "သ+သ=ဿ", ၀ဿာန်, မနုဿ
    0x2dc: '\u102d\u1036',       # ိံ   တာဝတိံ
    0xa7: '\u100f\u1039\u100c',  # ဏ္ဌ   a second code for the cluster: ကဏ္ဌကောစ
    0xd3: '\u1037',              # ့    second code for dot below: နှင့်
    # 0x66 (102) above is \u104f, the genitive particle -- 1,188 of them. It was
    # mapped to the empty string and DROPPED, on the belief that it was a
    # zero-width placeholder glyph. \u1000\u103c\u102d\u101a\u102c\u104f\u1014\u1031\u102c\u1000\u103a, \u1014\u102c\u1019\u103a\u104f\u1021\u1005\u102c\u1038, \u1021\u1005\u102f\u104f\u1021\u1006\u102f\u1036\u1038.
    # Caught by diffing against the book's own text (scripts.db, table
    # mmgrammar): \u104f appeared 67 times there and zero times here.
    # 8249 (0x2039) above is \u100f\u1039\u100d, written directly. It used to map to the
    # ZAWGYI code point U+107A, and the imposter table then turned that into
    # \u1039\u1017 -- correctly, because Zawgyi's U+107A really is \u1039\u1017 (Rabbit agrees).
    # The error was routing an Ayar glyph through a Zawgyi code point at all:
    # in THIS face the glyph is \u100f\u1039\u100d. \u101d\u102b\u1000\u103b\u1000\u100f\u1039\u100d 0 -> 835, \u1015\u100f\u1039\u100d\u102d\u1010 0 -> 1.
    # The imposter table and Rabbit are untouched; \u101e\u1019\u1039\u1017\u1014\u1039\u1013 stays 488.
    # 0x57 (87) above is \u103d+\u103e, not \u1005: \u101b\u103d\u103e\u1031 5 -> 68, \u101b\u103d\u103e\u1031\u1005\u100a\u103a\u1038\u1001\u102f\u1036 3,
    # and the bogus \u101b\u1031\u1005 69 -> 6. 0x73 is the real \u1005 (mapping THAT one
    # to \u103d\u103e destroys \u1005\u102c and every \u1016\u103c\u1005\u103a).
    # 0xC1 (193) above is \u103b+\u103d, not the digit \u1042. Found by scan.py's
    # digit rule: \u1000\u1042\u1014\u103a\u1010\u1031\u102c\u103a \xd760 is \u1000\u103b\u103d\u1014\u103a\u1010\u1031\u102c\u103a. 213 \u1000\u103b\u103d\u1014\u103a\u1010\u1031\u102c\u103a, 59 \u1000\u103b\u103d\u1014\u103a\u1019.
    # 0x32 is the real \u1042 (2,649 of them).
    # 0x4F (79) above is TWO code points, ှ+ု, not ၊. Reading it as a
    # comma hid three very common words completely: မှု 210, ရှု 70,
    # နှိုင်း 85, ညှိနှိုင်း 27 -- all zero before. 0x27 is the real ၊
    # (6,716 of them); mapping THAT one to ှု drops the score to 0.9877.
    # 0x52 (82) above is ရ, not ါ -- the last source of the impossible
    # ံ+် sequence: စက်ရုံ 18, အလုပ်ရုံ 2, လက်ရုံးရည် 3, အမဲရိုး 5.
    # Measured against the alternatives: ရ+ံ gives the same စက်ရုံ but adds
    # a ံ that does not belong (အမဲရိုံး), surviving only because the mark
    # dedup ate the duplicate; ြ puts the impossible-sequence count back
    # to 32 and loses စက်ရုံ entirely.
    # 0xE5 is the real ါ (it carries ပါ, ဝါကျ, ပါဝင်) -- mapping THAT one
    # to ရံ instead destroys 1,941 ပါ.
    0x5f: '',                   # the face's anti-stacking control: it keeps
                                # သသ apart so the pair is not drawn as ဿ
                                # (နာမဝိသေသန). Unicode needs nothing here -- ဿ is its
                                # own character, not a သ+သ ligature -- so it drops.
}

# WinInnwa legacy character slots, not PDF-local byte codes or physical keys.
# TODO: Verify the original version-specific WinInnwa keyboard layout, modifier
# layers, and output slots against vendor materials when they become available.
# This converter map is not proof of the original keyboard layout.
# Do not assume that Wwin or another family uses the same map. U+007C is
# ambiguous; conflicting, unobserved slots are also left unresolved.
WININNWA_LEGACY_CODE_PAGE = {
    0x20: " ", 0x21: "\u100d", 0x22: "\u1013", 0x23: "\u100b",
    0x26: "\u101b", 0x27: "\u1012",
    0x28: "(", 0x29: ")", 0x2a: "\u1002", 0x2b: "+",
    0x2c: "\u101a", 0x2d: "\u2014", 0x2e: ".", 0x2f: "\u104b",
    0x30: "\u1040", 0x31: "\u1041", 0x32: "\u1042", 0x33: "\u1043",
    0x34: "\u1044", 0x35: "\u1045", 0x36: "\u1046", 0x37: "\u1047",
    0x38: "\u1048", 0x39: "\u1049", 0x3a: "\u102b\u103a", 0x3b: "\u1038",
    0x3c: "\u103c\u103d", 0x3d: "=", 0x3e: "\u103c\u103d", 0x3f: "\u104a",
    0x40: "\u100f\u1039\u100d", 0x41: "\u1017", 0x42: "\u103c", 0x43: "\u1003",
    0x44: "\u102e", 0x45: "\u1014", 0x46: "\u1004\u103a\u1039", 0x47: "\u103d",
    0x48: "\u1036", 0x49: "\u103e\u102f", 0x4a: "\u1032", 0x4b: "\u102f",
    0x4c: "\u1030", 0x4d: "\u103c", 0x4e: "\u103c", 0x4f: "\u1025",
    0x50: "\u100f", 0x51: "\u103b\u103e", 0x52: "\u103b\u103d", 0x53: "\u103e",
    0x54: "\u103d\u103e", 0x55: "\u1037", 0x56: "\u1020", 0x57: "\u103b\u103d\u103e",
    0x58: "\u100c", 0x59: "\u1037", 0x5a: "\u1007", 0x5b: "\u101f",
    0x5c: "\u104f", 0x5d: "\u2018", 0x5e: "/", 0x5f: "\u00d7",
    0x60: "\u103c", 0x61: "\u1031", 0x62: "\u1018", 0x63: "\u1001",
    0x64: "\u102d", 0x65: "\u1014", 0x66: "\u103a", 0x67: "\u102b",
    0x68: "\u1037", 0x69: "\u1004", 0x6a: "\u103c", 0x6b: "\u102f",
    0x6c: "\u1030", 0x6d: "\u102c", 0x6e: "\u100a", 0x6f: "\u101e",
    0x70: "\u1005", 0x71: "\u1006", 0x72: "\u1019", 0x73: "\u103b",
    0x74: "\u1021", 0x75: "\u1000", 0x76: "\u101c", 0x77: "\u1010",
    0x78: "\u1011", 0x79: "\u1015", 0x7a: "\u1016", 0x7b: "\u1027",
    0x7d: "\u2019", 0x7e: "\u103c", 0xa1: "\u100e", 0xa2: "\u1039\u1003",
    0xa3: "\u1023", 0xa4: "\u104e", 0xa5: "\u100b\u1039\u100b", 0xa6: "\u1039\u1011", 0xa7: "\u103e",
    0xa8: "\u1039\u1013", 0xa9: "\u1039\u1001", 0xaa: "\u103e\u1030", 0xac: "\u1039\u1011",
    0xae: "\u1039\u1019", 0xb1: "\u101b", 0xb2: "\u1039\u100c", 0xb3: "\u1039\u100b",
    0xb4: "\u1039\u1012", 0xb6: "\u101b", 0xb7: "*",
    0xb8: "\u103d\u103e", 0xb9: "\u100d\u1039\u100e", 0xba: "\u103c", 0xbd: "\u101b",
    0xbe: "\u1039\u1002", 0xbf: "?",
    # The earlier WinInnwa table maps C0 to the complete stack.
    0xc0: "\u100f\u1039\u100f", 0xc1: "\u1039\u1017",
    0xc5: "\u1039\u1010", 0xc6: "\u1039\u1007", 0xc7: "\u1039\u1018",
    0xc9: "\u1039\u1010\u103d", 0xcd: "\u1009",
    0xd0: "\u1004\u103a\u1039\u102e", 0xd1: "\u1039\u1008", 0xd3: "\u1009\u102c", 0xd6: "\u1039\u100f",
    0xd7: "\u100d\u1039\u100d", 0xd8: "\u1004\u103a\u1039\u102d", 0xda: "\u1009", 0xdc: "\u1039\u1015",
    0xe4: "\u1039\u1006", 0xe5: "\u1039\u1010", 0xe6: "\u1039\u1016",
    0xe7: ",", 0xe9: "\u1039\u1014", 0xeb: "\u103d", 0xec: "\u103d\u103e", 0xed: "\u104d",
    0xee: "\u103b\u103d\u103e", 0xef: "\u103d\u103e", 0xf0: "\u102d\u1036", 0xf1: "\u100a",
    0xf2: "\u103c\u102f", 0xf3: "\u103f", 0xf4: "\u1004\u103a\u1039\u102e", 0xf5: "\u1004\u103a\u1039\u102d",
    0xf6: "\u1039\u1005", 0xf8: "\u1004\u103a\u1039\u1036", 0xfa: "\u1039\u1000", 0xfc: "\u104c",
    0xfe: "\u1024", 0x2019: "\u1039\u101c",
}
# U+0025 was questioned and was not observed in the surveyed editions.
WININNWA_UNRESOLVED_SLOTS = frozenset({0x24, 0x25, 0x7c, 0xb5, 0xea})


# The ZawCode Keymagic layout table: keyboard slot -> Myanmar text, from
# codepage/zawcode.kms integrated with the INPUT cmap
# (Myanmar3/MyanmarText subsets) of the 4,414-page merged source book.
# JS twin: codepage/zawcode-layout.mjs (92 slots, 0 dropped). This is the
# built layout artifact, NOT a LEGACY_CODE_PAGES candidate: ZawCode is
# identified by the readable Unicode/cmap result, never by a font name.
ZAWCODE_LEGACY_CODE_PAGE = {
 0x20:' ', 0x21:'\u100d', 0x22:'\u1013',
 0x23:'\u100b', 0x24:'\u104c', 0x25:'%',
 0x26:'\u101b', 0x27:'\u1012', 0x28:'(',
 0x29:')', 0x2a:'\u1002', 0x2b:'+',
 0x2c:'\u101a', 0x2d:'-', 0x2e:'.',
 0x2f:'\u104b', 0x30:'\u1040', 0x31:'\u1041',
 0x32:'\u1042', 0x33:'\u1043', 0x34:'\u1044',
 0x35:'\u1045', 0x36:'\u1046', 0x37:'\u1047',
 0x38:'\u1048', 0x39:'\u1049', 0x3a:'\u102b\u103a',
 0x3b:'\u1038', 0x3c:'\u101d', 0x3d:'=',
 0x3e:'\u1008', 0x3f:'\u104a', 0x40:'\u100f\u1039\u100d',
 0x41:'\u1017', 0x42:'\u103c', 0x43:'\u1003',
 0x44:'\u102e', 0x45:'\u1014', 0x46:'\u1004\u103a\u1039',
 0x47:'\u103d', 0x48:'\u1036', 0x49:'\u103e\u102f',
 0x4a:'\u1032', 0x4b:'\u102f', 0x4c:'\u1030',
 0x4d:'\u103c', 0x4e:'\u103c', 0x4f:'\u1025',
 0x50:'\u100f', 0x51:'\u103b\u103e', 0x52:'\u103b\u103d',
 0x53:'\u103e', 0x54:'\u103d\u103e', 0x55:'\u1037',
 0x56:'\u1020', 0x57:'\u103b\u103d\u103e', 0x58:'\u100c',
 0x59:'\u1037', 0x5a:'\u1007', 0x5b:'\u101f',
 0x5c:'\u104f', 0x5e:'/', 0x5f:'\u00d7',
 0x61:'\u1031', 0x62:'\u1018', 0x63:'\u1001',
 0x64:'\u102d', 0x65:'\u1014', 0x66:'\u103a',
 0x67:'\u102b', 0x68:'\u1037', 0x69:'\u1004',
 0x6a:'\u103c', 0x6b:'\u102f', 0x6c:'\u1030',
 0x6d:'\u102c', 0x6e:'\u100a', 0x6f:'\u101e',
 0x70:'\u1005', 0x71:'\u1006', 0x72:'\u1019',
 0x73:'\u103b', 0x74:'\u1021', 0x75:'\u1000',
 0x76:'\u101c', 0x77:'\u1010', 0x78:'\u1011',
 0x79:'\u1015', 0x7a:'\u1016', 0x7b:'\u1027',
 0x7c:'\u100b\u1039\u100c', 0x7d:'}',
}


# layout name -> code page.  Add an entry to support another legacy face.
_UNSET = object()

#: How often a face with too little on it may be looked at again, in pages, before the
#: lane stops asking. Enough to get past a title page; few enough that an unreadable
#: face cannot cost a book -- the look itself is capped per page by the caller.
PROBE_MAX_ATTEMPTS = 3

LEGACY_CODE_PAGES = {
    "ayar": AYAR_LEGACY_CODE_PAGE,
    "wininnwa": WININNWA_LEGACY_CODE_PAGE,
}


def decode_raw_byte_slots(data, profile):
    """Decode one selected byte-font profile without /ToUnicode or fallback.

    A byte can expand to multiple Unicode code points, but remains one slot.
    An unresolved byte raises instead of being silently dropped or guessed.
    """
    if not isinstance(data, (bytes, bytearray, memoryview)):
        raise TypeError("Expected raw PDF bytes")
    table = {}
    for source in (profile.get("bytes", {}), profile.get("resolvedForReview", {})):
        for code, text in source.items():
            if not re.fullmatch(r"[0-9A-F]{2}", code) or not isinstance(text, str) or not text:
                raise ValueError(f"Invalid raw byte entry {code}")
            byte = int(code, 16)
            if byte in table and table[byte] != text:
                raise ValueError(f"Conflicting raw byte entry {code}")
            table[byte] = text
    result = []
    for offset, byte in enumerate(data):
        if byte not in table:
            raise ValueError(f"Unmapped raw PDF byte {byte:02X} at offset {offset}")
        result.append(table[byte])
    return result


def decode_raw_bytes(data, profile):
    return ''.join(decode_raw_byte_slots(data, profile))


def bridge_codes(font):
    """``{pdf code: table slot}`` for one face, from the maps it carries itself.

    (Code bridge) A legacy subset renumbers its glyphs from 0x21 in an arbitrary
    order, so the code in the content stream is not a code space two subsets agree
    on. The face's own /ToUnicode -- or its /Encoding /Differences, when that is all
    it has -- is a faithful bridge back to the ORIGINAL font's numbering, which is
    what a layout table is written against. ``FontDecoder._legacy_lookup`` follows
    exactly this chain to read a page; the lane trial has to read it the same way or
    it is scoring a different question, and a bridge that is not a single latin char
    is not a bridge at all (a map that hands back Myanmar is already the modern read).
    """
    mapping = getattr(font, 'to_unicode', None) or {}
    codes = range(1, 256) if getattr(mapping, 'by_width', None) else list(mapping)
    bridge = {}
    for code in codes:
        if code < 1 or code > 255:
            continue
        value = (font._to_unicode_for_code(mapping, code, 1) if getattr(mapping, 'by_width', None)
                 else mapping.get(code))
        if isinstance(value, str) and len(value) == 1 and value.isascii():
            bridge[code] = ord(value)
        elif font.has_encoding:
            shown = font.encoding.get(code)
            if isinstance(shown, str) and len(shown) == 1 and shown.isascii():
                bridge[code] = ord(shown)
    return bridge


def read_through_table(strings, table, bridge=None):
    """One set of shown strings, read through one legacy code page. Nothing else.

    (Table read) The lane trial needs both legacy readings of a page's own bytes, and it
    needs them without reading the page: no /ToUnicode, no confirmed runs, no encoding,
    no fallback byte, no join. A code the table does not define becomes nothing at all,
    because a hole in the sample is honest while an ASCII imposter in the sample would be
    scored as Burmese by the very test that exists to catch it.

    ``bridge`` (see :func:`bridge_codes`) re-reads each code through the face's own map
    first, so a subset that renumbered its glyphs is still looked up in the code space the
    table was cut against. Without it the trial sees only the faces that never renumbered,
    which is a different population from the one the lane is about.
    """
    get = table.get
    if not bridge:
        return ''.join(''.join(get(code) or '' for code in data) for data in strings if data)
    return ''.join(''.join(get(bridge.get(code, code)) or '' for code in data)
                   for data in strings if data)


def encode_raw_byte_slots(slots, profile, *, byte_choices=None):
    """Encode one cluster; a later stacked syllable cannot alter its u shape."""
    if not isinstance(slots, (list, tuple)) or any(
            not isinstance(slot, str) or not slot for slot in slots):
        raise TypeError("Expected non-empty Unicode slots")
    choices = {}
    byte_values = {}
    for source in (profile.get('bytes', {}), profile.get('resolvedForReview', {})):
        for code, text in source.items():
            if not re.fullmatch(r'[0-9A-F]{2}', code) or not isinstance(text, str) or not text:
                raise ValueError(f'Invalid raw byte entry {code}')
            if code in byte_values and byte_values[code] != text:
                raise ValueError(f'Conflicting raw byte entry {code}')
            byte_values[code] = text
            available = choices.setdefault(text, [])
            if code not in available:
                available.append(code)
    rules = profile.get('writingRules', {})
    u = rules.get('uVariants')

    def starts_with_base(slot):
        if slot.startswith('\u1004\u103a\u1039'):
            return False
        code = ord(slot[0])
        return 0x1000 <= code <= 0x1021 or 0x1023 <= code <= 0x102a or code in (0x103f, 0x104e)

    base_count = sum(starts_with_base(slot) for slot in slots)
    if base_count > 1 or (u and u['unicode'] in slots and base_count != 1):
        raise ValueError('Encode one syllable/cluster at a time for contextual glyph selection')
    needs_long = bool(u and (
        (u.get('longInPaliOrStack') and any('\u1039' in slot for slot in slots)) or
        any(mark in slot for mark in u.get('longWhenContains', []) for slot in slots)))
    byte_choices = byte_choices or {}
    output = []
    for index, slot in enumerate(slots):
        # Ra may precede the base in glyph order. Only preceding ya/ra in
        # this single cluster selects ာ rather than ါ.
        has_medial = base_count == 1 and any(
            '\u103b' in preceding or '\u103c' in preceding for preceding in slots[:index])
        value = '\u102c' if slot == '\u102b' and has_medial else slot
        # Resolve competing stack bytes by their permitted upper consonant.
        def allowed(candidate):
            restriction = rules.get('restrictedBytes', {}).get(candidate)
            if not restriction:
                return True
            if not output:
                return False
            previous = output[-1]
            allowed_bytes = restriction.get('precedingBytes')
            if allowed_bytes is not None and previous not in allowed_bytes:
                return False
            upper = byte_values.get(previous, '')
            if restriction.get('requiresPrecedingConsonant') and not re.fullmatch(r'[\u1000-\u1021]', upper):
                return False
            return upper not in restriction.get('excludedPrecedingValues', [])

        available = [candidate for candidate in choices.get(value, []) if allowed(candidate)]
        code = byte_choices.get(index)
        if u and value == u['unicode']:
            required = u['long'] if needs_long else u['short']
            if code is not None and code != required:
                raise ValueError(f'Raw glyph {code} violates the u-shape rule')
            code = required
        if code is None and len(available) == 1:
            code = available[0]
        if code not in available:
            raise ValueError(f'Unresolved raw glyph for slot {index} ({value!r}); candidates: {", ".join(available) or "none"}')
        output.append(code)
    return bytes(int(code, 16) for code in output)


class LegacyAyarMap(dict):
    """Marker for a map whose decoded text is in Ayar legacy order."""


def map_code(code_to_uni, cid):
    """Return the Unicode string for a content-stream code, or None if unmapped.

    `code_to_uni` may be:
      - the ``IDENTITY`` sentinel  -> the code is already a code point;
      - a dict of int  -> unicode (from a cmap-derived glyph map); or
      - a dict of int  -> str     (from a ToUnicode CMap, where one code can
        expand to several characters).

    Integer values from reversed embedded-font cmaps are glyph evidence, not
    PDF text strings. Reject Unicode category-C values there, especially PUA
    assignments generated by font subsetting; an explicit ToUnicode string is
    still returned unchanged because it is the PDF's text mapping.
    """
    if code_to_uni is IDENTITY:
        if 0 <= cid <= 0x10FFFF and not (0xD800 <= cid <= 0xDFFF):
            return chr(cid)
        return None
    v = code_to_uni.get(cid)
    if v is None:
        if isinstance(code_to_uni, CmapIdentityMap):
            if cid == 0:
                return ' '          # .notdef glyph = tab/space
            if 0x20 <= cid <= 0x10FFFF and not (0xD800 <= cid <= 0xDFFF):
                ch = chr(cid)
                # regex-base validity: only real characters pass — no
                # control, format, surrogate or private-use garbage from
                # stray glyph-ID codes.
                if unicodedata.category(ch)[0] not in 'CC':
                    return ch       # exact-Unicode font, identity decode
        return None
    if isinstance(v, int):
        if not 0 <= v <= 0x10FFFF or 0xD800 <= v <= 0xDFFF:
            return None
        ch = chr(v)
        return ch if unicodedata.category(ch)[0] != 'C' else None
    return v


def usable_tounicode(mapping):
    """Filter a ``/ToUnicode`` map, or return ``None`` when it carries nothing.

    Copy-protected PDFs ship *blanked* ToUnicode maps (nearly every code maps
    to a space) as decoys. Those are detected (>90% space values) and only
    their non-space entries are kept, so a decoy cannot poison decoding.
    """
    if not mapping:
        return None
    spaces = sum(1 for v in mapping.values() if v == " ")
    if spaces / len(mapping) > 0.9:
        if hasattr(mapping, 'by_width'):
            filtered = type(mapping)()
            for width, entries in mapping.by_width.items():
                for code, value in entries.items():
                    if value != ' ':
                        filtered[code] = value
                        filtered.by_width.setdefault(width, {})[code] = value
            mapping = filtered
        else:
            mapping = {k: v for k, v in mapping.items() if v != " "}
    return mapping or None


class DocumentDecoding:
    """Per-lane state and font-resource caches for PDF decoding.

    Production uses ``font`` and ``legacy`` with empty maps; historical
    mapping-based strategies remain available to direct API callers.
    """

    __slots__ = ("kind", "map", "key_kind", "trust_font_tounicode", "lane_trial",
                 "legacy_code_page", "loader", "_decoders",
                 "_page_fonts", "lane_observer", "stem_fonts",
                 "visual_unicode_enabled", "visual_unicode_observer")

    def __init__(self, kind, mapping=None, legacy_code_page=None):
        self.kind = kind
        self.map = IDENTITY if kind == "identity" else (mapping or {})
        # A reversed font cmap is keyed by glyph id; every other source is
        # keyed by the content-stream code itself.
        self.key_kind = "gid" if kind in ("cmap", "font") else "code"
        # Legacy treats a selected resource's ToUnicode as a slot bridge;
        # font mode first uses that resource's own Unicode mapping.
        self.trust_font_tounicode = kind in ("tounicode", "none", "font")
        # Source-byte -> Unicode table for a legacy layout. When present, a
        # simple font that declares no encoding is decoded through its OWN
        # /ToUnicode into the source font's code space and then through this
        # table, instead of through the single document-wide map.
        self.legacy_code_page = legacy_code_page
        # Filled in by the extractor: one FontResourceLoader per document, so
        # font programs and ToUnicode streams are parsed once, not per page.
        self.loader = None
        self._decoders = ResourceCache(64)
        self._page_fonts = {}
        self.lane_observer = None
        self.stem_fonts = {}
        # base font name -> the lane trial's verdict for that face, taken once
        # (``workflow/pipeline.normal_page`` fills it, ``build_font_decoder`` reads it).
        self.lane_trial = {}
        self.visual_unicode_enabled = False
        self.visual_unicode_observer = None

    def reset_font_cache(self):
        """Drop cached decoders.

        The caches are keyed by PDF object number, which is only unique
        inside ONE document, so they must be dropped whenever this strategy
        is pointed at a different set of parsed objects.
        """
        self._decoders.clear()
        self._page_fonts.clear()

    def __repr__(self):  # pragma: no cover - debugging aid
        size = "identity" if self.map is IDENTITY else f"{len(self.map)} entries"
        return f"<DocumentDecoding {self.kind} ({size})>"


def as_document_decoding(decoding):
    """Accept either a :class:`DocumentDecoding` or a legacy bare map."""
    if isinstance(decoding, DocumentDecoding):
        return decoding
    if decoding is IDENTITY:
        return DocumentDecoding("identity")
    if isinstance(decoding, LegacyAyarMap):
        return DocumentDecoding("legacy", decoding)
    if isinstance(decoding, CmapIdentityMap):
        return DocumentDecoding("cmap", decoding)
    if not decoding:
        return DocumentDecoding("none")
    # A bare dict from an external caller: treated as a code-keyed map, the
    # same reading a /ToUnicode CMap gets.
    return DocumentDecoding("tounicode", decoding)


class ReversedFontCmap(dict):
    """First cmap reading plus unambiguous readings for contradiction checks."""
    def __init__(self):
        super().__init__()
        self.direct = {}
        self.ambiguous = set()


class FontResourceLoader:
    """Reads fonts out of a parsed PDF.

    The three stream primitives are injected (see the module docstring) so
    this module never imports :mod:`pdf_extract`.
    """

    def __init__(self, objects, get_stream, parse_ttf_cmap, parse_tounicode_stream):
        self.objects = objects
        self._get_stream = get_stream
        self._parse_ttf_cmap = parse_ttf_cmap
        self._parse_tounicode = parse_tounicode_stream
        self._obj_cache = ResourceCache(512)
        self._gid_cache = ResourceCache(32)
        self._tu_cache = ResourceCache(32)
        self._cid_cache = ResourceCache(32)
        self._program_cache = ResourceCache(32)

    # -- object access ----------------------------------------------------
    def object_value(self, ref):
        key = (ref.num, ref.gen)
        if key in self._obj_cache:
            return self._obj_cache[key]
        raw = self.objects.get(key)
        if raw is None and ref.gen != 0:
            raw = self.objects.get((ref.num, 0))
        value = parse_object(raw) if raw else None
        self._obj_cache[key] = value
        return value

    def resolve(self, value, depth=0):
        while isinstance(value, Ref) and depth < 32:
            value = self.object_value(value)
            depth += 1
        return value

    def stream_of(self, ref):
        if not isinstance(ref, Ref):
            return None
        return self._get_stream(self.objects, ref.num, ref.gen)

    # -- font programs ----------------------------------------------------
    def reversed_font_cmap(self, descriptor):
        """``{glyph id: unicode}`` for a descriptor's embedded font program."""
        descriptor = self.resolve(descriptor)
        if not isinstance(descriptor, dict):
            return {}
        for key in ("FontFile2", "FontFile3", "FontFile"):
            ref = descriptor.get(key)
            if not isinstance(ref, Ref):
                continue
            cache_key = (ref.num, ref.gen)
            if cache_key in self._gid_cache:
                return self._gid_cache[cache_key]
            data = self.stream_of(ref)
            table = ReversedFontCmap()
            if data:
                for uni, gid in (self._parse_ttf_cmap(data) or {}).items():
                    if gid:
                        if gid not in table or uni < table[gid]:
                            table[gid] = uni
                        if gid in table.direct and table.direct[gid] != uni:
                            del table.direct[gid]
                            table.ambiguous.add(gid)
                        elif gid not in table.ambiguous:
                            table.direct[gid] = uni
                resolve_shaped_glyphs(data, table)
            self._gid_cache[cache_key] = table
            return table
        return {}

    def tounicode_of(self, font_dict, preserve_spaces=False):
        """The font's OWN ``/ToUnicode`` map, decoy-filtered (or ``None``)."""
        ref = font_dict.get("ToUnicode")
        if not isinstance(ref, Ref):
            return None
        cache_key = (ref.num, ref.gen, preserve_spaces)
        if cache_key in self._tu_cache:
            return self._tu_cache[cache_key]
        data = self.stream_of(ref)
        mapping = (self._parse_tounicode(data) if preserve_spaces else usable_tounicode(self._parse_tounicode(data))) if data else None
        self._tu_cache[cache_key] = mapping
        return mapping

    def cid_to_gid(self, descendant):
        """Return a callable CID -> GID for a descendant CIDFont."""
        entry = descendant.get("CIDToGIDMap")
        if isinstance(entry, Ref):
            key = (entry.num, entry.gen)
            if key in self._cid_cache:
                return self._cid_cache[key]
            data = self.stream_of(entry)
            if data:
                count = len(data) // 2
                gids = struct.unpack(f">{count}H", data[:count * 2])

                def lookup(cid, _gids=gids):
                    return _gids[cid] if 0 <= cid < len(_gids) else 0
                self._cid_cache[key] = lookup
                return lookup
        return None                                  # /Identity (the default)

    # -- page resources ---------------------------------------------------
    def page_font_resources(self, page_num, page_gen=0):
        """``{resource name: font dict}`` for a page.

        Resolves ``/Resources`` and ``/Font`` whether they are inline
        dictionaries or indirect references, and walks the ``/Parent`` chain
        because ``/Resources`` is an inheritable page-tree attribute.
        """
        page = self.resolve(Ref(page_num, page_gen))
        fonts = {}
        seen = set()
        depth = 0
        while isinstance(page, dict) and depth < 32:
            resources = self.resolve(page.get("Resources"))
            if isinstance(resources, dict):
                font_dict = self.resolve(resources.get("Font"))
                if isinstance(font_dict, dict):
                    for name, entry in font_dict.items():
                        if name not in fonts:
                            fonts[name] = entry
            parent = page.get("Parent")
            if not isinstance(parent, Ref) or parent in seen:
                break
            seen.add(parent)
            page = self.resolve(parent)
            depth += 1
        return fonts



def detect_legacy_layout_fonts(objects, get_stream_fn, parse_tounicode_fn):
    """Find simple fonts that paint Myanmar from Latin/ASCII slots.

    Identification is structural, never by name. A subset tag, a rename or an
    outright lie in /BaseFont tells us nothing (this corpus contains the same
    face under two different names), so the test is what the font *is*:

      * a simple font (not Type0),
      * that declares NO /Encoding -- so its codes mean whatever its own
        glyphs mean, and
      * whose /ToUnicode hands back non-Myanmar characters.

    That last point is the giveaway. A well-behaved Myanmar font maps its
    codes to U+1000..U+109F. These map to Latin-1 instead, because the map
    records the byte of the pre-Unicode font the document was typed in, not a
    character. That byte is exactly what a legacy code page is keyed by.

    Returns a list of ``(num, gen)`` references to the fonts found.
    """
    found = []
    for ref, body in objects.items():
        if not isinstance(body, (bytes, bytearray)):
            continue
        if b"/Subtype" not in body or b"/ToUnicode" not in body:
            continue
        if not re.search(rb"/Subtype\s*/(TrueType|Type1|MMType1)\b", bytes(body)):
            continue
        if re.search(rb"/Encoding\s*(/|\d)", bytes(body)):
            continue
        m = re.search(rb"/ToUnicode\s+(\d+)\s+(\d+)\s+R", bytes(body))
        if not m:
            continue
        try:
            raw = get_stream_fn(objects, int(m.group(1)), int(m.group(2)))
            mapping = parse_tounicode_fn(raw) if raw else {}
        except Exception:
            continue
        if not mapping:
            continue
        chars = [ch for v in mapping.values() for ch in v]
        if not chars:
            continue
        myanmar = sum(1 for ch in chars if 0x1000 <= ord(ch) <= 0x109F)
        # Mostly non-Myanmar targets => the map is a bridge, not a translation.
        if myanmar / len(chars) < 0.25:
            found.append(ref)
    return found


_OBSERVABLE_MYANMAR_CHARS = frozenset(
    chr(cp)
    for start, end in ((0x1000, 0x109F), (0xA9E0, 0xA9FF), (0xAA60, 0xAA7F))
    for cp in range(start, end + 1)
    if unicodedata.category(chr(cp))[0] in ("L", "M")
)


class FontDecoder:
    """Decodes shown strings for ONE ``/Font`` resource."""

    __slots__ = ("name", "subtype", "is_cid", "cmap", "to_unicode", "encoding",
                 "has_encoding", "own_gids", "doc", "_cid_to_gid", "base_font", "family_pinned", "family_probe",
                 "family_attempts", "family_short", "family_samples", "family_sample_sources",
                 "family_probe_pages_asked", "family_probe_pages_failed",
                 "family_probe_zeroed_for_few_marks",
                 "font_legacy_code_page", "confirmed_raw_runs", "encoding_has_differences", "selected_legacy", "unicode_cid_legacy", "conflicting_space_map", "font_cmap_wins", "padded_simple_to_unicode", "visual_unicode_glyphs", "_space_gids",
                 "_bridge_page_cache", "program_sha256", "_unresolved_legacy")

    def __init__(self, name, subtype="", base_font="", is_cid=False, cmap=None,
                 to_unicode=None, encoding=None, has_encoding=False,
                 own_gids=None, doc=None, cid_to_gid=None,
                 font_legacy_code_page=None, confirmed_raw_runs=None,
                 encoding_has_differences=False, selected_legacy=True,
                 family_pinned=True, program_sha256=None):
        self.name = name
        self.subtype = subtype
        self.base_font = base_font
        self.is_cid = is_cid
        self.cmap = cmap or CMapEncoding(identity=True)
        self.to_unicode = to_unicode
        self.encoding = encoding or {}
        self.has_encoding = has_encoding
        self.own_gids = own_gids or {}
        self.doc = doc if doc is not None else DocumentDecoding("none")
        self._cid_to_gid = cid_to_gid
        self.font_legacy_code_page = font_legacy_code_page
        self.confirmed_raw_runs = confirmed_raw_runs
        self.encoding_has_differences = encoding_has_differences
        self.selected_legacy = selected_legacy
        self.visual_unicode_glyphs = None
        self._space_gids = None
        self._bridge_page_cache = _UNSET
        # sha256 of the embedded font program when the file carries one, and only
        # then: this is the face's identity, and a code-space answer is kept for the
        # program it was taken on. See :func:`font_program_sha256` and :attr:`pairable`.
        self.program_sha256 = program_sha256
        self._unresolved_legacy = is_unresolved_legacy_font(base_font)
        groups = getattr(to_unicode, 'by_width', None)
        self.padded_simple_to_unicode = bool(not is_cid and groups and set(groups) == {2}
                                             and all(c <= 0xff for c in groups[2]))
        values = list((to_unicode or {}).values())
        mm = sum(any('\u1000' <= ch <= '\u109f' for ch in v) for v in values)
        spaces = sum(v == ' ' for v in values)
        self.unicode_cid_legacy = (self.doc.kind == 'legacy' and is_cid and
            len(values) >= 8 and mm >= 4 and
            mm * 2 >= len(values) and spaces * 2 < len(values))
        # A /ToUnicode table is generated from the producer's *string*, so on
        # shaped text it can name characters that were never drawn: a lone
        # dot-below reported as ``U+102D U+102F``, a ``ခ`` reported as ``ြ ေ``,
        # or a letter blanked to a space. When it contradicts the embedded
        # program often enough the program wins for every glyph it names (see
        # ``_own_cmap_unicode``). A couple of stray contradictions is NOT
        # enough: a table that is otherwise right must keep decoding the page,
        # which is what ``test_few_contradictions_do_not_replace_valid_tounicode``
        # guards.
        self.font_cmap_wins = False
        if self.doc.kind == 'font' and is_cid and values and self.own_gids:
            direct = getattr(self.own_gids, 'direct', self.own_gids)
            if isinstance(direct, dict):
                compared = contradictory = 0
                for width, entries in (getattr(to_unicode, 'by_width', None)
                                       or {2: to_unicode}).items():
                    for code, value in entries.items():
                        gid = self.gid_for(self.cmap.cid_for(code, width))
                        own = (map_code(direct, gid)
                               if direct.get(gid) is not None else None)
                        if not contains_myanmar(own):
                            continue
                        compared += 1
                        contradictory += value != own
                self.font_cmap_wins = bool(compared >= 4 and contradictory >= 4
                                           and contradictory / len(values) >= .08)
        self.conflicting_space_map = False
        if self.doc.kind == 'font' and is_cid and values:
            direct = getattr(self.own_gids, 'direct', self.own_gids)
            space_codes = {0x09, 0x20, 0xa0, 0x1680, *range(0x2000, 0x200b), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000}
            groups = getattr(to_unicode, 'by_width', None) or {2: to_unicode}
            contradictions = sum(1 for width, entries in groups.items()
                for code, value in entries.items()
                if value == ' ' and self.gid_for(self.cmap.cid_for(code, width)) in direct
                and direct[self.gid_for(self.cmap.cid_for(code, width))] not in space_codes)
            self.conflicting_space_map = contradictions >= 4 and contradictions / len(values) >= .08
        # A face is only worth probing when its name said nothing AND the legacy
        # code page was picked as a fallback (see ``settle_legacy_family``); the
        # default here keeps every other construction out of the probe's way.
        self.family_pinned = family_pinned
        self.family_probe = None
        self.family_attempts = 0
        self.family_short = None
        # The strings and their source PDF page refs collected for a face whose
        # sample was not yet judgeable. The parallel source list lets the probe
        # report page counts without retaining any decoded text in its ledger.
        self.family_samples = None
        self.family_sample_sources = None
        self.family_probe_pages_asked = set()
        self.family_probe_pages_failed = {}
        self.family_probe_zeroed_for_few_marks = {}

    # -- helpers ----------------------------------------------------------
    @property
    def _trusted_tounicode(self):
        return self.to_unicode if (self.to_unicode and
                                   (self.doc.trust_font_tounicode or self.unicode_cid_legacy or
                                    (self.doc.kind == "legacy" and not self.selected_legacy))) else None

    @property
    def _bridge_page(self):
        """The legacy code page this font's /ToUnicode keys belong to.

        On these faces the /ToUnicode table is not Myanmar text: it is the
        keyboard key of each glyph (0x01 -> 'j', 0x0A -> 't').  The layout then
        turns a key into a letter, and WHICH layout is decided by how many of
        this font's keys it defines - evidence about the font, so it is settled
        once per font, not scored per page and not guessed per book.
        """
        if self._bridge_page_cache is not _UNSET:
            return self._bridge_page_cache
        self._bridge_page_cache = None
        name = str(self.base_font or "")
        if not (is_legacy_font_name(name) or 'zawgyi' in name.lower()):
            return None            # a Latin face's keys are letters, not Myanmar
        mapping = self.to_unicode
        groups = getattr(mapping, 'by_width', None)
        values = []
        if groups:
            for group in groups.values():
                values.extend(group.values())
        elif isinstance(mapping, dict):
            values.extend(mapping.values())
        keys = [v for v in values if isinstance(v, str) and len(v) == 1]
        if len(keys) < 16 or sum(1 for v in keys if v.isascii()) / len(keys) < .9:
            return None                       # not a key bridge; leave it alone
        keyed = {ord(v) for v in keys if v.isascii()}
        best, best_cover = None, 0
        for name in ("wininnwa", "ayar"):
            page = LEGACY_CODE_PAGES.get(name) or {}
            cover = sum(1 for k in keyed if k in page) / len(keyed)
            if cover > best_cover:
                best, best_cover = page, cover
        if best_cover >= .95:
            self._bridge_page_cache = best
        return self._bridge_page_cache

    def settle_legacy_family(self, chunks, *, sample_sources=None):
        """Choose the table for this unnamed legacy face and retain an audit ledger.

        The name gate has already put this face on the legacy path, but could not
        identify its table. Decode the same shown strings through Ayar and
        WinInnwa, then pin one answer to this face only. The selection and its
        thresholds remain owned by ``legacy_lane_score.decide_lane`` and its
        mirrored scorer; this method only supplies bytes, applies the result, and
        records bounded numeric evidence.

        A short sample may be combined with strings from later pages for up to
        ``PROBE_MAX_ATTEMPTS`` attempts. ``sample_sources`` contains the retained
        (PDF page reference, encoded string) pairs in precisely the same order as
        ``chunks``. Keeping that association lets the ledger count source pages
        and attribute candidate decode failures without retaining decoded text.
        """
        if (self.family_probe is not None or not chunks
                or self.family_pinned or not self.selected_legacy):
            return self.family_probe
        if self.family_attempts >= PROBE_MAX_ATTEMPTS:
            return self.family_short
        from myangustis_parser.extract.legacy_judgement import MIN_PROBE_MARKS
        from myangustis_parser.extract.legacy_lane_score import decide_lane

        # Direct unit callers need not provide page references. Production always
        # supplies them through _settle_legacy_families.
        if sample_sources is None:
            direct_page = ('direct-sample', self.family_attempts + 1)
            sample_sources = [(direct_page, data) for data in chunks]
            self.family_probe_pages_asked.add(direct_page)
        else:
            sample_sources = list(sample_sources)
            self.family_probe_pages_asked.update(
                page for page, _data in sample_sources if page is not None)
        sample_page_ids = {page for page, _data in sample_sources if page is not None}
        saved = self.font_legacy_code_page
        default = next((key for key, page in LEGACY_CODE_PAGES.items() if page is saved), None)

        def decode_sample(page, name):
            self.font_legacy_code_page = page
            decoded = []
            for source_page, data in sample_sources:
                try:
                    decoded.append(self.decode(data, use_confirmed=False))
                except Exception:
                    if source_page is not None:
                        self.family_probe_pages_failed.setdefault(name, set()).add(source_page)
                    # Preserve the existing candidate-level abstention: the scorer
                    # converts a failed read to an empty sample, rather than letting
                    # a decode exception change parser behavior.
                    raise
            return ''.join(decoded)

        decision = decide_lane(decode_sample, LEGACY_CODE_PAGES, default=default)
        if decision['accepted']:
            self.font_legacy_code_page = decision['codePage']
        else:
            self.font_legacy_code_page = saved

        ranking_scores = {name: score for name, score in decision.get('ranking', ())}
        candidates = {}
        for name, candidate in (decision.get('evidence') or {}).items():
            mirror = candidate.get('mirror') or {}
            marks = int(mirror.get('marks') or 0)
            zeroed = marks < MIN_PROBE_MARKS
            if zeroed:
                self.family_probe_zeroed_for_few_marks[name] = (
                    self.family_probe_zeroed_for_few_marks.get(name, 0) + 1)
            failed_pages = self.family_probe_pages_failed.get(name, set())
            decode_failed = bool(mirror.get('decodeError'))
            candidates[name] = {
                'pagesAsked': len(self.family_probe_pages_asked),
                'pagesUsed': 0 if decode_failed else len(sample_page_ids),
                'pagesFailed': len(failed_pages),
                'marks': marks,
                'score': round(float(mirror.get('score') or 0.0), 4),
                'quality': round(float(mirror.get('quality') or 0.0), 4),
                'rankScore': round(float(ranking_scores.get(name, 0.0)), 4),
                'impossible': int(mirror.get('impossible') or 0),
                'homoglyphSites': int(mirror.get('homoglyphSites') or 0),
                'storedOrder': round(float(mirror.get('storedOrder') or 0.0), 4),
                'englishPenalty': round(float(candidate.get('penalty') or 0.0), 4),
                'english': candidate.get('english') or {},
                'accepted': bool(decision.get('accepted') and decision.get('name') == name),
                'zeroedForFewMarks': zeroed,
                'zeroedForFewMarksAttempts': self.family_probe_zeroed_for_few_marks.get(name, 0),
                'decodeError': decode_failed,
                'decodeErrorType': mirror.get('decodeErrorType'),
            }

        failed_pages = set().union(*self.family_probe_pages_failed.values()) \
            if self.family_probe_pages_failed else set()
        attempt = self.family_attempts + 1
        record = {
            'family': decision['name'], 'score': round(decision['score'], 4),
            'accepted': decision['accepted'], 'marks': decision.get('marks', 0),
            'insufficient': decision.get('insufficient', False),
            'attempts': attempt,
            'ranking': [[name, round(score, 4)] for name, score in decision['ranking']],
            'pagesAsked': len(self.family_probe_pages_asked),
            'pagesUsed': len(sample_page_ids),
            'pagesFailed': len(failed_pages),
            'zeroedForFewMarks': sum(self.family_probe_zeroed_for_few_marks.values()),
            'zeroedForFewMarksByCandidate': dict(self.family_probe_zeroed_for_few_marks),
            'candidates': candidates,
            'complete': not (decision.get('insufficient') and attempt < PROBE_MAX_ATTEMPTS),
        }
        self.family_attempts = attempt
        if decision.get('insufficient') and self.family_attempts < PROBE_MAX_ATTEMPTS:
            self.family_short = record
            return record            # open: more source-page strings may arrive
        self.family_probe = record
        self.family_samples = None
        self.family_sample_sources = None  # closed: the collected bytes are no longer needed
        return record

    @property
    def pairable(self):
        """True when this face has a program hash to be identified by.

        (Face identity) A decision about a code space is worth keeping only for the
        program it was taken on. A face whose font is not embedded has no program, so
        nothing about it can be paired -- the name is then the only thing the file
        offers, and the name is shared: on part-1, 1,032 resources named
        ``Zawgyi-One`` are unembedded and a further 60 embedded programs answer to the
        same name. Where that happens the lane commits nothing and the instructor's own
        answer stands.
        """
        return bool(self.program_sha256)

    def _to_unicode_for_code(self, mapping, code, width):
        if not mapping:
            return None
        groups = getattr(mapping, 'by_width', None)
        if groups is None:
            return mapping.get(code)
        hit = groups.get(width, {}).get(code)
        if hit is None and width == 1 and self.padded_simple_to_unicode:
            return groups[2].get(code)
        return hit

    def _legacy_lookup(self, code):
        """Decode `code` through this resource's own subset numbering.

        Legacy Myanmar subsets each renumber their glyphs from 0x21 in an
        arbitrary order, so a code means nothing on its own -- two subsets of
        one face disagree on every code they share. Their /ToUnicode map is
        NOT Unicode (it hands back Latin-1 bytes), but it IS a faithful bridge
        back to the code space of the original font, which every subset agrees
        on. Going code -> own /ToUnicode -> layout code page therefore decodes
        each resource with its own numbering instead of borrowing another
        subset's.

        Returns ``None`` when this resource cannot be bridged. The active
        pipeline does not borrow a map from another font.
        """
        page = self.font_legacy_code_page or self.doc.legacy_code_page
        if not page or not self.selected_legacy:
            return None
        if not self.to_unicode and not self.encoding_has_differences:
            if page is WININNWA_LEGACY_CODE_PAGE and code in WININNWA_UNRESOLVED_SLOTS:
                return chr(code)
            return page.get(code)
        src = self._to_unicode_for_code(self.to_unicode, code, 1) if self.to_unicode else self.encoding.get(code)
        if not src:
            return None
        out = []
        for ch in src:
            slot = ord(ch)
            # Keep the legacy character visible when its reading is ambiguous.
            if page is WININNWA_LEGACY_CODE_PAGE and slot in WININNWA_UNRESOLVED_SLOTS:
                out.append(ch)
                continue
            hit = page.get(slot)
            if hit is None:
                return None
            out.append(hit)
        return "".join(out)

    def _own_cmap_unicode(self, code, cid):
        """The embedded program's own codepoint for this glyph, when it has one.

        The font program is the authority on what its OWN glyphs are: a glyph
        the program maps to ``uni1037`` is the dot below, whatever a
        ``/ToUnicode`` table claims. Producer-generated ToUnicode maps are
        regularly wrong for shaped text — they describe the *string* the
        producer wanted, not the glyph that was drawn, which is how a lone dot
        below becomes ``U+102D U+102F`` or a ``ခ`` becomes ``ြ ေ``.

        Pre-shaped ligature glyphs have no cmap entry at all (they are GSUB
        output, and ``resolve_shaped_glyphs`` only recovers the programs that
        ship the rules). Those stay ``None`` here and keep using /ToUnicode,
        because it is the only evidence left. Glyph ids whose cmap entry is
        ambiguous, or that resolve to control/private-use code points left over
        from subsetting, are also skipped.
        """
        if (self.doc.kind != 'font' or self.doc.key_kind != 'gid' or not self.own_gids
                or not self.font_cmap_wins):
            return None
        gid = self.gid_for(code if cid is None else cid)
        if gid in getattr(self.own_gids, 'ambiguous', set()):
            return None
        direct = getattr(self.own_gids, 'direct', None)
        cp = (direct if isinstance(direct, dict) else self.own_gids).get(gid)
        if cp is None:
            return None
        own = map_code({gid: cp}, gid)
        if not own or not contains_myanmar(own):
            # Latin, digits and punctuation already decode correctly through
            # /ToUnicode. Subset programs re-index those glyph ids freely, so
            # their cmap is only trustworthy for the script this parser reads.
            return None
        return own

    def _doc_lookup(self, key, cid=None):
        """Document-level map lookup, own-font glyph map first."""
        if self.doc.map is IDENTITY:
            return map_code(IDENTITY, key)
        if self.doc.key_kind == "gid" and self.own_gids:
            hit = self.own_gids.get(key)
            if hit is not None:
                if isinstance(hit, int):
                    return map_code({0: hit}, 0)
                return hit
            own = self.to_unicode.get(cid) if cid is not None and self.to_unicode else None
            if own:
                if self._space_gids is None:
                    space_codes = {0x09, 0x20, 0xa0, 0x1680, *range(0x2000, 0x200b), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000}
                    self._space_gids = {g for g, cp in self.own_gids.items() if isinstance(cp, int) and cp in space_codes}
                return own if own.strip() or not self._space_gids or cid in self._space_gids else ''
        return map_code(self.doc.map, key)

    def gid_for(self, cid):
        if self._cid_to_gid is None:
            return cid
        return self._cid_to_gid(cid)

    # -- decoding ---------------------------------------------------------
    def _observe_lane(self, text, lane):
        # Ignore Latin, punctuation and unresolved slots; they are not a
        # Myanmar Unicode/legacy parsing decision. Called only on actual hits.
        if self.doc.lane_observer and text and any(ch in _OBSERVABLE_MYANMAR_CHARS for ch in text):
            self.doc.lane_observer(lane)
        return text

    def decode_code(self, code, cid=None, width=None, use_confirmed=True):
        """Decode ONE character code to text (``None`` when unmapped)."""
        if self._unresolved_legacy:
            return None
        if use_confirmed and self.confirmed_raw_runs:
            if code in self.confirmed_raw_runs['unresolved']:
                return None
            confirmed = self.confirmed_raw_runs['bytes'].get(code)
            if confirmed is not None:
                return self._observe_lane(confirmed, "legacy")
        own_hit = self._own_cmap_unicode(code, cid)
        if own_hit is not None:
            # The font program says this glyph IS this character. That is
            # stronger evidence than the document's /ToUnicode table, which is
            # generated text-side and is wrong often enough to matter (see
            # ``_own_cmap_unicode``).
            return self._observe_lane(own_hit, 'unicode')
        tu = self._trusted_tounicode
        tu_hit = (self._to_unicode_for_code(tu, code, width or (2 if self.is_cid else 1))
                  if tu is not None else None)
        if self.conflicting_space_map and tu_hit == ' ':
            # Some PDFs blank valid /ToUnicode entries to spaces. The embedded
            # font cmap can recover those individual entries, but it is not a
            # replacement map: subset cmap tables may contain private-use
            # glyph IDs, and using it for every code overrides valid Unicode
            # mappings (including this font's Myanmar CIDs).
            gid = self.gid_for(code if cid is None else cid)
            if gid not in getattr(self.own_gids, 'ambiguous', set()):
                local = self._doc_lookup(gid, code if cid is None else cid)
                if local is not None:
                    return self._observe_lane(local, 'unicode')
        if tu_hit is not None:
            hit = tu_hit
            page = self._bridge_page
            if page is not None and len(hit) == 1 and hit.isascii():
                mapped = page.get(ord(hit))
                if mapped is not None:
                    return self._observe_lane(mapped, "legacy")
            return self._observe_lane(hit, "unicode")
        if not self.is_cid:
            bridged = self._legacy_lookup(code)
            if bridged is not None:
                return self._observe_lane(bridged, "legacy")
            if self.has_encoding:
                # The font DECLARED what its codes mean. Never fall through to
                # the document-level glyph map here: that is exactly how a
                # Latin /WinAnsiEncoding resource used to be re-read as
                # Myanmar glyph ids when it shared a font program with the
                # Myanmar resource.
                return self._observe_lane(self.encoding.get(code), "unicode")
            return self._observe_lane(self._doc_lookup(code),
                                      "legacy" if self.doc.kind == "legacy" else "unicode")
        cid = code if cid is None else cid
        key = cid if (self.doc.key_kind == "code" or self.doc.map is IDENTITY) \
            else self.gid_for(cid)
        return self._observe_lane(self._doc_lookup(key, cid),
                                  "legacy" if self.doc.kind == "legacy" else "unicode")

    def decode(self, data, *, use_confirmed=True, stats=None):
        """Decode a shown string (``bytes``) with this font's rules."""
        if not data:
            return ""
        if self._unresolved_legacy:
            if self.is_cid:
                def placeholders():
                    for code, _, _ in self.cmap.iter_codes(data):
                        if stats is not None:
                            stats['unmapped_codes'] += 1
                        yield f"[{code:04X}]"
                return ''.join(placeholders())
            if stats is not None:
                stats['unmapped_codes'] += len(data)
            return ''.join(f"[{code:02X}]" for code in data)
        out = []
        if self.is_cid:
            for code, cid, width in self.cmap.iter_codes(data):
                text = self.decode_code(code, cid, width, use_confirmed) if cid is not None else None
                if text is None and stats is not None:
                    stats['unmapped_codes'] += 1
                out.append(text if text is not None else f"[{code:0{width * 2}X}]")
            return "".join(out)
        index = 0
        while index < len(data):
            code = data[index]
            if use_confirmed and self.confirmed_raw_runs:
                run = next((r for r in self.confirmed_raw_runs['runs']
                            if data[index:index + len(r['bytes'])] == r['bytes']), None)
                if run:
                    out.append(self._observe_lane(run['text'], "legacy"))
                    index += len(run['bytes'])
                    continue
                if code in self.confirmed_raw_runs['unresolved']:
                    if stats is not None:
                        stats['unmapped_codes'] += 1
                    out.append(f"[{code:02X}]")
                    index += 1
                    continue
            index += 1
            text = self.decode_code(code, use_confirmed=use_confirmed)
            if text is None:
                if stats is not None:
                    stats['fallback_bytes'] += 1
                    if (code < 0x20 or 0x7F <= code <= 0x9F) and code not in (0x09, 0x0A, 0x0D):
                        stats['dropped_controls'] += 1
                # Unchanged byte — the behaviour simple fonts always had when
                # nothing could decode them; never a placeholder, so no text
                # is lost or invented. Control codes are the one exception:
                # a raw NUL or C1 byte is never readable text, so it is
                # dropped instead of being written into the output.
                text = ("" if (code < 0x20 or 0x7F <= code <= 0x9F)
                              and code not in (0x09, 0x0A, 0x0D) else chr(code))
            out.append(text)
        return "".join(out)


def font_program_sha256(loader, descriptor, entry=None, truetype_only=False):
    """sha256 of the program embedded behind one ``/FontDescriptor``, or ``None``.

    (Face identity) Any embedded program answers -- TrueType, CFF, Type1 -- because the
    only question asked of it is "are these the same bytes as that face". The name a
    file gives a font answers nothing: on part-1 sixty different embedded programs and
    1,032 unembedded resources all answer to ``Zawgyi-One``, and a code space decided
    for one of them is a different code space for the rest.

    ``truetype_only`` narrows the answer to ``/FontFile2``, which is what the legacy
    subset-profile pool was cut against -- a pool entry describes TrueType bytes, and
    pairing it with a CFF program would be a false match. The two questions share this
    one code path and one answer per ``/Font`` object is remembered on the loader, so a
    program is hashed once for the book instead of once per page that cites it.
    """
    cache = getattr(loader, '_program_cache', None)
    key = (entry, truetype_only) if isinstance(entry, Ref) else None
    if cache is not None and key is not None and key in cache:
        return cache[key]
    found = None
    descriptor = loader.resolve(descriptor)
    if isinstance(descriptor, dict):
        keys = ('FontFile2',) if truetype_only else ('FontFile2', 'FontFile3', 'FontFile')
        for file_key in keys:
            file_ref = descriptor.get(file_key)
            ref_key = ('stream', file_ref) if isinstance(file_ref, Ref) else None
            if cache is not None and ref_key is not None and ref_key in cache:
                found = cache[ref_key]
                if found is not None:
                    break
                continue
            blob = loader.stream_of(file_ref)
            if blob:
                found = hashlib.sha256(blob).hexdigest()
                if cache is not None and ref_key is not None:
                    cache[ref_key] = found
                break
            if cache is not None and ref_key is not None:
                cache[ref_key] = None
    if cache is not None and key is not None:
        cache[key] = found
    return found


def build_font_decoder(loader, name, entry, doc):
    """Build the :class:`FontDecoder` for one ``/Font`` resource entry."""
    font = loader.resolve(entry)
    if not isinstance(font, dict):
        return FontDecoder(name, doc=doc)
    # Computed for every face and every lane, before the legacy block below decides
    # whether it wants the program for anything: the lane trial reads the shared
    # (modern-side) decoders, and an identity that only existed inside one lane's
    # bookkeeping would be missing for exactly the faces the trial is asking.
    program_sha256 = font_program_sha256(loader, font.get('FontDescriptor'), entry)
    subtype = str(loader.resolve(font.get("Subtype")) or "")
    base_font = str(loader.resolve(font.get("BaseFont")) or "")
    if subtype == "Type0":
        encoding = loader.resolve(font.get("Encoding"))
        if isinstance(encoding, Name):
            cmap = CMapEncoding(identity=True)       # Identity-H/V + predefined
        elif isinstance(font.get("Encoding"), Ref):
            data = loader.stream_of(font.get("Encoding"))
            cmap = parse_cmap_stream(data) if data else CMapEncoding(identity=True)
        else:
            cmap = CMapEncoding(identity=True)
        descendants = loader.resolve(font.get("DescendantFonts"))
        descendant = {}
        if isinstance(descendants, list) and descendants:
            resolved = loader.resolve(descendants[0])
            if isinstance(resolved, dict):
                descendant = resolved
        descriptor = descendant.get("FontDescriptor")
        # A CID face keeps its program on the descendant, not on the Type0 dict, so
        # the identity is read where the bytes are. Same fact, same rule: no embedded
        # program, no pairing, and nothing about this face is committed anywhere.
        program_sha256 = font_program_sha256(loader, descriptor, entry)
        # A CID-keyed face is read through its own maps -- /ToUnicode, then the
        # reversed font cmap -- and nothing else. The draft path that used to
        # bypass them here (a witnessed gid-to-slot table, matched by the
        # embedded program's digest) was removed: the ZawCode feature lives in
        # the beautify rule, which needs no per-font table, and the table's two
        # inputs were never assigned by anything.
        to_unicode = loader.tounicode_of(font, preserve_spaces=doc.kind == "font")
        own_gids = loader.reversed_font_cmap(descriptor)
        decoder = FontDecoder(
            name, subtype=subtype, base_font=base_font, is_cid=True, cmap=cmap,
            to_unicode=to_unicode, own_gids=own_gids, doc=doc,
            cid_to_gid=loader.cid_to_gid(descendant), selected_legacy=False,
            program_sha256=program_sha256)
        if doc.kind == 'font' and doc.visual_unicode_enabled:
            resolved = loader.resolve(descriptor)
            program = loader.stream_of(resolved.get('FontFile2')) if isinstance(resolved, dict) else None
            decoder.visual_unicode_glyphs = match_visual_unicode_glyphs(decoder, program)
        return decoder

    encoding, declared = build_simple_encoding(font.get("Encoding"), loader.resolve)
    encoding_dict = loader.resolve(font.get("Encoding"))
    differences = isinstance(encoding_dict, dict) and isinstance(loader.resolve(encoding_dict.get("Differences")), list)
    own_gids = loader.reversed_font_cmap(font.get("FontDescriptor"))
    to_unicode = loader.tounicode_of(font, preserve_spaces=doc.kind == "font")
    profile = None
    # JS recognises Unicode resources by their own multi-character Myanmar
    # ToUnicode clusters, not by the face name. Explicit source encoding is
    # already handled at the page gate and never enters this legacy lane.
    # JS evaluates the shared resource's unfiltered ToUnicode for this
    # classification, even when the legacy decoder filters space decoys.
    shared_mapping = loader.tounicode_of(font, preserve_spaces=True) if doc.kind == 'legacy' else to_unicode
    clusters = sum(len(value) > 1 and contains_myanmar(value)
                   for value in (shared_mapping or {}).values())
    selected = clusters < 4
    if doc.kind == 'legacy' and selected:
        # The pool is keyed on the TrueType program, so THIS pairing stays as narrow
        # as the pool: FontFile2 only, never a CFF or Type1 stand-in for it.
        digest = font_program_sha256(loader, font.get('FontDescriptor'), entry,
                                     truetype_only=True)
        tu_data = loader.stream_of(font.get('ToUnicode'))
        candidate = maps.load_map('legacy-subset-profiles.json')['profiles'].get(digest)
        if candidate and 'Encoding' not in font and candidate['baseFont'] == normalise_font_name(base_font) and \
                candidate['firstChar'] == font.get('FirstChar') and candidate['lastChar'] == font.get('LastChar') and \
                tu_data and candidate['toUnicodeSha256'] == hashlib.sha256(tu_data).hexdigest():
            profile = candidate
    page = None
    raw_runs = None
    family_pinned = True
    if doc.kind == 'legacy' and selected and not doc.map:
        verdict = doc.stem_fonts.get(entry) if isinstance(entry, Ref) else None
        # The name gate first, and only as the pin it is: a witnessed profile or a
        # registered WinInnwa/Ayar prefix says WHICH table to read. Where it says
        # nothing, the face is not left to guess forever -- the page itself answers
        # (``FontDecoder.settle_legacy_family``), which is the population the lane
        # already warns about as ``legacy-unknown-font``.
        # A face the lane trial has answered for is answered once, for the book: the
        # trial is the lane's own look at the page's bytes, and it outranks the default
        # the name gate could not supply. It does not outrank a witnessed profile.
        # ...and a lane-trial pin is honoured for the program it was taken on, never
        # for whoever else carries the same label. No hash, no pairing, no pin.
        trial = (doc.lane_trial or {}).get(program_sha256)
        named = (profile['codePage'] if profile else None) or (trial or {}).get('family') \
            or (verdict or {}).get('family') or legacy_font_family(base_font)
        layout = (profile['codePage'] if profile else named) if (profile or named) \
            else legacy_layout_for_font(base_font)['layout']
        if not profile and not named:
            family_pinned = False
        page = LEGACY_CODE_PAGES[layout]
        if profile and profile['rawRuns']:
            raw = profile['rawRuns']
            raw_runs = {'bytes': {int(k): v for k, v in raw['bytes'].items()},
                        'runs': [{'bytes': bytes(run['bytes']), 'text': run['text']} for run in raw['runs']],
                        'unresolved': set(raw['unresolved'])}
    return FontDecoder(
        name, subtype=subtype, base_font=base_font, is_cid=False,
        to_unicode=to_unicode, encoding=encoding, has_encoding=declared,
        own_gids=own_gids, doc=doc, font_legacy_code_page=page,
        confirmed_raw_runs=raw_runs, encoding_has_differences=differences,
        selected_legacy=selected, family_pinned=family_pinned,
        program_sha256=program_sha256)


def page_font_decoders(loader, page_num, page_gen, doc):
    """``{resource name: FontDecoder}`` for a page (cached per font object)."""
    cache_key = (page_num, page_gen)
    cached = doc._page_fonts.get(cache_key)
    if cached is not None:
        return cached
    decoders = {}
    for name, entry in loader.page_font_resources(page_num, page_gen).items():
        key = tuple(entry) if isinstance(entry, Ref) else (page_num, page_gen, name)
        decoder = doc._decoders.get(key)
        if decoder is None:
            decoder = build_font_decoder(loader, name, entry, doc)
            doc._decoders[key] = decoder
        decoders[name] = decoder
    doc._page_fonts[cache_key] = decoders
    return decoders
