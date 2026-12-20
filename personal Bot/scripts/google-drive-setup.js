import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import dotenv from 'dotenv';
import { google } from 'googleapis';
import { DEFAULT_GDRIVE_REDIRECT_URI, getLocalRedirectConfig } from '../lib/google-drive-auth-helpers.js';
import { parseWebClient, updateOAuthConfig, verifyDrive, writePrivateEnv } from '../lib/google-drive-setup.js';

const botDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(botDir, '.env');
const examplePath = path.join(botDir, '.env.example');

async function main() {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('This wizard needs an interactive terminal. Run npm run drive:setup on your own computer.');
  const rl = createInterface({ input: stdin, output: stdout });
  const ask = async (question) => (await rl.question(question)).trim();
  const confirm = async (question) => /^(y|yes)$/i.test(await ask(`${question} [y/N] `));
  try {
    console.log('\nGoogle Drive setup for the Myangustis bot');
    console.log('This wizard changes only Drive OAuth settings in personal Bot/.env and tests real API access.');
    console.log('Do not share your client JSON, .env, session, or refresh token.');
    console.log('\nIn Google Cloud Console:');
    console.log('  1. Create/select a project and enable Google Drive API.');
    console.log('  2. Configure the OAuth consent screen; add your Google account as a test user if the app is in Testing.');
    console.log(`  3. Create a Web application OAuth client with this authorized redirect URI:\n     ${DEFAULT_GDRIVE_REDIRECT_URI}`);
    console.log('  4. Download its client JSON to this computer. The file contains a secret.');
    console.log('Run this wizard on a computer with a browser; for a headless server, copy the finished .env securely afterwards.\n');
    if (!await confirm('Have you completed these Google Cloud steps and downloaded the JSON?')) {
      console.log('No changes made. Complete the steps above, then rerun npm run drive:setup.');
      return;
    }

    const filename = (await ask('Path to the downloaded OAuth client JSON: ')).replace(/^("([\s\S]*)"|'([\s\S]*)')$/, '$2$3');
    if (!filename) throw new Error('A client JSON file path is required.');
    let client;
    try { client = parseWebClient(fs.readFileSync(path.resolve(filename), 'utf8')); }
    catch (error) {
      if (error.code) throw new Error('Could not read that JSON file. Check its path and permissions.');
      throw error;
    }
    if (!client.redirectUris.includes(DEFAULT_GDRIVE_REDIRECT_URI)) {
      console.log(`Note: the downloaded JSON does not list ${DEFAULT_GDRIVE_REDIRECT_URI}.`);
      if (!await confirm('Have you added that exact URI to the client in Google Cloud Console?')) {
        console.log('No changes made. Add the URI, then rerun the wizard.');
        return;
      }
    }

    const contents = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : fs.readFileSync(examplePath, 'utf8');
    const existing = dotenv.parse(contents);
    const updated = updateOAuthConfig(contents, existing, client);
    if (updated.credentialsChanged && existing.GDRIVE_REFRESH_TOKEN) {
      console.log('Changing OAuth clients clears the old refresh token; you must sign in again.');
    }
    if (!await confirm('Save these OAuth settings to personal Bot/.env? Other settings will be preserved.')) {
      console.log('No changes made.');
      return;
    }
    writePrivateEnv(envPath, updated.contents);
    console.log('OAuth settings saved with owner-only file permissions.');
    if (Object.keys(process.env).some((key) => key.startsWith('GDRIVE_'))) {
      console.log('WARNING: Inherited GDRIVE_ environment variables can override personal Bot/.env when the bot starts. Check your shell or service configuration.');
    }
    if (existing.GDRIVE_SERVICE_ACCOUNT_KEY_FILE && fs.existsSync(path.resolve(botDir, existing.GDRIVE_SERVICE_ACCOUNT_KEY_FILE))) {
      console.log('WARNING: The configured service account takes precedence over OAuth when the bot starts. Remove GDRIVE_SERVICE_ACCOUNT_KEY_FILE from .env to use this OAuth connection.');
    }

    let config = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
    if (!config.GDRIVE_REFRESH_TOKEN || await confirm('A refresh token already exists. Sign in again?')) {
      console.log('\nStarting Google sign-in; the browser must be on this machine.');
      // Override any inherited Drive settings so the helper uses precisely the saved configuration.
      const env = { ...process.env, GDRIVE_CLIENT_ID: config.GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET: config.GDRIVE_CLIENT_SECRET, GDRIVE_REDIRECT_URI: config.GDRIVE_REDIRECT_URI };
      const result = spawnSync(process.execPath, [path.join(botDir, 'scripts/google-drive-auth.js')], { cwd: botDir, env, stdio: 'inherit' });
      if (result.error || result.status !== 0) throw new Error('Google sign-in did not complete. Fix the reported problem and rerun npm run drive:setup.');
      config = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
    }
    if (!config.GDRIVE_REFRESH_TOKEN) throw new Error('No refresh token was saved. Rerun the wizard to authorize.');
    const callback = getLocalRedirectConfig(config.GDRIVE_REDIRECT_URI);
    const auth = new google.auth.OAuth2(config.GDRIVE_CLIENT_ID, config.GDRIVE_CLIENT_SECRET, callback.href);
    auth.setCredentials({ refresh_token: config.GDRIVE_REFRESH_TOKEN });
    console.log('\nChecking Google Drive API access (no files will be uploaded)...');
    try {
      await verifyDrive(google.drive({ version: 'v3', auth }), config.GDRIVE_PARENT_FOLDER_ID?.trim());
    } catch (error) {
      if (error.message === 'The configured parent is not an accessible writable folder.') throw error;
      throw new Error('Drive verification failed. Check that the Drive API is enabled, your test user is authorized, and the configured parent folder is accessible. If the token expired, rerun the wizard and sign in again.');
    }
    console.log('Drive API check succeeded. This checks OAuth access, not an actual upload.');
    console.log('Next: configure Telegram in personal Bot/.env, run npm start, enable a test chat, and verify a real upload in Drive.');
    console.log('If your bot previously ran in mock mode, use a fresh DATABASE_PATH for the live test: fake folder IDs may be cached.');
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error(`\nSetup stopped: ${error.message}`);
  process.exitCode = 1;
});
