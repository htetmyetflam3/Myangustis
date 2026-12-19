/*
(output/docx) DOCX output writers. The markup writer streams the shared
marked-up page representation; the layout writer is the Python-compatible
positioned representation for PDF page records. Both stream
word/document.xml into the zip rather than holding a whole book.
*/
import { BURMESE_FONTS, DEFAULT_BURMESE_KEY } from "../helper/output-fonts.js";
import { parseMarkup, stripMarkup } from "../helper/markup.js";
import { ZipStreamWriter } from "../../@core/docx/zip.js";
import { pyRound } from "../../@helper/pylib.js";

const BURMESE_DOCX_NAME = BURMESE_FONTS[DEFAULT_BURMESE_KEY].docx;

export function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const TWIPS = 20;
const LH = 1.2;
export function hasMyanmar(text) {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x1000 && cp <= 0x109f) return true;
  }
  return false;
}

export function sectPr(wPt, hPt) {
  return `<w:sectPr><w:pgSz w:w="${pyRound(wPt * TWIPS)}" w:h="${pyRound(hPt * TWIPS)}"/>`
    + `<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" `
    + `w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
}

const HEADING_SIZE = { h1: 16, h2: 13, p: 11 };

function runXml(run, size) {
  const bm = hasMyanmar(run.text) ? BURMESE_DOCX_NAME : "Anonymous Pro";
  const rpr = `<w:rPr><w:rFonts w:ascii="Anonymous Pro" w:hAnsi="Anonymous Pro" `
    + `w:cs="${bm}"/>${run.bold ? "<w:b/>" : ""}${run.italic ? "<w:i/>" : ""}`
    + `<w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr>`;
  return `<w:r>${rpr}<w:t xml:space="preserve">${esc(run.text)}</w:t></w:r>`;
}

function paraXml(block) {
  const size = HEADING_SIZE[block.tag] ?? 11;
  const lineTw = Math.max(1, pyRound(size * LH * TWIPS));
  const ppr = `<w:pPr><w:spacing w:before="0" w:after="120" `
    + `w:line="${lineTw}" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr>`;
  const lines = block.lines.map((runs, i) =>
    (i ? "<w:r><w:br/></w:r>" : "") + runs.map((run) => runXml(
      block.tag === "p" ? run : { ...run, bold: true }, size)).join(""));
  return `<w:p>${ppr}${lines.join("")}</w:p>`;
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  + '</Types>';

const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  + '</Relationships>';

const DOC_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>';

function markedPage(page) {
  if (typeof page === "string") return page;
  return String(page?.marked ?? page?.text ?? "");
}

function finiteNumber(value, fallback) {
  if (value === null || value === undefined) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function layoutPage(page) {
  if (typeof page === "string") return { text: stripMarkup(page), lines: [], wh: null, hasImg: false };
  const record = page ?? {};
  return {
    text: record.text === undefined || record.text === null
      ? stripMarkup(markedPage(record))
      : String(record.text),
    lines: Array.isArray(record.lines) ? record.lines : [],
    wh: Array.isArray(record.wh) && record.wh.length >= 2 ? record.wh : null,
    hasImg: Boolean(record.hasImg ?? record.has_img),
  };
}

function lineValues(line) {
  if (Array.isArray(line)) return line;
  return [line?.x, line?.y, line?.size, line?.text, line?.font];
}

// Python's exact-layout paragraph: x is a left indent, y is converted from
// PDF bottom-up coordinates to a cumulative top-down spacing value.
function layoutPara(xTw, beforeTw, size, text) {
  const safeSize = finiteNumber(size, 11);
  const half = Math.max(1, pyRound(safeSize * 2));
  const lineTw = Math.max(1, pyRound(safeSize * LH * TWIPS));
  const bm = hasMyanmar(text) ? BURMESE_DOCX_NAME : "Anonymous Pro";
  const rpr = `<w:rPr><w:rFonts w:ascii="Anonymous Pro" w:hAnsi="Anonymous Pro" `
    + `w:cs="${bm}"/><w:sz w:val="${half}"/><w:szCs w:val="${half}"/></w:rPr>`;
  const ppr = `<w:pPr><w:spacing w:before="${Math.max(0, pyRound(beforeTw))}" w:after="0" `
    + `w:line="${lineTw}" w:lineRule="exact"/>`
    + `<w:ind w:left="${Math.max(0, pyRound(xTw))}" w:right="0" w:firstLine="0"/>`
    + `<w:jc w:val="left"/></w:pPr>`;
  return `<w:p>${ppr}<w:r>${rpr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
}

function layoutPageXml(page, isLast) {
  const record = layoutPage(page);
  const wPt = finiteNumber(record.wh?.[0], 612.0);
  const hPt = finiteNumber(record.wh?.[1], 792.0);
  const chunk = [];
  if (record.lines.length) {
    let prevBase = null;
    let prevH = 0.0;
    for (const line of record.lines) {
      const [x, y, size, text] = lineValues(line);
      const value = String(text ?? "");
      if (!value) continue;
      const safeSize = finiteNumber(size, 11);
      const baseTop = hPt - finiteNumber(y, 0);
      const before = prevBase === null
        ? Math.max(0.0, baseTop - safeSize)
        : Math.max(0.0, baseTop - prevBase - prevH);
      prevBase = baseTop;
      prevH = safeSize * LH;
      chunk.push(layoutPara(finiteNumber(x, 0) * TWIPS, before * TWIPS, safeSize, value));
    }
  } else if (record.text) {
    // DOCX and OCR records have no source geometry. Flow their text rather
    // than emitting an empty page, matching Python's layout fallback.
    for (const line of record.text.split("\n")) {
      chunk.push(line ? layoutPara(0.0, 0.0, 11.0, line) : "<w:p/>");
    }
  } else if (record.hasImg) {
    chunk.push(layoutPara(20 * TWIPS, 20 * TWIPS, 10, "[image-only page]"));
  }
  if (!isLast) chunk.push(`<w:p><w:pPr>${sectPr(wPt, hPt)}</w:pPr></w:p>`);
  else chunk.push(sectPr(wPt, hPt));
  return chunk.join("");
}

async function writeZip(outPath, body) {
  const zip = new ZipStreamWriter(outPath);
  try {
    await zip.writestr("[Content_Types].xml", CONTENT_TYPES);
    await zip.writestr("_rels/.rels", RELS);
    await zip.member("word/document.xml").stream(body());
    await zip.close();
  } finally {
    zip.abort();
  }
  return outPath;
}

export async function writeDocxMarkup(outPath, markedPages, pageCount = markedPages.length) {
  async function* body() {
    yield DOC_HEAD;
    let i = 0;
    for await (const marked of markedPages) {
      for (const block of parseMarkup(markedPage(marked))) yield paraXml(block);
      i += 1;
      if (i < pageCount) yield '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    }
    if (i !== pageCount) throw new Error("Page count changed while writing DOCX");
    yield sectPr(612.0, 792.0);
    yield "</w:body></w:document>";
  }
  return writeZip(outPath, body);
}

// Positioned DOCX counterpart of Python's _write_docx_layout. Each page gets
// its own section size and each extracted line keeps its source coordinates.
export async function writeDocxLayout(outPath, pages, pageCount = pages.length) {
  if (!Number.isInteger(pageCount) || pageCount < 0) {
    throw new TypeError("writeDocxLayout: a non-negative page count is required");
  }
  async function* body() {
    yield DOC_HEAD;
    let i = 0;
    for await (const page of pages) {
      yield layoutPageXml(page, i === pageCount - 1);
      i += 1;
    }
    if (i !== pageCount) throw new Error("Page count changed while writing DOCX layout");
    if (i === 0) yield sectPr(612.0, 792.0);
    yield "</w:body></w:document>";
  }
  return writeZip(outPath, body);
}
