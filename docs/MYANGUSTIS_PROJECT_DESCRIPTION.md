# Myangustis — Project Description and Technical Brief

**Project:** Myangustis  
**Creator:** Kaung Myat Thu  
**Technical review date:** 12 December 2026  
**Scope:** The Burmese Engine, the document Parser, their shared linguistic resources, and the planned Burmese grammar engine. Website hosting, scraper, proofreading/translation products, and remote service queues are outside this description.

> **Status in one sentence:** Myangustis is a working deterministic Burmese text-infrastructure prototype with tested syllable/lexical analysis and real legacy-document conversion, plus an early structural prototype for a future Burmese grammar engine; it is not yet a finished grammar checker or a uniformly validated production release.

---

## 1. Core project description

Myangustis is Burmese language infrastructure built around a practical problem: much of Myanmar’s written knowledge is difficult for software to read, search, analyze, or check. Burmese does not mark every word boundary with spaces. Its script combines consonants, medials, vowels, tone marks, final-consonant forms, and stacked characters into syllable clusters. In addition, real documents are divided across Unicode, Zawgyi, older font-specific encodings, inconsistent character order, broken PDF font maps, and scanned pages. A tool that accepts only clean Unicode text misses a large part of the material people actually possess.

The project addresses that full path through two connected systems:

1. **The Engine** normalizes Myanmar script, segments continuous Burmese into syllables, assigns compact syllable identifiers, groups syllables through longest-match lexical lookup, and attaches candidate part-of-speech and grammatical-category labels without prematurely discarding ambiguity.
2. **The Parser** recovers text from PDF, DOCX, and image-based inputs. It reads page structure and each font resource’s own mapping evidence, handles curated legacy-font profiles, makes one encoding/conversion decision per page, normalizes Myanmar character order, optionally recognizes image-only content, and writes plain text, DOCX, or PDF with diagnostic reports.

The planned third stage is a **Burmese grammar engine**. Its purpose is not merely to check whether individual words exist in a dictionary. It is to analyze how Burmese sentences are built: verb-final structure, noun and verb units, **wibat** (ဝိဘတ်) roles, **pyitsi** (ပစ္စည်း) particles and suffixes, **thanbanda** (သမ္ဗန္ဓ) connectors, dependent and independent clauses, sentence types, register, and word order. That structural representation is the foundation needed for reliable grammatical explanation and, later, conservative grammar diagnostics.

The core linguistic design is **rule-based, lexicon-driven, deterministic, and inspectable**. It does not ask a generative model to guess fluent Burmese or silently rewrite a sentence. Normalization, syllable acceptance, lexical paths, document-encoding decisions, and grammar-template candidates arise from explicit tables, precompiled graphs, and grammatical rules. Optical character recognition is a separate input-recognition lane for images; it is not the mechanism used for segmentation or grammar.

### The public-interest purpose

Myangustis is intended to make Burmese materials more searchable, reusable, accessible, and analyzable. Potential beneficiaries include students and teachers, writers and editors, libraries and archives, researchers, civic organizations, and developers building Burmese-language tools. The same infrastructure can help unlock textbooks, literature, public records, and older digital documents whose text is currently trapped in nonstandard fonts or unusable PDF text layers.

Its computational model also matters for accessibility. The core engine is designed for ordinary CPUs, local processing, streaming interfaces, and precomputed linguistic resources rather than GPU inference or paid per-token calls. That makes low-cost, offline, privacy-preserving deployment a realistic goal for low-bandwidth environments.

---

## 2. What makes the project distinctive

