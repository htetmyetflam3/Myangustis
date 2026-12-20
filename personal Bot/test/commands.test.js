import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { initDatabase, getDb, setChatMonitoring, getAllMonitoredChats } from '../lib/db.js';
import { initGoogleDrive } from '../lib/gdrive.js';
import { handleManagementCommand, registerMessageListener } from '../lib/telegram.js';

function commandMessage(text, overrides = {}) {
  return {
    text,
    message: text,
    out: true,
    chatId: '777',
    peerId: { userId: '777' },
    respondCalls: [],
    async respond(payload) {
      this.respondCalls.push(payload);
      return payload;
    },
    ...overrides
  };
}

async function withDb(t, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-cmd-'));
  const previousCwd = process.cwd();
  t.after(() => {
    process.chdir(previousCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  initDatabase(path.join(dir, 'archive.db'));
  initGoogleDrive();
  return fn(dir);
}

test('/monitor enables a chat, /monitored and /groups report it, /unmonitor keeps metadata', async (t) => {
  await withDb(t, async () => {
    const monitor = commandMessage('/monitor -100123');
    assert.equal(await handleManagementCommand({ message: monitor }), true);
    assert.equal(monitor.respondCalls.length, 1);
    assert.match(monitor.respondCalls[0].message, /Monitoring ENABLED/);

    const stored = getAllMonitoredChats().find((c) => c.chat_id === '-100123');
    assert.ok(stored);
    assert.equal(stored.is_monitored, 1);

    const monitored = commandMessage('/monitored');
    await handleManagementCommand({ message: monitored });
    assert.match(monitored.respondCalls[0].message, /-100123/);

    const groups = commandMessage('/groups');
    await handleManagementCommand({ message: groups });
    assert.match(groups.respondCalls[0].message, /Group Archiving Status/);
    assert.match(groups.respondCalls[0].message, /-100123/);

    // /unmonitor must not overwrite the stored title with the placeholder "Chat".
    const unmonitor = commandMessage('/unmonitor -100123');
    await handleManagementCommand({ message: unmonitor });
    const after = getAllMonitoredChats().find((c) => c.chat_id === '-100123');
    assert.equal(after.is_monitored, 0);
    assert.notEqual(after.title_or_name, 'Chat');
  });
});

test('/status reports Drive and Parser conversion state', async (t) => {
  await withDb(t, async () => {
    const status = commandMessage('/status');
    await handleManagementCommand({ message: status });
    const text = status.respondCalls[0].message;
    assert.match(text, /Archiver Service Status/);
    assert.match(text, /Google Drive Sync:/);
    assert.match(text, /Parser \.txt conversion:/);
  });
});

test('commands from other people in shared chats are ignored', async (t) => {
  await withDb(t, async () => {
    setChatMonitoring('-100999', 'group', 'Shared Group', null, true);
    const stranger = commandMessage('/monitor -100999', {
      out: false,
      chatId: '-100999',
      peerId: { chatId: '-100999' }
    });
    assert.equal(await handleManagementCommand({ message: stranger }), false);
    assert.equal(stranger.respondCalls.length, 0);
  });
});

test('link-preview-only messages are ignored (no archive row, no error)', async (t) => {
  await withDb(t, async () => {
    setChatMonitoring('777', 'user', 'Tester', 'tester', true);
    let handler = null;
    const client = {
      addEventHandler(cb) { handler = cb; },
      async downloadMedia() { throw new Error('downloadMedia must not be called for link previews'); }
    };
    registerMessageListener(client);
    await handler({
      message: {
        id: 3,
        chatId: '777',
        media: { className: 'MessageMediaWebPage' },
        document: undefined,
        isGroup: false,
        isChannel: false,
        async getSender() { return { id: 777 }; }
      }
    });
    assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM archived_files').get().c, 0);
  });
});
