/*
(parse) run: the parsing door at the top of @parse. Imports the two
decoding branches (pdf runtime/source, docx/source) and the shared
finishing (runtime/finish.js), and returns the parsed result:
marked-up page strings plus self-contained pageRecords, plain-text content,
counts, reports, changes and metadata.

Parsing ends here. Output writing is NOT called from parse: the
caller takes this result and hands it to requested.js (the output
wrapper) whenever - and however parallel - it chooses.
*/
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { streamPdfPages, collectPdfResult } from "./runtime/source.js";
import { processDocxBytes } from "./docx/source.js";
import { finalizeJob, finishText } from "./runtime/finish.js";

// OCR is loaded lazily: the engine (tesseract + canvas) is heavy and most
// parses never need it.
const loadOcr = (module = null) => module ? Promise.resolve(module) : import("./ocr/ocr.js");
const ocrDisabled = () => ["0", "off", "false", "no"]
  .includes(String(process.env.PRASER_OCR ?? "").trim().toLowerCase());

// Image-only PDF pages (scanned pages: an image but no extractable text)
// are OCR'd after the normal parse. Pages with real text are never
// touched, and an OCR failure only leaves the page as it was.
async function ocrImageOnlyPdfPages(job, source, log, ocrModule = null) {
  const targets = [];
  (job.pages ?? []).forEach((pg, i) => {
    if (pg.hasImg && String(pg.text ?? "").trim().length < 8) targets.push(i);
  });
  if (!targets.length) return [];
  if (ocrDisabled()) {
    log("[i] OCR disabled (PRASER_OCR=off); image-only pages left empty");
    return [];
  }
  let ocrPdfPage;
  try { ({ ocrPdfPage } = await loadOcr(ocrModule)); }
  catch (error) {
    log(`[i] OCR unavailable; image-only pages left empty (${error.message})`);
    return [];
  }
  const done = [];
  for (const i of targets) {
    try {
      const text = await ocrPdfPage(source, i + 1, { log });
      if (text && text.trim()) {
        job.pages[i].text = text;
        job.pages[i]._ocrSupplied = true;
        done.push(i + 1);
        log(`    Page ${i + 1}: OCR supplied the text (image-only page)`);
      }
    } catch (error) {
      log(`    Page ${i + 1}: OCR skipped (${error.message})`);
    }
  }
  return done;
}

// DOCX-embedded images are extracted to a scratch dir during the parse.
// Return their replacements to the DOCX source pipeline, which applies them
// after the chunk's encoding decision and before shared cleanup.
async function ocrDocxImages(files, log, ocrModule = null) {
  const replacements = new Map();
  const ocrPages = [];
  if (!files.length) return { replacements, ocrPages };
  if (ocrDisabled()) {
    for (const file of files) replacements.set(file.marker, "");
    log("[i] OCR disabled (PRASER_OCR=off); embedded DOCX images left as placeholders (removed)");
    return { replacements, ocrPages };
  }
  let ocrImage;
  try { ({ ocrImage } = await loadOcr(ocrModule)); }
  catch (error) {
    for (const file of files) replacements.set(file.marker, "");
    log(`[i] OCR unavailable; embedded DOCX images left as placeholders (removed) (${error.message})`);
    return { replacements, ocrPages };
  }
  for (const file of files) {
    try {
      const text = await ocrImage(await fs.promises.readFile(file.path), { log });
      const value = (text ?? "").trim();
      replacements.set(file.marker, value);
      if (value) {
        ocrPages.push(file.id);
        log(`    DOCX image ${file.id}: OCR supplied the text`);
      }
    } catch (error) {
      log(`    DOCX image ${file.id}: OCR skipped (${error.message})`);
      replacements.set(file.marker, "");
    }
  }
  return { replacements, ocrPages };
}

export async function parseDecoding(options = {}) {
  const input = options ?? {};
  // Accept either the existing { kind, source } form or a prepared object
  // returned by InitInput. The latter makes the stage boundary explicit and
  // lets callers release the prepared scratch after parsing.
  const prepared = input.prepared
    ?? (input.path && input.kind && !input.source ? input : null);
  const {
    kind = prepared?.kind,
    source = prepared?.path,
    filename = prepared?.metadata?.filename ?? null,
    log = () => {},
    sourceEncoding = "auto",
    ocrModule = null,
  } = input;
  if (!["auto", "unicode", "zawgyi-one"].includes(sourceEncoding)) {
    throw new TypeError("Unknown source encoding");
  }
  let job;
  let ocrPages;
  if (kind === "pdf") {
    const reports = [];
    const [, npages, pageIter] = streamPdfPages(source, log, { sourceEncoding });
    for await (const rep of pageIter) reports.push(rep);
    job = collectPdfResult(reports, npages, filename ?? "upload.pdf");
    ocrPages = await ocrImageOnlyPdfPages(job, source, log, ocrModule);
  } else if (kind === "docx") {
    const imageDir = fs.mkdtempSync(path.join(os.tmpdir(), "myangustis-docx-img-"));
    try {
      job = await processDocxBytes(source, filename ?? "upload.docx", log, {
        imageDir, sourceEncoding,
        ocrImages: (files, callbackLog) => ocrDocxImages(files, callbackLog, ocrModule),
      });
      ocrPages = job.ocrPages ?? [];
    } finally {
      fs.rmSync(imageDir, { recursive: true, force: true });
    }
  } else if (kind === "ocr") {
    // A bare image file: the whole input is one page of OCR text.
    if (ocrDisabled()) throw new Error("OCR is disabled by PRASER_OCR");
    const bytes = typeof source === "string" ? await fs.promises.readFile(source) : Buffer.from(source);
    const { ocrImage } = await loadOcr(ocrModule);
    const raw = await ocrImage(bytes, { log });
    const finished = finishText(raw, { source: "ocr" });
    const text = finished.base;
    job = {
      filename: filename ?? "upload-image",
      kind: "ocr",
      reports: [{ page: 1, category: "UNKNOWN", prob: 0, base: text,
        clean: finished.clean, decision: "ocr", scan: finished.scan }],
      counts: { UNKNOWN: 1 },
      metadata: {},
      changes: [],
      pages: [{ text }],
    };
    ocrPages = [1];
  } else {
    throw new TypeError("parseDecoding: kind must be pdf, docx or ocr");
  }
  const finalized = finalizeJob(job, { applyCleanup: true });
  const pageRecords = finalized.pages;
  return {
    kind,
    filename: job.filename ?? filename,
    // `pages` remains the historical marked-string array. `pageRecords`
    // exposes the self-contained Python-style records, including PDF layout.
    pages: pageRecords.map((page) => page.marked),
    pageRecords,
    content: finalized.content,
    counts: job.counts ?? {},
    reports: job.reports ?? [],
    changes: job.changes ?? [],
    metadata: job.metadata ?? {},
    sourceEncoding,
    ocrPages,
    ...(job.npages !== undefined ? { npages: job.npages } : {}),
    ...(job.encodingPath ? { encodingPath: job.encodingPath } : {}),
    ...(job.pageWarnings?.length ? { pageWarnings: job.pageWarnings } : {}),
  };
}