Existing Burmese segmenters, POS resources, spelling tools, and grammar-checking offerings already exist. For example, mySpellChecker describes multiple specialized grammar checkers [1](https://github.com/thettwe/myspellchecker), Lingvanex offers an online Myanmar grammar checker [2](https://lingvanex.com/services/grammar-checker-myanmar/), and MyanmarSpellChecker provides offline grammar rules and formal-style checking [3](https://github.com/Hashyz/MyanmarSpellChecker). Therefore, **“the first Burmese grammar tool” is not a defensible claim**.

Myangustis’s stronger distinction is the intended **depth and continuity of one deterministic pipeline**:

```text
Difficult source document
  → font/resource-specific recovery
  → standardized Unicode Myanmar text
  → validated syllable graph traversal
  → multi-syllable lexical and grammatical candidates
  → explicit noun/verb units, marker roles, clauses, and sentence structure
  → explainable diagnostics with evidence and abstention when unresolved
```

The project’s novelty should be stated in terms of that combination and evaluated feature by feature:

- recovery of Burmese text from documents with missing, misleading, subset-specific, or legacy font mappings;
- separation of PDF glyph codes, character slots, glyph IDs, and Unicode output rather than assuming that a font name or one global substitution table is sufficient;
- one page-level conversion decision with resource-local decoding underneath it;
- reversible, inspectable linguistic stages in which raw alternatives and unresolved evidence remain visible;
- a planned structural grammar engine based on Burmese grammatical categories and explainable rule references, integrated with the document-recovery layer;
- conservative behavior when evidence is incomplete: retain candidates or original text rather than inventing a confident correction.

A “first” claim should only be used later if a documented comparison establishes a precise category—for example, a defined public benchmark for end-to-end legacy-document recovery plus explainable Burmese sentence-role parsing.

---

## 3. The Burmese Engine

### 3.1 Processing pipeline

```text
Input text
  1. Unicode and lookalike normalization
  2. Internal syllable-symbol mapping and non-Burmese block protection
  3. Forward syllable-graph walk + reverse suffix validation
  4. Syllable stream and compact syllable IDs
  5. Multi-syllable POS graph walk (longest valid lexical path)
  6. Number, punctuation, boundary, and fallback classification
  7. Candidate-preserving resolution stage
  8. Syllable, positional, POS, or experimental grammar-template output
```

Stages 1–4 provide **syllable segmentation**. Stages 5–7 provide **dictionary-based lexical word grouping and candidate POS tagging**. Stage 8 includes the early grammar-template prototype in the newer research snapshot. Syllable boundaries and word boundaries are deliberately different layers: a Burmese word can contain one or many syllables, and spaces in Burmese writing do not reliably equal word boundaries.

### 3.2 Normalization and script protection

Before segmentation, the Engine applies Unicode NFC normalization and project-specific Myanmar cleanup:

- removal of defined glue/control characters used internally;
- correction of documented lookalike or “imposter” sequences;
- ordering and deduplication of dependent marks according to syllable-slot priority;
- mapping between public Burmese surfaces and a compact internal symbol representation;
- grouping of non-Burmese runs so they do not become false syllable roots.

The newer snapshot is authoritative for this layer. It preserves mixed input such as English words, ASCII digits, non-BMP characters, and Burmese text in the same stream. For example:

```text
Input:     Hello မြန်မာစာ 123
Syllables: Hello  မြန်  မာ  စာ  123
POS view:  Hello{F}  မြန်မာ{n}  စာ{n,p}  123{count}
```

The older integrated direct-engine path corrupts a mixed Latin run, although its Parser protects regional/non-Myanmar runs during document processing. Consolidating the newer normalization behavior into the integrated release is therefore a required convergence task.

### 3.3 Syllable graph: forward acceptance plus reverse confirmation

The segmenter is not a simple “break before every consonant” rule. Such a rule fails because a consonant can be the root of a new syllable or part of the preceding syllable—as a final consonant, stacked consonant, or part of a lexicalized cluster.

Myangustis uses two coordinated prebuilt structures:

1. **Forward syllable graph.** Starting at a recognized base or standalone form, the walker follows permitted ordered steps of medials, vowels, tone/final marks, virama/stacking sequences, and terminal transitions.
2. **Reverse suffix table.** When the forward walk reaches a candidate carrying an identifier, the accumulated suffix is checked backwards against the roots allowed for that suffix. Only a root–suffix combination confirmed by this reverse lookup advances the last safe boundary.

The walker remembers the **last complete valid position**, rather than assuming that the furthest character read is valid. It emits that longest confirmed syllable and resumes immediately after it. If no complete cluster is confirmed, the current character is emitted safely and processing continues.

Each canonical syllable maps to a compact internal ID consisting of its internal root symbol and a suffix identifier, with special IDs for defined standalone signs. These IDs make multi-syllable lexical lookup independent of variable-length Unicode cluster strings.

#### Verified scale and internal consistency

The linguistic source contains two syllable sections:

| Section | Entries |
|---|---:|
| Burmese | 2,483 |
| Pali | 734 |
| **Total entries** | **3,217** |
| **Unique canonical surfaces** | **3,171** |

A full pass over all 3,171 unique canonical forms through the newer public Engine path produced:

- **3,159 exact single-syllable round trips**;
- **12 single-syllable outputs with a normalized surface form**;
- **0 split canonical syllables**;
- about **106 ms** for the complete batch in the review environment.

This is strong evidence that the compiled graph represents its own inventory consistently. It is **not** an external accuracy score. A high-frequency word can still fail if its syllable is absent from the source inventory.

For example, both snapshots currently produce:

```text
မင်္ဂလာပါ → မ  င်္ဂ  လာ  ပါ   (incorrect)
သင်္ကေတ   → သ  င်္ကေ  တ       (incorrect)
```

Direct inspection confirmed that neither `မင်္ဂ` nor `သင်္` occurs in the canonical syllable source. This pinpoints a lexical-inventory coverage gap and gives the project a concrete next task: build a frequency-weighted kinzi, Pali, stacked-consonant, loanword, and colloquial coverage suite rather than relying only on internal round trips.

### 3.4 From syllables to lexical words and POS candidates

After syllable segmentation, each syllable is mapped to its internal ID and walked through a separate POS graph. The POS walker follows sequences of syllable IDs and retains the last valid terminal path, enabling multi-syllable words to be recognized in continuous, unspaced text.

Examples verified in the newer snapshot:

| Input | Syllable output | Lexical/POS output |
|---|---|---|
| `နေကောင်းလား` | `နေ  ကောင်း  လား` | `နေကောင်း{v}  လား{n,p}` |
| `မြန်မာနိုင်ငံ` | `မြန်  မာ  နိုင်  ငံ` | `မြန်မာနိုင်ငံ{n}` |
| `သူသည်စာအုပ်ကိုဖတ်သည်။` | `သူ  သည်  စာ  အုပ်  ကို  ဖတ်  သည်  ။` | `သူ{n,p,pn}  သည်{w,p,pn}  စာအုပ်{n}  ကို{w,p}  ဖတ်သည်{v}  ။<eos>` |
| `၂၀၂၆ ခုနှစ် ဒီဇင်ဘာ ၁၂ ရက်` | `၂၀၂၆  ခု  နှစ်  ဒီ  ဇင်  ဘာ  ၁၂  ရက်` | `၂၀၂၆{year}  ခုနှစ်{n}  ဒီဇင်ဘာ{n}  ၁၂{count}  ရက်{n,p}` |

The lexical source currently has **30,366 category assignments** across eight POS categories plus split metadata:

| Category | Code | Assignments | Function |
|---|---|---:|---|
| Noun | `n` | 16,588 | Nominal roots and compounds |
| Verb | `v` | 10,010 | Verbal forms, including stored inflected units |
| Adverb | `av` | 2,180 | Adverbial forms |
| Adjective | `aj` | 635 | Adjectival forms |
| Particle / pyitsi | `p` | 358 | Classifiers, suffixes, auxiliaries, question/final particles, and related forms |
| Conjunction / thanbanda | `cn` | 152 | Clause and sentence connectors |
| Wibat | `w` | 88 | Nominal relational markers and verbal tense/mood markers |
| Pronoun | `pn` | 33 | Pronominal forms |
| Split metadata | — | 322 | Lexical splitting support data; not a POS category |

A form may occur in more than one category, so assignments are not the same as unique dictionary headwords. The prebuilt POS graph has **1,907 root IDs**, and the cache manifest records **zero excluded POS entries**. A clean offline rebuild in the review reproduced all five shipped graph/mapping artifacts exactly, including the POS graph.

#### Important limitation

This stage is **lexical and longest-match based**, not yet a contextual word segmenter or contextual POS disambiguator. For example, in `ကျွန်တော်မနက်ဖြန်ကျောင်းသွားမယ်။`, the current lexical graph labels `သွား` as `{n,p}` rather than supplying the verb candidate needed by that sentence. Stored forms such as `ဖတ်သည်{v}` can also span a verb and its sentence marker as one lexical unit. The future grammar runtime therefore needs a token/lattice representation that can reconsider boundaries and candidates instead of treating the first longest match as irreversible truth.

### 3.5 Numbers, punctuation, and sentence boundaries

Dedicated deterministic classifiers handle non-lexical tokens:

- **Telephone numbers:** beginning with `09` or `၀၉`, with 8–11 digits;
- **Exact dates:** three numeric groups separated by a supported date separator;
- **Years:** four-digit values in the configured Myanmar-era range 1200–1400 or Gregorian range 1900–2100;
- **Address-like numbers:** numeric forms containing `/`;
- **General counts:** other numeric forms;
- **Punctuation and `။`:** punctuation or end-of-sentence markers rather than lexical words.

For streaming efficiency, the ordinary POS holder can batch up to two Burmese full stops into one output unit. The experimental grammar layer correctly re-splits those units at every `။` so that sentences are analyzed individually.

The Engine retains a **5 MiB UTF-8 line buffer limit**. Overflow currently discards the accumulated overlong line content and resumes with the retained tail. Callers should supply manageable lines, and a production release should replace silent prefix loss with explicit chunking or a clear overflow diagnostic.

### 3.6 Candidate-preserving resolution and output contracts

The active POS bridge is intentionally conservative. It preserves the dictionary’s candidate array and attaches token metadata such as position, syllable IDs, ambiguity, and line boundary. Its only active lexical collapse is an owner-defined special case: a token with **exactly** the two candidates `n` and `v` becomes the dual label `rbvn`. It does not currently run the broader grammar classifiers to retag words.

The project has four useful output views across its two snapshots:

1. **Formatted syllable lines:** human-readable syllables separated by a defined delimiter.
2. **Positional syllable counts:** an initial Burmese base plus the number of following characters to consume for each syllable. These counts are measured against **normalized Engine output**, not raw caller offsets. This view is verified in the integrated snapshot.
3. **Aligned POS views:** a syllable view and a parallel surface-plus-candidate-tag view.
4. **Experimental template reports:** sentence-level structural candidates and unresolved evidence, verified in the newer snapshot.

Normal in-process Engine calls accept text and stream results without writing caller text to output files. Tree building is deliberately separate from runtime: the Engine refuses missing or tampered prebuilt graphs rather than silently constructing unverified data. SHA-256 manifests protect graph integrity, and tests confirm that the graph source fingerprint corresponds to the lexical master.

### 3.7 Engine directory coverage

| Area | Responsibility | Current status |
|---|---|---|
| Entry and in-process API | Validate text requests and stream syllable, POS, or template results | Working; snapshot contracts need consolidation |
| `MonoSyllabism/generators` | Input preparation, line/full-stop holders, syllable-ID mappings, line formatting | Working |
| `MonoSyllabism/map` | Canonical normalization, lookalike handling, internal surface mapping, character classes | Newer snapshot is authoritative |
| `MonoSyllabism/main/grapheme` | Graph loading, integrity checks, forward/reverse syllable walks, POS walk | Working |
| `MonoSyllabism/main/phoneme` | Syllable lexer, POS tagger, numeric classification | Working lexical baseline |
| `MonoSyllabism/graph` | Explicit offline construction of syllable, reverse, reference, and POS graphs | Working in newer snapshot; clean rebuild verified |
| `MonoSyllabism/utilities` | Streaming buffers, UTF-safe text handling, token/line formatters | Working; newer snapshot has stronger mixed-script safety |
| Active lexical bridge | Preserve candidates and apply the narrow `n`+`v` → `rbvn` rule | Working; not contextual disambiguation |
| Grammar knowledge and drafted structure rules | Programmatic Burmese grammar inventory for POS, particles, clauses, and sentences | Specification/prototype assets, not an implemented grammar runtime |
| Experimental template runtime | Seven sentence-template probes with evidence-preserving bindings | Early working prototype in newer snapshot |
| Secure data and cache manifests | Protected master resources and verified prebuilt graphs | Working |
| Diagnostics/debug tooling | Aligned intermediate views and operational logging | Development support; not a public grammar feature |

---

## 4. The document Parser

### 4.1 Purpose and end-to-end flow

The Parser converts real-world Myanmar documents into normalized, reusable Unicode text. It accepts PDF, DOCX, and supported image inputs and writes `.txt`, `.docx`, or `.pdf`.

```text
Validate and cap input
  → land/prepare container
  → discover document/page/font instructions
  → decode each font resource using its own evidence
  → select one finishing lane per page
  → Myanmar order, conversion, and cleanup
  → merge OCR only where image-only content requires it
  → create a lightweight marked-up page model
  → write TXT / DOCX / PDF and diagnostic reports
```

The Parser is a **text and semantic-markup converter**, not a guaranteed visual facsimile engine. Coordinates and font sizes are used to reconstruct reading lines and infer headings, bold, and italic text. By default, detailed coordinates are then discarded and outputs are regenerated with clean typography.

### 4.2 Input validation and preparation

The input layer enforces caller-appropriate size and structural limits before deep parsing:

- signature-based PDF, DOCX, and image validation rather than trusting a filename extension;
- bounded input bytes, page/chunk counts, extracted text characters, PDF objects, decompressed streams, CMap sizes, DOCX members, and OCR pixels;
- streamed landing of input into a temporary workspace in the integrated snapshot;
- PDF preparation that expands object streams and handles supported restriction-only/empty-password encryption before the custom object reader runs;
- explicit rejection when a PDF still requires an unavailable password or uses unsupported structures;
- DOCX ZIP validation against excessive entry counts, member sizes, total expansion, and compression ratios.

Representative built-in guards include a 250,000 PDF-object default, a 128 MiB decompressed-stream default, bounded CMap ranges and total entries, and a 25-million-pixel OCR render cap. Limits vary by caller profile and configuration; they are safeguards, not claims that every document below the cap can be decoded correctly.

The implementation lines currently differ in memory behavior. The integrated snapshot has file-backed PDF object access and disk-spooled page text, while the newer snapshot reads the raw PDF container before walking pages. In addition, the top-level convenience conversion collects final page results. It is therefore accurate to describe the Parser as **stream-oriented with bounded resources and page-level processing**, but not yet as a universally constant-memory pipeline.

### 4.3 PDF object, page, and content interpretation

The Parser contains its own PDF lexical/object and page-processing machinery rather than relying only on a generic text dump:

- lexes PDF names, numbers, strings, hex bytes, arrays, dictionaries, references, and streams;
- resolves the catalog and ordered page tree with cycle and page-count guards;
- reads page geometry, inherited resources, font chains, content references, and image declarations;
- walks page content operators in sequence so the active font selected by `Tf` is applied to subsequent text-showing operations;
- uses text positioning and geometry to assemble pieces into reading lines;
- distinguishes true image-only pages from ordinary pages that contain a logo or illustration alongside valid text;
- retains warnings for unresolved mappings, mixed resource types, visual-order uncertainty, and suspicious recovery.

This resource-aware approach is central to the project: two PDF resources can share a display font name while using different character slots or subset mappings, and Latin and Myanmar resources can coexist on the same page.

### 4.4 Per-resource font and legacy-encoding recovery

Font decoding proceeds from the resource’s own evidence rather than a single document-wide replacement alphabet. Depending on the resource, the decoder can use:

1. the PDF `/ToUnicode` CMap, including source-code widths, `bfchar`, scalar/array `bfrange`, surrogate pairs, and multi-character mappings;
2. simple PDF encodings and `/Differences` to map PDF codes to physical character slots;
3. embedded TrueType/OpenType `cmap` information and reverse shaping/GSUB evidence where available;
4. CID-to-GID information and detection of contradictory or blanked/decoy mappings;
5. exact subset profiles keyed by resource evidence such as font digest, mapping digest, base name, character range, and encoding shape;
6. curated WinInnwa and Ayar-family code pages, including observed multi-character legacy glyphs;
7. pooled physical-key/glyph evidence and narrow visual-Unicode glyph matching;
8. a sidecar cipher map for related documents whose own mapping was blanked.

The resource evidence base includes, among other assets:

- 8,207 sidecar cipher entries;
- 118 ordered Zawgyi-to-Unicode conversion rules;
- 11 Ayar raw-byte profiles and two principal WinInnwa raw-byte profiles in the integrated map set;
- 22 legacy subset profiles in the newer bundled resource set;
- 40 PUA font glyph-dump resources;
- separate inventories for Myanmar bases/marks, impossible structural pairs, homoglyphs, legacy font names, and visual-glyph witnesses.

These numbers describe available evidence assets, **not** a guarantee that every listed font or unresolved slot is production-complete. Unresolved legacy slots are deliberately preserved or flagged for review rather than assigned an invented Burmese meaning.

### 4.5 One judgement per page

The Parser separates **deciding how to read a page** from **executing that reading**:

1. An instruction/stem pass inspects page and font dictionaries before page text is decoded. It chooses the broad `font-cmap` or `legacy` parsing route, with guards for CID Unicode and CID Zawgyi resources and explicit source overrides.
2. The selected decoders execute without re-deciding the page from a competing score or borrowing another resource’s map.
3. Page finishing examines Myanmar mark alignment and a narrow ZawCode reorder candidate to choose the finishing action:
   - aligned/pass-through Unicode;
   - Rabbit Zawgyi-to-Unicode conversion;
   - ZawCode ordering;
   - legacy ordering/pass-through;
   - retained/flagged uncertain text.

This “one judgement, then execution” separation is a strong architectural principle. It prevents individual font decoders from silently changing the page’s interpretation halfway through extraction.

The 100-page bundled Zawgyi sample verifies the main Rabbit route in both snapshots. ZawCode and some legacy routing cases are **not yet uniformly verified**: relevant tests are skipped in the integrated snapshot and seven DOCX/ZawCode/legacy routing expectations fail in the newer snapshot. ZawCode should therefore be presented as partial/experimental support, not as a solved general lane.

### 4.6 Unicode ordering and post-processing

After decoding and page-lane selection, the finishing layer applies Myanmar-specific textual normalization:

- medials precede pre-base `ေ`, followed by vowel signs, `ံ`, `်`, `့`, and `း` in the defined modern syllable order;
- visual-order legacy/Zawgyi sequences are converted or rearranged before Unicode cleanup;
- known lookalikes and documented imposter forms are corrected only in the lane that owns that transformation;
- selected homoglyphs and glued number cases are handled conservatively;
- regional/non-Myanmar runs are protected from Myanmar-only reorder rules;
- already-valid Unicode is not supposed to be rewritten merely because a heuristic could produce another reading.

Two different scans exist and should not be confused:

1. **Structural character scan:** detects orphan marks, impossible mark pairs, mark-only tokens, extreme repetition, digits embedded between Myanmar letters, and incomplete virama stacking.
2. **Advisory Engine-POS scan:** passes finished lines through the Engine and records fallback/unknown contexts with page and line references for human review.

The POS scan does **not** prove that a flagged name or loanword is wrong, and a clean scan does not prove that a conversion is right. It is an advisory sidecar, not the out-of-scope proofreading product and not an automatic grammar corrector.

### 4.7 DOCX extraction

The DOCX lane reads the package’s document XML and relationships, preserves paragraph/run text and supported style cues, collects font evidence, and extracts embedded pictures for optional OCR. Paragraphs are processed in chunks of 80 for shared finishing; these chunks are **processing units, not original document pages**.

Encoding conversion is guarded by explicit source selection or reliable font evidence. Unknown, theme-based, or mixed font evidence should leave text unconverted rather than claiming Zawgyi with insufficient support. The newer test suite currently exposes three failures in this guard, and the integrated PDF→DOCX→text probe passed its Unicode text through as `UNKNOWN` chunks. DOCX text recovery works, but font-evidence classification needs repair before strong claims about automatic DOCX encoding detection.

### 4.8 OCR lane

OCR is a side lane for content that has no usable text layer:

- a bare supported image becomes a one-page OCR job;
- a PDF page qualifies for automatic OCR only when it carries an image and has fewer than eight trimmed extractable text characters;
- DOCX images can be recognized and substituted for internal image placeholders;
- PDF recognition renders the complete visible page or a requested region, respecting rotation, page scale, clipping, and the pixel cap;
- OCR failure is logged and leaves the original page intact rather than failing an otherwise valid text conversion.

The integrated snapshot bundles a Myanmar OCR model and local runtime. An offline smoke test successfully recognized clear rendered words (`မြန်မာစာ` and `စမ်းသပ်ခြင်း`, with reported word confidences of 88 and 95), but also dropped a character in `နေကောင်းလား` and emitted stray vowel marks. The newer snapshot expects an external OCR executable and Myanmar data, which were not installed in the review environment.

OCR is therefore **operational but unbenchmarked for production accuracy**. A scanned-document release needs a representative character/word-error-rate evaluation across fonts, resolutions, page skew, columns, and mixed Burmese–English pages.

### 4.9 Experimental vector/raster recovery

The Parser also contains contour, raster-mask, SVG line-frame, and voting modules intended to compare uncertain text against original glyph shapes. Their intended role is a separate recovery stage after initial parsing and scanning: retain original PDF provenance, request only flagged page/line regions, compare shape evidence, and keep the original line when the match is ambiguous.

This PDF-to-SVG/vector-repair loop is **not wired into the normal conversion pipeline today**. Frame-preservation utilities have tests, while several exporter/recovery tests require optional tools and remain skipped. These modules should be described as recovery research prototypes, not as an automatic repair feature already delivered to users.

### 4.10 Output model and writers

Parsed pages converge on a small markup vocabulary:

- `<h1>` and `<h2>` for inferred headings;
- `<b>` and `<i>` for supported emphasis;
- single line breaks and blank-line paragraph boundaries.

The writers then produce:

- **TXT:** plain text with source/detection headers and explicit page/chunk markers;
- **DOCX:** reflowed paragraphs with embedded-font role assignments and page breaks; the newer snapshot also retains an opt-in coordinate-positioned layout writer;
- **PDF:** newly typeset pages using Burmese and Latin font roles, page numbers, and optional optimization/linearization.

TXT and DOCX are currently the safer machine-readable deliverables. In the real PDF→PDF probe, raster inspection of the generated page showed visible Burmese shaping/substitution errors, and extracting its new text layer also corrupted several medial/vowel clusters. A long source-path header clipped horizontally as well. Burmese PDF output therefore needs writer/shaping repair before production use. Complex multi-column ordering, overprinting, repeated headers/footers, and exact visual reproduction are also not fully verified.

### 4.11 Parser directory coverage

| Area | Responsibility | Current status |
|---|---|---|
| Public conversion door | Accept path/bytes/stream, serialize conversion, connect input → parse → writer | Working |
| Entry, limits, validators, preparation | Type checks, resource caps, temporary files, PDF expansion/decryption, DOCX validation | Working with documented format constraints |
| PDF values, objects, runtime lexer/writer | Low-level PDF syntax, random-access/scanned objects, stream handling | Working for prepared/supported PDFs |
| Page instructions and content | Page tree, geometry, resources, operator walking, line assembly, image detection | Working baseline; complex layout remains open |
| Font CMaps and embedded fonts | `/ToUnicode`, simple encodings, TTF cmap/GSUB, CID/GID handling | Extensive tested baseline |
| Legacy resource decoding | WinInnwa/Ayar code pages, exact subset bridges, raw-byte and visual evidence | Working for covered profiles; unresolved slots/routes remain |
| Page judgement and finishing | One page-level lane decision, Rabbit conversion, Unicode/legacy ordering | Main Zawgyi/Unicode paths work; ZawCode/some legacy tests open |
| Beautify and cleanup | Modern mark order, lookalikes, homoglyphs, protected runs | Working with known edge cases |
| Structural and POS scans | Damage heuristics and page/line unknown-context reports | Advisory only |
| DOCX extraction | Safe archive reading, paragraphs/runs/styles, font evidence, embedded images | Working text lane; font-evidence failures open |
| OCR and page/region rendering | Bare images, image-only PDF pages, DOCX pictures | Functional; accuracy and optional-backend coverage open |
| Vector/raster/SVG recovery | Shape comparison and source-line recovery experiments | Separate prototype, not normal pipeline |
| Output markup and writers | TXT, reflowed/positioned DOCX, regenerated PDF | Working outputs; PDF text-layer fidelity needs repair |
| Evidence maps, provenance, lane logs | Conversion tables, checkpoints, warnings, counts, change previews | Working diagnostic foundation |
| Interoperability contract | Common job/result representation for callers | Working boundary; service deployment itself is out of scope |

---

## 5. Future module: the Burmese grammar engine

### 5.1 The correct description of the current grammar work

The repository contains a broad Burmese grammar inventory drafted directly in programming code. Its subjects include:

- noun, pronoun, adjective, adverb, and verb behavior;
- gender, number, classifiers, tense/aspect, and verb-unit particles;
- nominal and verbal **wibat** categories and ambiguous marker forms;
- **pyitsi** particles and word-changing suffixes;
- **thanbanda** clause and sentence connectors;
- simple, compound, dependent, independent, and nested clauses;
- noun, adjective, and adverb clause functions;
- statement, question, negation, imperative, request, optative, and related sentence types;
- Burmese word order, omitted subjects/objects, topics, phrases, and analysis procedures;
- formal/literary (`LSE`) and colloquial/spoken (`LSN`) style mappings.

**These rule files are programmatic specifications and drafts, not an implemented grammar engine.** They should not be cited as proof that the Engine already checks grammar. Some tables also retain empty slots or unresolved alternatives, so a formal rule-completeness audit is still needed.

The genuine executable foundation for the future module is the newer **seven-template structural prototype**. Development is currently blocked at the **rule-implementation/execution layer**: turning the drafted grammatical knowledge and templates into a complete runtime that can bind, compare, and validate all permitted structures without losing ambiguity.

The project’s central remaining build is therefore clear: **implement the full accepted rule inventory in the runtime**. For a funder, “done” should mean that every accepted rule is executable and reachable, has positive/negative/ambiguous regression cases, and passes independent linguistic evaluation—not merely that rule constants exist in the repository.

### 5.2 Design principles already present in the prototype

The newer prototype has several properties worth preserving:

1. **Sentence-level splitting:** analysis occurs at each Burmese full stop, and incomplete final text is marked incomplete.
2. **Register/style evidence:** known particle candidates are scanned from the sentence ending inward to select `LSE`, `LSN`, or unresolved style without treating shared forms as decisive.
3. **Verb-headed nesting:** noun units can sit under a sentence-level verb root, reflecting Burmese verb-final structure rather than forcing English subject–verb–object templates.
4. **Candidate preservation:** raw POS alternatives remain attached to every piece of evidence; the analyzer does not rewrite the dictionary tags to force a match.
5. **Conditional unknown-name spans:** marker-bounded unknown tokens can remain one conditional noun-unit candidate instead of being fragmented and falsely relabeled.
6. **Comparable-path filtering:** a candidate noun span is rejected when a strictly fuller binding with the same verb unit proves that it crosses a selected grammatical marker; incomparable alternatives remain available.
7. **Bounded search:** the current complex-role probe caps sentence length and search attempts/results so ambiguous input cannot trigger uncontrolled backtracking.
8. **Explicit status:** outputs distinguish `possible`, `matched` in an isolated probe, `pending_fallback`, `unresolved`, and `not_implemented`.
9. **No premature correction:** structural candidates and marker evidence are not presented as confirmed semantics or grammar-error verdicts.

### 5.3 The seven declared templates

| Template | Intended structure | What is implemented now |
|---|---|---|
| `msp-01` | Verb-headed sentence unit | An isolated head-only probe can bind a verb root and listed verb-family modifiers; the public sentence runtime keeps the one-sided fallback `pending_fallback` until the fuller stage exists |
| `msp-02` | Noun-only tail ending at punctuation | An isolated tail-only probe works; public fallback remains pending |
| `msp-03` | Noun unit + final verb (`N → V`) | Returns `possible` nested structural candidates under the verb root when all tokens are accounted for |
| `msp-04` | Locative noun unit + verb unit, including question forms | Inherits `msp-01`/`msp-03`; binds noun pieces, locative-marker evidence, and verb modifiers as structural candidates |
| `msp-05` | Noun-group sequence with defined `သာတည်း` / `တည်း` ending | Recognizes explicit ending evidence only; full noun-group and particle-slot parse remains unresolved |
| `msp-06` | Subject plus optional source, goal, instrument, and comitative/temporal roles before a verb unit | Generates bounded role-chain candidates, uses style-specific marker rules, preserves unknown proper-name spans, and filters comparable marker-crossing paths |
| `msp-07` | Fronted/topic noun structure (`N + N + V`) inheriting `msp-06` | Collects marker evidence for `outermost_N_is_TOPIC`; fronted topics and omitted markers are not parsed yet |

### 5.4 Verified grammar-prototype examples

For:

```text
ထမင်းဆိုင်မှာ စားမလား။
```

`msp-04` returns one `possible` candidate with:

- noun-unit candidate: `ထမင်းဆိုင်`;
- locative-marker evidence: `မှာ`;
- verb root: `စား`;
- verb-unit modifiers: `မ`, `လား`;
- style: `LSN`;
- ambiguity and unresolved noun/modifier roles still explicit.

For:

```text
ဦးဘသည် မန္တလေးမှ ရန်ကုန်သို့ မီးရထားဖြင့် ပြန်လာသည်။
```

`msp-06` selects `LSE` style and returns a four-role candidate:

| Role | Noun-unit candidate | Marker |
|---|---|---|
| Subject | `ဦးဘ` | `သည်` |
| Source | `မန္တလေး` | `မှ` |
| Goal | `ရန်ကုန်` | `သို့` |
| Instrument | `မီးရထား` | `ဖြင့်` |

For:

```text
ဦးဘက တစ်နာရီက ပြန်လာတယ်။
```

the prototype selects `LSN`, binds `ဦးဘ + က` as subject, and uses rule `MOR-02` to treat `တစ်နာရီ + က` as temporal rather than a place/source reading.

For:

```text
မန္တလေးမှ ဦးဘ ပြန်လာသည်။
```

`msp-07` deliberately remains `unresolved` and exposes marker evidence without pretending that fronted-topic parsing is complete.

#### Known boundary of the prototype

`MOR-02` recognizes a fixed list of time endings and otherwise defaults to place. In a direct probe of `ဦးဘက မနက်က ပြန်လာတယ်။`, the unlisted time expression `မနက် + က` was therefore classified as `place`. Conversely, `ဦးဘက မနက်တုန်းက ပြန်လာတယ်။` remained `unresolved`: `တုန်း` is in the rule’s time-ending list, but the lexical input does not supply the noun candidate needed to reach that rule. This is a concrete example of why lexical coverage, POS lattices, and grammar rules must be developed together.

### 5.5 From structural prototype to completed grammar engine

The following architecture provides a practical path through the layer where development is stuck.

#### Phase G1 — Consolidate the linguistic input contract

- Merge the newer normalization, number grouping, UTF-safe handling, and template runtime with the integrated positional/API behavior.
- Give every token stable source offsets and normalized-surface offsets.
- Replace a single irreversible longest-match token stream with a bounded **word/POS lattice** that retains alternative syllable/word segmentations and candidate tags.
- Separate lexical units from grammatical units so stored forms such as `ဖတ်သည်` can still expose verb + sentence-marker structure when a rule requires it.

**Exit evidence:** identical normalization across entry points; regression corpus for mixed script, kinzi, Pali, compounds, unknown names, and alternative word boundaries.

#### Phase G2 — Implement reusable unit parsers

Implement the drafted rules as composable parsers rather than unrelated sentence-specific checks:

- **Syllable/morphophoneme layer:** valid cluster structure and canonical variants;
- **Noun-unit layer:** compounds, pronouns, proper names, number + classifier, plural/gender/derivational suffixes, possessive and relational markers;
- **Verb-unit layer:** negation prefix, modal/aspect prefixes, main and serial verbs, auxiliaries, tense/mood markers, question and sentence-final particles;
- **Particle-role layer:** typed feature unification for `wibat`, `pyitsi`, word changers, and `thanbanda`, retaining all legal category paths.

**Exit evidence:** every unit rule has valid, invalid, and ambiguous examples; no parser mutates raw lexical evidence to make a unit fit.

#### Phase G3 — Implement the complete sentence and clause runtime

- Use chart parsing or memoized dynamic programming over the lattice so shared sub-analyses are computed once.
- Make the seven existing templates instances of one typed rule schema, then implement the remaining drafted templates and clause rules through that same engine.
- Add dependent/independent clause boundaries, noun/adjective/adverb clauses, nested clauses, connectors, omitted subjects/objects, fronted topics, and SOV/word-order constraints.
- Attach a rule ID, Burmese grammatical label, source span, and evidence trace to every derivation.
- Keep ambiguity packed where readings share structure; use deterministic rule priorities only where the grammar itself justifies them.

**Exit evidence:** complete rule-coverage matrix showing each drafted rule’s runtime handler and tests; bounded latency/memory on long ambiguous sentences.

#### Phase G4 — Add conservative grammar diagnostics

A **parser** and a **grammar checker** are different products. First the parser must find valid structures. Only then should the diagnostic layer report errors:

- missing or incompatible sentence-final/tense markers;
- malformed verb-unit particle order or incomplete negation frames;
- classifier/number and noun-unit disagreement;
- host–marker and case-role inconsistencies;
- mixed formal/colloquial register when the user selects a strict register mode;
- invalid clause connectors, nesting, or word order;
- incomplete structures for which no valid rule path exists.

A diagnostic should include the exact span, grammatical explanation in Burmese and optionally English, rule reference, candidate reading, and confidence/status. Ambiguous text should be marked for review rather than auto-rewritten. High-confidence suggestions can be offered separately from structural analysis.

**Exit evidence:** diagnostic precision and recall on reviewed error sentences, plus a false-alarm rate on clean literature, formal prose, colloquial writing, names, and Pali/loanword-heavy text.

#### Phase G5 — Independent validation and release

- Build a rights-cleared, human-annotated benchmark with at least two fluent reviewers and adjudication for disagreements.
- Report syllable boundary F1, word boundary F1, POS accuracy, noun/verb-unit span F1, role-label F1, full-parse rate, abstention rate, diagnostic precision/recall, false alarms on clean text, latency, and memory.
- Compare against existing Burmese tools on the tasks they actually support; do not use a single self-selected accuracy number.
- Publish rule documentation, example analyses, known limitations, and a stable versioned schema.

---

## 6. Integrated engineering roadmap

The grammar work should not conceal the foundation repairs needed for it to succeed.

| Milestone | Deliverable | Why it matters |
|---|---|---|
| **M1. Converge the snapshots** | One tested release combining newer normalization/graph/template advances with integrated positional output, file-backed PDF handling, and bundled OCR | Today’s strongest capabilities are split across two snapshots |
| **M2. Close segmenter coverage gaps** | Frequency-reviewed kinzi/Pali/stacked/loanword inventory and independent syllable/word gold benchmarks | Grammar cannot be reliable on top of `မင်္ဂလာပါ`-level segmentation gaps |
| **M3. Replace greedy lexical commitment** | Offset-preserving word/POS lattice and contextual disambiguation interface | Needed for ambiguous verbs, particles, proper names, and inflected units |
| **M4. Complete the grammar runtime** | Phases G1–G4 and a full rule-implementation matrix | The owner’s main blocker and the project’s zero-to-one goal |
| **M5. Harden Parser routing and output** | Re-derive 17 skipped integrated tests; fix seven newer routing/font-evidence failures; repair Burmese PDF shaping/text mappings and long-line/header handling | Makes claims about document recovery reproducible |
| **M6. Measure OCR and complex layout** | Multi-font scanned corpus, CER/WER reporting, column/overprint/header tests | Separates operational OCR from proven archival quality |
| **M7. Public pilot and documentation** | Versioned API/CLI, public technical docs, benchmark report, pilot with educators/archivists/developers | Converts a prototype into measurable public value |

---

## 7. Public benefit, scalability, and access commitments

### Why the project can scale

- **Reusable infrastructure:** the same Engine and Parser can serve search, archiving, education, accessibility, corpus preparation, writing support, and developer integrations.
- **Low marginal compute cost:** precompiled graphs and deterministic rules run on commodity CPUs without generative-model hosting fees.
- **Offline and private operation:** sensitive documents can be processed locally; ordinary Engine text calls need not persist source text.
- **Explainability:** rule-linked evidence is valuable in classrooms and editorial review, where users need to understand why a form is marked.
- **Compounding data value:** every reviewed unknown syllable, word, font profile, or sentence structure can become a permanent regression case and reusable linguistic resource.

### What must be true for a credible public-contribution claim

The repository is currently **private**, and the root license is explicitly **proprietary**, not open source. One Parser package metadata file still says MIT, but the root license states that stale package metadata is overridden. That inconsistency should be resolved before external distribution.

Emergent Ventures describes its program as supporting highly scalable “zero to one” ideas; its public page does not make open source a stated eligibility condition. Nevertheless, a proposal that emphasizes public contribution should make a concrete access commitment rather than calling the current project open public infrastructure. Options include:

1. open-source the core Engine/Parser and publish benchmark assets under clear redistributable licenses;
2. provide a durable free public tier and free offline educational/archival package, while openly publishing documentation, schemas, and benchmarks;
3. use a clearly defined open-core or public-interest license with a sustainability plan for commercial deployments.

Before public release, verify redistribution rights for lexical data, corpora, bundled fonts, OCR data, and derived glyph/codepage evidence. Protected master data may remain private if necessary, but the public evaluation methodology and benchmark must still be independently auditable.

### Outcomes worth measuring in a funded pilot

- number of documents/pages converted and their independent character/word accuracy;
- number of legacy font families/profiles verified against original pages;
- syllable and word segmentation scores on unseen, human-reviewed text;
- grammar parse coverage and diagnostic false-alarm rate by register/domain;
- number of students, teachers, editors, archivists, or developers using the tools;
- processing cost and latency on low-specification/offline hardware;
- reviewed corrections contributed back as permanent lexical/rule regression cases.

No current user count, public deployment scale, external accuracy score, or production adoption claim is asserted in this brief because those facts were not present in the reviewed evidence.

---

## 8. Suggested factual positioning for funding

The following points are supported by the code review and tests and can help the creator write a proposal in their own words:

- **Problem:** Burmese digital text sits behind two barriers at once—unspaced, structurally complex language and fragmented legacy document encodings.
- **Existing work:** a deterministic syllable/POS Engine, 3,171 unique canonical syllable forms, 30,366 lexical category assignments, verified prebuilt graphs, and a custom resource-aware PDF/DOCX Parser.
- **Demonstrated result:** both reviewed snapshots convert a bundled 100-page Zawgyi PDF into Unicode text in roughly one to two seconds in the review environment, and the newer Engine passes its full in-scope suite plus an early grammar-template suite.
- **Zero-to-one ambition:** complete an explainable structural Burmese grammar engine that carries evidence from source document to syllable, word unit, grammatical role, clause, and sentence.
- **Work already done toward that ambition:** a broad grammar rule inventory drafted in code and a conservative seven-template executable prototype.
- **Exact bottleneck:** implementing the drafted rule inventory as a unified runtime over an ambiguity-preserving lexical/grammatical lattice.
- **Why support matters:** the next stage requires concentrated runtime engineering, native-speaker linguistic annotation/review, independent benchmarks, parser edge-case repair, and a public pilot—not GPU spending.
- **Honesty about maturity:** common kinzi gaps, lexical disambiguation, seven newer Parser test failures, 17 older skipped integrated Parser tests, OCR error rates, and generated-PDF Burmese shaping/text-layer fidelity are explicit engineering milestones, not hidden limitations.

**Application-policy note (checked 12 December 2026):** the public Emergent Ventures page states that it does not accept AI-written applications and permits AI use only for proofreading [program page](https://www.mercatus.org/emergent-ventures). Treat this brief as technical research and source material—not submission text. The applicant should write the application independently in their own words and verify the current policy before applying.

The creator should add the information only they can supply: personal motivation and track record, current live usage if any, funding amount and itemized budget, development timeline, access/licensing commitment, linguistic reviewers, and the first concrete pilot community.

---

## 9. Claims to avoid until new evidence exists

- “The world’s first Burmese grammar checker” or “no such tool exists today.”
- “A finished Burmese grammar engine” or “all drafted grammar rules already run.”
- “Near-perfect” or a numerical accuracy claim without an independent labeled test set.
- “Handles every Burmese syllable/font/PDF” or “fully automatic repair of damaged documents.”
- “Constant-memory processing for every conversion path.”
- “Lossless visual/layout reproduction” or “fully searchable generated PDF text” before round-trip repair.
- “Production-accuracy OCR” before CER/WER measurement.
- “Open source” or “freely available to everyone” under the current private repository and proprietary license.

For exact test records, probe outputs, and snapshot-by-snapshot limitations, see [MYANGUSTIS_TECHNICAL_VERIFICATION.md](./MYANGUSTIS_TECHNICAL_VERIFICATION.md).
