"""Land and validate one parser input before the decoding stage."""
from contextlib import contextmanager
from dataclasses import dataclass
import io
import os
from pathlib import Path
import tempfile
import zipfile

from myangustis_parser.extract.docx_extract import validate_docx_archive
from myangustis_parser.extract.decrypt import prepare_pdf_file
from myangustis_parser.entry import limits


class InputError(ValueError):
    """An input cannot be prepared for the requested parser lane."""


@dataclass(frozen=True)
class PreparedInput:
    path: Path
    filename: str
    kind: str
    size: int


def infer_kind(filename, kind=None):
    if kind is not None:
        kind = str(kind).lower()
        if kind in ('pdf', 'docx', 'ocr'):
            return kind
        raise InputError(f"Unsupported input kind {kind!r} (use pdf, docx or ocr)")
    name = str(filename or '').lower()
    if name.endswith('.pdf'):
        return 'pdf'
    if name.endswith(('.docx', '.doc')):
        return 'docx'
    if name.endswith(('.png', '.jpg', '.jpeg', '.tif', '.tiff', '.webp', '.gif', '.bmp')):
        return 'ocr'
    raise InputError('input kind could not be inferred; pass pdf, docx or ocr')


@contextmanager
def init_input(source, *, filename=None, kind=None, chunk_size=64 * 1024, log=None):
    """Copy a path, bytes or binary stream to a temporary prepared input.

    The caller owns any input stream. The returned file is valid only inside
    the context; both successful and failed preparations remove scratch files.
    DOCX validation checks the central directory before decompressing members.
    """
    if not isinstance(chunk_size, int) or isinstance(chunk_size, bool) or chunk_size <= 0:
        raise ValueError('chunk_size must be a positive integer')
    is_path = isinstance(source, (str, os.PathLike))
    name = os.path.basename(str(filename or (Path(source).name if is_path else '') or
                                {'pdf': 'input.pdf', 'docx': 'input.docx', 'ocr': 'input.png'}.get(kind, 'input.pdf')))
    lane = infer_kind(name, kind)
    max_bytes = limits.max_input_bytes()
    if is_path and os.stat(source).st_size > max_bytes:
        raise InputError(f'Parser input exceeds the {max_bytes // (1024 * 1024)} MB cap')
    if isinstance(source, (bytes, bytearray, memoryview)) and memoryview(source).nbytes > max_bytes:
        raise InputError(f'Parser input exceeds the {max_bytes // (1024 * 1024)} MB cap')
    if is_path:
        stream = open(source, 'rb')
    elif isinstance(source, (bytes, bytearray, memoryview)):
        stream = io.BytesIO(source)
    elif callable(getattr(source, 'read', None)):
        stream = source
    else:
        raise TypeError('source must be a path, bytes, or an opened binary stream')
    owned = stream is not source
    try:
        with tempfile.TemporaryDirectory(prefix='myangustis-input-') as directory:
            path = Path(directory) / ('input.' + ('png' if lane == 'ocr' else lane))
            size = 0
            with path.open('wb') as target:
                while True:
                    chunk = stream.read(chunk_size)
                    if not isinstance(chunk, (bytes, bytearray, memoryview)):
                        raise TypeError('source must yield bytes')
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > max_bytes:
                        raise InputError(f'Parser input exceeds the {max_bytes // (1024 * 1024)} MB cap')
                    target.write(chunk)
            if not size:
                raise InputError('empty input')
            if lane == 'pdf':
                with path.open('rb') as landed:
                    if landed.read(5) != b'%PDF-':
                        raise InputError('not a PDF file')
                prepare_pdf_file(path, log or (lambda _message: None))
            elif lane == 'docx':
                try:
                    with zipfile.ZipFile(path) as archive:
                        validate_docx_archive(archive)
                except zipfile.BadZipFile as exc:
                    raise InputError('not a valid DOCX document') from exc
            else:
                with path.open('rb') as landed:
                    head = landed.read(12)
                image = (head.startswith((b'\x89PNG\r\n\x1a\n', b'\xff\xd8\xff',
                                          b'II*\x00', b'MM\x00*', b'GIF87a',
                                          b'GIF89a', b'BM')) or
                         (head.startswith(b'RIFF') and head[8:12] == b'WEBP'))
                if not image:
                    raise InputError('not a supported image file')
            yield PreparedInput(path=path, filename=name, kind=lane, size=size)
    finally:
        if owned:
            stream.close()
