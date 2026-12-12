# Myangustis — Technical Verification Record

**Review date:** 12 December 2026  
**Environment:** Linux x86_64; Node.js 22.22.3; Python 3.11.2  
**Companion document:** [MYANGUSTIS_PROJECT_DESCRIPTION.md](./MYANGUSTIS_PROJECT_DESCRIPTION.md)

This record separates executable behavior from source comments and project ambitions. It covers only `A.Engine` and `B.Parser`, including their tests, resources, and in-process conversion/language APIs. Website/server code, scraper/proofreading products, and translation tools were excluded.

## 1. Snapshots reviewed

Both implementation lines were studied without changing branches.

| Label used below | Repository source | Commit | Authority assigned |
|---|---|---|---|
| **Integrated snapshot** | Current `main`-derived Arena checkout | `67f02845bcd266ff764fcc167a3337626eb1c75f` | Integrated Engine/POS/positional APIs, file-backed PDF extraction, SVG tooling, bundled local OCR model/runtime, active CLI/public conversion |
| **Newer snapshot** | Read-only archive of remote `origin/python` | `61eb5e2831f178499ff9ef8a474bbf10d1f17099` | More recent Engine normalization, graph building, numeric handling, template prototype, and expanded map/font tests |

The current Arena branch remained unchanged. No tracked source file was modified. The two Markdown reports in `docs/` are review artifacts only.

## 2. Automated test results

### 2.1 Full in-scope runs

| Suite | Command / scope | Result |
|---|---|---|
| Integrated root suite | `npm test` (Engine + Parser + path/door tests; website excluded by project script) | **291 passed, 0 failed, 17 skipped** |
| Integrated Engine subset | `npm run test:engine` | **39 passed, 0 failed** |
| Integrated Parser subset | `npm run test:parser` | **120 passed, 0 failed, 17 skipped** |
| Newer Engine | `pytest -q test/engine` | **44 passed, 1 skipped; 35 subtests passed** |
| Newer Parser | `pytest -q test/parser-tests` | **298 passed, 7 failed, 5 skipped; 70 subtests passed** |
| Newer shared Engine checks | `pytest -q test/shared-tests/test_python_engine_integration.py test/shared-tests/test_engine_pos_comparison.py` | **6 passed; 5 subtests passed** |

The numbers from the full root run should not be added to its Engine/Parser subset runs as though they were independent tests. All passed counts refer to tests exercised in this environment, not external linguistic accuracy.

### 2.2 Skipped tests

**Integrated Parser (17 skips).** The saved TAP output lists:

- four forced-Zawgyi/correction/Unicode-preservation PDF tests;
- four indexed-pattern tests;
- eight lane-decision/Rabbit/U+200B/Zawgyi-One/CMap tests;
- one base-matching inventory test.

The adjacent changelog notes that these are intentionally skipped pending re-derivation or cleanup after refactors. They must not be counted as verified coverage of those cases.

**Newer Engine (1 skip).** `test/engine/test_engine.py` skips when external reference data are unavailable.

**Newer Parser (5 skips).**

- one object-stream fixture test needs `pikepdf`;
- four SVG frame-preservation PDF-export tests need PyMuPDF and Pillow.

**Shared cross-checks.** The first collection attempt stopped because `json5` was missing from the review virtual environment. After installing that test-only dependency, `test/shared-tests/test_python_engine_integration.py` and `test/shared-tests/test_engine_pos_comparison.py` both ran: **6 passed, 5 subtests passed**.

### 2.3 Newer Parser failures (all seven)

1. **Three DOCX font-evidence subtests:** unknown, theme-based, and mixed-font evidence converted `ေကာင္းကင္` instead of abstaining/retaining the uncertain source.
2. **One legacy-extraction route test:** `test_legacy_extraction_does_not_apply_obsolete_page_rewrite` expected the page decision `legacy`; the actual decision was `pass-through`.
3. **Three ZawCode finishing variants (`auto`, explicit `unicode`, explicit `zawgyi-one`):** expected `zawcode`; actual route was `rabbit`.

