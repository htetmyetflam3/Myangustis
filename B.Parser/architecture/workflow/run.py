"""Parse prepared documents, including their OCR lanes, without writing output."""
from functools import lru_cache
import os
from pathlib import Path
import tempfile

from myangustis_parser.entry.errors import ManagerError
from myangustis_parser.workflow import ocr, pipeline, finish


@lru_cache(maxsize=1)
def _detector():
    try:
        return pipeline.load_detector()
    except Exception as exc:  # noqa: BLE001 - surfaced with its own message
        raise ManagerError(str(exc)) from exc


def _ocr_enabled() -> bool:
    raw = (os.environ.get("PRASER_OCR") or "").strip().lower()
    return raw not in ("0", "off", "false", "no")


def ocr_image_job(data, filename, *, log=None):
    """A bare image file as a one-page job (the ``ocr`` lane).

    Returns the same job shape :func:`pipeline.process_bytes` produces, so a
    caller can pass it to :func:`pipeline.build_final_pages` /
    ``write_output_file`` without special-casing images.
    """
    return _ocr_job(data, os.path.basename(str(filename)), log or (lambda _m: None))


def _ocr_job(data, name, log):
    """A bare image file is one page of OCR text (the ``ocr`` lane)."""
    if not _ocr_enabled():
        raise ManagerError("OCR is disabled by PRASER_OCR")
    if not ocr.available():
        raise ManagerError(ocr.describe())
    raw = ocr.ocr_image(data, suffix=Path(name).suffix or ".png")
    finished = finish.finish_text(raw, source='ocr')
    text = finished['base']
    log(f"[+] {name}: OCR text ({len(text):,} characters)")
    return {
        "filename": name, "kind": "ocr",
        "reports": [{"page": 1, "category": "UNKNOWN", "prob": 0.0,
                     "base": text, "clean": finished["clean"],
                     "decision": "ocr", "scan": finished["scan"]}],
        "counts": {"UNKNOWN": 1}, "metadata": {}, "changes": [],
        "pages": [{"text": text}],
    }


def ocr_pdf_job(data, filename="input.pdf", *, log=None):
    """OCR every page of a PDF via ``workflow.ocr`` and finish via ``finish_text``."""
    log = log or (lambda _m: None)
    if not _ocr_enabled():
        raise ManagerError("OCR is disabled by PRASER_OCR")
    if not ocr.available():
        raise ManagerError(ocr.describe())

    from myangustis_parser.extract.decrypt import (
        decrypt_pdf,
        expand_object_streams,
        has_object_streams,
        is_encrypted_pdf,
    )
    from myangustis_parser.extract import pdf_extract

    name = os.path.basename(str(filename or "input.pdf"))
    raw = bytes(data)
    if is_encrypted_pdf(raw):
        raw = decrypt_pdf(raw, log)
    if has_object_streams(raw):
        raw = expand_object_streams(raw, log)
    objects = pdf_extract.parse_pdf_objects(raw)
    root = pdf_extract.find_root_pages(objects)
    pdf_pages = pdf_extract.collect_pages(objects, root) if root else []
    if not pdf_pages:
        raise ManagerError(f"No PDF pages found in {name}")

    reports = []
    pages = []
    ocr_pages = []
    for page_number in range(1, len(pdf_pages) + 1):
        raw_text = ocr.ocr_pdf_page(raw, page_number, objects=objects, log=log) or ""
        finished = finish.finish_text(raw_text, source="ocr")
        base = finished["base"]
        reports.append({
            "page": page_number,
            "category": "UNKNOWN",
            "prob": 0.0,
            "base": base,
            "clean": finished["clean"],
            "decision": "ocr",
            "scan": finished["scan"],
        })
        pages.append({"text": base})
        ocr_pages.append(page_number)
        log(f"    Page {page_number}/{len(pdf_pages)}: OCR ({len(base.strip()):,} chars)")

    return {
        "filename": name,
        "kind": "ocr",
        "reports": reports,
        "counts": {"UNKNOWN": len(pdf_pages)},
        "metadata": {},
        "changes": pipeline.collect_changes(reports),
        "pages": pages,
        "ocrPages": ocr_pages,
    }


# ECMAScript String.trim whitespace (Python str.strip differs for BOM and
# several control characters). Used for JS OCR routing and success checks.
_JS_TRIM_CHARS = ('\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680'
                  '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a'
                  '\u2028\u2029\u202f\u205f\u3000\ufeff')


