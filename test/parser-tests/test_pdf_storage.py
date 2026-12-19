"""The PDF decoding path indexes prepared files instead of copying them."""
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from myangustis_parser import init_input, parse_decoding
from myangustis_parser.extract import decrypt, pdf_extract
from test_parser_chain import pdf_text


class PdfStorageTests(unittest.TestCase):
    def test_file_index_matches_byte_scanner_and_loads_bodies_on_demand(self):
        raw = (b'%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n'
               b'2 0 obj (old) endobj\n2 0 obj (new) endobj\n'
               b'2 1 obj <AB> endobj\n')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'book.pdf'
            path.write_bytes(raw)
            with patch.object(pdf_extract.os, 'pread', wraps=pdf_extract.os.pread) as read:
                objects = pdf_extract.parse_pdf_objects(path)
                try:
                    self.assertIsInstance(objects, pdf_extract.PdfFileObjects)
                    self.assertEqual(read.call_count, 0)
                    self.assertEqual(dict(objects), pdf_extract.parse_pdf_objects(raw))
                    self.assertEqual(read.call_count, 3)
                finally:
                    objects.close()

    def test_index_descriptor_closes_when_page_iteration_finishes(self):
        from myangustis_parser.workflow import pipeline
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'book.pdf'
            path.write_bytes(pdf_text('ကမၻာ'))
            created = []
            def index_file(path):
                index = pdf_extract.parse_pdf_objects(path)
                created.append(index)
                return index
            with patch.object(pipeline, 'parse_pdf_objects', side_effect=index_file):
                _, _, pages = pipeline.stream_pdf_pages(path)
                os.fstat(created[0]._fd)
                list(pages)
            with self.assertRaises(OSError):
                os.fstat(created[0]._fd)

    def test_index_descriptor_closes_on_invalid_document(self):
        from myangustis_parser.workflow import pipeline
        created = []
        def index_file(path):
            index = pdf_extract.parse_pdf_objects(path)
            created.append(index)
            return index
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'broken.pdf'
            path.write_bytes(b'%PDF-1.7\n1 0 obj <<>> endobj')
            with patch.object(pipeline, 'parse_pdf_objects', side_effect=index_file):
                with self.assertRaisesRegex(RuntimeError, 'No page tree'):
                    pipeline.stream_pdf_pages(path)
        with self.assertRaises(OSError):
            os.fstat(created[0]._fd)

    def test_pdf_parser_does_not_read_clean_pdf_whole(self):
        raw = pdf_text('ကမၻာ')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'book.pdf'
            path.write_bytes(raw)
            with patch.object(Path, 'read_bytes', side_effect=AssertionError('whole-file read')):
                parsed = parse_decoding(path)
        self.assertEqual(len(parsed['pages']), 1)
        self.assertTrue(parsed['pages'][0])

    def test_marker_scanner_catches_chunk_boundaries(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'book.pdf'
            path.write_bytes(b'%PDF-1.7\n/Encrypt\n/ObjStm')
            self.assertEqual(decrypt.scan_pdf_markers(path, chunk_size=4), (True, True))

    def test_encrypted_and_compressed_pdfs_are_prepared_before_decoding(self):
        try:
            import pikepdf
        except ImportError:
            self.skipTest('pikepdf needed to generate compressed PDF fixtures')
        for mode in ('encrypted', 'objects'):
            with self.subTest(mode=mode), pikepdf.new() as doc:
                page = doc.add_blank_page()
                page.Contents = doc.make_stream(b'q Q\n')
                target = io.BytesIO()
                if mode == 'encrypted':
                    doc.save(target, encryption=pikepdf.Encryption(owner='owner', user=''))
                else:
                    doc.save(target, object_stream_mode=pikepdf.ObjectStreamMode.generate)
                with patch.object(Path, 'read_bytes', side_effect=AssertionError('whole-file read')):
                    with init_input(target.getvalue(), filename=f'{mode}.pdf') as prepared:
                        self.assertEqual(decrypt.scan_pdf_markers(prepared.path), (False, False))
                        parsed = parse_decoding(prepared)
                        self.assertEqual(len(parsed['pages']), 1)

    def test_password_protected_pdf_is_not_accepted(self):
        import pikepdf
        with pikepdf.new() as doc:
            doc.add_blank_page()
            target = io.BytesIO()
            doc.save(target, encryption=pikepdf.Encryption(owner='owner', user='secret'))
        with self.assertRaisesRegex(RuntimeError, 'password'):
            with init_input(target.getvalue(), filename='protected.pdf'):
                self.fail('password-protected PDF was accepted')


if __name__ == '__main__':
    unittest.main()
