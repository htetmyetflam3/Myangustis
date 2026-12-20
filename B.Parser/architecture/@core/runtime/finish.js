/*
(prised/decoding) finish: the shared page-record finishing.
Both decoding branches land here: a decoded page record (from the
PDF branch) or a paragraph chunk (from the DOCX branch) is scored,
cleaned and ordered into its final form. The two branches are
separations only - neither re-checks the other; which method a
page takes is decided by judgement (prised/rule/judgement.js),
and orderText's own home (the old clean.js) is judgement-side
territory to restore.
*/
import fs from "node:fs";
import { containsMyanmar, hasOnlyZawgyiFonts, hasOnlyUnicodeFonts } from "../../@rule/detect.js";
import { Rabbit } from "../../@rule/rabbit.js";
import { cleanupText, normalizePhase2, orderText } from "../../@postprocess/beautify/clean.js";
import { arrangeZawCodeOrder, zawcodeSlotCandidate } from "../../@postprocess/beautify/zawcode-order.js";
import { arrangeLegacyOrder } from "../../@rule/legacy-order.js";
import { instructionLane, judgePageLines, selectPageDecision } from "../../@rule/judgement.js";
import { scoreText } from "../../@rule/mm-score.js";
import { scanText } from "../../@postprocess/init.js";
export { instructionLane, orderZawgyi, orderUnicode };
import { countImpossiblePairs } from "../../@postprocess/init.js";
import { WININNWA_LEGACY_CODE_PAGE } from "../pdf/method/legacy/codepage-registry.js";
import {
  cleanupUnicodeText as cleanupUnicode, convertFinalizedPageText,
  finishPageToFile, orderUnicodeText as orderUnicode, pageLayoutLines,
} from "./finalized-cmap.js";
import { legacyLayoutForFont } from "../pdf/method/legacy/codepage-names.js";
import { agentAdvisory } from "../../../../A.Engine/public/advisory.js";

const PARSER_CHAIN_DOOR = "ParserManager";

// The reference finishing API is shared by DOCX chunks and PDF pages. Keep
// stage 1.1 (the lane rule) separate from phase 2 (normalizePhase2): the
// latter is global, including OCR, pass-through and unknown text.
export function decide(text, {
  source, parsingPath = "font-cmap", zawgyiCodepage = false,
  alreadyZawcode = false, sourceEncoding = "auto",
} = {}) {
  if (!["parse", "ocr"].includes(source)) throw new TypeError("source must be 'parse' or 'ocr'");
  if (!["font-cmap", "legacy"].includes(parsingPath)) throw new TypeError("Unknown parsing path");
  if (!["auto", "unicode", "zawgyi-one"].includes(sourceEncoding)) {
    throw new TypeError("Unknown source encoding");
  }
  const score = scoreText(text);
  if (source === "ocr") return ["ocr", score];
  if (sourceEncoding === "unicode") return ["pass-through", score];
  if (sourceEncoding === "zawgyi-one") return ["rabbit", score];
  if (alreadyZawcode) return ["pass-through", score];
  const evidence = judgePageLines(String(text ?? "").split("\n"),
    zawgyiCodepage ? (line) => line : zawcodeSlotCandidate);
  return [selectPageDecision(evidence, parsingPath, { zawgyiCodepage }), score];
}

export function applyDecision(text, decision, { legacyLayout = null } = {}) {
  const value = String(text ?? "");
  if (decision === "ocr" || decision === "pass-through") return value;
  if (decision === "rabbit") return Rabbit.zg2uni(value);
  if (decision === "zawcode") return arrangeZawCodeOrder(value);
  if (decision === "legacy") return arrangeLegacyOrder(value, { layout: legacyLayout });
  throw new TypeError(`Unknown Parser decision: ${decision}`);
}

export const ordered = (text) => orderText(text);
export const cleanPage = (text) => normalizePhase2(text);
export const clean = (text) => cleanupText(orderText(text));

export function finishText(text, options = {}) {
  const [decision, score] = decide(text, options);
  const base = applyDecision(text, decision, options);
  const cleaned = cleanPage(base);
  return { decision, score, base, clean: cleaned, scan: scanText(cleaned) };
}