The seven failures are narrow but real. They are not hidden by the fact that the main 100-page Zawgyi sample converts successfully.

## 3. Engine verification

### 3.1 Linguistic resource audit

| Resource | Audited count / result |
|---|---|
| Canonical Burmese syllable entries | 2,483 |
| Canonical Pali syllable entries | 734 |
| Total entries / unique canonical surfaces | 3,217 / 3,171 |
| Mapped syllable rows generated, including defined/injected bases and standalones | 3,264 |
| Master lexical arrays used (8 POS categories + `SPLIT` metadata) | 9 |
| Category assignments across those 9 arrays | 30,366 |
| Unique surface strings across those categories | 29,596 |
| POS terminal paths in the loaded newer graph | 29,780 |
| Distinct POS root IDs | 1,907 |
| POS entries excluded by graph build | 0 |
| Imposter groups / single-resolution imposter entries | 61 / 42 |
| Declared template entries | 7 |
| Top-level drafted grammar-rule sections | 12 |

The tag incidence across POS terminal paths in the newer graph was:

| Tag | Terminal-path incidence |
|---|---:|
| `n` | 16,581 |
| `v` | 10,007 |
| `av` | 2,166 |
| `aj` | 634 |
| `p` | 358 |
| `cn` | 152 |
| `w` | 88 |
| `pn` | 33 |

These are graph/path counts, not counts of distinct dictionary lemmas. POS terminals can carry multiple tags.

### 3.2 Clean graph rebuild and canonical round trip

The newer explicit builder was run into a temporary directory using the unlocked master resource:

```text
syllables: 3264
posRoots: 1907
failures: 0
```

All generated artifacts matched the bundled files byte-for-byte or structurally as appropriate:

- `syllable.tree.json`: identical;
- `rtl-tree.json`: identical;
- `pos.tree.json`: identical;
- `ref-syllables.json`: identical;
- `syllable.mapped.txt`: identical.

All **3,171 unique canonical syllables** were also sent through the newer public collection path:

```json
{
  "input_forms": 3171,
  "output_lines": 3171,
  "exact_single_syllable": 3159,
  "single_but_surface_changed": 12,
  "split_or_multiple_tokens": 0
}
```

Elapsed wall time was approximately **106 ms** on this host. The twelve normalized single-syllable surfaces were retained as one syllable; this was not counted as an exact raw-string round trip.

### 3.3 Direct sentence probes

#### Working examples (newer snapshot)

| Input | Syllable output | POS output |
|---|---|---|
| `နေကောင်းလား` | `နေ  ကောင်း  လား` | `နေကောင်း{v}  လား{n,p}` |
| `မြန်မာနိုင်ငံ` | `မြန်  မာ  နိုင်  ငံ` | `မြန်မာနိုင်ငံ{n}` |
| `သူသည်စာအုပ်ကိုဖတ်သည်။` | `သူ  သည်  စာ  အုပ်  ကို  ဖတ်  သည်  ။` | `သူ{n,p,pn}  သည်{w,p,pn}  စာအုပ်{n}  ကို{w,p}  ဖတ်သည်{v}  ။<eos>` |
| `Hello မြန်မာစာ 123` | `Hello  မြန်  မာ  စာ  123` | `Hello{F}  မြန်မာ{n}  စာ{n,p}  123{count}` |
| `၂၀၂၆ ခုနှစ် ဒီဇင်ဘာ ၁၂ ရက်` | `၂၀၂၆  ခု  နှစ်  ဒီ  ဇင်  ဘာ  ၁၂  ရက်` | `၂၀၂၆{year}  ခုနှစ်{n}  ဒီဇင်ဘာ{n}  ၁၂{count}  ရက်{n,p}` |

#### Concrete negative probes

