import fs from 'node:fs';
import { DEFAULT_GDRIVE_REDIRECT_URI, getLocalRedirectConfig, upsertEnvValue } from './google-drive-auth-helpers.js';

/** Extract a Google Cloud Web application OAuth client, rejecting other key types. */
export function parseWebClient(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('The selected file is not valid JSON. Download the OAuth client JSON from Google Cloud.');
  }
  const client = data?.web;
  if (typeof client?.client_id !== 'string' || !client.client_id.trim() ||
      typeof client?.client_secret !== 'string' || !client.client_secret.trim()) {
    throw new Error('Expected a Google OAuth Web application client JSON with a client ID and secret (not a service account or desktop client).');
  }
  return { clientId: client.client_id.trim(), clientSecret: client.client_secret.trim(), redirectUris: Array.isArray(client.redirect_uris) ? client.redirect_uris : [] };
}

/** Update only Drive OAuth values, and invalidate a refresh token when its client changes. */
export function updateOAuthConfig(contents, existing, client, redirectUri = DEFAULT_GDRIVE_REDIRECT_URI) {
  const uri = getLocalRedirectConfig(redirectUri).href;
  let output = upsertEnvValue(contents, 'GDRIVE_CLIENT_ID', client.clientId);
  output = upsertEnvValue(output, 'GDRIVE_CLIENT_SECRET', client.clientSecret);
  output = upsertEnvValue(output, 'GDRIVE_REDIRECT_URI', uri);
  const changed = existing.GDRIVE_CLIENT_ID !== client.clientId || existing.GDRIVE_CLIENT_SECRET !== client.clientSecret;
  if (changed) output = upsertEnvValue(output, 'GDRIVE_REFRESH_TOKEN', '');
  return { contents: output, credentialsChanged: changed };
}

/** Preserve all other configuration; use owner-only permissions on the env file. */
export function writePrivateEnv(envPath, contents) {
  fs.writeFileSync(envPath, contents, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
}

/** Test real API access without creating or modifying files. */
export async function verifyDrive(drive, parentFolderId) {
  await drive.files.list({ pageSize: 1, fields: 'files(id)', spaces: 'drive' });
  if (parentFolderId) {
    const response = await drive.files.get({ fileId: parentFolderId, fields: 'id,mimeType,trashed,capabilities(canAddChildren)', supportsAllDrives: true });
    if (response.data.mimeType !== 'application/vnd.google-apps.folder' || response.data.trashed || !response.data.capabilities?.canAddChildren) {
      throw new Error('The configured parent is not an accessible writable folder.');
    }
  }
}
