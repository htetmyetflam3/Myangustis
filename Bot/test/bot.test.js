import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createBot, parseOperatorIds } from '../lib/bot.js';
import { createTelegramApi, MAX_FILE_BYTES } from '../lib/telegram-api.js';

function fixture() {
  const enabled = new Set(); const done = new Set(); const replies = []; const records = []; const calls = [];
  const db = {
    isChatMonitored: (id) => enabled.has(id),
    setChatMonitoring: (id, _type, _title, _username, on) => on ? enabled.add(id) : enabled.delete(id),
    isFileAlreadyArchived: (id, mid) => done.has(`${id}:${mid}`),
    recordArchivedFile: (row) => { records.push({ ...row }); done.add(`${row.chatId}:${row.messageId}`); }
  };
  let member = 'administrator';
  const api = { call: async (name, args) => { calls.push(name); if (name === 'sendMessage') replies.push(args.text); if (name === 'getChatMember') return { status: member }; }, download: async (_id, target) => fs.writeFile(target, 'sample') };
  const drive = { getTargetArchiveFolder: async () => 'folder', uploadFileToDrive: async (_path, filename) => ({ fileId: `id-${filename}` }) };
  const parser = { isConvertibleFile: (filename) => filename.endsWith('.pdf'), convertToText: async (_input, _filename, dir) => { const txtPath = `${dir}/output.txt`; await fs.writeFile(txtPath, 'text'); return { txtPath, txtFilename: 'sample.txt', pages: 1 }; } };
  return { bot: createBot({ api, db, drive, parser, operators: new Set(['7']), botUsername: 'sample_bot', logger: { error() {} } }), enabled, replies, records, calls, setMember: (value) => { member = value; } };
}
const group = { id: -100123, type: 'supergroup', title: 'test group' };
function update(text, userId = 7, chat = group) { return { message: { message_id: 1, chat, from: { id: userId }, text } }; }
function document(size = 2) { return { message: { message_id: 15, chat: group, from: { id: 10 }, document: { file_id: 'f', file_name: 'sample.pdf', file_size: size, mime_type: 'application/pdf' } } }; }

test('operator IDs are required and numeric', () => {
  assert.deepEqual([...parseOperatorIds('7, 9')], ['7', '9']);
  assert.throws(() => parseOperatorIds(''), /BOT_OPERATOR_IDS/);
  assert.throws(() => parseOperatorIds('7,not-a-number'), /BOT_OPERATOR_IDS/);
});

test('group opt-in requires both configured operator and group administrator', async () => {
  const f = fixture();
  await f.bot.processUpdate(update('/archive_on', 10));
  assert.equal(f.enabled.size, 0);
  f.setMember('member'); await f.bot.processUpdate(update('/archive_on'));
  assert.equal(f.enabled.size, 0);
  f.setMember('administrator'); await f.bot.processUpdate(update('/archive_on@sample_bot'));
  assert.equal(f.enabled.has('-100123'), true);
  await f.bot.processUpdate(update('/archive_off')); assert.equal(f.enabled.size, 0);
});

test('ignores other bot commands, disables when removed, and restricts private opt-in', async () => {
  const f = fixture();
  await f.bot.processUpdate(update('/archive_on@other_bot')); assert.equal(f.enabled.size, 0);
  await f.bot.processUpdate(update('/archive_on', 8, { id: 8, type: 'private' })); assert.equal(f.enabled.size, 0);
  await f.bot.processUpdate(update('/archive_on'));
  await f.bot.processUpdate({ my_chat_member: { chat: group, new_chat_member: { status: 'kicked' } } });
  assert.equal(f.enabled.size, 0);
});

test('archives only enabled chat, converts PDF and deduplicates', async () => {
  const f = fixture();
  await f.bot.processUpdate(document()); assert.equal(f.records.length, 0);
  await f.bot.processUpdate(update('/archive_on'));
  await f.bot.processUpdate(document());
  assert.equal(f.records.length, 2); assert.equal(f.records[1].conversionStatus, 'completed');
  assert.equal(f.records[1].gdriveFileId, 'id-sample.pdf');
  await f.bot.processUpdate(document()); assert.equal(f.records.length, 2);
  await f.bot.processUpdate(document(MAX_FILE_BYTES + 1)); // already archived: no extra work
});

test('oversize files do not download or archive', async () => {
  const f = fixture(); await f.bot.processUpdate(update('/archive_on'));
  await f.bot.processUpdate(document(MAX_FILE_BYTES + 1));
  assert.equal(f.records.length, 0); assert.match(f.replies.at(-1), /20 MiB/);
});

test('Telegram API never exposes token in error messages', async () => {
  const api = createTelegramApi('secret-token', async (url) => { throw new Error(`failed ${url}`); });
  await assert.rejects(api.call('getMe'), (error) => !error.message.includes('secret-token'));
});

test('failed conversion leaves original recorded as completed', async () => {
  const records = [];
  const db = { isChatMonitored: () => true, isFileAlreadyArchived: () => false, recordArchivedFile: (row) => records.push({ ...row }) };
  const api = { download: async (_id, target) => fs.writeFile(target, 'pdf'), call: async () => {} };
  const drive = { getTargetArchiveFolder: async () => 'folder', uploadFileToDrive: async () => ({ fileId: 'original' }) };
  const parser = { isConvertibleFile: () => true, convertToText: async () => { throw new Error('parser failed'); } };
  const bot = createBot({ api, db, drive, parser, operators: new Set(['7']), botUsername: 'bot', logger: { error() {} } });
  await bot.processUpdate(document());
  assert.equal(records.at(-1).uploadStatus, 'completed');
  assert.equal(records.at(-1).conversionStatus, 'failed');
  assert.equal(records.at(-1).gdriveFileId, 'original');
});

test('download enforces a streaming limit even without declared file size', async () => {
  const { default: os } = await import('node:os');
  const { default: path } = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-download-test-'));
  try {
    const fakeFetch = async (url) => url.includes('/getFile')
      ? new Response(JSON.stringify({ ok: true, result: { file_path: 'documents/a.pdf' } }), { status: 200 })
      : new Response(new Uint8Array(11), { status: 200 });
    const api = createTelegramApi('secret', fakeFetch);
    await assert.rejects(api.download('file', path.join(dir, 'file'), 10), /download failed|size limit/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('real SQLite whitelist and archive integration persists a successful original', async () => {
  const db = await import('../../personal Bot/lib/db.js');
  const path = await import('node:path');
  const os = await import('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-db-test-'));
  const database = db.initDatabase(path.join(dir, 'archive.db'));
  try {
    const api = { call: async (method) => method === 'getChatMember' ? { status: 'administrator' } : {}, download: async (_id, target) => fs.writeFile(target, 'file') };
    const drive = { getTargetArchiveFolder: async () => 'folder', uploadFileToDrive: async () => ({ fileId: 'drive-id' }) };
    const parser = { isConvertibleFile: () => false };
    const bot = createBot({ api, db, drive, parser, operators: new Set(['7']), botUsername: 'sample_bot' });
    await bot.processUpdate(update('/archive_on'));
    assert.equal(db.isChatMonitored('-100123'), true);
    await bot.processUpdate(document());
    assert.equal(db.isFileAlreadyArchived('-100123', 15), true);
    assert.equal(database.prepare('SELECT gdrive_file_id FROM archived_files').get().gdrive_file_id, 'drive-id');
    await bot.processUpdate(update('/archive_off'));
    assert.equal(db.isChatMonitored('-100123'), false);
  } finally { database.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
