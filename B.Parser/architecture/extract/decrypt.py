"""Prepare encrypted and object-stream PDFs with the Python pypdf library.

No qpdf executable (or qpdf library) is needed. Empty-password/restrictions
only encryption is removed; PDFs requiring a user password fail explicitly.
Rewriting also expands compressed object streams for the parser's object scan.
"""
from io import BytesIO

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError, WrongPasswordError

_ENCRYPT_MARK = b"/Encrypt"
_OBJSTM_MARK = b"/ObjStm"


def is_encrypted_pdf(data):
    return _ENCRYPT_MARK in bytes(data)


def has_object_streams(data):
    return _OBJSTM_MARK in bytes(data)


def _rewrite(data):
    try:
        reader = PdfReader(BytesIO(bytes(data)), strict=False)
        if reader.is_encrypted and not reader.decrypt(""):
            raise RuntimeError("This PDF needs a password to open; supply an unprotected copy.")
        writer = PdfWriter()
        writer.clone_document_from_reader(reader)
        out = BytesIO()
        writer.write(out)
        return out.getvalue()
    except WrongPasswordError as exc:
        raise RuntimeError("This PDF needs a password to open; supply an unprotected copy.") from exc
    except (PdfReadError, ValueError) as exc:
        raise RuntimeError(f"Could not prepare PDF: {exc}") from exc


def decrypt_pdf(data, log=lambda m: None):
    if not is_encrypted_pdf(data):
        return data
    out = _rewrite(data)
    log(f"[+] PDF was encrypted; decrypted with pypdf ({len(data):,} -> {len(out):,} bytes)")
    return out


def expand_object_streams(data, log=lambda m: None):
    if not has_object_streams(data):
        return data
    out = _rewrite(data)
    log(f"[+] PDF uses object streams; expanded with pypdf ({len(data):,} -> {len(out):,} bytes)")
    return out


def scan_pdf_markers(path, chunk_size=64 * 1024):
    """Find preparation markers without loading the PDF into memory."""
    found_encrypted = found_objects = False
    tail = b''
    with open(path, 'rb') as source:
        while True:
            chunk = source.read(chunk_size)
            if not chunk:
                break
            data = tail + chunk
            found_encrypted = found_encrypted or _ENCRYPT_MARK in data
            found_objects = found_objects or _OBJSTM_MARK in data
            if found_encrypted and found_objects:
                break
            tail = data[-(max(len(_ENCRYPT_MARK), len(_OBJSTM_MARK)) - 1):]
    return found_encrypted, found_objects


def prepare_pdf_file(path, log=lambda message: None):
    """Rewrite only PDFs that require decryption or object-stream expansion.

    The path must be a disposable input-stage copy. Clean PDFs are only
    scanned in bounded chunks; pypdf's rewrite currently uses memory.
    """
    encrypted, objects = scan_pdf_markers(path)
    if not (encrypted or objects):
        return
    from pathlib import Path
    target = Path(path)
    raw = target.read_bytes()
    if encrypted:
        raw = decrypt_pdf(raw, log)
    if has_object_streams(raw):
        raw = expand_object_streams(raw, log)
    target.write_bytes(raw)