def _ocr_pdf_image_pages(job, data, log):
    """OCR image-only PDF pages; returns the 1-based page numbers that worked.

    A page qualifies exactly as in the JS branch: it carries an image and has
    fewer than 8 characters of extractable text. Nothing else is touched, and
    a failure leaves the page as it was.
    """
    pages = job.get("pages") or []
    # JS String.length counts UTF-16 code units, not Unicode code points.
    targets = [i for i, page in enumerate(pages)
               if page.get("has_img") and len(str(page.get("text") or "").strip(_JS_TRIM_CHARS).encode('utf-16-le', 'surrogatepass')) // 2 < 8]
    if not targets:
        return []
    if not _ocr_enabled():
        log("[i] OCR disabled (PRASER_OCR=off); image-only pages left empty")
        return []
    if not ocr.available():
        log(f"[i] {ocr.describe()}; image-only pages left empty")
        return []

    from myangustis_parser.extract.decrypt import (decrypt_pdf, expand_object_streams, has_object_streams,
                         is_encrypted_pdf)
    from myangustis_parser.extract import pdf_extract

    # The pipeline rewrites encrypted / object-stream PDFs before parsing, so
    # the OCR lane must look at the same prepared bytes or it sees no pages.
    raw = Path(data).read_bytes() if isinstance(data, (str, os.PathLike)) else data
    if is_encrypted_pdf(raw):
        raw = decrypt_pdf(raw, log)
    if has_object_streams(raw):
        raw = expand_object_streams(raw, log)
    objects = pdf_extract.parse_pdf_objects(raw)
    done = []
    for index in targets:
        try:
            text = ocr.ocr_pdf_page(raw, index + 1, objects=objects, log=log)
        except Exception as exc:  # noqa: BLE001 - OCR never fails the parse
            log(f"    Page {index + 1}: OCR skipped ({exc})")
            continue
        if text and text.strip(_JS_TRIM_CHARS):
            # JS replaces only page.text, leaving the PDF report and original
            # lines unchanged. Its final markup prefers any existing nonempty
            # lines over this text, even after successful OCR.
            pages[index]["text"] = text
            pages[index]["_ocr_supplied"] = True
            done.append(index + 1)
            log(f"    Page {index + 1}: OCR supplied the text (image-only page)")
    return done


def _ocr_docx_images(files, log):
    """OCR pictures extracted from a DOCX; returns ``(replacements, ids)``."""
    if not files:
        return {}, []
    replacements = {item["marker"]: "" for item in files}
    if not _ocr_enabled() or not ocr.available():
        log(f"[i] {ocr.describe() if _ocr_enabled() else 'OCR disabled'}; "
            "embedded DOCX images left as placeholders (removed)")
        return replacements, []
    recognized = []
    for item in files:
        try:
            data = Path(item["path"]).read_bytes()
            text = ocr.ocr_image(data, suffix=Path(item["path"]).suffix)
            replacements[item["marker"]] = (text or "").strip(_JS_TRIM_CHARS)
            if replacements[item["marker"]]:
                recognized.append(item["id"])
                log(f"    DOCX image {item['id']}: OCR supplied the text")
        except Exception as exc:  # noqa: BLE001 - OCR never fails the parse
            log(f"    DOCX image {item['id']}: OCR skipped ({exc})")
    return replacements, recognized


def parse_prepared(prepared, *, source_encoding="auto", text_layout=None, log=None):
    """Decode and finish one prepared PDF, DOCX or image input."""
    if source_encoding not in ("auto", "unicode", "zawgyi-one"):
        raise ManagerError(f"Unknown source encoding {source_encoding!r}")
    log = log or (lambda _m: None)
    name, kind = prepared.filename, prepared.kind
    if kind == "ocr":
        job = _ocr_job(prepared.path.read_bytes(), name, log)
        ocr_pages = [1]
    elif kind == "docx":
        with tempfile.TemporaryDirectory(prefix="myangustis-docx-img-") as image_dir:
            job = pipeline.process_docx_bytes(
                prepared.path, _detector(), filename=name, log=log, image_dir=image_dir,
                image_ocr=_ocr_docx_images, source_encoding=source_encoding)
            ocr_pages = job.pop("ocr_pages", [])
            job.pop("image_files", None)
    elif kind == "pdf":
        job = pipeline.process_bytes(
            prepared.path, kind, _detector(), filename=name, log=log,
            text_layout=text_layout, source_encoding=source_encoding)
        ocr_pages = _ocr_pdf_image_pages(job, prepared.path, log)
    else:
        raise ManagerError(f"Unsupported input kind {kind!r}")
    job["ocrPages"] = ocr_pages
    return job
