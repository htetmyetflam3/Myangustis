import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createBot, businessArchiveKey, parseBusinessOwner } from '../lib/bot.js';

function fixture(owner = '7') {
  const archived = new Map();
  const calls = [];
  const uploadedFolders = [];
  let connection = { id: 'connection-1', user: { id: 7 }, is_enabled: true };
  let failure = false;
  let afterDownload;
  const api = {
    call: async (method, args) => {
      calls.push({ method, args });
      if (method === 'getBusinessConnection') {
        if (failure) throw new Error('network error');
        return connection;
      }
    },
    download: async (_id, target) => { await fs.writeFile(target, 'test'); if (afterDownload) afterDownload(); }
  };
  const db = {
    isChatMonitored: () => false,
    isFileAlreadyArchived: (id, messageId) => archived.has(`${id}/${messageId}`),
    recordArchivedFile: (row) => archived.set(`${row.chatId}/${row.messageId}`, { ...row })
  };
  const drive = {
    getTargetArchiveFolder: async (_type, id) => { uploadedFolders.push(id); return 'folder'; },
    uploadFileToDrive: async () => ({ fileId: 'drive-file' })
  };
  const parser = { isConvertibleFile: () => false };
  const logger = { log() {}, error() {} };
  return { bot: createBot({ api, db, drive, parser, operators: new Set(['7']), businessOwnerId: owner, botUsername: 'sample_bot', logger }), archived, calls, uploadedFolders,
    setConnection: (value) => { connection = value; }, setFailure: () => { failure = true; }, onDownload: (fn) => { afterDownload = fn; } };
}
const business = (connectionId = 'connection-1', chatId = 456, messageId = 10) => ({ business_message: {
  business_connection_id: connectionId, chat: { type: 'private', id: chatId }, message_id: messageId,
  from: { id: 456 }, document: { file_id: 'file', file_name: 'report.pdf', file_size: 10, mime_type: 'application/pdf' }
} });

test('business owner configuration is optional and must be a numeric user ID', () => {
  assert.equal(parseBusinessOwner(''), '');
  assert.equal(parseBusinessOwner(' 7 '), '7');
  assert.throws(() => parseBusinessOwner('not-an-id'), /BUSINESS_OWNER_ID/);
});

test('archives permitted business file under connection-specific key, and deduplicates', async () => {
  const f = fixture();
  await f.bot.processUpdate(business());
  assert.equal(f.archived.size, 1);
  assert.equal(f.uploadedFolders[0], businessArchiveKey('connection-1', '456'));
  assert.equal(f.calls.filter((call) => call.method === 'getBusinessConnection').length, 2);
  assert.equal(f.calls.some((call) => call.method === 'sendMessage'), false);
  await f.bot.processUpdate(business());
  assert.equal(f.uploadedFolders.length, 1);
});

test('does not process other owners, disabled or unverifiable connections', async () => {
  const f = fixture();
  f.setConnection({ id: 'connection-1', user: { id: 8 }, is_enabled: true });
  await f.bot.processUpdate(business());
  f.setConnection({ id: 'connection-1', user: { id: 7 }, is_enabled: false });
  await f.bot.processUpdate(business());
  f.setConnection({ id: 'other', user: { id: 7 }, is_enabled: true });
  await f.bot.processUpdate(business());
  f.setFailure(); await f.bot.processUpdate(business());
  assert.equal(f.archived.size, 0);
  assert.equal(f.uploadedFolders.length, 0);
  assert.equal(f.calls.some((call) => call.method === 'sendMessage'), false);
});

test('business support is disabled when no owner is configured', async () => {
  const f = fixture(''); await f.bot.processUpdate(business());
  assert.equal(f.calls.length, 0);
  assert.equal(f.archived.size, 0);
});

test('checks for revocation again after downloading and does not upload', async () => {
  const f = fixture();
  f.onDownload(() => f.setConnection({ id: 'connection-1', user: { id: 7 }, is_enabled: false }));
  await f.bot.processUpdate(business());
  assert.equal(f.uploadedFolders.length, 0);
  assert.equal(f.archived.size, 0);
});

test('business connections, normal chats and different connections have distinct archive keys', () => {
  assert.notEqual(businessArchiveKey('one', '123'), '123');
  assert.notEqual(businessArchiveKey('one', '123'), businessArchiveKey('two', '123'));
  assert.notEqual(businessArchiveKey('one', '123'), businessArchiveKey('one', '124'));
});

test('business commands are never interpreted or sent into a private conversation', async () => {
  const f = fixture();
  await f.bot.processUpdate({ business_message: { chat: { id: 456, type: 'private' }, business_connection_id: 'connection-1', text: '/archive_on', from: { id: 7 } } });
  assert.deepEqual(f.calls, []);
});