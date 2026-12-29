# Changelog

## [Unreleased] - 2026-12-18

### Fixed
- The Python PDF reader now parses scalar and array-form `/ToUnicode` `bfrange` entries without overlapping them. Conflicting font-cmap recovery is limited to blanked space entries, private-use glyph IDs are not emitted as text, and registered Unicode-font PDFs join spaces that split dependent marks before routing pages with sufficient slot evidence through ZawCode instead of Rabbit.
- Parser runner tests add the repository root to `sys.path` before importing the local `systemd_lib.py`, so discovery works from `test/parser-tests` without external `PYTHONPATH` setup.

### Test record
- Attached Science Fair PDF: all 7 pages routed through ZawCode; converted output regenerated with split-mark spaces joined. Both focused routing regressions passed; font decoding: 99 passed, 1 skipped.
- Full parser discovery: 306 tests, 7 known failing subcases and 4 skipped. The failures are DOCX font-evidence and older PDF-routing expectations; no `systemd_lib` import errors remain.
- Earlier suite records: parser-chain guard 5 passed; engine 45 tests (1 skipped); translation 240 passed; scraper 12 passed; shared 15 tests (1 skipped); tools 28 passed.

## [1.0.0] - 2026-11-20

### Added
- A parser-chain test observes the covered PDF, DOCX and standalone OCR paths from instruction or extraction through finalization. It checks stage order and data flow without pinning exact output text. Automatic PDF OCR and embedded DOCX image OCR are excluded by request and remain follow-ups in `do.MD`.
- Historical Python SVG framing tools were restored as standalone helpers.

### Changed
- The parser uses a shared clean phase and a separate beautify stage. The no-rule decision is called `pass-through`; legacy ordering uses the identified code page.
- Parser notes describe the current chain, repair status and OCR follow-ups.

### Removed
- Python-versus-JavaScript comparison tests and tests requiring unavailable supplied fixtures. Renamed test files were retained.

### Test record
- Before removing comparison tests: parser discovery ran 293 tests, with 18 failures, 2 errors and 26 skips. The two errors were import-path setup issues; two failures were the OCR follow-ups now excluded from the chain guard.
- After the scope change: the chain guard passed 5 tests. Full parser discovery ran 291 tests, with 7 failing subcases and 4 skips; the failures concern DOCX font evidence and PDF page routing.
- Engine: 44 tests ran, 1 skipped. Shared tests: 15 ran, 1 skipped. Translation tests: 240 passed. Queue tests: 12 passed after removal of a test requiring an unavailable supplied font. Tools: 14 passed with `resvg-py` installed for the run.
- The 16-page `IMB Final.pdf` text extraction matched the saved baseline byte-for-byte.

## [Unreleased] - 2026-11-19

### Changed / Fixed / Removed
- Consolidated parser CLI execution in `B.Parser/main.py`, removed the duplicate `architecture/entry/cli.py` and its installed-script mapping, and routed the SVG PDF helper through the main entry point.
- Kept `uv run main.py prase`, local parsing, the default `Junk/Parser/pdf-parts/` input directory, and extension-based output file/directory handling.

### Test record
- Previous full-suite record: 661 cases, 612 passed, 48 skipped, and one error because `Junk/fonts/zawgyi one/ZAWGYI-ONE_V3.1.TTF` was absent.
- Current repository Python suites after merging `python`: 620 cases, 607 passed, 6 skipped, and 7 failing parser subcases. These are the existing DOCX font-evidence and PDF page-routing failures recorded above.
- The required parser-chain guard passed all 5 tests.

## [1.0.1] - 2026-11-25

### Added
- A resumable SSH PDF archive tool that stores original PDF bytes and relative filenames in a Parquet dataset without deleting remote files.

### Test record
- Parser-chain guard: 5 passed. Full parser discovery: 301 tests, 7 failing subcases and 4 skips; the DOCX font-evidence and PDF page-routing failures match the previous record above.
- Engine: 45 tests, 1 skipped. Translation: 240 passed. Scraper: 12 passed. Shared: 15 tests, 1 skipped. Tools: 22 passed, including 8 archive tests. The archive's SSH integration used a local fake SSH transport, not the actual hosting server.
- Follow-up: PDFs are grouped into bounded Parquet shards instead of one file per PDF. Eleven archive tests passed, including signal interruption, recovery and byte-for-byte round trips using a local fake SSH transport.
- Follow-up: the archive consolidates the original one-PDF Parquet files without downloading them again, verifies each row before removing its old shard, uses a recoverable append journal, and caps each Parquet file at 25 GB. Sixteen archive tests passed, including migration of 210 shards and interrupted/disk-full recovery; real SSH remains untested.

## [1.0.2] - 2026-11-25

### Changed
- Consolidate the original single-PDF Parquet shards into files of at most 25 GB without re-downloading already archived PDFs; verify each copy before deleting its old shard and journal appends for recovery.
- Add a read-only remote PDF count and stop when there is not enough space to safely append.

### Test record
- Parser-chain guard: 5 passed. Parser discovery: 301 tests, with 7 failing DOCX font-evidence and PDF page-routing subcases and 4 skips, matching the previous record.
- Engine: 45 tests, 1 skipped. Translation: 240 passed. Scraper: 12 passed. Shared: 15 tests, 1 skipped. Tools: 30 passed, including 16 archive tests.
- Archive tests include 210-shard migration, recovery, disk-full handling, and a fake SSH transport. The actual hosting server was not tested.

