import dotenv from 'dotenv';
import { google } from 'googleapis';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_GDRIVE_REDIRECT_URI,
  getLocalRedirectConfig,
  upsertEnvValue
} from '../lib/google-drive-auth-helpers.js';

const BOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = path.join(BOT_DIR, '.env');
dotenv.config({ path: ENV_PATH, quiet: true });

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const AUTH_TIMEOUT_MS = 5 * 60 * 1000;

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {
    // The URL is printed too, so a browser can always be opened manually.
  });
  child.unref();
}

function sendPage(response, statusCode, title, message) {
  response.writeHead(statusCode, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store'
  });
  response.end(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${message}</p></body></html>`);
}

async function run() {
  const clientId = process.env.GDRIVE_CLIENT_ID?.trim();
  const clientSecret = process.env.GDRIVE_CLIENT_SECRET?.trim();
  const redirectUri = process.env.GDRIVE_REDIRECT_URI?.trim() || DEFAULT_GDRIVE_REDIRECT_URI;

  if (!clientId || !clientSecret) {
    throw new Error(
      'Set GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET in personal Bot/.env first. Use your Google Cloud Web application OAuth client.'
    );
  }

  const callback = getLocalRedirectConfig(redirectUri);
  const oauthClient = new google.auth.OAuth2(clientId, clientSecret, callback.href);
  const state = randomBytes(24).toString('hex');
  const authorizationUrl = oauthClient.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [DRIVE_SCOPE],
    state
  });

  let resolveAuthorization;
  let rejectAuthorization;
  let settled = false;
  let timeout;
  let server;
  const authorizationComplete = new Promise((resolve, reject) => {
    resolveAuthorization = resolve;
    rejectAuthorization = reject;
  });

  const finish = (error = null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    if (server?.listening) server.close();
    if (error) rejectAuthorization(error);
    else resolveAuthorization();
  };

  server = http.createServer(async (request, response) => {
    const requestUrl = new URL(request.url || '/', callback.origin);
    if (requestUrl.pathname !== callback.pathname) {
      sendPage(response, 404, 'Not found', 'This is only the temporary Google sign-in callback.');
      return;
    }

    const returnedState = requestUrl.searchParams.get('state');
    if (returnedState !== state) {
      sendPage(response, 403, 'Sign-in check failed', 'The OAuth state did not match. Return to the terminal and try again.');
      return;
    }

    const providerError = requestUrl.searchParams.get('error');
    if (providerError) {
      const detail = providerError === 'access_denied'
        ? 'Access was denied. Confirm this Google account is listed under Google Auth Platform → Audience → Test users, then retry.'
        : `Google authorization returned: ${providerError}`;
      sendPage(response, 400, 'Google sign-in was not completed', 'Return to the terminal for details.');
      finish(new Error(detail));
      return;
    }

    const code = requestUrl.searchParams.get('code');
    if (!code) {
      sendPage(response, 400, 'Missing authorization code', 'Return to the terminal and try again.');
      finish(new Error('Google returned to the callback without an authorization code.'));
      return;
    }

    try {
      const { tokens } = await oauthClient.getToken(code);
      if (!tokens.refresh_token) {
        throw new Error(
          'Google did not return a refresh token. Revoke this app under your Google Account security settings, then run npm run drive:auth again.'
        );
      }

      const existingEnv = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
      const updatedEnv = upsertEnvValue(existingEnv, 'GDRIVE_REFRESH_TOKEN', tokens.refresh_token);
      fs.writeFileSync(ENV_PATH, updatedEnv, { encoding: 'utf8', mode: 0o600 });
      fs.chmodSync(ENV_PATH, 0o600);

      sendPage(response, 200, 'Google Drive connected', 'The refresh token is saved in personal Bot/.env. You can close this tab and start the bot.');
      console.log(`[Google Drive] Refresh token saved to ${ENV_PATH}`);
      console.log('[Google Drive] Setup is complete. Start normally with: npm start');
      finish();
    } catch (error) {
      sendPage(response, 500, 'Drive authorization failed', 'Return to the terminal for details.');
      console.error('[Google Drive] Authorization failed:', error.message);
      finish(error);
    }
  });

  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(callback.port, callback.hostname);
    });
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw new Error(
        `Local callback port ${callback.port} is already in use. Stop the other app or set GDRIVE_REDIRECT_URI to a free localhost port, and add that exact URI to the Google OAuth client.`
      );
    }
    throw error;
  }

  server.on('error', finish);
  timeout = setTimeout(() => {
    finish(new Error('Google sign-in timed out after five minutes. Run npm run drive:auth to try again.'));
  }, AUTH_TIMEOUT_MS);

  console.log('[Google Drive] One-time sign-in started. This is not needed on normal bot launches.');
  console.log(`Authorized redirect URI for the Google OAuth client: ${callback.href}`);
  console.log(`If a browser does not open, visit this URL:\n${authorizationUrl}`);
  openBrowser(authorizationUrl);
  await authorizationComplete;
}

run().catch((error) => {
  console.error('[Google Drive] Setup could not start:', error.message);
  process.exitCode = 1;
});