| Input | Observed behavior | Meaning |
|---|---|---|
| `မင်္ဂလာပါ` | `မ  င်္ဂ  လာ  ပါ` in both snapshots | Incorrect kinzi split; `မင်္ဂ` is absent from the source inventory |
| `သင်္ကေတ` | `သ  င်္ကေ  တ` in both snapshots | Incorrect kinzi split; `သင်္` is absent from the source inventory |
| `ကျွန်တော်မနက်ဖြန်ကျောင်းသွားမယ်။` | Both snapshots segment `မယ်` as one syllable but tag `သွား{n,p}` and `မယ်{w,n,p,pn}` without selecting the required verbal reading | Contextual verb candidate/disambiguation gap |
| Mixed `Hello မြန်မာစာ 123` in older direct Engine | `Hello` becomes `ညင်  ဏ်  ဏ်  ဒ်`; ASCII `123` becomes separate Burmese digits | Older map-protection bug; newer snapshot preserves `Hello` and `123` |
| `က 2026` in older direct Engine | `က  ၂  ၀  ၂  ၆`, with four separate `{count}` tokens | Newer snapshot emits `က  2026` and `က{w,cn,n}  2026{year}` |

`မင်္ဂ` and `သင်္` were searched for in all syllable sections, mapper/reference artifacts, and runtime lookup mappings. Neither was present. Common forms that do exist include `ကောင်း` (`A186`), `ကျွန်` (`A138`), and `ငံ` (`E006`).

### 3.4 Grammar-prototype probes

The newer experimental template API was called directly. A bare `template` call starts the seven-template probe surface without first producing a conventional sentence-POS list.

| Sentence / probe | Observed result |
|---|---|
| `အိပ်ရာ သိမ်း။`, `msp-03` | `possible`; noun unit + verb-headed structure |
| `ထမင်းဆိုင်မှာ စားမလား။`, `msp-04` | `possible`, `LSN`; binds `ထမင်းဆိုင်`, `မှာ`, verb `စား`, modifiers `မ`/`လား` |
| `ဦးဘသည် မန္တလေးမှ ရန်ကုန်သို့ မီးရထားဖြင့် ပြန်လာသည်။`, `msp-06` | `possible`, `LSE`; subject/source/goal/instrument evidence retained |
| `ဦးဘက တစ်နာရီက ပြန်လာတယ်။`, `msp-06` | Binds subject and time evidence under current `MOR-02`; literal subject and temporal form remain ambiguous in the source candidates |
| `ဦးဘက မနက်က ပြန်လာတယ်။`, `msp-06` | `possible`, but `MOR-02` returns `place` / `default-place` for `မနက် + က`, exposing the incomplete time-ending list |
| `ဦးဘက မနက်တုန်းက ပြန်လာတယ်။`, `msp-06` | `unresolved`; although `တုန်း` is listed by `MOR-02`, upstream lexical candidates do not supply the required noun unit |
| `မန္တလေးမှ ဦးဘ ပြန်လာသည်။`, `msp-07` | `unresolved`; retains fronted-marker evidence |
| `မင်္ဂလာပါ။`, `msp-03` | `unresolved`; expected given kinzi gap and incomplete sentence structure |
| `msp-01` / `msp-02` public runtime | `pending_fallback`; isolated head/tail probes can bind in narrow contexts |
| `msp-05` / `msp-07` | Recognize evidence without completing the full structural parse |

Additional inspection of the drafted `Lexical_No_inspect` modules found only 8 of 32 dynamically importable in the older snapshot, with the remaining imports failing. That directory and the separate active sentence-rule constants are treated as **drafted rule/specification material**, not as a functioning grammar engine. This agrees with the project owner’s clarification that the rules are drafted in code but not yet implemented in the runtime.

## 4. Parser verification

### 4.1 Real 100-page document conversion

Input: bundled `B.Parser/public/Frontend/frontend-bootstrap/public/samples/sample.pdf`  
Type: 100-page Zawgyi PDF, with Burmese and English content.

