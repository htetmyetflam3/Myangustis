"""Finishing helpers for parsed and OCR text."""
from __future__ import annotations

import re

from myangustis_parser.normalize import judgement, mm_score, scan
from myangustis_parser.normalize.detector import contains_myanmar
from myangustis_parser.normalize.beautify import arrange_zawcode_order, zawcode_slot_candidate
from myangustis_parser.normalize.cleanup import cleanup_text, normalize_phase2, order_text
from myangustis_parser.normalize import legacy_ascii, legacy_order
from myangustis_parser.normalize.rabbit import Rabbit
from myangustis_parser.output import markup

_SPLIT_MARK_SPACE = re.compile(
    r'(?<=[\u1000-\u109f]) +(?=[' + re.escape(''.join(mm_score.MARKS)) + r'])')


def decide(text, *, source, parsing_path='font-cmap', zawgyi_codepage=False,
           already_zawcode=False, source_encoding='auto'):
    if source not in ('parse', 'ocr'):
        raise ValueError("source must be 'parse' or 'ocr'")
    if parsing_path not in ('font-cmap', 'legacy'):
        raise ValueError('Unknown parsing path')
    if source_encoding not in ('auto', 'unicode', 'zawgyi-one'):
        raise ValueError('Unknown source encoding')
    score = mm_score.score_text(text)
    if source == 'ocr':
        return 'ocr', score
    if source_encoding == 'unicode':
        return 'pass-through', score
    if source_encoding == 'zawgyi-one':
        return 'rabbit', score
    if already_zawcode:
        return 'pass-through', score  # font-scoped draft was ordered during extraction
    swap = (lambda value: value) if zawgyi_codepage else zawcode_slot_candidate
    evidence = judgement.judge_page_lines(text.split('\n'), swap)
    return judgement.select_page_decision(evidence, parsing_path, zawgyi_codepage), score


def apply_decision(text, decision, *, legacy_layout=None):
    """Apply the selected text transformation."""
    if decision == 'ocr':
        return text
    if decision == 'rabbit':
        return Rabbit.zg2uni(text)
    if decision == 'zawcode':
        return arrange_zawcode_order(text)
    if decision == 'legacy':
        # Two cases, chosen by the identified code page (see the rule's docstring):
        # 'wininnwa'/'ayar' take the plain slot order, None/'zawcode' the swap.
        return legacy_order.arrange_legacy_order(text, layout=legacy_layout)
    if decision == 'pass-through':
        return text
    raise ValueError(f'Unknown Parser decision: {decision}')


def ordered(text):
    """Apply the ordering function to text."""
    return order_text(text)


def clean_page(text):
    """Apply normalize_phase2 to text."""
    return normalize_phase2(text)


def clean(text):
    """Apply ordering and cleanup to text."""
    return cleanup_text(ordered(text))


def finish_text(text, *, source, parsing_path='font-cmap', zawgyi_codepage=False,
                already_zawcode=False, source_encoding='auto'):
    """Return both preview variants and the structural scan of cleaned output."""
    decision, score = decide(text, source=source, parsing_path=parsing_path,
                             zawgyi_codepage=zawgyi_codepage,
                             already_zawcode=already_zawcode, source_encoding=source_encoding)
    converted = apply_decision(text, decision)
    base = converted
    cleaned = clean_page(converted)
    return {'decision': decision, 'score': score, 'base': base,
            'clean': cleaned, 'scan': scan.scan_text(cleaned)}


def finalized_output(text, decision):
    """Return the original and cleaned text."""
    return text, clean_page(text)


def finalize_pdf_output(text, decision):
    """:func:`finalized_output`'s second half, for one line at a time."""
    return finalized_output(text, decision)[1]


def finish_pdf_page(text, *, parsing_path='font-cmap', zawgyi_codepage=False,
                    source_encoding='auto', legacy_layout=None, unicode_font=False):
    """Finish a decoded PDF page.

    A registered Unicode face identifies the decoded character set, not the
    order of its Myanmar marks. PDF extraction can also leave literal spaces
    between a Myanmar base and its dependent marks; join those broken clusters
    before judging and finishing. If enough ZawCode slot evidence remains,
    apply that ordering even when other spacing evidence is present.
    """
    if parsing_path not in ('font-cmap', 'legacy'):
        raise ValueError('Unknown parsing path')
    if source_encoding not in ('auto', 'unicode', 'zawgyi-one'):
        raise ValueError('Unknown source encoding')
    unicode_face = unicode_font and source_encoding != 'zawgyi-one'
    if unicode_face:
        # Burmese marks cannot begin a new syllable. A literal extraction space
        # immediately before one is a broken glyph run, not a word separator.
        text = _SPLIT_MARK_SPACE.sub('', text)
    swap = (lambda value: value) if zawgyi_codepage else zawcode_slot_candidate
    evidence = judgement.judge_page_lines(text.split('\n'), swap)
    if unicode_face and parsing_path == 'font-cmap' and not zawgyi_codepage:
        # A registered Unicode face decoded through its own table is Unicode
        # by construction: the character set is never in question, only the
        # mark ORDER of the page. ``aligned`` pages read as themselves;
        # unaligned pages are ZawCode-typed (the swap is the only ordering
        # rule left, and is a no-op on text it does not recognise), so the
        # slot COUNT never votes here -- it exists to stop a Zawgyi reading
        # from claiming a page with no font evidence, and this page has font
        # evidence. Rabbit needs a Zawgyi face or a declared Zawgyi source,
        # never merely an unaligned Unicode page. ``spaceBroken`` likewise
        # stays out: it counts spacing faults that cleanup repairs, and a
        # ZawCode call is not made by a spacing fault.
        decision = 'pass-through' if evidence['aligned'] else 'zawcode'
    else:
        decision = judgement.select_page_decision(evidence, parsing_path, zawgyi_codepage)
    if decision == 'pass-through':
        finished = text
    elif decision == 'legacy':
        finished = '\n'.join(apply_decision(line, 'legacy', legacy_layout=legacy_layout)
                             for line in text.split('\n'))
    else:
        finished = apply_decision(text, decision)
        if decision == 'rabbit' and source_encoding != 'unicode':
            finished = re.sub(r'က(?:မၻာ|မ်ဘာ)', 'ကမ္ဘာ', finished)
    category = ('UNKNOWN' if not contains_myanmar(finished) else
                'ZAWGYI' if decision == 'rabbit' else 'UNICODE')
    base, cleaned = finalized_output(finished, decision)
    return {'decision': decision, 'category': category, 'finished': finished,
            'base': base, 'clean': cleaned, 'scan': scan.scan_text(cleaned),
            # Latin slots found in Myanmar context, by letter: the evidence the
            # diagnostics log reports as ``legacy-ascii-residue``.
            'residue': legacy_ascii.scan(text)}