export function finalizedOutput(text, decision) {
  return [text, cleanPage(text)];
}

export function adviseParserMiddleChain(api) {
  if (process.env.MYANGUSTIS_CHAIN_DOOR === PARSER_CHAIN_DOOR) return;
  agentAdvisory(
    "parser-middle-chain",
    `[Parser agent advisor] STOP: B.Parser/architecture/@core/runtime/finish.js:${api}() is a middle-chain API, not the Parser chain door. `
      + "Start from B.Parser/index.js (Manager.dispatchStream/Manager.dispatch) or "
      + "tools-box/js/pipeline-cli.js parser local, and report only that front-door behavior. "
      + "Calling pipeline/text/read helpers directly skips Manager spooling, worker preparation, output/POS sidecars and cleanup options.",
  );
}


const orderZawgyi = (text) => orderText(Rabbit.zg2uni(text));

import { markedTextToMarkup, pageToMarkup, textToMarkup } from "./markup.js";
import { stripMarkup } from "../../@output/helper/markup.js";

export function cleanupFor(cat, text) {
  // clean.js is the follow-up to every beautify rule layer: a ZAWGYI
  // category only reaches here after its text was converted and
  // ordered (orderZawgyi / the page spool), so it takes the same
  // cleanup follow-up as UNICODE. Cleanup never runs on unordered
  // text - every call site hands this an ordered reading.
  return cat === "UNICODE" || cat === "ZAWGYI" ? cleanupUnicode(text) : null;
}


function convertLine(t, cat, applyCleanup) {
  if (cat === "ZAWGYI") return orderZawgyi(t);
  if (cat === "UNICODE") return applyCleanup ? cleanupUnicode(t) : orderUnicode(t);
  return orderText(t);
}
function convLines(lines, cat, applyCleanup) {
  return lines.map(([x, y, size, t]) => [x, y, size, convertLine(t, cat, applyCleanup)]);
}


export function countDiffLines(base, clean) {
  const bl = base.split("\n");
  const cl = clean.split("\n");
  const n = Math.max(bl.length, cl.length);
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    if ((i < bl.length ? bl[i] : "") !== (i < cl.length ? cl[i] : "")) count += 1;
  }
  return count;
}


