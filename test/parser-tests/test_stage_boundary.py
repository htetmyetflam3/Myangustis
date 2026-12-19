"""The Python parser's parse and output stages can run independently."""
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import myangustis_parser
from myangustis_parser.entry import api, index, manager
from myangustis_parser.workflow import pipeline, finish
from test_docx_font_evidence import document
from test_parser_chain import pdf_text
from test_ocr import jpeg_bytes


class StageBoundaryTests(unittest.TestCase):
    def test_package_exposes_the_conversion_stages(self):
        self.assertIs(myangustis_parser.convert, index.convert)
        self.assertIs(myangustis_parser.parse_decoding, index.parse_decoding)
        self.assertIs(myangustis_parser.write_output_file, index.write_output_file)

    def test_prepared_stream_is_bounded_and_removed_after_use(self):
        class BoundedStream(io.BytesIO):
            def read(self, size=-1):
                if size <= 0 or size > 16:
                    raise AssertionError('unbounded input read')
                return super().read(size)

        source = BoundedStream(document(''))
        with myangustis_parser.init_input(source, filename='input.docx', chunk_size=16) as prepared:
            scratch = prepared.path
            self.assertTrue(scratch.is_file())
            self.assertEqual(prepared.kind, 'docx')
            with patch.object(pipeline, 'render_and_scan', side_effect=AssertionError('early write')):
                result = index.parse_decoding(prepared)
            self.assertTrue(result['pages'])
        self.assertFalse(scratch.exists())
        self.assertFalse(source.closed)

    def test_stream_conversion_reads_in_requested_chunks(self):
        class BoundedStream(io.BytesIO):
            def read(self, size=-1):
                if not 0 < size <= 32:
                    raise AssertionError('unbounded input read')
                return super().read(size)

        stream = BoundedStream(document(''))
        with tempfile.TemporaryDirectory() as directory:
            result = manager.dispatch_stream(stream, Path(directory) / 'out.txt',
                                             filename='input.docx', chunk_size=32)
            self.assertTrue(Path(result['file']).is_file())
        self.assertFalse(stream.closed)

    def test_input_stage_rejects_invalid_packages_and_cleans_up(self):
        from myangustis_parser.entry import input as stage
        with tempfile.TemporaryDirectory() as directory:
            real_directory = tempfile.TemporaryDirectory
            def create_temp(*, prefix):
                return real_directory(prefix=prefix, dir=directory)
            with patch.object(stage.tempfile, 'TemporaryDirectory', side_effect=create_temp):
                for name, data in (('book.pdf', b'not a PDF'), ('book.docx', b'PK invalid'),
                                   ('image.jpg', b'not an image')):
                    with self.subTest(name=name), self.assertRaises(ValueError):
                        with stage.init_input(data, filename=name):
                            self.fail('invalid input was accepted')
                    self.assertEqual(list(Path(directory).iterdir()), [])

    def test_parse_finishes_before_writing_and_can_render_twice(self):
        for filename, payload in (('input.pdf', pdf_text('ကမၻာ')),
                                  ('input.docx', document(''))):
            with self.subTest(filename=filename), tempfile.TemporaryDirectory() as directory:
                source = Path(directory) / filename
                source.write_bytes(payload)
                with patch.object(pipeline, 'render_and_scan', side_effect=AssertionError('early write')):
                    parsed = index.parse_decoding(source)
                self.assertTrue(parsed['pages'])
                self.assertIsInstance(parsed['pages'][0], str)
                source.unlink()
                with patch.object(manager, 'prepare_job', side_effect=AssertionError('reparsed')), \
                     patch.object(finish, 'build_final_pages', side_effect=AssertionError('unfinished')):
                    first = index.write_output_file(parsed['pages'], Path(directory) / 'first.txt', source=parsed['filename'], source_kind=parsed['kind'], counts=parsed['counts'])
                    second = index.write_output_file(parsed['pages'], Path(directory) / 'second.txt', source=parsed['filename'], source_kind=parsed['kind'], counts=parsed['counts'])
                self.assertEqual(Path(first['file']).read_bytes(), Path(second['file']).read_bytes())
                from myangustis_parser.output.markup import strip_markup
                self.assertIn(strip_markup(parsed['pages'][0]), Path(first['file']).read_text())

    def test_convert_uses_same_finished_pages(self):
        payload = document('')
        parsed = index.parse_decoding(payload, filename='input.docx')
        with tempfile.TemporaryDirectory() as directory:
            separate = index.write_output_file(parsed['pages'], Path(directory) / 'separate.txt', source=parsed['filename'], source_kind=parsed['kind'], counts=parsed['counts'])
            result = index.convert(payload, Path(directory) / 'converted.txt',
                                   filename='input.docx', include_text=True)
            self.assertEqual(Path(separate['file']).read_bytes(), Path(result['file']).read_bytes())
            from myangustis_parser.output.markup import strip_markup
            self.assertEqual(result['text'], strip_markup(parsed['pages'][0]))

    def test_ocr_pages_are_finished_before_writing(self):
        from myangustis_parser.workflow import ocr
        with patch.object(ocr, 'available', return_value=True), \
             patch.object(ocr, 'ocr_image', return_value='ကမၻာ'):
            parsed = index.parse_decoding(jpeg_bytes(), kind='ocr')
        self.assertEqual(parsed['ocrPages'], [1])
        self.assertIsInstance(parsed['pages'][0], str)
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(ocr, 'ocr_image', side_effect=AssertionError('OCR rerun')):
            out = index.write_output_file(parsed['pages'], Path(directory) / 'out.txt', source=parsed['filename'], counts=parsed['counts'])
            from myangustis_parser.output.markup import strip_markup
            self.assertIn(strip_markup(parsed['pages'][0]), Path(out['file']).read_text())

    def test_unknown_input_is_not_silently_treated_as_pdf(self):
        with self.assertRaises(manager.ManagerError):
            index.parse_decoding(b'anything', filename='input.unknown')

    def test_preview_reuses_parsed_result_without_source_or_reparse(self):
        api._JOBS.clear()
        self.addCleanup(api._JOBS.clear)
        client = api.create_app().test_client()
        with patch.object(manager, 'prepare_job', wraps=manager.prepare_job) as parse:
            response = client.post('/api/preview', data={
                'file': (io.BytesIO(document('')), 'input.docx')})
            self.assertEqual(response.status_code, 200, response.get_json())
            preview = response.get_json()
            self.assertEqual(parse.call_count, 1)
            self.assertNotIn('data', api._JOBS[preview['job_id']])
            for fmt in ('txt', 'docx'):
                written = client.post('/api/finalize', data={
                    'job_id': preview['job_id'], 'fmt': fmt})
                self.assertEqual(written.status_code, 200)
                self.assertTrue(written.data)
            self.assertEqual(parse.call_count, 1)


if __name__ == '__main__':
    unittest.main()
