import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initDatabase, getDb, setChatMonitoring } from '../lib/db.js';
import { initGoogleDrive } from '../lib/gdrive.js';
import { registerMessageListener } from '../lib/telegram.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SAMPLE_PDF = path.join(REPO, 'B.Parser/public/Frontend/frontend-bootstrap/public/samples/sample.pdf');

// Minimal GramJS-like client: captures the NewMessage handler and copies a
// local sample file where the bot asks downloadMedia() to write it.
function fakeTelegramClient(sampleFile) {
  let handler = null;
  return {
    client: {
      addEventHandler(cb) { handler = cb; },
      async downloadMedia(_msg, { outputFile }) { fs.copyFileSync(sampleFile, outputFile); }
    },
    get handler() { return handler; }
  };
}

function fakeMessage(overrides = {}) {
  return {
    id: 42,
    chatId: '777',
    peerId: { userId: '777' },
    message: '',
    document: {
      attributes: [{ fileName: 'sample.pdf' }],
      mimeType: 'application/pdf',
      size: fs.statSync(SAMPLE_PDF).size
    },
    media: { className: 'MessageMediaDocument' },
    isGroup: false,
    isChannel: false,
    async getSender() {
      return { id: 777, username: 'tester', firstName: 'Test', lastName: 'User' };
    },
    ...overrides
  };
}

async function runInTempDir(t, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-flow-'));
  const previousCwd = process.cwd();
  t.after(() => {
    process.chdir(previousCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  return fn(dir);
}

test('incoming PDF: archived to Drive and converted .txt uploaded + recorded', async (t) => {
  await runInTempDir(t, async (dir) => {
    initDatabase(path.join(dir, 'archive.db'));
    initGoogleDrive(); // no credentials -> mock mode
    setChatMonitoring('777', 'user', 'Tester', 'tester', true);

    const fake = fakeTelegramClient(SAMPLE_PDF);
    registerMessageListener(fake.client);
    const handler = fake.handler;
    assert.ok(handler, 'handler registered');

    await handler({ message: fakeMessage() });

    const row = getDb().prepare('SELECT * FROM archived_files WHERE chat_id = ? AND message_id = ?').get('777', 42);
    assert.ok(row, 'archived row exists');
    assert.equal(row.upload_status, 'completed');
    assert.equal(row.category, 'Documents');
    assert.equal(row.conversion_status, 'completed');
    assert.equal(row.converted_txt_name, 'sample.txt');
    assert.equal(row.converted_pages, 100);
    assert.match(row.converted_txt_file_id, /^mock_file_/);
    assert.match(row.converted_txt_folder_id, /^mock_folder_/);
    assert.equal(row.conversion_error, null);

    // Temp files are cleaned up after processing.
    const tempLeft = fs.existsSync(path.join(dir, 'temp'))
      ? fs.readdirSync(path.join(dir, 'temp'))
      : [];
    assert.deepEqual(tempLeft, []);

    // A duplicate delivery of the same message is skipped.
    await handler({ message: fakeMessage() });
    const count = getDb().prepare('SELECT COUNT(*) AS c FROM archived_files').get().c;
    assert.equal(count, 1);
  });
});

test('incoming non-PDF (image) is archived without invoking Parser conversion', async (t) => {
  await runInTempDir(t, async (dir) => {
    initDatabase(path.join(dir, 'archive.db'));
    initGoogleDrive();
    setChatMonitoring('777', 'user', 'Tester', 'tester', true);

    const pngFile = path.join(dir, 'sample.png');
    fs.writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const fake = fakeTelegramClient(pngFile);
    registerMessageListener(fake.client);

    await fake.handler({
      message: fakeMessage({
        id: 7,
        document: { attributes: [{ fileName: 'picture.png' }], mimeType: 'image/png', size: 4 }
      })
    });

    const row = getDb().prepare('SELECT * FROM archived_files WHERE message_id = ?').get(7);
    assert.ok(row);
    assert.equal(row.category, 'Images');
    assert.equal(row.upload_status, 'completed');
    assert.equal(row.conversion_status, 'skipped');
    assert.equal(row.converted_txt_name, null);
  });
});

test('unmonitored chat is ignored and no conversion runs', async (t) => {
  await runInTempDir(t, async (dir) => {
    initDatabase(path.join(dir, 'archive.db'));
    initGoogleDrive();

    const fake = fakeTelegramClient(SAMPLE_PDF);
    registerMessageListener(fake.client);
    await fake.handler({ message: fakeMessage({ id: 9, chatId: '999' }) });

    assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM archived_files').get().c, 0);
  });
});


test('a Parser failure still archives the original and records conversion_status=failed', async (t) => {
  await runInTempDir(t, async (dir) => {
    initDatabase(path.join(dir, 'archive.db'));
    initGoogleDrive();
    setChatMonitoring('777', 'user', 'Tester', 'tester', true);

    // A .pdf that is not actually a PDF: the Parser must reject it, but the
    // original file should still land in Drive and the row should say failed.
    const brokenPdf = path.join(dir, 'broken.pdf');
    fs.writeFileSync(brokenPdf, 'this is not a pdf');

    const fake = fakeTelegramClient(brokenPdf);
    registerMessageListener(fake.client);

    await fake.handler({
      message: fakeMessage({
        id: 55,
        document: { attributes: [{ fileName: 'broken.pdf' }], mimeType: 'application/pdf', size: 16 }
      })
    });

    const row = getDb().prepare('SELECT * FROM archived_files WHERE message_id = ?').get(55);
    assert.ok(row, 'row recorded');
    assert.equal(row.upload_status, 'completed');
    assert.equal(row.conversion_status, 'failed');
    assert.ok(row.conversion_error && row.conversion_error.length > 0, 'conversion error recorded');
    assert.equal(row.converted_txt_name, null);
  });
});