| Snapshot / route | Observed result |
|---|---|
| Integrated `convert()` → TXT | Completed in about **976 ms**; 100/100 pages routed through `rabbit`; Unicode Burmese and English recovered |
| Integrated TXT → DOCX → TXT | DOCX wrote 100 page breaks; DOCX→TXT returned 100 `unknown` chunks with Unicode text passed through; content is usable but not byte-for-byte identical to the first TXT output |
| Integrated PDF → PDF | Completed in about **5.17 s**; generated 100-page PDF; re-reading through Parser returned 100/100 pages |
| Newer public `dispatch_path()` → TXT | Completed in about **1.704 s**; 100/100 pages converted to Unicode |

The integrated run also emitted:

- Node’s SQLite experimental warning;
- `MaxListenersExceededWarning`;
- a parser “middle chain” advisory.

These warnings are operational hygiene issues even though the conversion completed.

#### Reference-text comparison

The newer output was compared with the bundled reference TXT:

- 64 unified-diff entries at line granularity;
- most sampled differences were header paths or Burmese spacing around words such as `ကမ္ဘာ`;
- at least one genuine character-order/content difference appeared: reference `စဣန့်` versus newer output `စက္ကန့်`;
- removing all whitespace and source-header lines still did not make the outputs identical (75,677 versus 75,663 characters).

Therefore, successful Unicode recovery on the sample does **not** justify an exactness or zero-CER claim.

#### Generated-PDF round trip

The first page of the generated PDF was rasterized and visually inspected. Myanmar glyphs were rendered, but the page itself contained visible shaping/substitution damage. Parsing that generated PDF back to text independently confirmed cluster corruption:

- `သတ်ဖြတ်သူ` became `သတ်ဖတြ်သူ`;
- `ပြန်လည်` became `ပနြ်လည်`;
- `ခြင်း` became `ခငြ်း`;
- `အခြေခံ` became `အခြခေံ`.

The rasterized page also clipped a long source-path header horizontally. On re-reading, the extracted TXT contained both the writer’s body metadata (`Source:` / `Pages:`) and the Parser’s newly added `# Source:` / `# Pages:` headers, so round-trip headers are not identical either.

This establishes a generated-PDF Burmese shaping/encoding defect, not merely a text-extraction inconvenience. The generated file must not be described as production-reliable or as a lossless searchable PDF.

### 4.2 OCR probe

Two stages were necessary to make this a valid probe:

1. An initial synthetic PNG used an unregistered font and fell back to non-Myanmar glyph rendering. Its low-confidence garbage output was a **bad test fixture**, not a valid OCR measurement.
2. The bundled Padauk font was registered explicitly, the rendered PNG was visually verified as correct Myanmar script, and detailed OCR was run offline.

Input text:

```text
မြန်မာစာ စမ်းသပ်ခြင်း
နေကောင်းလား
```

Observed in **605 ms**:

| Recognized token | Confidence | Assessment |
|---|---:|---|
| `မြန်မာစာ` | 88 | Correct |
| `စမ်းသပ်ခြင်း` | 95 | Correct |
| `နေကောင်လား` | 41 | Dropped `သ` from `ကောင်း` |
| Two stray `ု` tokens | 0 | False dependent-mark emissions |

Overall reported confidence was **44**. This establishes that the offline lane runs and can recognize clean Burmese words; it does not establish corpus-level accuracy. The newer snapshot’s external OCR backend was not benchmarked because its executable/data were not installed.

### 4.3 Resource-map audit

Across the integrated and newer evidence directories, the review confirmed:

- 8,207 cipher-map entries;
- 22 bundled legacy subset profiles in the newer resources;
- 11 draft ZawCode profiles (present as rule/draft assets, with routing tests still open);
- 118 Zawgyi-to-Unicode conversion rules;
- roughly 7.4 MB of pooled keyboard/font evidence;
- 40 PUA font glyph-dump resources.