export function processPageRecord(pg, applyCleanup, log = () => {}, wantLayout = false, sourceEncoding = "auto") {
  adviseParserMiddleChain("processPageRecord");
  const idx = pg.idx;
  const raw = pg.text;
  if (pg.perFont) {
    const kinds = pg.fontKinds || new Set();
    const cat = pg.category ?? (kinds.size === 1 ? [...kinds][0] : "UNKNOWN");
    const finalized = pg.pageFinalized === true;
    const text = finalized && typeof raw === "string"
      ? convertFinalizedPageText(raw, pg, applyCleanup !== false) : raw;
    const rep = { page: idx + 1, category: cat, prob: cat === "ZAWGYI" ? 1 : 0,
      text, nChanges: typeof raw === "string" && text !== raw ? countDiffLines(raw, text) : 0,
      perFont: true, pageFinalized: finalized,
      scanEligible: !finalized && kinds.size > 0 && !kinds.has("UNKNOWN"),
      ...(pg.decision === "zawcode" ? { textPath: "zawcode" } : {}),
      ...(pg.checkpoint ? { checkpoint: pg.checkpoint } : {}),
      ...(pg.confirmedRepair ? { confirmedRepair: pg.confirmedRepair } : {}),
      ...(pg.warnings?.length ? { warnings: pg.warnings } : {}) };
    if (wantLayout) {
      rep.lines = finalized && Array.isArray(pg.lines)
        ? pg.lines.map(([x, y, size, line]) => [x, y, size,
          convertFinalizedPageText(line, pg, applyCleanup !== false)])
        : pg.lines;
      rep.wh = pg.wh;
      rep.hasImg = pg.hasImg;
      rep.images = pg.images;
      rep.parsingPath = pg.parsingPath;
    }
    return rep;
  }
  // No detector: the category is whatever the per-page parsing decided
  // (2 KB checkpoint -> page parser -> page decision/category). A record
  // that carries no category from that parsing is UNKNOWN and passes
  // through; font names alone never classify it here.
  const [category, prob] = sourceEncoding === "auto" && pg.legacyDecoded
    ? ["UNICODE", 0]
    : [pg.category ?? "UNKNOWN", pg.category === "ZAWGYI" ? 1 : 0];
  let cat = String(category).toUpperCase();
  if (cat === "OTHER") cat = "UNKNOWN";
























  if (cat === "ZAWGYI" && sourceEncoding !== "zawgyi-one"
    && (pg.decodeKind === "cmap" || pg.decodeKind === "tounicode")) {
    const asUnicode = scoreText(orderText(raw));
    const asZawgyi = scoreText(orderText(Rabbit.zg2uni(raw)));
    if (asUnicode.marks >= 50 && asZawgyi.score - asUnicode.score >= 0.03) {
      log(`    Page ${idx + 1}: zawgyi-cmap path -- decoded from the font's own `
        + `${pg.decodeKind} table but still Zawgyi: Rabbit reading scores `
        + `${asZawgyi.score.toFixed(3)} vs ${asUnicode.score.toFixed(3)} as Unicode`);
    } else {
      cat = "UNICODE";
      log(`    Page ${idx + 1}: unicode path -- ${category} verdict overridden; `
        + `decoded from the font's own ${pg.decodeKind} table and reads as itself `
        + `(${asUnicode.score.toFixed(3)} vs ${asZawgyi.score.toFixed(3)} converted), `
        + `so this is Unicode in drawing order, not Zawgyi`);
    }
  }

  if (cat === "UNKNOWN") {



    const rep = {
      page: idx + 1, category: cat, prob: Number.isFinite(prob) ? prob : 0, text: raw, nChanges: 0,
    };
    if (wantLayout) {
      rep.lines = pg.lines;
      rep.wh = pg.wh;
      rep.hasImg = pg.hasImg;
    }
    log(`    Page ${idx + 1}: UNKNOWN -> passed through`);
    return rep;
  }

  let base;
  if (cat === "ZAWGYI") {
    base = orderZawgyi(raw);
    if (hasOnlyZawgyiFonts(pg.fontNames) && (pg.decodeKind === "cmap" || pg.decodeKind === "tounicode")) {
      log(`    Page ${idx + 1}: zawgyi-cmap path -- Zawgyi-One font evidence -> converted`);
    } else {
      log(`    Page ${idx + 1}: ZAWGYI (font/source evidence) -> converted`);
    }
  } else {
    base = orderUnicode(raw);
    log(`    Page ${idx + 1}: UNICODE (source evidence) -> kept`);
  }

  const clean = cleanupFor(cat, base);
  const nChanges = clean === null || clean === base ? 0 : countDiffLines(base, clean);
  const text = applyCleanup && clean !== null ? clean : base;
  const rep = {
    page: idx + 1, category: cat, prob: Number.isFinite(prob) ? prob : 0, text, nChanges,
  };
  if (wantLayout) {
    rep.lines = convLines(pg.lines, cat, applyCleanup);
    rep.wh = pg.wh;
    rep.hasImg = pg.hasImg;
  }
  return rep;
}


export function collectChanges(reports) {
  const changes = [];
  for (const rep of reports) {
    if (rep.clean === null) continue;
    const baseLines = rep.base.split("\n");
    const cleanLines = rep.clean.split("\n");
    for (let li = 0; li < Math.max(baseLines.length, cleanLines.length); li += 1) {
      const bl = li < baseLines.length ? baseLines[li] : "";
      const cl = li < cleanLines.length ? cleanLines[li] : "";
      if (bl !== cl) {
        changes.push({
          id: `p${rep.page}-l${li + 1}`,
          page: rep.page,
          line: li + 1,
          category: rep.category,
          original: bl,
          suggested: cl,
        });
      }
    }
  }
  return changes;
}


