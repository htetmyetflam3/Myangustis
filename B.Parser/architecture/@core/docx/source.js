/*
(prised/decoding/docx) source: the DOCX decoding branch.
Extracts the paragraphs (docx-extract, or the external
runner), chunks them for the shared page-record finishing
(finish.js), and builds the job the composer writes out. Same
rule as the PDF branch: separation only, judgement decides.
*/
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractDocxParagraphs, stripImageMarkers, validateDocxArchive } from "./docx-extract.js";
import { extractDocxParagraphsExternal } from "./docx-external.js";
import {
  processPageRecord, collectChanges, adviseParserMiddleChain,
  decide, applyDecision, finishText, cleanPage,
} from "../runtime/finish.js";
import { scanText } from "../../@postprocess/init.js";
import { containsMyanmar, hasOnlyZawgyiFonts, hasOnlyUnicodeFonts } from "../../@rule/detect.js";
import { MAX_PAGES, MAX_TEXT_CHARS } from "../../@entry/helper/limit.js";
import { RuntimeError } from "../../@helper/pylib.js";

export const DOCX_CHUNK_PARAGRAPHS = 80;

export function chunkParagraphs(paragraphs, perChunk = DOCX_CHUNK_PARAGRAPHS) {
  if (!paragraphs.length) return [""];
  const out = [];
  for (let i = 0; i < paragraphs.length; i += perChunk) {
    out.push(paragraphs.slice(i, i + perChunk).join("\n"));
  }
  return out;
}


function swapOcrMarkers(value, replacements) {
  if (typeof value !== "string") return value;
  let out = value;
  for (const [marker, text] of replacements ?? []) out = out.split(marker).join(text);
  // A missing/failed OCR result must not leak an internal placeholder into
  // the document, even when a caller supplied a partial replacement map.
  return stripImageMarkers(out);
}

async function buildDocxJob(paragraphs, filename, log, sourceEncoding = "auto",
  fontNamesByParagraph = null, ocrImages = null, imageFiles = null) {
  const reports = [];
  const pages = [];
  const counts = { ZAWGYI: 0, UNICODE: 0, UNKNOWN: 0 };
  let textChars = 0;
  for (const paragraph of paragraphs) {
    textChars += paragraph.length;
    if (textChars > MAX_TEXT_CHARS) {
      throw new RuntimeError(`Extracted text exceeds the ${MAX_TEXT_CHARS} character cap`);
    }
  }
  const chunks = chunkParagraphs(paragraphs);
  if (chunks.length > MAX_PAGES) {
    throw new RuntimeError(`DOCX exceeds the ${MAX_PAGES} chunk cap`);
  }
  const replacements = new Map();
  let ocrPages = [];
  let ocrLoaded = false;
  const loadOcr = async () => {
    if (ocrLoaded) return;
    ocrLoaded = true;
    if (!imageFiles?.length || !ocrImages) return;
    const result = await ocrImages(imageFiles, log);
    if (result instanceof Map) {
      for (const file of imageFiles) replacements.set(file.marker, result.get(file.marker) ?? "");
      ocrPages = imageFiles.filter((file) => String(replacements.get(file.marker) ?? "").trim()).map((file) => file.id);
    } else {
      const supplied = result?.replacements ?? new Map();
      for (const file of imageFiles) replacements.set(file.marker, supplied.get?.(file.marker) ?? supplied[file.marker] ?? "");
      ocrPages = Array.isArray(result?.ocrPages) ? [...result.ocrPages] : imageFiles
        .filter((file) => String(replacements.get(file.marker) ?? "").trim()).map((file) => file.id);
    }
  };

  for (let idx = 0; idx < chunks.length; idx += 1) {
    const chunk = chunks[idx];
    const fontNames = new Set();
    for (const names of fontNamesByParagraph?.slice(idx * DOCX_CHUNK_PARAGRAPHS, (idx + 1) * DOCX_CHUNK_PARAGRAPHS) ?? []) {
      for (const name of names) fontNames.add(name);
    }
    // OCR placeholders are internal and are not evidence about the DOCX's
    // source encoding or its keyboard/font.
    const detectionText = stripImageMarkers(chunk);
    let category = "UNKNOWN";
    let prob = 0;
    if (containsMyanmar(detectionText)) {
      if (sourceEncoding === "zawgyi-one") { category = "ZAWGYI"; prob = 1; }
      else if (sourceEncoding === "unicode") category = "UNICODE";
      else if (hasOnlyZawgyiFonts(fontNames)) { category = "ZAWGYI"; prob = 1; }
      else if (hasOnlyUnicodeFonts(fontNames)) category = "UNICODE";
    }
    const cat = String(category).toUpperCase() === "OTHER" ? "UNKNOWN" : String(category).toUpperCase();
    const directUnicode = sourceEncoding === "auto" && hasOnlyUnicodeFonts(fontNames);
    const chosen = cat === "ZAWGYI" ? "zawgyi-one" : cat === "UNICODE" ? "unicode" : sourceEncoding;
    const hasMarkers = chunk !== detectionText;
    let base;
    let clean;
    let decision;
    let scan;

    if (hasMarkers) {
      let converted;
      if (cat === "UNKNOWN") {
        converted = chunk;
        decision = "unknown";
      } else if (cat === "UNICODE" && sourceEncoding === "auto" && directUnicode) {
        converted = chunk;
        decision = "pass-through";
      } else {
        [decision] = decide(detectionText, { source: "parse", sourceEncoding: chosen });
        converted = applyDecision(chunk, decision);
      }
      // OCR is lazy: only a chunk that actually contains an image marker
      // triggers it, and subsequent chunks reuse the same replacements.
      await loadOcr();
      base = swapOcrMarkers(converted, replacements);
      clean = cleanPage(base);
      scan = scanText(clean);
    } else if (cat === "UNKNOWN") {
      base = chunk;
      decision = "unknown";
      clean = cleanPage(chunk);
      scan = scanText(clean);
    } else if (cat === "UNICODE" && sourceEncoding === "auto" && directUnicode) {
      base = chunk;
      decision = "pass-through";
      clean = cleanPage(chunk);
      scan = scanText(clean);
    } else {
      const finished = finishText(chunk, { source: "parse", sourceEncoding: chosen });
      base = finished.base;
      clean = finished.clean;
      decision = finished.decision;
      scan = finished.scan;
    }

    reports.push({ page: idx + 1, category: cat, prob: Number.isFinite(prob) ? prob : 0,
      base, clean, decision, scan });
    pages.push({ text: base, marked: true });
    counts[cat] = (counts[cat] ?? 0) + 1;
    log(`    Chunk ${idx + 1}: ${cat}`);
  }

  const job = {
    filename,
    kind: "docx",
    reports,
    counts,
    metadata: {},
    changes: collectChanges(reports),
    pages,
    paragraphs,
  };
  if (imageFiles !== null) {
    job.imageFiles = imageFiles;
    job.ocrPages = ocrPages;
  }
  return job;
}


