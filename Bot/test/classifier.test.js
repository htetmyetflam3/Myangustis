import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFile, sanitizeFilename } from '../lib/classifier.js';

test('classifier handles numeric-prefixed extensions (7z, 3gp)', () => {
  assert.equal(classifyFile('backup.7z'), 'Documents');
  assert.equal(classifyFile('clip.3gp'), 'Videos');
  assert.equal(classifyFile('archive.tar.gz'), 'Documents');
});

test('classifier maps pdf/docx/csv and mime fallbacks', () => {
  assert.equal(classifyFile('book.PDF'), 'Documents');
  assert.equal(classifyFile('notes.docx'), 'Documents');
  assert.equal(classifyFile('data.csv'), 'Documents');
  assert.equal(classifyFile('mystery', 'application/pdf'), 'Documents');
  assert.equal(classifyFile('photo', 'image/heic'), 'Images');
  assert.equal(classifyFile('clip', 'video/webm'), 'Videos');
  assert.equal(classifyFile('song', 'audio/opus'), 'Audio');
  assert.equal(classifyFile('unknown.xyz'), 'Other');
});

test('sanitizeFilename replaces filesystem-hostile characters', () => {
  assert.equal(sanitizeFilename('a/b\\c:d?.pdf'), 'a_b_c_d_.pdf');
  assert.equal(sanitizeFilename(''), 'unnamed_file');
});
