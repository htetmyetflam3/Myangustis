"""Resource limits for parser inputs and finished output.

The JavaScript owner's exemption is specific to its worker_threads owner
worker; a caller naming itself owner is not an exemption. Python has no such
worker, so these limits apply to every Python caller.
"""
import os


def positive_limit(name, fallback, maximum):
    raw = os.environ.get(name, str(fallback))
    if not raw.isascii() or not raw.isdigit() or not 1 <= int(raw) <= maximum:
        raise ValueError(f"{name} must be a positive integer between 1 and {maximum}")
    return int(raw)


def max_input_bytes():
    return positive_limit("LOCAL_UPLOAD_MAX_MB", 128, 4096) * 1024 * 1024


def max_pages():
    return positive_limit("LOCAL_MAX_PAGES", 20_000, 1_000_000)


def max_text_chars():
    return positive_limit("LOCAL_MAX_TEXT_CHARS", 50_000_000, 2_000_000_000)


def text_length(text):
    """Match JavaScript String.length, including supplementary characters."""
    return len(text.encode('utf-16-le', 'surrogatepass')) // 2


MAX_OCR_PIXELS = positive_limit("LOCAL_MAX_OCR_PIXELS", 25_000_000, 200_000_000)
MAX_DOCX_ENTRIES = positive_limit("PRASER_MAX_DOCX_ENTRIES", 4096, 20000)
MAX_DOCX_MEMBER_MB = positive_limit("PRASER_MAX_MEMBER_MB", 64, 256)
MAX_DOCX_TOTAL_MB = positive_limit("PRASER_MAX_DOCX_TOTAL_MB", 128, 512)
MAX_DOCX_RATIO = 200
