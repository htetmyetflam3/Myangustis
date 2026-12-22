# Parser branch comparison

Proofread counterpart of `B.Parser/differentiate.md` from the fetched `python`
branch. The comparison was made on 2026-12-19 using Python branch head
`799957d9dc23615f7a7b4e93a4bfefc9b5b63b58` and the JavaScript branch
`arena/e58ff6e4-myangustis`, based on `main` merge commit
`bdef6d90a43a78fc902e6c797794db1b8c7d785b`.

The older branch names and commit IDs in the Python document are historical
reference points. This document describes the code inspected for this
comparison, not a claim that the two parsers produce identical text or have
equal accuracy.

## Verification scope

- Read the Python input, decoding/orchestration, finishing, POS-scan, output,
  and publishing stages on `python`.
- Read the corresponding JavaScript stages on this branch and exercised the
  new lifecycle with focused regression tests.
- Ran the JavaScript suites listed under **Validation** below.
- Did not rerun the Python suite in this JavaScript session and did not run a
  real-book cross-language accuracy or performance comparison.

## Publishing and scratch lifetime

### Python

Python renders to a scratch file, scans finished pages with the Engine POS
stage, and atomically publishes the result. If rendering or scanning fails,
the destination is not replaced. `init_input` owns a temporary directory and
removes it on success or failure. The public conversion returns the POS scan
report with the written-file result.

### JavaScript on this branch

`writeOutputFile` now renders TXT, DOCX, and PDF output to a scratch file in
the destination directory and replaces the destination with an atomic rename.
A rendering failure therefore cannot truncate an existing destination.

The default JavaScript writer remains the historical no-POS path for
compatibility. Passing `scan: true` opts into POS scanning before publication;
`scanOnError: "throw"` (the default for that mode) preserves the destination
on scan failure, while `scanOnError: "warn"` keeps the advisory behavior and
publishes after a warned scan failure. `bindEngine` can supply an Engine bridge.

`withPreparedInput` is the JavaScript scoped-input counterpart of Python's
context manager. `convert`, the local CLI, and the integration host use it, so
prepared input and PDF/DOCX scratch are removed on success and failure. Direct
callers of `InitInput` can use `releasePreparedInput`, or compose the stages
inside `withPreparedInput`; a bare `InitInput` call is not automatically
scoped. The caller-owned source file is never removed.

The remaining default-behavior difference is intentional and explicit: Python
always performs POS scanning before publication, whereas JavaScript only does
so when `scan: true` is requested.

## Stage contracts

JavaScript `parseDecoding` accepts either the existing `{ kind, source }` form
or a prepared object returned by `InitInput`. It returns marked-up page
strings, counts, reports, and `ocrPages`. `writeOutputFile` accepts either
that page array or the complete parsed result, so the same finished result can
be written to more than one format without reopening or reparsing the source.
Its file result still contains JavaScript metadata such as MIME type and size.

Python `parse_decoding` accepts prepared input and returns page records with
text, markup, and optional layout. Its `write_output_file` returns the written
path, and its conversion also reports the POS scan. The interfaces are related
but are not interchangeable.

## Optional PDF layout in DOCX

Python retains PDF line coordinates and can use them for positioned DOCX
output through `PRASER_DOCX_LAYOUT`. The JavaScript parse result supplies
marked-up page strings to its DOCX writer rather than that positioned-layout
option. This remains a format-rendering difference, not a claim about text
accuracy.

## DOCX package reading

Python opens the landed ZIP and reads the members needed for extraction.
JavaScript validates the landed DOCX by offset and then reads it into a buffer
before paragraph extraction. The input stage still performs package and
member-safety checks before downstream decompression; the difference is the
subsequent reading strategy.

## Limits and concurrency

The inspected JavaScript conversion door serializes conversions through
`conversionTail`. Its input and output stages enforce configurable size, page,
and text limits except for the explicitly marked owner worker. The inspected
Python manager does not provide the same single-conversion guard or matching
input/output quotas, although it retains PDF page/object, archive, and OCR
safety limits. This is a code-structure comparison, not a benchmark of
throughput or resource use.

## PDF preparation

JavaScript prepares encrypted or object-stream PDFs through qpdf file-to-file
operation, with the bundled WASM runner as a fallback. Python uses pypdf and
its rewrite path reads prepared PDF bytes into memory. Ordinary prepared PDF
objects are file-backed in both implementations. No claim is made here about
which implementation is faster or more accurate on a real book.

## Code boundaries

JavaScript places input, decoding, finishing, and requested-output handling in
distinct parts of its parser tree. Python separates input preparation,
parsing/OCR orchestration, and publishing, while page assembly and
format-specific rendering still live in `workflow/pipeline.py`.

The JavaScript lifecycle work makes the stage boundary explicit without
merging those responsibilities: input ownership is scoped, parsing returns a
finished result, and output rendering/publishing consumes that result.

## Validation

The following commands were run from the repository root after the changes:

| Command | Result |
| --- | --- |
| `node --test test/parser-test/stage-lifecycle.test.js` | 6 tests, 6 passed, 0 failed |
| `npm run test:parser` | 166 tests, 149 passed, 0 failed, 17 skipped |
| `npm run test:tools` | 14 tests, 14 passed, 0 failed |
| `npm run test:site` | 99 tests, 99 passed, 0 failed |
| `npm run test:paths` | 21 tests, 21 passed, 0 failed |
| `npm test` | 339 tests, 322 passed, 0 failed, 17 skipped |

The six lifecycle regressions cover prepared-input cleanup on success and
failure, prepared-object parsing, repeated rendering of one parsed result,
atomic preservation on scan failure, successful scan-before-publish reporting,
and the high-level `convert` path. No real-book cross-language accuracy or
performance comparison was run for this document.
