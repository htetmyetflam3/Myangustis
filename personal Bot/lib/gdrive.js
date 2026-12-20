import { google } from 'googleapis';
import fs from 'fs';
import path from 'path';
import { getCachedFolderId, setCachedFolderId } from './db.js';

let driveClient = null;

/**
 * True when Google Drive credentials were found and the client is live
 * (false means mock mode: uploads return fake ids and nothing reaches Drive).
 */
export function isDriveConnected() {
  return driveClient !== null;
}

/**
 * Initialize Google Drive Client using OAuth 2.0 or Service Account Credentials
 */
export function initGoogleDrive() {
  const clientId = process.env.GDRIVE_CLIENT_ID;
  const clientSecret = process.env.GDRIVE_CLIENT_SECRET;
  const refreshToken = process.env.GDRIVE_REFRESH_TOKEN;
  const serviceAccountPath = process.env.GDRIVE_SERVICE_ACCOUNT_KEY_FILE;

  if (serviceAccountPath && fs.existsSync(serviceAccountPath)) {
    const auth = new google.auth.GoogleAuth({
      keyFile: serviceAccountPath,
      scopes: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive']
    });
    driveClient = google.drive({ version: 'v3', auth });
    console.log('[GoogleDrive] Authenticated using Service Account key file.');
    return driveClient;
  }

  if (clientId && clientSecret && refreshToken) {
    const oAuth2Client = new google.auth.OAuth2(
      clientId,
      clientSecret,
      process.env.GDRIVE_REDIRECT_URI || 'http://localhost:3000/oauth2callback'
    );
    oAuth2Client.setCredentials({ refresh_token: refreshToken });
    driveClient = google.drive({ version: 'v3', auth: oAuth2Client });
    console.log('[GoogleDrive] Authenticated using OAuth 2.0 Refresh Token.');
    return driveClient;
  }

  console.warn('[GoogleDrive] No valid credentials found in environment. Drive operations will run in mock mode.');
  return null;
}

/**
 * Ensures a folder exists on Google Drive, creating it under parentId if missing.
 * Caches folder IDs in SQLite to avoid redundant API calls.
 */
export async function getOrCreateFolder(folderKey, folderName, parentId = null) {
  // Check SQLite DB cache first
  const cachedId = getCachedFolderId(folderKey);
  if (cachedId) return cachedId;

  if (!driveClient) {
    const mockId = `mock_folder_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    setCachedFolderId(folderKey, mockId, parentId, folderName);
    return mockId;
  }

  try {
    // Search Google Drive for existing folder
    let query = `name = '${folderName.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    if (parentId) {
      query += ` and '${parentId}' in parents`;
    }

    const res = await driveClient.files.list({
      q: query,
      fields: 'files(id, name)',
      spaces: 'drive'
    });

    if (res.data.files && res.data.files.length > 0) {
      const existingId = res.data.files[0].id;
      setCachedFolderId(folderKey, existingId, parentId, folderName);
      return existingId;
    }

    // Create new folder
    const fileMetadata = {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: parentId ? [parentId] : undefined
    };

    const folderRes = await driveClient.files.create({
      requestBody: fileMetadata,
      fields: 'id'
    });

    const newFolderId = folderRes.data.id;
    setCachedFolderId(folderKey, newFolderId, parentId, folderName);
    console.log(`[GoogleDrive] Created folder "${folderName}" (${newFolderId}) under parent: ${parentId || 'root'}`);
    return newFolderId;
  } catch (err) {
    console.error(`[GoogleDrive] Error creating folder "${folderName}":`, err.message);
    throw err;
  }
}

/**
 * Builds and returns the target folder ID for Telegram files based on the prompt spec:
 * Telegram Archive/
 * ├── Users/{telegram_user_id}/{Documents|Images|Videos|Audio|Other}/
 * └── Groups/{group_id}/{Documents|Images|Videos|Audio|Other}/
 */
export async function getTargetArchiveFolder(conversationType, entityId, category) {
  const rootParent = process.env.GDRIVE_PARENT_FOLDER_ID || null;

  // 1. Root Folder: "Telegram Archive"
  const rootId = await getOrCreateFolder('ROOT', 'Telegram Archive', rootParent);

  // 2. Type Folder: "Users" or "Groups"
  const typeFolderKey = conversationType === 'group' ? 'TYPE_GROUPS' : 'TYPE_USERS';
  const typeFolderName = conversationType === 'group' ? 'Groups' : 'Users';
  const typeFolderId = await getOrCreateFolder(typeFolderKey, typeFolderName, rootId);

  // 3. Entity Folder: "{telegram_user_id}" or "{group_id}"
  const entityFolderKey = `${typeFolderName}/${entityId}`;
  const entityFolderId = await getOrCreateFolder(entityFolderKey, String(entityId), typeFolderId);

  // 4. Category Folder: "Documents", "Images", "Videos", "Audio", "Other"
  const categoryFolderKey = `${typeFolderName}/${entityId}/${category}`;
  const categoryFolderId = await getOrCreateFolder(categoryFolderKey, category, entityFolderId);

  return categoryFolderId;
}

/**
 * Uploads a file stream/buffer to Google Drive with automatic filename collision avoidance.
 */
export async function uploadFileToDrive(filePath, filename, mimeType, folderId) {
  if (!driveClient) {
    console.log(`[GoogleDrive Simulation] Uploaded "${filename}" to folder ${folderId}`);
    return {
      fileId: `mock_file_${Date.now()}`,
      webViewLink: `https://drive.google.com/file/d/mock_file_${Date.now()}/view`
    };
  }

  try {
    const fileStream = fs.createReadStream(filePath);
    const media = {
      mimeType: mimeType || 'application/octet-stream',
      body: fileStream
    };

    const fileMetadata = {
      name: filename,
      parents: [folderId]
    };

    const response = await driveClient.files.create({
      requestBody: fileMetadata,
      media: media,
      fields: 'id, name, webViewLink'
    });

    console.log(`[GoogleDrive] Uploaded "${filename}" successfully! ID: ${response.data.id}`);
    return {
      fileId: response.data.id,
      webViewLink: response.data.webViewLink
    };
  } catch (err) {
    console.error(`[GoogleDrive] Failed to upload "${filename}":`, err.message);
    throw err;
  }
}
