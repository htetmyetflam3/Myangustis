/*
(PDF 19) PDF branch, position 19 in the chain - after the extraction (PDF 13), before records are made (PDF 10).
This module finishes one page's text: it orders the marks, converts Zawgyi text, cleans Unicode text (PDF 20 to 26), and writes the finished page to its text file.
*/
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { containsMyanmar, hasOnlyZawgyiFonts, hasOnlyUnicodeFonts } from "../../@rule/detect.js";
import { arrangeZawCodeOrder, zawcodeSlotCandidate } from "../../@postprocess/beautify/zawcode-order.js";
import { arrangeLegacyOrder } from "../../@rule/legacy-order.js";
import {
  correctWorldWord, judgePageLines, selectPageDecision, ZAWCODE_MIN_SLOTS,
} from "../../@rule/judgement.js";
import { normalizePhase2, orderText } from "../../@postprocess/beautify/clean.js";
import { Rabbit, createRabbitStream } from "../../@rule/rabbit.js";
import { StreamingReplace } from "../../@helper/stream-replace.js";

const READ_SIZE = 64 * 1024;

function writeAll(fd, text) {
  if (!text) return;
  const bytes = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < bytes.length) {
    const count = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (!count) throw new Error("Could not write the PDF text spool");
    offset += count;
  }
}

// Split exactly like String#split("\n"), without holding an entire page.
export function* textLines(chunks) {
  let pending = "";
  for (const chunk of chunks) {
    let start = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] !== "\n") continue;
      yield pending + chunk.slice(start, i);
      pending = "";
      start = i + 1;
    }
    pending += chunk.slice(start);
  }
  yield pending;
}

function equalChunks(left, right) {
  const a = left[Symbol.iterator]();
  const b = right[Symbol.iterator]();
  let x = "";
  let y = "";
  let doneA = false;
  let doneB = false;
  try {
    while (true) {
      while (!x && !doneA) {
        const part = a.next();
        doneA = part.done;
        if (!doneA) x = part.value;
      }
      while (!y && !doneB) {
        const part = b.next();
        doneB = part.done;
        if (!doneB) y = part.value;
      }
      if (!x || !y) return !x && !y && doneA && doneB;
      const n = Math.min(x.length, y.length);
      if (x.slice(0, n) !== y.slice(0, n)) return false;
      x = x.slice(n);
      y = y.slice(n);
    }
  } finally {
    a.return?.();
    b.return?.();
  }
}

// Preserve the buffered layout rule: reuse coordinates if the page is
// unchanged or if its converted text still has the same number of lines.
export function* pageLayoutLines(store, text, sourceLineCount) {
  let convertedLineCount = 1;
  for (const chunk of text.chunks()) {
    for (const char of chunk) if (char === "\n") convertedLineCount += 1;
  }
  if (convertedLineCount === sourceLineCount) {
    const converted = textLines(text.chunks());
    try {
      for (const [x, y, size, , font] of store.lines()) {
        yield [x, y, size, converted.next().value, font];
      }
    } finally { converted.return?.(); }
    return;
  }
  function* original() {
    let first = true;
    for (const [, , , line] of store.lines()) {
      if (!first) yield "\n";
      first = false;
      yield line;
    }
  }
  if (equalChunks(original(), text.chunks())) yield* store.lines();
}

export class PageTextFile {
  constructor(file, chars, bytes) {
    this.path = file;
    this.chars = chars;
    this.bytes = bytes;
  }

  *chunks() {
    const fd = fs.openSync(this.path, "r");
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(READ_SIZE);
    try {
      while (true) {
        const count = fs.readSync(fd, buffer, 0, buffer.length, null);
        if (!count) break;
        const text = decoder.write(buffer.subarray(0, count));
        if (text) yield text;
      }
      const text = decoder.end();
      if (text) yield text;
    } finally { fs.closeSync(fd); }
  }

  close() { fs.rmSync(this.path, { force: true }); }
}

// Write one final page transform to a spool file. The resulting spool is
// shared by the POS scanner and the output writer, so the page is not
// transformed again by a later document-wide phase.
export function normalizePageToFile(chunks, { directory, normalize } = {}) {
  if (typeof normalize !== "function") throw new TypeError("Expected page text transform function");
  const file = path.join(directory, `normalized-page-${randomUUID()}.txt`);
  let fd = null;
  let chars = 0;
  let bytes = 0;
  const write = (text) => {
    writeAll(fd, text);
    chars += text.length;
    bytes += Buffer.byteLength(text, "utf8");
  };
  try {
    fd = fs.openSync(file, "wx", 0o600);
    let first = true;
    for (const line of textLines(chunks)) {
      if (!first) write("\n");
      first = false;
      write(normalize(line));
    }
    fs.closeSync(fd);
    fd = null;
    return new PageTextFile(file, chars, bytes);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(file, { force: true });
    throw error;
  }
}

// Stage 1 ordering and the global phase-2 cleanup are deliberately separate.
// Regional-run protection was removed from the parser pipeline: these valid
// extension characters still pass through the same normalization rules as
// every other lane, while stage 1 remains the only pre-base ordering pass.
export const orderUnicodeText = (text) => orderText(text);
export const cleanupUnicodeText = (text) => normalizePhase2(text);

