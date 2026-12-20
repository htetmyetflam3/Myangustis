import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWebClient, updateOAuthConfig, verifyDrive, writePrivateEnv } from '../lib/google-drive-setup.js';

const client = { clientId: 'client.apps.googleusercontent.com', clientSecret: 'secret', redirectUris: ['http://localhost:3000/oauth2callback'] };

test('accepts Web client JSON and rejects invalid or wrong credential types', () => {
  assert.deepEqual(parseWebClient(JSON.stringify({ web: { client_id: client.clientId, client_secret: client.clientSecret, redirect_uris: client.redirectUris } })), client);
  assert.throws(() => parseWebClient('{'), /not valid JSON/);
  assert.throws(() => parseWebClient('{"installed":{}}'), /Web application/);
  assert.throws(() => parseWebClient('{"type":"service_account"}'), /Web application/);
  assert.throws(() => parseWebClient('{"web":{"client_id":"x"}}'), /Web application/);
});

test('preserves other config and clears old refresh token when client changes', () => {
  const input = 'TELEGRAM_SESSION=keep\nGDRIVE_CLIENT_ID=old\nGDRIVE_CLIENT_SECRET=old\nGDRIVE_REFRESH_TOKEN=old-token\n';
  const result = updateOAuthConfig(input, { GDRIVE_CLIENT_ID: 'old', GDRIVE_CLIENT_SECRET: 'old', GDRIVE_REFRESH_TOKEN: 'old-token' }, client);
  assert.equal(result.credentialsChanged, true);
  assert.match(result.contents, /TELEGRAM_SESSION=keep/);
  assert.match(result.contents, /GDRIVE_REFRESH_TOKEN=""/);
  assert.doesNotMatch(result.contents, /old-token/);
});

test('preserves refresh token when client is unchanged and validates callback', () => {
  const result = updateOAuthConfig('GDRIVE_REFRESH_TOKEN=keep\n', { GDRIVE_CLIENT_ID: client.clientId, GDRIVE_CLIENT_SECRET: client.clientSecret }, client);
  assert.equal(result.credentialsChanged, false);
  assert.match(result.contents, /GDRIVE_REFRESH_TOKEN=keep/);
  assert.throws(() => updateOAuthConfig('', {}, client, 'https://example.com/callback'), /local callback/);
});

test('writes private env file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-setup-'));
  try {
    const filename = path.join(dir, '.env');
    fs.writeFileSync(filename, 'old', { mode: 0o644 });
    writePrivateEnv(filename, 'PRIVATE=value\n');
    assert.equal(fs.readFileSync(filename, 'utf8'), 'PRIVATE=value\n');
    if (process.platform !== 'win32') assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('verification lists Drive and validates configured parent without mutations', async () => {
  const calls = [];
  const drive = { files: {
    list: async (args) => { calls.push(['list', args]); },
    get: async (args) => { calls.push(['get', args]); return { data: { mimeType: 'application/vnd.google-apps.folder', capabilities: { canAddChildren: true } } }; }
  } };
  await verifyDrive(drive, 'folder');
  assert.deepEqual(calls.map(([name]) => name), ['list', 'get']);
  assert.equal(calls[1][1].fileId, 'folder');
  drive.files.get = async () => ({ data: { mimeType: 'application/vnd.google-apps.folder', capabilities: { canAddChildren: false } } });
  await assert.rejects(() => verifyDrive(drive, 'folder'), /writable folder/);
  drive.files.list = async () => { throw new Error('invalid credentials'); };
  await assert.rejects(() => verifyDrive(drive), /invalid credentials/);
});
