"""The Python Manager — this parser's own executor.

Historically this file was ``node_manager.py``: Python shelled out to
``extend/python-entry.js`` and the JavaScript Manager did the work. That made
the Python parser a client of the JavaScript one, which is exactly the
dependency this tree must not have. The Python parser now runs its own
pipeline end to end (extract -> detect -> convert -> cleanup -> write) and
this module is the single entry the CLI and the Flask API call.

Nothing here starts Node, imports a ``.js`` file, or reads a JavaScript
constant. The only shared input is JSON (see :mod:`maps`); the only shared
output is the file the caller asked for.

Public surface (kept identical to the old bridge so callers did not move):

    dispatch_path      file in  -> file out
    dispatch_bytes     bytes in -> file out
    dispatch_stream    opened binary stream in -> file out
    render_text        .txt in  -> .docx out
    mute_advisories    no advisories exist here; always succeeds
    ManagerError       the one error type callers catch
"""

from __future__ import annotations

import os
from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path

from myangustis_parser.resources import paths
from myangustis_parser.entry import input as input_stage
from myangustis_parser.entry.errors import ManagerError
from myangustis_parser.workflow import run
from myangustis_parser.workflow.run import ocr_image_job, ocr_pdf_job, _ocr_job
from myangustis_parser.workflow import pipeline, finish
from myangustis_parser.output import render
from myangustis_parser.workflow import requested

__all__ = [
    "ManagerError",
    "dispatch_path",
    "dispatch_bytes",
    "dispatch_stream",
    "dispatch_ocr",
    "render_text",
    "mute_advisories",
    "conversion_lanes",
    "ocr_image_job",
    "ocr_pdf_job",
]

# Output extensions this parser can write.
_OUTPUT_FORMATS = ("txt", "docx", "pdf")
# Input lanes: text PDFs, DOCX, and (OCR) a bare image file.
_INPUT_KINDS = ("pdf", "docx", "ocr")


def resolve_path(value):
    """Anchor a caller-supplied input/output path to the project root.

    Relative and slash-leading values live in the checkout, so ``out.txt`` and
    ``/out/out.txt`` are project paths rather than filesystem ones. An
    absolute path that already exists (a temp dir, a deployment mount) and a
    ``~/`` or ``abs:`` prefixed value are used exactly as given.
    """
    resolved = paths.project_path(str(value))
    return resolved if resolved is not None else Path(value)


def mute_advisories():
    """Compatibility shim.

    The advisories this used to silence belonged to the Node Manager. The
    Python parser has none, so muting is a successful no-op — callers that
    pass ``--quiet`` keep working without a Node dependency.
    """
    return ""


def conversion_lanes():
    """Which input/output combinations exist, without parsing anything."""
    return {"inputs": list(_INPUT_KINDS), "outputs": list(_OUTPUT_FORMATS)}


def _output_format(out_path) -> str:
    ext = Path(out_path).suffix.lower().lstrip(".")
    if ext not in _OUTPUT_FORMATS:
        raise ManagerError(
            f"Unsupported output extension {ext or '(none)'!r}; "
            f"use one of {', '.join('.' + e for e in _OUTPUT_FORMATS)}"
        )
    return ext


def _infer_kind(filename, kind=None):
    try:
        return input_stage.infer_kind(filename, kind)
    except input_stage.InputError as exc:
        raise ManagerError(str(exc)) from exc


def prepare_job(data, name, *, kind, source_encoding="auto", text_layout=None,
                log=None, chunk_size=64 * 1024):
    """Prepare the input, then hand it to the decoding stage."""
    kind = _infer_kind(name, kind)
    log = log or (lambda _m: None)
    try:
        context = (nullcontext(data) if isinstance(data, input_stage.PreparedInput)
                   else input_stage.init_input(data, filename=name, kind=kind, chunk_size=chunk_size, log=log))
        with context as prepared:
            if prepared.kind != kind:
                raise ManagerError("prepared input kind does not match requested kind")
            log(f"[+] {name}: {prepared.size:,} bytes")
            prepared = replace(prepared, filename=os.path.basename(str(name)))
            return run.parse_prepared(prepared, source_encoding=source_encoding,
                                      text_layout=text_layout, log=log)
    except ManagerError:
        raise
    except (OSError, ValueError, RuntimeError) as exc:
        raise ManagerError(f"{name}: {exc}") from exc


