import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { processDocxBytes } from "../../B.Parser/architecture/@core/docx/source.js";
import { parseDecoding } from "../../B.Parser/architecture/@core/run.js";
import { ZipStreamWriter } from "../../B.Parser/architecture/@core/docx/zip.js";

function documentXml({ bodyText = "မင်္ဂလာ", runProps = "" } = {}) {
  return `<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
 <w:body>
  <w:p><w:r><w:rPr>${runProps}</w:rPr><w:t>${bodyText}</w:t></w:r></w:p>
  <w:p><w:r><w:drawing><a:blip r:embed="rIdImage"/></w:drawing></w:r></w:p>
  <w:p><w:r><w:t>After</w:t></w:r></w:p>
 </w:body></w:document>`;
}

async function sampleDocx(options = {}) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "docx-ocr-fixture-"));
  const archive = path.join(dir, "sample.docx");
  const zip = new ZipStreamWriter(archive);
  const entries = [
    ["[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", documentXml(options)],
    ["word/_rels/document.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/></Relationships>`],
    ["word/media/image.png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
  ];
  try {
    for (const [name, data] of entries) await zip.writestr(name, data);
    await zip.close();
    return await fs.promises.readFile(archive);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

test("DOCX OCR replacements enter shared cleanup before final pages", async () => {
  const imageDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "docx-ocr-stage-test-"));
  const replacements = new Map();
  const calls = [];
  let job;
  try {
    job = await processDocxBytes(await sampleDocx(), "sample.docx", () => {}, {
      imageDir,
      sourceEncoding: "unicode",
      ocrImages: async (files) => {
        calls.push(...files.map((file) => file.id));
        for (const file of files) replacements.set(file.marker, "\u200bက");
        return replacements;
      },
    });
  } finally {
    await fs.promises.rm(imageDir, { recursive: true, force: true });
  }
  assert.deepEqual(calls, ["0001"]);
  assert.ok(!job.reports[0].base.includes("\uE000OCR-"));
  assert.ok(!job.reports[0].clean.includes("\uE000OCR-"));
  assert.ok(!job.pages[0].text.includes("\uE000OCR-"));
  assert.ok(job.reports[0].base.includes("\u200b"));
  assert.ok(!job.reports[0].clean.includes("\u200b"));
  assert.match(job.reports[0].clean, /က/);
});

test("parseDecoding propagates DOCX OCR image ids through the callback contract", async () => {
  const parsed = await parseDecoding({
    kind: "docx",
    source: await sampleDocx({ bodyText: "Before" }),
    ocrModule: { ocrImage: async () => "ကမၻာ\u200b\n" },
  });
  assert.deepEqual(parsed.ocrPages, ["0001"]);
  assert.equal(parsed.reports[0].decision, "unknown");
  assert.equal(parsed.reports[0].clean, "Before\nကမ္ဘာ\nAfter");
  assert.ok(!parsed.pages[0].includes("\uE000"));
});

test("OCR off removes DOCX markers without invoking the OCR module", async () => {
  const previous = process.env.PRASER_OCR;
  process.env.PRASER_OCR = "off";
  let calls = 0;
  try {
    const parsed = await parseDecoding({
      kind: "docx",
      source: await sampleDocx({ bodyText: "Before" }),
      ocrModule: { ocrImage: async () => { calls += 1; return "က"; } },
    });
    assert.deepEqual(parsed.ocrPages, []);
    assert.equal(calls, 0);
    assert.ok(!parsed.reports[0].clean.includes("\uE000"));
    assert.ok(!parsed.pages[0].includes("\uE000"));
  } finally {
    if (previous === undefined) delete process.env.PRASER_OCR;
    else process.env.PRASER_OCR = previous;
  }
});

test("DOCX OCR follows each source lane before shared cleanup and keeps image ids", async () => {
  const cases = [
    {
      name: "unknown", bodyText: "Before", runProps: "",
      ocr: "ကမၻာ\u200b\n", expected: "Before\nကမ္ဘာ\nAfter",
    },
    {
      name: "unicode", bodyText: "မြန်မာ",
      runProps: '<w:rFonts w:ascii="Padauk" w:hAnsi="Padauk"/>',
      ocr: "ကမၻာ\u200b\n", expected: "မြန်မာ\nကမ္ဘာ\nAfter",
    },
    {
      name: "zawgyi", bodyText: "ေကာင္းကင္",
      runProps: '<w:rFonts w:ascii="Zawgyi-One" w:hAnsi="Zawgyi-One"/>',
      ocr: "ကောင်းကင် ကမၻာ\u200b\n",
      expected: "ကောင်းကင်\nကောင်းကင် ကမ္ဘာ\nAfter",
    },
  ];
  for (const item of cases) {
    const imageDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "docx-ocr-lane-test-"));
    try {
      const replacements = new Map();
      const job = await processDocxBytes(await sampleDocx(item), "input.docx", () => {}, {
        imageDir,
        ocrImages: async (files) => {
          for (const file of files) replacements.set(file.marker, item.ocr);
          return { replacements, ocrPages: files.map((file) => file.id) };
        },
      });
      assert.deepEqual(job.ocrPages, ["0001"], item.name);
      assert.equal(job.reports[0].clean, item.expected, item.name);
      assert.ok(!job.reports[0].clean.includes("\uE000"), item.name);
      assert.ok(job.changes.some((change) => change.suggested.endsWith("ကမ္ဘာ")), item.name);
    } finally {
      await fs.promises.rm(imageDir, { recursive: true, force: true });
    }
  }
});
