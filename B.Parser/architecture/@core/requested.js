/*
(output/requested) The requested file creator - last link of the chain.
This door wraps the PDF and DOCX writers and the plain TXT writer. It accepts
either the page array returned by parseDecoding or the complete parsed result,
so a parse can be rendered more than once without reading the source again.

Rendering always goes to a scratch file beside the destination. The destination
is replaced with rename only after rendering (and, when requested, the POS scan)
has succeeded. Thus a rendering failure, or a throwing requested scan failure,
leaves an existing output untouched. The default remains the historical
advisory/no-POS writer;
scan: true opts into scan-before-publish, with bindEngine available for tests
and embedders that provide their own Engine bridge.
*/
import fs from "node:fs";
import path from "node:path";
import { writePdf } from "../@output/pdf/write.js";
import { writeDocxMarkup } from "../@output/docx/write.js";
import { stripMarkup } from "../@output/helper/markup.js";
import { normalizeOutputType } from "../@output/helper/output-type.js";
import { MAX_PAGES, MAX_TEXT_CHARS } from "../@entry/helper/limit.js";

const MIME_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};

function header(source, pages, counts) {
  const c = counts || {};
  return [
    `# Source: ${source || "-"}`,
    `# Pages: ${pages.length}`,
    `# Detection: ${c.ZAWGYI ?? 0} Zawgyi, ${c.UNICODE ?? 0} Unicode, ${c.UNKNOWN ?? 0} unknown`,
    "#".repeat(50),
  ].join("\n") + "\n\n";
}

function pageText(page) {
  return typeof page === "string" ? page : String(page?.text ?? "");
}

async function scanPages(pages, { directory, bindEngine }) {
  // Keep the Engine bridge out of the basic writer's import graph. PosScanner
  // owns its private spool and removes it on both success and failure.
  const { PosScanner } = await import("../@postprocess/init.js");
  const scanner = new PosScanner({ directory, bindEngine });
  try {
    for (let index = 0; index < pages.length; index += 1) {
      await scanner.writePage(index + 1, [pageText(pages[index])]);
    }
    return await scanner.finish();
  } finally {
    await scanner.close();
  }
}

// pagesOrResult: [{ text, lines?, wh? }] / plain strings, or the object
// returned by parseDecoding. Returns where the file landed and what conversion,
// if any, that meant.
export async function writeOutputFile(pagesOrResult, outPath, options = {}) {
  if (!outPath || typeof outPath !== "string") {
    throw new TypeError("requested: output path is required");
  }
  const parsed = pagesOrResult && !Array.isArray(pagesOrResult)
    && Array.isArray(pagesOrResult.pages) ? pagesOrResult : null;
  const pages = parsed ? parsed.pages : pagesOrResult;
  const {
    source = parsed?.filename ?? "",
    sourceKind = parsed?.kind ?? null,
    counts = parsed?.counts ?? {},
    log = () => {},
    scan = false,
    scanOnError = "throw",
    bindEngine = null,
  } = options;
  if (!["throw", "warn"].includes(scanOnError)) {
    throw new TypeError("requested: scanOnError must be throw or warn");
  }

  let out = outPath;
  let ext = path.extname(out).toLowerCase().replace(/^\./, "");
  if (!ext) { ext = "txt"; out += ".txt"; }
  const to = normalizeOutputType(ext); // throws on anything but pdf/docx/txt

  const norm = (Array.isArray(pages) ? pages : []).map((p) =>
    typeof p === "string" ? { text: p } : (p ?? { text: "" }));
  if (norm.length > MAX_PAGES) throw new Error("Output exceeds the page cap");
  let textChars = 0;
  for (const p of norm) {
    textChars += String(p.text ?? "").length;
    if (textChars > MAX_TEXT_CHARS) throw new Error("Output text exceeds the character cap");
  }

  const destination = path.resolve(out);
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true });
  const stagingDirectory = fs.mkdtempSync(path.join(parent, `.${path.basename(destination)}.`));
  const staged = path.join(stagingDirectory, path.basename(destination));
  try {
    if (to === "txt") {
      let body = header(source, norm, counts);
      norm.forEach((p, i) => { body += `--- Page ${i + 1} ---\n${stripMarkup(p.text ?? "")}\n\n`; });
      fs.writeFileSync(staged, body, "utf8");
    } else if (to === "docx") {
      // Pages are marked-up strings; the writer renders the markup.
      await writeDocxMarkup(staged, norm.map((p) => p.text ?? ""));
    } else {
      await writePdf(staged, norm.map((p) => p.text ?? ""), {}, source, norm.length, log);
    }

    let posScan = null;
    if (scan) {
      try {
        posScan = await scanPages(norm, { directory: stagingDirectory, bindEngine });
      } catch (error) {
        if (scanOnError === "warn") {
          log(`[i] POS scan skipped: ${error?.message ?? "scan failed"}`);
        } else {
          // Do not publish a partially rendered or unscanned destination when
          // the caller explicitly requested scan-before-publish semantics.
          throw error;
        }
      }
    }

    // The scratch file is in the destination directory, so this rename is
    // atomic on the supported filesystems and needs no cross-device fallback.
    fs.renameSync(staged, destination);
    const from = sourceKind ? String(sourceKind).toLowerCase() : null;
    const result = {
      file: out,
      from,
      to,
      converted: from !== null && from !== to,
      mimeType: MIME_TYPES[to],
      pages: norm.length,
      textChars,
      size: fs.statSync(destination).size,
    };
    // Preserve the historical result shape for the default no-POS path.
    if (scan) result.posScan = posScan;
    return result;
  } finally {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
