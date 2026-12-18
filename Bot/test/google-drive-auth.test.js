import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GDRIVE_REDIRECT_URI,
  getLocalRedirectConfig,
  upsertEnvValue
} from '../lib/google-drive-auth-helpers.js';

test('local OAuth callback defaults to the exact localhost URL', () => {
  assert.equal(DEFAULT_GDRIVE_REDIRECT_URI, 'http://localhost:3000/oauth2callback');
  assert.deepEqual(getLocalRedirectConfig(), {
    href: 'http://localhost:3000/oauth2callback',
    origin: 'http://localhost:3000',
    hostname: 'localhost',
    port: 3000,
    pathname: '/oauth2callback'
  });
});

test('OAuth callback rejects non-local or incomplete redirect URLs', () => {
  assert.throws(() => getLocalRedirectConfig('https://example.com/callback'), /local callback URL/);
  assert.throws(() => getLocalRedirectConfig('http://localhost/callback'), /explicit port/);
});

test('refresh token replaces a commented placeholder and preserves CRLF', () => {
  const input = '# GDRIVE_REFRESH_TOKEN=\r\nTELEGRAM_API_ID=123\r\n';
  const output = upsertEnvValue(input, 'GDRIVE_REFRESH_TOKEN', 'refresh/secret-value');
  assert.equal(output, 'GDRIVE_REFRESH_TOKEN="refresh/secret-value"\r\nTELEGRAM_API_ID=123\r\n');
});

test('refresh token is added when missing and duplicate entries are removed', () => {
  const input = 'GDRIVE_REFRESH_TOKEN=old\nKEEP=yes\n# GDRIVE_REFRESH_TOKEN=also-old\n';
  const output = upsertEnvValue(input, 'GDRIVE_REFRESH_TOKEN', 'new-token');
  assert.equal(output, 'GDRIVE_REFRESH_TOKEN="new-token"\nKEEP=yes\n');
});
