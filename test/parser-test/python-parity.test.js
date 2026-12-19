import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { convert } from "../../B.Parser/index.js";
import { parseDecoding } from "../../B.Parser/architecture/@core/run.js";
import {
  buildContent,
  buildFinalPages,
  buildPageRecords,
  finalizeJob,
} from "../../B.Parser/architecture/@core/runtime/finish.js";
import { writeOutputFile } from "../../B.Parser/architecture/@core/requested.js";
import {
  readCentralDirectory,
  readEntry,
  ZipStreamWriter,
} from "../../B.Parser/architecture/@core/docx/zip.js";

async function temporaryDirectory(t, prefix) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function docxFixture(t, bodyText = "Hello") {
  const directory = await temporaryDirectory(t, "parser-python-parity-");
  const source = path.join(directory, "input.docx");
  const zip = new ZipStreamWriter(source);
  try {
    await zip.writestr("[Content_Types].xml", "<?xml version=\"1.0\"?><Types/>");
    await zip.writestr("word/document.xml", `<?xml version="1.0"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body><w:p><w:r><w:t>${bodyText}</w:t></w:r></w:p></w:body>
      </w:document>`);
    await zip.close();
  } finally {
    zip.abort();
  }
  return source;
}

function readDocumentXml(file) {
  const bytes = fs.readFileSync(file);
  const entries = readCentralDirectory(bytes);
  const entry = entries.get("word/document.xml");
  assert.ok(entry, "DOCX contains word/document.xml");
  return readEntry(bytes, entry).toString("utf8");
}

function engineReturning(rawPos) {
  return () => (async function* () {
    yield { rawPos };
  })();
}

test("parseDecoding exposes pageRecords without changing legacy pages", async (t) => {
  const source = await docxFixture(t, "Hello");
  const parsed = await parseDecoding({ kind: "docx", source, filename: "input.docx" });
  assert.equal(parsed.pages.length, 1);
  assert.equal(typeof parsed.pages[0], "string");
  assert.equal(parsed.pageRecords.length, 1);
  assert.equal(parsed.pageRecords[0].text, "Hello");
  assert.equal(parsed.pageRecords[0].marked, parsed.pages[0]);
  assert.equal(parsed.content, "Hello");
  assert.deepEqual(parsed.changes, []);
  assert.deepEqual(parsed.metadata, {});
  assert.equal(parsed.sourceEncoding, "auto");
});

test("pageRecords retain PDF geometry while final pages keep their markup contract", (t) => {
  const previous = process.env.MYANGUSTIS_CHAIN_DOOR;
  process.env.MYANGUSTIS_CHAIN_DOOR = "ParserManager";
  t.after(() => {
    if (previous === undefined) delete process.env.MYANGUSTIS_CHAIN_DOOR;
    else process.env.MYANGUSTIS_CHAIN_DOOR = previous;
  });
  const job = {
    kind: "pdf",
    pages: [{
      text: "\u200bက",
      lines: [[10, 700, 12, "\u200bက", "Regular"]],
      wh: [300, 400],
      hasImg: true,
      images: [{ pageSized: true }],
    }],
    reports: [{ page: 1, base: "\u200bက", clean: "က" }],
  };
  const [record] = buildPageRecords(job, true);
  assert.equal(record.text, "က");
  assert.equal(record.marked, "က");
  assert.deepEqual(record.wh, [300, 400]);
  assert.equal(record.hasImg, true);
  assert.deepEqual(record.images, [{ pageSized: true }]);
  assert.equal(record.lines[0][3], "က");
  assert.deepEqual(buildFinalPages(job, true), ["က"]);
});

test("finalizeJob builds Python-style content and retains job metadata", (t) => {
  const previous = process.env.MYANGUSTIS_CHAIN_DOOR;
  process.env.MYANGUSTIS_CHAIN_DOOR = "ParserManager";
  t.after(() => {
    if (previous === undefined) delete process.env.MYANGUSTIS_CHAIN_DOOR;
    else process.env.MYANGUSTIS_CHAIN_DOOR = previous;
  });
  const job = {
    kind: "pdf",
    filename: "book.pdf",
    metadata: { source: "fixture" },
    pages: [{ text: "raw one" }, { text: "clean two", _ocrSupplied: true }],
    reports: [
      { page: 1, base: "raw one", clean: "clean one" },
      { page: 2, base: "raw two", clean: "report two" },
    ],
    changes: [{ id: "preview" }],
    encodingPath: "unicode",
    npages: 2,
  };
  const finalized = finalizeJob(job);
  assert.equal(finalized.content, "clean one\n\nclean two");
  assert.equal(finalized.pages[0].text, "clean one");
  assert.equal(finalized.pages[1].text, "clean two");
  assert.equal(finalized.encodingPath, "unicode");
  assert.deepEqual(finalized.metadata, { source: "fixture" });

  const docxJob = {
    kind: "docx",
    pages: [{ text: "one", marked: true }, { text: "two", marked: true }],
    reports: [{ clean: "<b>one</b>" }, { clean: "two" }],
  };
  assert.equal(buildContent(docxJob), "one\ntwo");
});

