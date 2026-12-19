"""Render and publish finished parser pages in the requested format."""
import errno
import os
from pathlib import Path
import shutil
import tempfile

from myangustis_parser.entry import limits


def validate_pages(pages):
    if len(pages) > limits.max_pages():
        raise ValueError('Output exceeds the page cap')
    total = 0
    for page in pages:
        value = page.get('marked', page.get('text', '')) if isinstance(page, dict) else page
        total += limits.text_length(str(value or ''))
        if total > limits.max_text_chars():
            raise ValueError('Output text exceeds the character cap')
    return total


def render_and_scan(out_path, pages, counts, filename):
    """Render first, scan its text with Engine POS, then atomically publish.

    A failed render or POS scan leaves any existing destination untouched.
    Scratch work stays in the system temp directory until publish.
    """
    from myangustis_parser.normalize import pos_scan
    from myangustis_parser.workflow import pipeline

    validate_pages(pages)
    target = Path(out_path)
    if not target.suffix:
        target = target.with_name(target.name + '.txt')
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, scratch = tempfile.mkstemp(prefix='myangustis-' + target.stem + '-', suffix=target.suffix)
    os.close(fd)
    staged = None
    try:
        pipeline.render_texts(scratch, pages, counts, filename)
        report = pos_scan.scan_pages_sync(pages)
        try:
            os.replace(scratch, target)
        except OSError as exc:
            if exc.errno != errno.EXDEV:
                raise
            stage_fd, staged = tempfile.mkstemp(
                prefix='.' + target.stem + '-', suffix=target.suffix, dir=target.parent)
            os.close(stage_fd)
            shutil.copyfile(scratch, staged)
            os.replace(staged, target)
    finally:
        if os.path.exists(scratch):
            os.unlink(scratch)
        if staged and os.path.exists(staged):
            os.unlink(staged)
    return str(target), report


def write_output_file(out_path, pages, *, counts=None, filename=''):
    """Render, scan and publish pages without re-reading or parsing the input."""
    return render_and_scan(out_path, pages, counts or {}, filename)


def output_metadata(path, pages, source_kind=None):
    target = Path(path)
    output_type = target.suffix.lower().lstrip('.')
    mime = {'txt': 'text/plain', 'pdf': 'application/pdf',
            'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}
    kind = str(source_kind).lower() if source_kind else None
    return {'file': str(target), 'from': kind, 'to': output_type,
            'converted': kind is not None and kind != output_type,
            'mimeType': mime[output_type], 'pages': len(pages),
            'textChars': validate_pages(pages), 'size': target.stat().st_size}


def write_marked_output(pages, out_path, *, source='', source_kind=None, counts=None):
    """Render JS-style marked page strings, returning the writer's metadata."""
    from myangustis_parser.output import markup

    if not out_path:
        raise ValueError('output path is required')
    if not isinstance(pages, (list, tuple)):
        raise TypeError('pages must be a sequence')
    normalized = []
    for page in pages:
        text = page.get('text', '') if isinstance(page, dict) else (page or '')
        if not isinstance(text, str):
            raise TypeError('page text must be a string')
        normalized.append({'text': markup.strip_markup(text), 'marked': text})
    written, _ = write_output_file(out_path, normalized, counts=counts, filename=source)
    return output_metadata(written, normalized, source_kind)
