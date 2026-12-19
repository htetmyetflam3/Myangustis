"""The public front door of the **Python** parser.

Mirror of ``B.Parser/index.js`` for this language. Wiring only — no parsing
logic lives here. The JavaScript front door and this one are peers:

    # JavaScript                        # Python
    import { convert } from "./index.js"  from myangustis_parser import convert
    await convert("in.pdf", "out.docx")   convert("in.pdf", "out.docx")

The three stages are exposed separately for callers that want to parse many
files and write later:

    init_input       path, bytes or stream -> prepared temporary input (stage 1)
    parse_decoding   prepared input -> marked-up page strings (stage 2)
    write_output_file page strings  -> .txt / .docx / .pdf + metadata (stage 3)

Input preparation collects files and streams in bounded chunks. PDF decoding
indexes objects on disk; encrypted and object-stream PDFs are rewritten by qpdf.

Nothing here imports or executes JavaScript. The only share with the JS
parser is data (see :mod:`myangustis_parser.resources.maps`) and the optional
JSON job contract (:mod:`interop`).
"""

from __future__ import annotations

import os
import threading
from functools import wraps
from pathlib import Path

from myangustis_parser.workflow import requested
from myangustis_parser.entry import manager
from myangustis_parser.entry.input import PreparedInput, init_input
from myangustis_parser.entry.manager import (ManagerError, dispatch_bytes, dispatch_ocr,
                                             dispatch_path, ocr_pdf_job, parse_job,
                                             render_text)

__all__ = [
    "convert",
    "init_input",
    "dispatch_ocr",
    "ocr_pdf_job",
    "parse_decoding",
    "write_output_file",
    "ManagerError",
    "render_text",
]


_conversion_lock = threading.Lock()


def _serial_conversion(function):
    @wraps(function)
    def locked(*args, **kwargs):
        with _conversion_lock:
            return function(*args, **kwargs)
    return locked


@_serial_conversion
def convert(source, out_path, *, kind=None, filename=None, method=None,
            include_text=False, source_encoding="auto",
            text_layout=None, log=None):
    """Convert one document through Python's parser and writer.

    ``source`` is a path, raw ``bytes`` or a binary stream (with filename).
    Returns the result dict documented
    in :mod:`manager` (``file``, ``from``, ``to``, ``pages``, ``counts``,
    ``ocrPages``...). An image path (``.png``/``.jpg``/``.tif``/``.webp``...)
    is the OCR lane: one page of recognised text.
    """
    if not out_path:
        raise ValueError('output path is required')
    if not Path(out_path).suffix:
        out_path = str(out_path) + '.txt'
    if isinstance(source, (bytes, bytearray, memoryview)):
        name = filename or {"docx": "input.docx", "ocr": "input.png"}.get(kind, "input.pdf")
        return dispatch_bytes(source, name, out_path, kind=kind, method=method,
                              include_text=include_text,
                              source_encoding=source_encoding,
                              text_layout=text_layout, log=log,
                              source_label=filename or 'upload')
    if callable(getattr(source, "read", None)):
        if not filename:
            raise ValueError("filename is required for streams")
        return manager.dispatch_stream(source, out_path, filename=filename, kind=kind,
                                       method=method, include_text=include_text,
                                       source_encoding=source_encoding, text_layout=text_layout, log=log,
                                       source_label=filename)
    path = manager.resolve_path(source)
    if not path.is_file():
        raise ManagerError(f"Input not found: {path}")
    return dispatch_path(path, out_path, kind=kind, filename=filename,
                         method=method, include_text=include_text,
                         source_encoding=source_encoding,
                         text_layout=text_layout, log=log,
                         source_label=str(filename or source))


def parse_decoding(source, *, kind=None, filename=None,
                   source_encoding="auto", text_layout=None, log=None):
    """Stage 2: return finished marked-up pages, reports, counts and OCR pages.

    Pass ``result['pages']`` to :func:`write_output_file` to render them later.
    """
    if isinstance(source, PreparedInput):
        name = filename or source.filename
        kind = kind or source.kind
    elif isinstance(source, (bytes, bytearray, memoryview)):
        name = filename or {"docx": "input.docx", "ocr": "input.png"}.get(kind, "input.pdf")
    elif callable(getattr(source, "read", None)):
        if not filename:
            raise ValueError("filename is required for streams")
        name = filename
    else:
        source = manager.resolve_path(source)
        if not source.is_file():
            raise ManagerError(f"Input not found: {source}")
        name = filename or source.name
    job = parse_job(source, os.path.basename(name), kind=kind,
                    source_encoding=source_encoding, text_layout=text_layout, log=log)
    return {
        'kind': job['kind'], 'filename': job['filename'],
        'pages': [page['marked'] for page in job['pages']],
        'counts': job.get('counts') or {}, 'reports': job.get('reports') or [],
        'ocrPages': job.get('ocrPages') or [],
    }


def write_output_file(pages, out_path, *, source='', source_kind=None, counts=None):
    """Write marked-up page strings and return output metadata like JS."""
    return requested.write_marked_output(pages, out_path, source=source,
                                         source_kind=source_kind, counts=counts)
