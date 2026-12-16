import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isConvertibleFile, convertibleExtensions, convertToText } from '../lib/parser.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SAMPLE_PDF = path.join(REPO, 'B.Parser/public/Frontend/frontend-bootstrap/public/samples/sample.pdf');

function withEnv(name, value, fn) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

test('convertible extensions default to pdf', () => {
  withEnv('PARSER_CONVERT_EXTENSIONS', undefined, () => {
    assert.deepEqual(convertibleExtensions(), ['pdf']);
    assert.equal(isConvertibleFile('Book.PDF', 'application/pdf'), true);
    assert.equal(isConvertibleFile('photo.png', 'image/png'), false);
    assert.equal(isConvertibleFile('file', 'application/pdf'), true);
  });
});

test('PARSER_CONVERT_EXTENSIONS configures what is converted (empty disables)', () => {
  withEnv('PARSER_CONVERT_EXTENSIONS', 'pdf, docx', () => {
    assert.deepEqual(convertibleExtensions(), ['pdf', 'docx']);
    assert.equal(isConvertibleFile('notes.docx', ''), true);
  });
  withEnv('PARSER_CONVERT_EXTENSIONS', '', () => {
    assert.deepEqual(convertibleExtensions(), []);
    assert.equal(isConvertibleFile('book.pdf', 'application/pdf'), false);
  });
});

test('convertToText runs the Myangustis Parser and writes a .txt with the source name', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-parser-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const input = path.join(dir, 'upload.pdf');
  fs.copyFileSync(SAMPLE_PDF, input);

  const outDir = path.join(dir, 'out');
  const result = await convertToText(input, 'My Book.pdf', outDir);

  assert.equal(result.txtFilename, 'My Book.txt');
  assert.ok(fs.existsSync(result.txtPath), 'txt file exists');
  assert.equal(path.dirname(result.txtPath), outDir);
  assert.equal(result.to, 'txt');
  assert.equal(result.pages, 100);
  assert.ok(result.textChars > 1000);
  assert.equal(result.counts.ZAWGYI + result.counts.UNICODE + result.counts.UNKNOWN, 100);

  const body = fs.readFileSync(result.txtPath, 'utf8');
  assert.match(body, /^# Source: My Book\.pdf/);
  assert.match(body, /^# Pages: 100/m);
});