def page_markup(page, text=None):
    """One finished page as a marked-up string (``markup.pageToMarkup``).

    Pages that still carry geometry get heading/bold/italic from the line
    evidence; text-only pages (DOCX, OCR, Engine rewrites) get one paragraph
    per source paragraph. A page whose text already carries ``<b>``/``<i>``
    (DOCX runs) keeps those tags.
    """
    page = dict(page or {})
    if text is not None:
        page["text"] = text
    lines = page.get("lines")
    if isinstance(lines, (list, tuple)) and lines:
        marked = markup.lines_to_markup(lines)
        if marked:
            return marked
    text = page.get("text") or ""
    return markup.marked_text_to_markup(text) if page.get("marked") \
        else markup.text_to_markup(text)


def build_content(job, kind=None, *, finished_pages=None):
    """Whole document body as ONE plain text string (API output).

    Every page's final text joined with a blank line — no metadata banner,
    no ``--- Page N ---`` markers, no HTML tags. This is what a caller that
    just wants the text (e.g. the Node backend feeding the grammar engine)
    consumes.

    ``kind`` (or ``job['kind']``) picks the join: PDF page texts are joined
    with a blank line (page = block); DOCX page texts are chunked paragraph
    runs and join with a single newline (paragraph = line).
    """
    kind = (kind or job.get("kind") or "pdf").lower()
    sep = "\n" if kind == "docx" else "\n\n"
    parts = []
    if finished_pages is None and (kind == 'docx' or (kind == 'pdf' and any(
            pg.get('_ocr_supplied') for pg in job['pages']))):
        finished_pages = build_final_pages(job)
    for index, (pg, rep) in enumerate(zip(job["pages"], job["reports"])):
        if finished_pages is not None and (kind == 'docx' or pg.get('_ocr_supplied')):
            parts.append(finished_pages[index]['text'])
        elif rep.get("clean") is not None:
            parts.append(rep["clean"])
        else:
            parts.append(pg["text"])
    return sep.join(parts)


def build_final_pages(job):
    """Assemble final render pages from a job.

    Lines already hold the CONVERTED base text — cleanup runs internally
    as part of finishing; Rabbit is never re-run (no double conversion).
    """
    out = []
    for pg, rep in zip(job["pages"], job["reports"]):
        if job.get('kind') == 'pdf' and pg.get('_ocr_supplied'):
            page = {"text": clean_page(pg["text"]), "lines": pg.get("lines", []),
                    "wh": pg["wh"], "has_img": pg["has_img"], "images": pg.get("images", [])}
            page["marked"] = page_markup(page)
            page["text"] = markup.strip_markup(page["marked"])
            out.append(page)
            continue
        if "lines" not in pg:
            text = (rep["clean"]
                    if rep.get("clean") is not None
                    else pg["text"])
            marked = (markup.marked_text_to_markup(text) if pg.get('marked')
                      else markup.text_to_markup(text))
            page = {"text": markup.strip_markup(marked), "marked": marked}
            out.append(page)
            continue
        if rep["clean"] is not None:
            transform = clean_page
            lines = [(line[0], line[1], line[2], transform(line[3]),
                      line[4] if len(line) > 4 else None) for line in pg["lines"]]
            text = rep["clean"]
        else:
            lines = pg["lines"]
            text = pg["text"]
        page = {"text": text, "lines": lines,
                "wh": pg["wh"], "has_img": pg["has_img"], "images": pg.get("images", [])}
        page["marked"] = page_markup(page)
        out.append(page)
    return out


def finalize_job(job):
    """Finish parsing into self-contained pages for any requested writer.

    The source and extraction records are not needed to render these pages.
    Reports and metadata remain available to preview and service callers.
    """
    pages = build_final_pages(job)
    result = dict(job)
    result["content"] = build_content(job, finished_pages=pages)
    result["pages"] = pages
    return result
