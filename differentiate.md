# Python ↔ JavaScript parity change checklist

This document is an action checklist, not a claim that the two parsers are
logically identical. It was rewritten on 2026-12-19 for JavaScript branch
`arena/504127fb-myangustis`, based on `main` commit
`636eecba3b91117262d407c78b437d897c2f8e8d`, using Python reference commit
`799957d9dc23615f7a7b4e93a4bfefc9b5b63b58` and both `differentiate.md`
checklists.

**Status labels:** `[done]` means implemented and covered by the JavaScript
tests listed below. `[needed]` means a real parity task remains. `[decision]`
means an intentional difference that should not be “fixed” by copying Python
without a separate requirement.

## Completed JavaScript leverage work

- [x] **Scoped input lifetime:** `withPreparedInput` releases prepared input
  and PDF/DOCX scratch on success and failure; caller-owned sources remain.
- [x] **POS-before-publish lifecycle:** `writeOutputFile` and `convert` now
  render, scan with Engine POS, and atomically publish by default. A throwing
  scan preserves an existing destination. `scan: false` and
  `scanOnError: "warn"` remain explicit JavaScript compatibility options.
- [x] **Plain-text POS input:** legacy marked page strings are stripped before
  they reach the Engine; markup is not scanned as source text.
- [x] **Self-contained page records:** `parseDecoding` retains the historical
  `pages` string array and adds `pageRecords` with text, markup, and optional
  `lines`, `wh`, `hasImg`, and `images`. `buildFinalPages` derives the legacy
  array from the same records instead of duplicating finishing logic.
- [x] **Positioned DOCX output:** `writeDocxLayout` supports Python-style page
  sections, source dimensions, and per-line coordinates. Select it with
  `PRASER_DOCX_LAYOUT` or `docxLayout`; markup rendering remains the default.
- [x] **Finished-job contract:** `buildContent` and `finalizeJob` now provide
  plain-text content with Python’s DOCX/PDF joining rules, including the
  OCR-supplied-page rule. `parseDecoding` exposes `content`, `changes`,
  `metadata`, `sourceEncoding`, and optional `encodingPath`/`pageWarnings`.
- [x] **Conversion result contract:** `convert` now exposes filename, method,
  caller, runtime, metadata, source encoding, optional plain `text`, optional
  preview `changes`, and optional `encodingPath`, while retaining JavaScript
  file metadata and POS results. `includeText` and `includePreview` control
  the optional fields.
- [x] **CLI scan reuse:** the local CLI formats the report produced before
  publication instead of running a second Engine POS pass afterward.

## What still needs to change in JavaScript

### 1. File-backed DOCX member reading `[needed]`

Python’s `extract_docx_paragraphs` opens the landed path with
`zipfile.ZipFile` and reads individual members through `_read_member`.
JavaScript’s `processDocxBytes` currently reads a landed path into a buffer,
and `parseDocxParagraphs` uses `readCentralDirectory`/`readEntry` on that
buffer.

**Required change:** introduce a file-backed ZIP/member reader (or an
equivalent bounded streaming member reader) for the landed DOCX path. It must
retain the existing central-directory validation, member-name checks,
encryption/compression checks, expanded-size and compression-ratio caps,
ordered text parts, relationships, and image extraction. Merely replacing one
`readFile` call is not enough to claim this parity item is complete.

### 2. Records-first public stage adapter `[needed]` for strict API parity

Python’s `finalize_job` returns final records in `pages`. JavaScript still
returns legacy marked strings in `pages` and records in the additional
`pageRecords` field. The new `content` and `finalizeJob` helpers narrow the
behavior gap, but do not make the two public stage shapes identical.

**Required change:** if strict interchangeability is required, expose a
versioned records-first parse/finalize adapter and migrate consumers to it, or
provide an explicit compatibility mapping. Do not silently change the existing
`pages` contract; current callers depend on marked strings.

### 3. Exact result and writer adapter `[needed]` for strict JSON interchange

`convert` now carries most Python-style fields, but JavaScript still has
`parserRuntime: "javascript"`, JavaScript file metadata, `scan`/`scanOnError`
options, `longLines` in POS reports, and the `docxLayout` option. Python’s
`write_output_file` returns a written path and POS report rather than the
same result object.

**Required change:** define and test an explicit adapter/version for callers
that require identical JSON. Keep the richer JavaScript result as a compatible
superset unless a breaking API version is approved.

### 4. Cross-language validation `[needed]` before an equivalence claim

The JavaScript tests validate the implemented lifecycle and contracts, but no
Python suite was run in this session and no real-book cross-language accuracy
or performance comparison was performed.

**Required change:** run equivalent Python and JavaScript fixtures/books and
compare text, page geometry, POS reports, and output artifacts before saying
the implementations have identical logic, accuracy, or performance.

## Intentional differences `[decision]`

These are not remaining parity tasks to copy blindly:

- **Limits and concurrency:** JavaScript serializes conversions and enforces
  configurable input/output limits; Python does not provide the same guard or
  quotas. Retain the JavaScript safeguards unless feature removal is explicitly
  requested.
- **PDF preparation:** JavaScript uses qpdf file-to-file preparation with a
  bundled WASM fallback; Python uses pypdf and its rewrite path reads bytes
  into memory. This is an implementation difference, not a reason to regress
  the JavaScript preparation path.
- **Atomic staging location:** JavaScript stages beside the destination and
  uses rename; Python uses a system temporary file with an EXDEV fallback.
  The JavaScript approach preserves atomic publication on the supported
  filesystems.
- **Code boundaries:** JavaScript keeps input, decoding, finishing, and output
  in distinct modules; Python separates orchestration and publishing while
  keeping page assembly in `workflow/pipeline.py`. Refactoring boundaries is
  optional and is not evidence of behavioral parity.

## Validation

Commands run from the repository root after the changes:

| Command | Result |
| --- | --- |
| `node --test test/parser-test/stage-lifecycle.test.js test/parser-test/python-parity.test.js` | 16 tests, 16 passed, 0 failed |
| `npm run test:parser` | 176 tests, 159 passed, 0 failed, 17 skipped |
| `npm run test:tools` | 14 tests, 14 passed, 0 failed |
| `npm run test:site` | 99 tests, 99 passed, 0 failed |
| `npm run test:paths` | 21 tests, 21 passed, 0 failed |
| `npm test` | 349 tests, 332 passed, 0 failed, 17 skipped |

Focused ESLint completed with **0 errors** and 10 existing unused-import
warnings. A `MaxListenersExceededWarning` was traced to the existing PDF split
helper at `B.Parser/architecture/@init/pdf/helper/split.js`; it did not fail the
suite and was not changed for this parity work.

The 16 focused tests comprise the six original lifecycle regressions and ten
parity regressions covering default POS publication, public `convert`, result
options, plain-text POS input, page-record geometry, finalized content and
metadata, and positioned DOCX output. No real-book cross-language accuracy or
performance comparison was run.