def parse_job(data, name, *, kind=None, source_encoding="auto", text_layout=None, log=None,
              chunk_size=64 * 1024):
    """Parse and finish a document, without writing an output file."""
    job = prepare_job(data, name, kind=kind, source_encoding=source_encoding,
                      text_layout=text_layout, log=log, chunk_size=chunk_size)
    job["sourceEncoding"] = source_encoding
    return finish.finalize_job(job)


def _convert(data, filename, out_path, *, kind, method=None,
             include_text=True, include_preview=False, source_encoding="auto",
             caller="site", text_layout=None, log=None, chunk_size=64 * 1024,
             source_label=None):
    """Run this parser's pipeline on an input and write the requested output.

    The returned dict keeps the field names the site, the CLI and the JSON
    job contract already use (``file``, ``text``, ``pages``, ``counts``,
    ``metadata``, ``changes``, ``encodingPath``), so a caller can move between
    this parser and the JavaScript one by exchanging JSON alone.
    """
    log = log or (lambda _m: None)
    kind = _infer_kind(filename, kind)
    out_format = _output_format(out_path)
    if method is None:
        method = "manual" if kind == "pdf" else "default"
    if method not in ("manual", "default"):
        raise ManagerError(f"Unknown method {method!r} (use manual or default)")
    if source_encoding not in ("auto", "unicode", "zawgyi-one"):
        raise ManagerError(
            f"Unknown source encoding {source_encoding!r} "
            "(use auto, unicode or zawgyi-one)")

    default_name = {"pdf": "input.pdf", "docx": "input.docx"}.get(kind, "input.png")
    name = os.path.basename(str(filename or default_name))
    out_path = resolve_path(out_path)

    log(f"[+] {name}: converting to .{out_format}")
    job = parse_job(data, name, kind=kind, source_encoding=source_encoding,
                    text_layout=text_layout, log=log, chunk_size=chunk_size)
    ocr_pages = job["ocrPages"]

    page_count = len(job.get("reports") or [])

    pages = job["pages"]
    counts = job.get("counts") or {}
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    try:
        written_path, pos_report = requested.write_output_file(
            out_path, pages, counts=counts, filename=name if source_label is None else source_label)
    except (OSError, ValueError, RuntimeError) as exc:
        raise ManagerError(f"could not finish {out_path}: {exc}") from exc

    result = {
        **requested.output_metadata(written_path, pages, kind),
        "posScan": pos_report,
        "filename": name,
        "method": method,
        "caller": caller,
        "parserRuntime": "python",
        "pages": page_count,
        "counts": counts,
        "metadata": job.get("metadata") or {},
        # 1-based PDF pages (or DOCX image ids) whose text came from OCR.
        "ocrPages": ocr_pages,
    }
    if include_text:
        result["text"] = job["content"]
    if include_preview:
        result["changes"] = job.get("changes") or []
    if job.get("encoding_path"):
        result["encodingPath"] = job["encoding_path"]
    return result


def dispatch_path(in_path, out_path, *, kind=None, filename=None, method=None,
                  include_text=True, include_preview=False,
                  source_encoding="auto", caller="site", text_layout=None,
                  log=None, source_label=None):
    """Convert one file, by this parser's own pipeline."""
    source = resolve_path(in_path)
    if not source.is_file():
        raise ManagerError(f"Input not found: {source}")
    return _convert(source, filename or source.name, out_path,
                    kind=kind, method=method,
                    include_text=include_text, include_preview=include_preview,
                    source_encoding=source_encoding, caller=caller,
                    text_layout=text_layout, log=log, source_label=source_label)