## [1.0.3] - 2026-11-25

### Changed
- Simplify the SSH PDF archive to start a fresh dataset with PDF bytes and filenames as Parquet rows, rolling over at 25 GB. Preserve interrupted progress and skip PDFs already saved in this new archive.
- Remove old-archive consolidation and the count option; no Hugging Face upload is performed. The new default output is separate from the earlier archive.

### Test record
- Parser-chain guard: 5 passed. Parser discovery: 301 tests, 7 previously recorded failing DOCX font-evidence and PDF page-routing subcases, 4 skipped.
- Engine: 45 tests, 1 skipped. Translation: 240 passed. Scraper: 12 passed. Shared: 15 tests, 1 skipped. Tools: 28 passed, including 14 archive tests.
- Archive tests cover Ctrl+C, journal recovery, disk-full handling, byte-for-byte Parquet contents and fake SSH. The actual shared-host SSH connection was not tested.

## [Unreleased] - 2026-12-19

### Changed
- Separate Python parser input preparation, parsing/OCR orchestration and output publishing; reuse finished pages for API finalization.
- Prepare encrypted and object-stream PDFs before parsing, and index ordinary PDF objects on disk instead of retaining all object bodies in memory.
- Compare the Python and reference JavaScript parser branches in `B.Parser/differentiate.md`.

### Test record
- Current parser discovery: 321 tests, the same 7 previously recorded DOCX font-evidence and PDF page-routing subcase failures. Parser-chain guard: 5 passed. OCR script: 13 checks passed with a stub OCR backend.
- Engine: 45 tests, 1 skipped; translation: 240 passed; scraper: 12 passed; shared: 15 tests, 1 skipped; tools: 28 passed. The tools test run required `fastparquet` and `python-dotenv` in addition to the workspace setup.
- No real-book JavaScript/Python accuracy or performance comparison was run.

## [Unreleased] - 2026-12-19

### Changed
- Align Python parser stages more closely with JavaScript reference `2d25dc5`: return marked-up page strings and output metadata, serialize the public conversion door, enforce input and output caps, and move page assembly to the finishing stage.
- Use qpdf via pikepdf to prepare encrypted and object-stream PDFs from files. The public `write_output_file` signature now accepts pages first and returns output metadata.
- Python still differs from JavaScript in input-kind detection, OCR runtime, the owner-worker limit exemption and its POS-before-publication step; full parity is not established.

### Test record
- Parser discovery: 329 tests, 7 previously recorded DOCX font-evidence and PDF page-routing subcase failures. Parser-chain guard: 5 passed. OCR script: 13 checks passed with a stub OCR backend.
- Engine: 45 tests, 1 skipped; translation: 240 passed; scraper: 12 passed; shared: 15 tests, 1 skipped; tools: 28 passed.
- A simple PDF and DOCX matched the reference JavaScript TXT output and shared output metadata; broader cross-language accuracy and performance were not verified. Full test setup additionally needed `pymupdf`, `resvg-py`, `fastparquet` and `python-dotenv`.

## [Unreleased] - 2026-12-28

### Fixed
- `pip install -e .` works from the repository root. The root project gains a build section that links `myangustis_engine` and `myangustis_parser` from the checkout, plus the parser's `pillow` and `pypdfium2` dependencies; before, pip stopped on "Multiple top-level packages discovered in a flat-layout".
- `C.Proofreading` and `D.Scraper` install and build with pip as dependency-only projects; before, the build stopped on "Unable to determine which files to ship inside the wheel".
- `D.Scraper` declares the engine and parser it imports. `uv sync --package myangustis-scraper` and `uv run --project D.Scraper` now install both, so `engine_ready.py` passes in a fresh environment.
- `B.Parser` no longer declares the MIT licence. Its package metadata now says `LicenseRef-Proprietary`, in line with the repository `LICENSE`.

### Changed
- `B.Parser` writes its licence as an SPDX string and lists its `maps_data` folder, which clears the setuptools build warnings; the old licence table form loses support on 2027-02-18. The files in the wheel are unchanged.
- With pip, a project that depends on the engine or parser needs them in the same command or already installed, for example `pip install -e A.Engine -e B.Parser`: they are not on PyPI and pip does not read the uv workspace.

### Test record
- Parser-chain guard: 5 passed. Parser discovery: 330 tests, the same 7 previously recorded DOCX font-evidence and PDF page-routing subcase failures. OCR script: 13 checks passed with a stub OCR backend.
- Engine: 45 tests, 1 skipped and 1 error: `test_koka_entry_removed_from_source_runtime_and_tree` reads `secret/master.json`, which is not in the repository; the base commit fails the same way in a clean checkout. Translation: 240 passed; scraper: 12 passed; shared: 15 tests, 1 skipped; tools: 28 passed.
- This change gives the same result for every test as the base commit, both in the uv `--all-packages` environment and in one made by `pip install -e .`. Installs were checked in fresh environments with pip 23.0.1, pip 26.3.1 and uv 0.14.0 on Python 3.11 only. Full test setup additionally needed `pymupdf`, `resvg-py`, `fastparquet` and `python-dotenv`.