export async function processDocxBytes(data, filename = "upload.docx", log = () => {}, {
  imageDir = null, sourceEncoding = "auto", ocrImages = null,
} = {}) {
  adviseParserMiddleChain("processDocxBytes");
  // A string is the landed temp file the input stage prepared: this
  // branch reads its own input here, never at the door.
  const bytes = typeof data === "string" ? await fs.promises.readFile(data) : (Buffer.isBuffer(data) ? data : Buffer.from(data));
  const fontNamesByParagraph = [];
  const imageFiles = imageDir ? [] : null;
  const paragraphs = extractDocxParagraphs(bytes, { imageDir, imageFiles, fontNamesByParagraph });
  return buildDocxJob(
    paragraphs, filename, log, sourceEncoding, fontNamesByParagraph,
    ocrImages ? (files, callbackLog) => ocrImages(files, callbackLog) : null, imageFiles,
  );
}


export async function processDocxBytesExternal(data, filename = "upload.docx", log = () => {}) {
  validateDocxArchive(Buffer.isBuffer(data) ? data : Buffer.from(data));
  const paragraphs = await extractDocxParagraphsExternal(data);
  return buildDocxJob(paragraphs, filename, log);
}

export const EXTERNAL_UNICODE_QUALITY_FLOOR = 0.5;
function externalQualityOk(counts) {
  const total = (counts.ZAWGYI ?? 0) + (counts.UNICODE ?? 0) + (counts.UNKNOWN ?? 0);
  if (total === 0) return false;
  return (counts.UNICODE ?? 0) / total >= EXTERNAL_UNICODE_QUALITY_FLOOR;
}


export async function processDocxForMethod(data, method, filename = null, log = () => {}, options = {}) {
  const mode = String(method || "default").toLowerCase();
  if (!["default", "manual", "null"].includes(mode)) {
    throw new Error(`Unsupported method: ${JSON.stringify(method)} (use "default"/"manual"/"null")`);
  }
  if (mode === "default") {
    const probe = await processDocxBytesExternal(data, filename || "upload.docx", log);
    if ((probe.counts.ZAWGYI ?? 0) + (probe.counts.UNICODE ?? 0) === 0) {
      log("    mammoth probe has no source-encoding evidence; handing the original DOCX to PRASER");
    } else {
      log(externalQualityOk(probe.counts)
        ? "    mammoth probe passed; handing the original DOCX to PRASER"
        : "    mammoth probe failed the Unicode-readability check; handing the original DOCX to PRASER");
    }
  }
  return processDocxBytes(data, filename || "upload.docx", log, options);
}
