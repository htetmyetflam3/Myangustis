import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  convert,
  parseDecoding,
  withPreparedInput,
} from "../../B.Parser/index.js";
import { writeOutputFile } from "../../B.Parser/architecture/@core/requested.js";
import { ZipStreamWriter } from "../../B.Parser/architecture/@core/docx/zip.js";

async function docxFixture(t, bodyText = "Hello") {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "parser-stage-lifecycle-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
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
  return { directory, source };
}

test("prepared DOCX input is available to parseDecoding and removed on success", async (t) => {
  const { source } = await docxFixture(t);
  let scratch = null;
  const parsed = await withPreparedInput({ path: source }, "owner", async (prepared) => {
    scratch = prepared.path;
    assert.ok(fs.existsSync(scratch));
    // A prepared object is a stage-2 input, not merely a path to be unpacked
    // by every caller.
    return parseDecoding(prepared);
  });
  assert.match(parsed.pages.join("\n"), /Hello/u);
  assert.equal(fs.existsSync(scratch), false);
  assert.equal(fs.existsSync(source), true, "the caller-owned source is never removed");
});

test("prepared DOCX input is removed when the stage callback fails", async (t) => {
  const { source } = await docxFixture(t);
  let scratch = null;
  await assert.rejects(withPreparedInput({ path: source }, "owner", async (prepared) => {
    scratch = prepared.path;
    throw new Error("stage failed");
  }), /stage failed/u);
  assert.equal(fs.existsSync(scratch), false);
  assert.equal(fs.existsSync(source), true);
});

test("a parsed result can be rendered repeatedly without reopening its source", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "parser-output-stage-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const parsed = {
    filename: "book.pdf",
    kind: "pdf",
    counts: { UNKNOWN: 1 },
    pages: ["Hello"],
  };
  const first = path.join(directory, "first.txt");
  const second = path.join(directory, "second.txt");
  await writeOutputFile(parsed, first);
  await writeOutputFile(parsed, second);
  assert.deepEqual(await fs.promises.readFile(first), await fs.promises.readFile(second));
  assert.match(await fs.promises.readFile(first, "utf8"), /Hello/u);
});

test("scan-before-publish failure preserves the destination and cleans staging", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "parser-output-atomic-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const output = path.join(directory, "book.txt");
  await fs.promises.writeFile(output, "previous result");
  const parsed = { filename: "book.pdf", kind: "pdf", pages: ["က"] };
  const bindEngine = () => (async function* () {
    throw new Error("injected POS failure");
  })();
  await assert.rejects(writeOutputFile(parsed, output, { scan: true, bindEngine }), /injected POS failure/u);
  assert.equal(await fs.promises.readFile(output, "utf8"), "previous result");
  assert.deepEqual((await fs.promises.readdir(directory)).filter((name) => name.startsWith(".book.txt.")), []);
});

test("a successful requested POS scan returns its report after publication", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "parser-output-scan-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const output = path.join(directory, "book.txt");
  const parsed = { filename: "book.pdf", kind: "pdf", pages: ["က"] };
  const bindEngine = () => (async function* () {
    yield { rawPos: "က{F}" };
  })();
  const written = await writeOutputFile(parsed, output, { scan: true, bindEngine });
  assert.equal(written.posScan.unknownCount, 1);
  assert.equal(written.posScan.memory[0].page, 1);
  assert.match(await fs.promises.readFile(output, "utf8"), /က/u);
});

test("convert scopes its input and forwards scan-before-publish options", async (t) => {
  const { source, directory } = await docxFixture(t, "က");
  const output = path.join(directory, "converted.txt");
  const bindEngine = () => (async function* () {
    yield { rawPos: "က{F}" };
  })();
  const result = await convert(
    { bytes: await fs.promises.readFile(source), filename: "input.docx" },
    output,
    { scan: true, bindEngine },
  );
  assert.equal(result.file, output);
  assert.equal(result.posScan.unknownCount, 1);
  assert.deepEqual(result.ocrPages, []);
  assert.match(await fs.promises.readFile(output, "utf8"), /က/u);
});