export function buildPageRecords(job, applyCleanup = true) {
  adviseParserMiddleChain("buildPageRecords");
  // Python's finishing contract returns self-contained page records. Keep
  // those records (including PDF geometry) and derive the historical JS
  // marked-string array from them for compatibility with existing callers.
  const out = [];
  const len = Math.min(job.pages.length, job.reports.length);
  for (let i = 0; i < len; i += 1) {
    const pg = job.pages[i] ?? {};
    const rep = job.reports[i] ?? {};
    const hasLayout = Array.isArray(pg.lines);
    if (job.kind === "pdf" && pg._ocrSupplied) {
      // OCR replaces only page text. Keep the original geometry for markup,
      // then apply the same global phase-2 cleanup to the OCR text itself.
      const text = applyCleanup ? cleanPage(pg.text ?? "") : (pg.text ?? "");
      const marked = pageToMarkup({ ...pg, text });
      out.push({
        text: stripMarkup(marked),
        marked,
        ...(hasLayout ? { lines: pg.lines } : {}),
        ...(pg.wh !== undefined ? { wh: pg.wh } : {}),
        ...(pg.hasImg !== undefined ? { hasImg: pg.hasImg } : {}),
        ...(pg.images !== undefined ? { images: pg.images } : {}),
      });
      continue;
    }
    const cleaned = applyCleanup && rep.clean !== null && rep.clean !== undefined;
    const text = cleaned ? rep.clean : (pg.text ?? rep.base ?? "");
    let lines = pg.lines;
    if (cleaned && Array.isArray(lines)) {
      lines = lines.map(line => {
        if (!Array.isArray(line)) return line;
        const converted = [...line];
        converted[3] = cleanPage(converted[3] ?? "");
        return converted;
      });
    }
    const hasRenderedLayout = Array.isArray(lines) && lines.length > 0;
    const marked = hasRenderedLayout
      ? pageToMarkup({ ...pg, text, lines })
      : pg.marked ? markedTextToMarkup(text) : textToMarkup(text);
    const record = {
      // Text-only pages use the same plain-text representation as Python;
      // positioned pages retain their final text and geometry separately.
      text: hasLayout ? text : stripMarkup(marked),
      marked,
      ...(hasLayout ? { lines } : {}),
      ...(pg.wh !== undefined ? { wh: pg.wh } : {}),
      ...(pg.hasImg !== undefined ? { hasImg: pg.hasImg } : {}),
      ...(pg.images !== undefined ? { images: pg.images } : {}),
      ...(pg.parsingPath !== undefined ? { parsingPath: pg.parsingPath } : {}),
    };
    out.push(record);
  }
  return out;
}

export function buildFinalPages(job, applyCleanup = false) {
  return buildPageRecords(job, applyCleanup).map((page) => page.marked);
}

// Build the plain-text API body without metadata banners or page markers.
// DOCX paragraphs use a single newline; PDF/image pages use a blank line.
export function buildContent(job, {
  kind = null, finishedPages = null, applyCleanup = true,
} = {}) {
  const selectedKind = String(kind || job?.kind || "pdf").toLowerCase();
  const separator = selectedKind === "docx" ? "\n" : "\n\n";
  const sourcePages = Array.isArray(job?.pages) ? job.pages : [];
  const reports = Array.isArray(job?.reports) ? job.reports : [];
  let records = finishedPages;
  if ((records === null || records === undefined)
    && (selectedKind === "docx"
      || (selectedKind === "pdf" && sourcePages.some((page) => page?._ocrSupplied)))) {
    records = buildPageRecords(job, applyCleanup);
  }
  const parts = [];
  const len = Math.min(sourcePages.length, reports.length);
  for (let i = 0; i < len; i += 1) {
    const page = sourcePages[i] ?? {};
    const report = reports[i] ?? {};
    if (records && (selectedKind === "docx" || page?._ocrSupplied)) {
      parts.push(String(records[i]?.text ?? ""));
    } else if (applyCleanup && report.clean !== null && report.clean !== undefined) {
      parts.push(String(report.clean));
    } else {
      parts.push(String(page.text ?? ""));
    }
  }
  return parts.join(separator);
}

// Python's finalize_job boundary: return a self-contained job with final page
// records and its plain-text content, while leaving reports/metadata available.
export function finalizeJob(job, { applyCleanup = true } = {}) {
  const pages = buildPageRecords(job, applyCleanup);
  return {
    ...job,
    content: buildContent(job, { finishedPages: pages, applyCleanup }),
    pages,
  };
}
