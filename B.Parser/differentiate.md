# Parser branch comparison

Comparison made on 2026-12-19 between the Python work on
`arena/ae3bfa9b-myangustis` (based on `23587e3c593bc885d151e2d5eb71fa35aa84ab53`)
and the JavaScript reference `arena/de203980-myangustis` at
`2d25dc589e19c912b007eb4cd1da835ff45bf8c5`. These are code-level differences,
not a claim that the parsers produce identical text or have equal accuracy.

## Where the JavaScript conversion lacks Python behavior

- **Publishing:** Python renders to a scratch file, scans finished pages with
  the Engine POS stage, then atomically publishes the result. If rendering or
  scanning fails, the destination is not replaced. The reference JavaScript
  `convert` calls `writeOutputFile` directly; its TXT writer writes the target
  directly and does not perform that POS-before-publish step. JavaScript does
  have a separate structural scan during finishing; this is not a claim that
  the JavaScript parser has no scans.
- **Input scratch lifetime:** Python's `init_input` owns a temporary directory
  and removes it on success or failure. The reference `convert` releases its
  conversion lock but does not remove the landed input or PDF preparation
  files it receives. The JavaScript DOCX image scratch directory is separately
  removed, and the collector removes a partial input on collection failure.
- **Optional PDF layout in DOCX:** Python keeps PDF line coordinates and can
  use them for positioned DOCX output via `PRASER_DOCX_LAYOUT`. The reference
  parse result supplies marked-up page strings to its DOCX writer rather than
  that Python positioned-layout option.
- **DOCX package reading:** Python opens the landed ZIP and reads the needed
  members. The reference JavaScript DOCX source reads the landed DOCX into a
  buffer before extracting paragraphs.

## Where Python differs from or lacks JavaScript behavior

- **Limits and concurrency:** JavaScript's conversion door serializes calls;
  its input and output stages enforce configurable size, page, and text limits
  except for the explicitly marked owner worker. Python's conversion door has
  no equivalent single-conversion guard or matching input/output quotas.
  Python still has PDF page/object, archive and OCR safety limits.
- **PDF preparation:** JavaScript prepares encrypted/object-stream PDFs via
  qpdf file-to-file, with a WASM fallback. Python uses pypdf and its rewrite
  currently reads the prepared PDF bytes into memory. PDF OCR also reads PDF
  bytes into memory. Both parsers use file-backed object access for ordinary
  prepared PDFs.
- **Stage contracts:** JavaScript's `parseDecoding` returns marked-up page
  strings and its writer returns file metadata including MIME type and size.
  Python's `parse_decoding` returns page records with text, markup and optional
  layout; the public `write_output_file` returns the written path. Python
  `convert` also reports its POS scan. The interfaces are therefore not
  interchangeable.
- **Code boundaries:** JavaScript places input, decoding, finishing and
  requested-output handling in distinct parts of its parser tree. Python now
  separates input preparation, parsing/OCR orchestration and publishing, but
  page assembly and format-specific rendering still live in `workflow/pipeline.py`.

The reference points above are `B.Parser/convert.js`, `architecture/@entry/`,
`architecture/@init/`, `architecture/@core/run.js` and
`architecture/@core/requested.js` on the JavaScript branch. Python's related
code is under `architecture/entry/`, `architecture/extract/` and
`architecture/workflow/` on this branch. No real-book cross-language accuracy
or performance comparison was run for this document.
