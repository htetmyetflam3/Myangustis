import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { parseDecoding } from "../../B.Parser/architecture/@core/run.js";
import { buildFinalPages } from "../../B.Parser/architecture/@core/runtime/finish.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const IMAGE = path.join(REPO, "B.Parser/public/Frontend/frontend-react/public/images/hero-grammar.png");
const JPEG = path.join(REPO, "B.Parser/public/Frontend/frontend-bootstrap/public/images/band.jpg");

test("bare-image OCR uses shared finishing and propagates page metadata", async () => {
  const parsed = await parseDecoding({
    kind: "ocr", source: IMAGE,
    ocrModule: { ocrImage: async () => "\u200bကမၻာ\n" },
  });
  assert.deepEqual(parsed.ocrPages, [1]);
  assert.equal(parsed.reports[0].decision, "ocr");
  assert.equal(parsed.reports[0].base, "\u200bကမၻာ\n");
  assert.equal(parsed.reports[0].clean, "ကမ္ဘာ\n");
  assert.equal(parsed.pages[0], "ကမ္ဘာ\n");
});

test("image-only PDF OCR records successful pages and cleans final text", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-pdf-run-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const document = await PDFDocument.create();
  const image = await document.embedJpg(await fs.promises.readFile(JPEG));
  const page = document.addPage([200, 200]);
  page.drawImage(image, { x: 0, y: 0, width: 200, height: 200 });
  const source = path.join(directory, "image-only.pdf");
  await fs.promises.writeFile(source, await document.save({ useObjectStreams: false }));

  let calls = 0;
  const ocrModule = { ocrPdfPage: async () => { calls += 1; return "\u200bကမၻာ\n"; } };
  const parsed = await parseDecoding({ kind: "pdf", source, ocrModule });
  assert.deepEqual(parsed.ocrPages, [1]);
  assert.equal(parsed.reports[0].base, "");
  assert.equal(parsed.reports[0].clean, "");
  assert.equal(parsed.pages[0], "ကမ္ဘာ\n");
  assert.equal(calls, 1);

  const previous = process.env.PRASER_OCR;
  process.env.PRASER_OCR = "off";
  try {
    const disabled = await parseDecoding({ kind: "pdf", source, ocrModule });
    assert.deepEqual(disabled.ocrPages, []);
    assert.equal(disabled.pages[0], "");
    assert.equal(calls, 1);
  } finally {
    if (previous === undefined) delete process.env.PRASER_OCR;
    else process.env.PRASER_OCR = previous;
  }
});

test("bare-image OCR is explicitly disabled by PRASER_OCR=off", async t => {
  const previous = process.env.PRASER_OCR;
  process.env.PRASER_OCR = "off";
  t.after(() => {
    if (previous === undefined) delete process.env.PRASER_OCR;
    else process.env.PRASER_OCR = previous;
  });
  let calls = 0;
  await assert.rejects(parseDecoding({
    kind: "ocr", source: IMAGE,
    ocrModule: { ocrImage: async () => { calls += 1; return "က"; } },
  }), /OCR is disabled by PRASER_OCR/);
  assert.equal(calls, 0);
});

test("PDF OCR final pages retain markup while applying phase-2 cleanup", () => {
  const pages = buildFinalPages({
    kind: "pdf",
    pages: [{ text: "\u200b<က>", _ocrSupplied: true }],
    reports: [{ page: 1, base: "", clean: "" }],
  }, true);
  assert.deepEqual(pages, ["&lt;က&gt;"]);
});
