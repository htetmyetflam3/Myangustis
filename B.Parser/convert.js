/*
The ONE door of B.Parser. This is the only file a caller needs.

  convert(input, outputPath, options) -> {
    file, from, to, pages, counts, ocrPages, filename, method, caller,
    parserRuntime, metadata, sourceEncoding, text?, changes?, encodingPath?, ...
  }

  options.includeText (default true) controls the plain-text `text` field;
  options.includePreview (default false) includes line-change `changes`.

    input      a file path (string), or { path }, or { bytes, filename }
               (bytes = Buffer / Uint8Array / async byte stream)
    outputPath where the result lands; the extension (.pdf / .docx / .txt)
               chooses the output format

What happens inside, in order (each stage already exists; this file
only wires them - it contains no parsing logic of its own):

  1. withPreparedInput (@entry/init.js)  take the file in, check size,
                                         land it as a temp file, prepare
                                         it (qpdf for PDF, unzip-check
                                         for DOCX), and release scratch
  2. parseDecoding     (@core/run.js)    read the prepared file and return
                                         marked-up page strings plus
                                         self-contained pageRecords with
                                         optional PDF layout geometry
  3. writeOutputFile   (@core/requested.js) render the finished result to
                                         the requested .pdf / .docx / .txt

OCR inputs use the same prepared-input lifecycle and parsing stage; they do
not silently fall back to an empty document.
*/
import { withPreparedInput } from "./architecture/@entry/init.js";
import { parseDecoding } from "./architecture/@core/run.js";
import { writeOutputFile } from "./architecture/@core/requested.js";

// One conversion at a time through this door: callers queue, a second
// conversion never runs beside the first (single-worker guard).
let conversionTail = Promise.resolve();
function acquireConversionSlot() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const acquired = conversionTail.then(() => release);
  conversionTail = conversionTail.then(() => gate);
  return acquired;
}

export async function convert(input, outputPath, options = {}) {
  const release = await acquireConversionSlot();
  try {
    return await convertSerialised(input, outputPath, options);
  } finally {
    release();
  }
}

async function convertSerialised(input, outputPath, {
  caller = "owner", log = () => {}, sourceEncoding = "auto",
  scan = true, scanOnError = "throw", bindEngine = null, docxLayout = undefined,
  includeText = true, includePreview = false, method = null,
} = {}) {
  if (!outputPath || typeof outputPath !== "string") {
    throw new TypeError("convert: outputPath is required (its extension picks pdf/docx/txt)");
  }
  if (method !== null && !["manual", "default"].includes(method)) {
    throw new TypeError("convert: method must be manual or default");
  }

  // Normalise the three accepted input shapes into an InitInput trigger.
  let trigger;
  if (typeof input === "string") trigger = { path: input };
  else if (input && typeof input.path === "string") trigger = { path: input.path, filename: input.filename ?? null };
  else if (input && input.bytes !== undefined) trigger = { object: input.bytes, filename: input.filename ?? null };
  else if (input && input.object !== undefined) trigger = { object: input.object, filename: input.filename ?? null };
  else throw new TypeError("convert: input must be a path string, { path }, or { bytes, filename }");

  return withPreparedInput(trigger, caller, async (prepared) => {
    const filename = prepared.metadata?.filename ?? trigger.filename ?? "upload";

    // 2) parse -> marked-up page strings and self-contained pageRecords.
    // The prepared path is needed only during this stage; withPreparedInput
    // removes it after writing.
    let parsed;
    if (prepared.kind === "pdf") {
      parsed = await parseDecoding({ kind: "pdf", source: prepared.path, filename, log, sourceEncoding });
    } else if (prepared.kind === "ocr") {
      parsed = await parseDecoding({ kind: "ocr", source: prepared.path, filename, log, sourceEncoding });
    } else if (prepared.kind === "docx") {
      parsed = await parseDecoding({ kind: "docx", source: prepared.path, filename, log, sourceEncoding });
    } else {
      throw new Error(`convert: "${prepared.kind}" input is prepared but conversion is not wired for it yet`);
    }

    // 3) write the already-finished result. No source read or second parse is
    // needed, and the default POS scan completes before atomic publication.
    const written = await writeOutputFile(parsed, outputPath, {
      log, scan, scanOnError, bindEngine, docxLayout,
    });

    const resolvedMethod = method ?? (parsed.kind === "pdf" ? "manual" : "default");
    return {
      ...written,
      counts: parsed.counts,
      ocrPages: parsed.ocrPages ?? [],
      filename: parsed.filename ?? filename,
      method: resolvedMethod,
      caller,
      parserRuntime: "javascript",
      metadata: parsed.metadata ?? {},
      sourceEncoding,
      ...(includeText ? { text: parsed.content ?? "" } : {}),
      ...(includePreview ? { changes: parsed.changes ?? [] } : {}),
      ...(parsed.encodingPath ? { encodingPath: parsed.encodingPath } : {}),
    };
  });
}
