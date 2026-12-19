"""Prepare encrypted and object-stream PDFs for the parser's object scan.

The input stage uses qpdf through pikepdf on files. The byte-oriented OCR
helpers use pypdf. PDFs requiring a non-empty password fail explicitly.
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
    """Use qpdf via pikepdf to rewrite a disposable landed PDF file-to-file."""
    encrypted, objects = scan_pdf_markers(path)
    if not (encrypted or objects):
        return
    import os
    from pathlib import Path
    import tempfile
    import pikepdf

    target = Path(path)
    fd, scratch = tempfile.mkstemp(prefix='prepared-', suffix='.pdf', dir=target.parent)
    os.close(fd)
    try:
        try:
            with pikepdf.open(target, password='') as pdf:
                pdf.save(scratch, qdf=True, object_stream_mode=pikepdf.ObjectStreamMode.disable)
        except pikepdf.PasswordError as exc:
            raise RuntimeError('This PDF needs a password to open; supply an unprotected copy.') from exc
        except pikepdf.PdfError as exc:
            raise RuntimeError(f'Could not prepare PDF: {exc}') from exc
        os.replace(scratch, target)
        log('[+] PDF prepared with qpdf (decrypted and object streams expanded)')
    finally:
        if os.path.exists(scratch):
            os.unlink(scratch)
