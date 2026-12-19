"""Contracts shared with JavaScript conversion at 2d25dc5."""
import io
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from myangustis_parser.entry import index, input as input_stage, limits
from myangustis_parser.workflow import pipeline
from myangustis_parser.normalize.detector import ZawgyiDetector
from test_docx_font_evidence import document


class StageMirrorTests(unittest.TestCase):
    def test_input_cap_checked_for_stream_and_partial_file_removed(self):
        with tempfile.TemporaryDirectory() as directory:
            real = tempfile.TemporaryDirectory
            def scratch(*, prefix):
                return real(prefix=prefix, dir=directory)
            stream = io.BytesIO(b'%PDF-' + b'x' * 20)
            with patch.object(limits, 'max_input_bytes', return_value=12), \
                 patch.object(input_stage.tempfile, 'TemporaryDirectory', side_effect=scratch):
                with self.assertRaisesRegex(ValueError, 'cap'):
                    with input_stage.init_input(stream, filename='book.pdf', chunk_size=5):
                        self.fail('oversized stream accepted')
            self.assertFalse(stream.closed)
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_output_caps_before_replacing_destination_and_count_utf16(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'out.txt'
            target.write_text('original')
            with patch.object(limits, 'max_pages', return_value=1):
                with self.assertRaisesRegex(ValueError, 'page cap'):
                    index.write_output_file(['one', 'two'], target)
            with patch.object(limits, 'max_text_chars', return_value=1):
                with self.assertRaisesRegex(ValueError, 'character cap'):
                    index.write_output_file(['😀'], target)
            self.assertEqual(target.read_text(), 'original')

    def test_writer_metadata_and_marked_page(self):
        with tempfile.TemporaryDirectory() as directory:
            result = index.write_output_file(['<b>A😀</b>'], Path(directory) / 'out',
                                             source='book.pdf', source_kind='pdf',
                                             counts={'UNKNOWN': 1})
            self.assertEqual(result['to'], 'txt')
            self.assertEqual(result['from'], 'pdf')
            self.assertTrue(result['converted'])
            self.assertEqual(result['mimeType'], 'text/plain')
            self.assertEqual(result['pages'], 1)
            self.assertEqual(result['textChars'], limits.text_length('<b>A😀</b>'))
            target = Path(result['file'])
            self.assertEqual(result['size'], target.stat().st_size)
            self.assertIn('A😀', target.read_text())
            self.assertNotIn('<b>', target.read_text())

    def test_docx_reference_golden(self):
        # Captured from reference 2d25dc5 with OCR disabled, using document('').
        with patch.dict('os.environ', {'PRASER_OCR': 'off'}), tempfile.TemporaryDirectory() as directory:
            parsed = index.parse_decoding(document(''), filename='sample.docx')
            self.assertEqual(parsed['pages'], ['ေကာင္းကင္'])
            self.assertEqual(parsed['counts'], {'ZAWGYI': 0, 'UNICODE': 0, 'UNKNOWN': 1})
            result = index.write_output_file(parsed['pages'], Path(directory) / 'out.txt',
                                             source='sample.docx', source_kind='docx',
                                             counts=parsed['counts'])
            expected = ('# Source: sample.docx\n# Pages: 1\n'
                        '# Detection: 0 Zawgyi, 0 Unicode, 1 unknown\n' + '#'*50 +
                        '\n\n--- Page 1 ---\nေကာင္းကင္\n\n')
            self.assertEqual(Path(result['file']).read_text(), expected)
            self.assertEqual(result['textChars'], 9)
            self.assertEqual(result['size'], len(expected.encode('utf-8')))

    def test_convert_path_preserves_source_label_and_reference_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'sample.docx'
            source.write_bytes(document(''))
            output = Path(directory) / 'result.txt'
            result = index.convert(source, output)
            self.assertTrue(output.read_text().startswith(f'# Source: {source}\n'))
            self.assertEqual(result['from'], 'docx')
            self.assertEqual(result['to'], 'txt')
            self.assertEqual(result['mimeType'], 'text/plain')
            self.assertEqual(result['textChars'], 9)
            self.assertEqual(result['size'], output.stat().st_size)

    def test_docx_extraction_caps_before_finishing(self):
        with patch.object(limits, 'max_text_chars', return_value=1):
            with self.assertRaisesRegex(ValueError, 'character cap'):
                pipeline.process_docx_bytes(document(''), ZawgyiDetector())
        with patch.object(limits, 'max_pages', return_value=0):
            with self.assertRaisesRegex(ValueError, 'chunk cap'):
                pipeline.process_docx_bytes(document(''), ZawgyiDetector())

    def test_conversion_door_serializes_and_releases_after_failure(self):
        entered = threading.Event()
        release = threading.Event()
        second_entered = threading.Event()
        errors = []
        def dispatch(data, name, out, **kwargs):
            if data == b'first':
                entered.set()
                if not release.wait(5):
                    raise AssertionError('test timed out')
                raise ValueError('expected')
            second_entered.set()
            return {'file': str(out)}
        def run(data):
            try:
                index.convert(data, 'out.txt', kind='pdf')
            except ValueError as exc:
                errors.append(str(exc))
        with patch.object(index, 'dispatch_bytes', side_effect=dispatch):
            first = threading.Thread(target=run, args=(b'first',))
            second = threading.Thread(target=run, args=(b'second',))
            first.start()
            try:
                self.assertTrue(entered.wait(5))
                second.start()
                self.assertFalse(second_entered.wait(0.1))
            finally:
                release.set()
                first.join(5)
                if second.ident is not None:
                    second.join(5)
            self.assertTrue(second_entered.is_set())
            self.assertFalse(first.is_alive())
            self.assertFalse(second.is_alive())
        self.assertEqual(errors, ['expected'])


if __name__ == '__main__':
    unittest.main()