Map size is evidence of engineering investment and domain coverage effort, not a correctness percentage.

### 4.4 Architectural boundaries confirmed by code inspection

- `B.Parser/convert.js` serializes public conversion calls.
- `B.Parser/architecture/@core` owns input preparation, PDF/DOCX/OCR handling, CMap/font/legacy decoding, and finalized-page spooling.
- `B.Parser/architecture/@rule` owns resource/page evidence and lane decisions.
- `B.Parser/architecture/@postprocess` owns finishing order, cleanup, structural scans, Engine binding, and separate repair utilities.
- `B.Parser/architecture/@output` and `requested.js` own TXT/DOCX/PDF result writing.
- Vector/POS automatic repair is not part of the normal conversion loop; the POS scanner is an advisory reviewer of finished text.
- The newer PDF reader supports prepared **Flate** streams and reads the raw container/object structures; general PDF compression, encryption, and cross-reference edge cases require preparation or are unsupported.
- Top-level result collection and some newer raw-container reads mean that not every path is constant-memory despite streaming writers and page spooling.

## 5. Release and governance checks

- Repository visibility is **private**.
- Root `LICENSE` is proprietary; the newer root license explicitly supersedes older Apache text.
- `B.Parser/package.json` still contains stale MIT metadata. Align packaging with the governing license before release.
- Editable-package tooling in the newer snapshot emitted deprecation warnings for TOML metadata and did not automatically discover `resources.maps_data` as a package. A built wheel should be inspected/tested before calling packaging complete.
- Confirm permissions and attribution for bundled fonts, OCR artifacts, dictionaries, corpora, and font-derived evidence before publishing.

## 6. External landscape checked for claim accuracy

These sources were consulted only to prevent overclaiming and to suggest future benchmark/comparison targets:

1. mySpellChecker — rule-based and ML Burmese checking, segmentation/POS, and specialized grammar checkers: <https://github.com/thettwe/myspellchecker>
2. Lingvanex Myanmar grammar checker — existing commercial online grammar-checking claim: <https://lingvanex.com/services/grammar-checker-myanmar/>
3. Hashyz/MyanmarSpellChecker — offline Myanmar Word/Excel grammar and style checking: <https://github.com/Hashyz/MyanmarSpellChecker>
4. myPOS — manually segmented and POS-tagged Burmese corpus: <https://github.com/ye-kyaw-thu/myPOS>
5. `burmesenlp` — rule-based segmentation, POS, phrase/clause processing and evaluations: <https://github.com/aungthuhein2005/burmesenlp>
6. Other public segmentation/POS baselines for later benchmark design: <https://github.com/LinKhantAkaAisai/Shwe-Myanmar-Natural_Language_Processing_Model> and <https://github.com/rayleigh-sky/Burmese_Word_Tagger_And_Segmentator>
7. Emergent Ventures program page — funding framing and application policy: <https://www.mercatus.org/emergent-ventures>

None of these external tools was benchmarked in this review. They are evidence against blanket “no Burmese grammar module exists” claims, not measurements of relative quality.

## 7. Bottom-line verification assessment

- **Segmentation:** internally complete over the bundled canonical syllable inventory and fast on tested text; external coverage is not yet adequate for common kinzi examples or a general accuracy claim.
- **Lexical/POS processing:** useful deterministic baseline with large explicit resources and preserved ambiguity; greedy longest match and missing contextual candidates limit grammatical use.
- **Document recovery:** strong custom architecture and successful real 100-page Zawgyi conversion; DOCX font-evidence guards, ZawCode/legacy edge routes, complex layout, and PDF output text maps need completion.
- **OCR:** functional offline lane in the integrated snapshot; needs representative accuracy benchmarking and Myanmar-aware post-processing.
- **Grammar:** the drafted rules are not implemented as a complete runtime. The seven-template structural prototype is a real, conservative starting point, and the rule-execution layer is the principal unfinished milestone.