test("default output publication performs POS scan and returns its report", async (t) => {
  const directory = await temporaryDirectory(t, "parser-default-pos-");
  const output = path.join(directory, "book.txt");
  const parsed = { filename: "book.pdf", kind: "pdf", pages: ["က"] };
  const written = await writeOutputFile(parsed, output, {
    bindEngine: engineReturning("က{F}"),
  });
  assert.equal(written.posScan.unknownCount, 1);
  assert.equal(written.posScan.memory[0].page, 1);
  assert.match(await fs.promises.readFile(output, "utf8"), /က/u);
});

test("convert uses POS-before-publish by default", async (t) => {
  const source = await docxFixture(t, "က");
  const directory = path.dirname(source);
  const output = path.join(directory, "converted.txt");
  const result = await convert(
    { path: source, filename: "input.docx" },
    output,
    { bindEngine: engineReturning("က{F}"), includePreview: true },
  );
  assert.equal(result.file, output);
  assert.equal(result.posScan.unknownCount, 1);
  assert.equal(result.text, "က");
  assert.equal(result.filename, "input.docx");
  assert.equal(result.method, "default");
  assert.equal(result.caller, "owner");
  assert.equal(result.parserRuntime, "javascript");
  assert.equal(result.sourceEncoding, "auto");
  assert.deepEqual(result.metadata, {});
  assert.deepEqual(result.changes, []);
  assert.match(await fs.promises.readFile(output, "utf8"), /က/u);
});

test("convert supports omitting text and including preview changes", async (t) => {
  const source = await docxFixture(t, "Hello");
  const output = path.join(path.dirname(source), "preview.txt");
  const result = await convert(
    { path: source, filename: "input.docx" },
    output,
    { scan: false, includeText: false, includePreview: true },
  );
  assert.equal("text" in result, false);
  assert.deepEqual(result.changes, []);
  assert.equal(result.method, "default");
  assert.match(await fs.promises.readFile(output, "utf8"), /Hello/u);
});

test("legacy marked pages are scanned as plain text, not markup", async (t) => {
  const directory = await temporaryDirectory(t, "parser-markup-pos-");
  const output = path.join(directory, "book.txt");
  let sourceText = "";
  const bindEngine = (request) => {
    sourceText = request.sourceText;
    return (async function* () { yield { rawPos: "က{F}" }; })();
  };
  await writeOutputFile(
    { filename: "book.pdf", kind: "pdf", pages: ["<b>က</b> &amp;Hello"] },
    output,
    { bindEngine },
  );
  assert.match(sourceText, /က/u);
  assert.doesNotMatch(sourceText, /<\/?b>/u);
  assert.doesNotMatch(sourceText, /&amp;/u);
});

test("default scan failure preserves an existing destination", async (t) => {
  const directory = await temporaryDirectory(t, "parser-default-pos-failure-");
  const output = path.join(directory, "book.txt");
  await fs.promises.writeFile(output, "previous result");
  const parsed = { filename: "book.pdf", kind: "pdf", pages: ["က"] };
  const bindEngine = () => {
    throw new Error("injected default POS failure");
  };
  await assert.rejects(writeOutputFile(parsed, output, { bindEngine }), /injected default POS failure/u);
  assert.equal(await fs.promises.readFile(output, "utf8"), "previous result");
  assert.deepEqual((await fs.promises.readdir(directory)).filter((name) => name.startsWith(".book.txt.")), []);
});

test("scan:false remains an explicit no-POS compatibility path", async (t) => {
  const directory = await temporaryDirectory(t, "parser-no-pos-");
  const output = path.join(directory, "book.txt");
  let calls = 0;
  const bindEngine = () => {
    calls += 1;
    return (async function* () { yield { rawPos: "က{F}" }; })();
  };
  const written = await writeOutputFile(
    { filename: "book.pdf", kind: "pdf", pages: ["က"] },
    output,
    { scan: false, bindEngine },
  );
  assert.equal(calls, 0);
  assert.equal("posScan" in written, false);
});

test("PRASER_DOCX_LAYOUT renders Python-style positioned page records", async (t) => {
  const directory = await temporaryDirectory(t, "parser-docx-layout-");
  const output = path.join(directory, "layout.docx");
  const previous = process.env.PRASER_DOCX_LAYOUT;
  process.env.PRASER_DOCX_LAYOUT = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.PRASER_DOCX_LAYOUT;
    else process.env.PRASER_DOCX_LAYOUT = previous;
  });
  const parsed = {
    filename: "book.pdf",
    kind: "pdf",
    pages: ["legacy markup must not be required"],
    pageRecords: [{
      text: "က",
      marked: "က",
      lines: [[10, 700, 12, "က"], [20, 680, 12, "A&B"]],
      wh: [300, 400],
      hasImg: false,
    }, {
      text: "Fallback",
      marked: "Fallback",
    }, {
      text: null,
      marked: "",
    }],
  };
  await writeOutputFile(parsed, output, { scan: false });
  const xml = readDocumentXml(output);
  assert.match(xml, /<w:pgSz w:w="6000" w:h="8000"\/>/u);
  assert.match(xml, /<w:ind w:left="200"/u);
  assert.match(xml, /<w:ind w:left="400"/u);
  assert.match(xml, /w:before="112"/u);
  assert.match(xml, /A&amp;B/u);
  assert.match(xml, /Fallback/u);
  assert.doesNotMatch(xml, />null</u);
  assert.match(xml, /<w:pgSz w:w="12240" w:h="15840"\/>/u);
});
