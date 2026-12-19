import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZipStreamWriter } from "../../B.Parser/architecture/@core/docx/zip.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const CLI = path.join(REPO, "tools-box/js/pipeline-cli.js");

function documentXml(text) {
  return `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
}

async function makeDocx(file, text) {
  const zip = new ZipStreamWriter(file);
  const entries = [
    ["[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", documentXml(text)],
  ];
  try {
    for (const [name, data] of entries) await zip.writestr(name, data);
    await zip.close();
  } catch (error) {
    await zip.close().catch(() => {});
    throw error;
  }
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => resolve({ code, stdout, stderr }));
  });
}

test("parser local recursively batches directories without overwriting outputs", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pipeline-cli-directory-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, "input");
  const output = path.join(root, "output");
  await fs.mkdir(path.join(input, "sub"), { recursive: true });
  await fs.mkdir(path.join(input, ".hidden"), { recursive: true });
  await makeDocx(path.join(input, "a.docx"), "က");
  await makeDocx(path.join(input, "sub", "b.docx"), "ခ");
  await makeDocx(path.join(input, ".hidden", "skip.docx"), "ဂ");
  await fs.writeFile(path.join(input, "junk.txt"), "not a Parser input");

  const first = await runCli(["parser", "local", input, "--out", output, "--format", "txt"]);
  assert.equal(first.code, 0, first.stderr);
  const summary = JSON.parse(first.stdout);
  assert.deepEqual(summary.files.map(item => item.input), ["a.docx", "sub/b.docx"]);
  assert.ok(summary.files.every(item => Array.isArray(item.ocrPages)));
  assert.equal(summary.failed, false);
  assert.ok(await fs.stat(path.join(output, "a.txt")));
  assert.ok(await fs.stat(path.join(output, "sub", "b.txt")));
  await assert.rejects(fs.stat(path.join(output, ".hidden", "skip.txt")), { code: "ENOENT" });
  const before = await fs.readFile(path.join(output, "a.txt"), "utf8");

  const second = await runCli(["parser", "local", input, "--out", output, "--format", "txt"]);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /Skipped all 2/);
  assert.equal(await fs.readFile(path.join(output, "a.txt"), "utf8"), before);

  const badOutput = await runCli(["parser", "local", input, "--out", path.join(root, "bad.txt")]);
  assert.notEqual(badOutput.code, 0);
  assert.match(badOutput.stderr, /Batch output must be a directory/);
});

test("directory batches do not rediscover outputs inside the input tree", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pipeline-cli-nested-output-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, "input");
  const output = path.join(input, "generated");
  await fs.mkdir(path.join(input, "sub"), { recursive: true });
  await makeDocx(path.join(input, "a.docx"), "က");
  await makeDocx(path.join(input, "sub", "b.docx"), "ခ");
  const args = ["parser", "local", input, "--out", output, "--format", "docx"];

  const first = await runCli(args);
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout).files.map(item => item.input), ["a.docx", "sub/b.docx"]);
  assert.ok(await fs.stat(path.join(output, "a.docx")));
  assert.ok(await fs.stat(path.join(output, "sub", "b.docx")));

  const second = await runCli(args);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /Skipped all 2/);
  assert.ok(!second.stdout.includes("generated"));
});