def dispatch_bytes(data, filename, out_path, *, kind, method=None,
                   include_text=True, include_preview=False,
                   source_encoding="auto", caller="site", text_layout=None,
                   log=None, source_label=None):
    """Convert in-memory bytes (the API upload path)."""
    if not isinstance(data, (bytes, bytearray, memoryview)):
        raise TypeError("data must be bytes")
    return _convert(data, filename, out_path, kind=kind, method=method,
                    include_text=include_text,
                    include_preview=include_preview,
                    source_encoding=source_encoding, caller=caller,
                    text_layout=text_layout, log=log, source_label=source_label)


def dispatch_stream(source, out_path, *, filename, kind=None, method=None,
                    include_text=False, include_preview=False,
                    source_encoding="auto", caller="local", log=None, text_layout=None,
                    chunk_size=64 * 1024, source_label=None):
    """Convert from a caller-owned binary stream using bounded input chunks."""
    if not callable(getattr(source, "read", None)):
        raise TypeError("source must be an opened binary stream")
    return _convert(source, os.path.basename(filename), out_path, kind=kind,
                    method=method, include_text=include_text,
                    include_preview=include_preview, source_encoding=source_encoding,
                    caller=caller, log=log, text_layout=text_layout, chunk_size=chunk_size,
                    source_label=source_label)


def dispatch_ocr(in_path, out_path, *, filename=None,
                 include_text=True, include_preview=False, caller="local",
                 log=None):
    """Run the OCR lane across a PDF or image file and write the requested output."""
    source = resolve_path(in_path)
    if not source.is_file():
        raise ManagerError(f"Input not found: {source}")
    log = log or (lambda _m: None)
    name = os.path.basename(str(filename or source.name))
    out_format = _output_format(out_path)
    kind = _infer_kind(name)
    if kind == "docx":
        raise ManagerError(
            "OCR mode supports PDF and image inputs; run without --ocr to parse DOCX "
            "(embedded DOCX images are still OCR'd)"
        )
    log(f"[+] {name}: converting to .{out_format} (OCR)")
    try:
        with input_stage.init_input(source, filename=name, kind=kind, log=log) as prepared:
            data = prepared.path.read_bytes()
            if kind == "ocr":
                job = _ocr_job(data, name, log)
                job["ocrPages"] = [1]
            else:
                job = ocr_pdf_job(data, name, log=log)
    except ManagerError:
        raise
    except (OSError, ValueError, RuntimeError) as exc:
        raise ManagerError(f"{name}: {exc}") from exc

    job = finish.finalize_job(job)
    pages = job["pages"]
    counts = job.get("counts") or {}
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    try:
        written_path, pos_report = requested.write_output_file(out_path, pages, counts=counts, filename=name)
    except (OSError, ValueError, RuntimeError) as exc:
        raise ManagerError(f"could not finish {out_path}: {exc}") from exc

    result = {
        "posScan": pos_report,
        "file": written_path,
        "from": "ocr",
        "to": out_format,
        "filename": name,
        "method": "ocr",
        "caller": caller,
        "parserRuntime": "python",
        "pages": len(job.get("reports") or []),
        "counts": counts,
        "metadata": job.get("metadata") or {},
        "ocrPages": job.get("ocrPages") or [],
    }
    if include_text:
        result["text"] = job["content"]
    if include_preview:
        result["changes"] = job.get("changes") or []
    return result


def render_text(in_path, out_path):
    """Render an already-parsed ``.txt`` as ``.docx`` (no re-parsing)."""
    source = resolve_path(in_path)
    out_path = resolve_path(out_path)
    if not source.is_file():
        raise ManagerError(f"Input not found: {source}")
    if Path(out_path).suffix.lower() != ".docx":
        raise ManagerError("render_text writes .docx only")
    text = source.read_text(encoding="utf-8")
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    try:
        written_path = render.write_docx_plain(str(out_path), text)
    except (OSError, ValueError, RuntimeError) as exc:
        raise ManagerError(f"could not write {out_path}: {exc}") from exc
    return {"file": written_path, "from": "txt", "to": "docx",
            "pages": text.count("\n\n") + 1 if text else 0,
            "counts": {}, "metadata": {}, "text": text}
