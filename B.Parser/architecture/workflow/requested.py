"""Render and publish finished parser pages in the requested format."""
import errno
import os
from pathlib import Path
import shutil
import tempfile


def render_and_scan(out_path, pages, counts, filename):
    """Render first, scan its text with Engine POS, then atomically publish.

    A failed render or POS scan leaves any existing destination untouched.
    Scratch work stays in the system temp directory until publish.
    """
    from myangustis_parser.normalize import pos_scan
    from myangustis_parser.workflow import pipeline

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