// finishPageToFile() chooses the page lane and applies its stage-1 rule.
// The finalized-page step is only the global phase-2 normalization that
// follows it. In particular, it must not move prebase vowels a second time:
// pass-through, legacy, unknown and OCR text all receive the same cleanup.
export function convertFinalizedPageText(text, page = {}, applyCleanup = true) {
  const raw = String(text ?? "");
  return applyCleanup ? cleanupUnicodeText(raw) : raw;
}

const SPLIT_MARK_SPACE = /(?<=[\u1000-\u109f]) +(?=[\u103b\u103c\u103d\u103e\u1031\u102d\u102e\u102f\u1030\u1032\u102c\u102b\u1036\u103a\u1037\u1038])/gu;

// PDF text fragments can put a literal extraction space between a Myanmar
// base and its dependent mark. For a registered Unicode face that is a broken
// glyph run, not evidence of a word boundary.
export function joinSplitMarkSpaces(text) {
  return String(text ?? "").replace(SPLIT_MARK_SPACE, "");
}

function unicodeSpacingStore(store, enabled) {
  if (!enabled) return store;
  return {
    *lines() {
      for (const line of store.lines()) {
        const [x, y, size, text, ...rest] = line;
        yield [x, y, size, joinSplitMarkSpaces(text), ...rest];
      }
    },
  };
}

// Decide once for the entire page, but make the decision in passes over the
// disk-backed lines. No Rabbit rule is applied to a partially repaired page.
// Misuse warnings: the lane is decided ONCE here (judgement upstream of
// it); a decoder must not refuse or reroute a page by font name - the
// font evidence has already spoken. Beautify rules applied here are
// always followed by clean.js (see convertFinalizedPageText above),
// and cleanup is never applied to not-yet-ordered text. Do not add a
// blanket second ordering pass behind this finish.
export function finishPageToFile(store, {
  directory, parsingPath, sourceEncoding = "auto", fontKinds = new Set(),
  fontNames = new Set(), unicodeFont = null, legacyLayout = null,
} = {}) {
  const unicodeFontPage = unicodeFont ?? hasOnlyUnicodeFonts(fontNames);
  const pageStore = unicodeSpacingStore(store, unicodeFontPage && sourceEncoding !== "zawgyi-one");
  function* pageTexts() {
    for (const [, , , text] of pageStore.lines()) yield text;
  }
  // ZawCode is a codepage call: on a Zawgyi codepage page the beautify
  // swapping rule is not offered as a candidate, so shared visual-order
  // slots cannot reroute a Zawgyi page into the ZawCode lane.
  const zawgyiCodepage = hasOnlyZawgyiFonts(fontNames);
  const judgment = judgePageLines(pageTexts(),
    zawgyiCodepage ? (line) => line : zawcodeSlotCandidate);
  const { originalHasText, count } = judgment;
  const unicodeZawcode = unicodeFontPage && sourceEncoding !== "zawgyi-one"
    && !judgment.aligned && judgment.candidateSlots >= ZAWCODE_MIN_SLOTS;
  const decision = unicodeZawcode
    ? "zawcode"
    : selectPageDecision(judgment, parsingPath, { zawgyiCodepage });
  const worldEvidence = sourceEncoding !== "unicode" && decision === "rabbit";

  const id = randomUUID();
  const file = path.join(directory, `page-text-${id}.txt`);
  let fd = null;
  let chars = 0;
  let bytes = 0;
  let outputHasMyanmar = false;
  try {
    fd = fs.openSync(file, "wx", 0o600);
    const write = (text) => {
      writeAll(fd, text);
      chars += text.length;
      bytes += Buffer.byteLength(text, "utf8");
      outputHasMyanmar ||= containsMyanmar(text);
    };
    const writeOriginal = ({ transform = (text) => text } = {}) => {
      let first = true;
      for (const [, , , text] of pageStore.lines()) {
        if (!first) write("\n");
        first = false;
        write(correctWorldWord(transform(text), worldEvidence));
      }
    };
    if (decision === "legacy") {
      // The code page, not a subset number or a lane opinion, selects the
      // plain WinInnwa/Ayar slots or the ZawCode compound case.
      let first = true;
      for (const [, , , text] of pageStore.lines()) {
        if (!first) write("\n");
        first = false;
        write(arrangeLegacyOrder(text, { layout: legacyLayout }));
      }
    } else if (decision === "rabbit") {
      // The conversion writes straight out. Nothing is receipted or
      // rolled back: characters the converter does not handle flow
      // through it naturally.
      const world = worldEvidence ? new StreamingReplace(/က(?:မၻာ|မ်ဘာ)/u, "ကမ္ဘာ") : null;
      const output = (text) => {
        const transformed = world ? world.push(text) : text;
        write(transformed);
      };
      const rabbit = createRabbitStream(output, { preserveSpaces: true });
      let first = true;
      for (const [, , , text] of pageStore.lines()) {
        const chunk = first ? text : `\n${text}`;
        first = false;
        rabbit.push(chunk);
      }
      rabbit.push("", true);
      if (world) write(world.push("", true));
    } else if (decision === "zawcode") {
      writeOriginal({ transform: arrangeZawCodeOrder });
    } else {
      writeOriginal();
    }
    fs.closeSync(fd);
    fd = null;
    const category = !outputHasMyanmar ? "UNKNOWN"
      : decision === "rabbit" ? "ZAWGYI" : "UNICODE";
    return { text: new PageTextFile(file, chars, bytes), decision, category, originalHasText, lineCount: count };
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(file, { force: true });
    throw error;
  }
}
