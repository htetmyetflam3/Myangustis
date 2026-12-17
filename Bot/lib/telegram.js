import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { NewMessage } from 'telegram/events/NewMessage.js';
import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import { classifyFile, sanitizeFilename } from './classifier.js';
import {
  isChatMonitored,
  setChatMonitoring,
  getAllMonitoredChats,
  isFileAlreadyArchived,
  recordArchivedFile,
  saveSenderInfo
} from './db.js';
import { getTargetArchiveFolder, uploadFileToDrive, isDriveConnected } from './gdrive.js';
import { isConvertibleFile, convertToText, convertibleExtensions } from './parser.js';

let client = null;
let currentUserId = null;

export async function initTelegramClient() {
  const apiId = parseInt(process.env.TELEGRAM_API_ID, 10);
  const apiHash = process.env.TELEGRAM_API_HASH;
  const sessionString = process.env.TELEGRAM_SESSION || '';

  if (!apiId || !apiHash) {
    console.warn('[Telegram MTProto] TELEGRAM_API_ID or TELEGRAM_API_HASH missing. Client will run in simulation mode.');
    return null;
  }

  let stringSession;
  try {
    stringSession = new StringSession(sessionString);
  } catch (err) {
    console.error('[Telegram MTProto] TELEGRAM_SESSION is not a valid GramJS session string. Remove it and run again to log in interactively.');
    return null;
  }
  client = new TelegramClient(stringSession, apiId, apiHash, {
    connectionRetries: 5,
    useWSS: true
  });

  await client.connect();

  if (!await client.isUserAuthorized()) {
    // First run: no TELEGRAM_SESSION yet. GramJS can log in interactively
    // (phone number + code sent by Telegram), then print the session string
    // to put in .env so later runs do not ask again.
    if (!process.stdin.isTTY) {
      console.error('[Telegram MTProto] Not authorized and no TTY for interactive login. Put a valid TELEGRAM_SESSION in .env.');
      return null;
    }
    console.log('[Telegram MTProto] Not authorized yet. Starting interactive login...');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      await client.start({
        phoneNumber: async () => (await rl.question('Phone number (international format, e.g. +95...): ')).trim(),
        phoneCode: async () => (await rl.question('Login code sent by Telegram: ')).trim(),
        password: async (hint) => (await rl.question(`2FA password${hint ? ` (hint: ${hint})` : ''}: `)).trim(),
        onError: (err) => {
          console.error(`[Telegram MTProto] Login error: ${err.message}`);
          return false;
        }
      });
    } finally {
      rl.close();
    }
    const savedSession = client.session.save();
    console.log('[Telegram MTProto] Login successful. Add this line to .env to reuse the login:');
    console.log(`TELEGRAM_SESSION=${savedSession}`);
  }

  const me = await client.getMe();
  currentUserId = String(me.id);
  console.log(`[Telegram MTProto] Connected successfully as ${me.firstName} (@${me.username || 'no_username'}) [ID: ${me.id}]`);

  return client;
}

/**
 * Handle incoming management commands sent by the user account to themselves or in private chats:
 * - /chats — List available private chats
 * - /monitor — Enable monitoring for a selected chat
 * - /unmonitor — Disable monitoring for a selected chat
 * - /monitored — Show currently monitored chats
 * - /groups — Manage group monitoring separately
 * - /status — Show monitoring status
 */
export async function handleManagementCommand(event) {
  const message = event.message;
  const text = message.text ? message.text.trim() : '';

  if (!text.startsWith('/')) return false;

  // Only the account owner may manage monitoring: a command sent by the user
  // account itself (outgoing) or from Saved Messages. Anything else is ignored
  // so strangers in shared chats cannot change the whitelist.
  if (!message.out && String(message.chatId) !== String(currentUserId)) return false;

  const args = text.split(/\s+/);
  const cmd = args[0].toLowerCase();
  const targetId = args[1];

  console.log(`[Telegram Admin Cmd] Handling command: ${cmd} with target: ${targetId || 'none'}`);

  switch (cmd) {
    case '/chats': {
      const dialogs = await client?.getDialogs({ limit: 20 }) || [];
      let response = '<b>📋 Recent Private Chats & Groups:</b>\n\n';
      dialogs.forEach((d) => {
        const id = d.id?.toString();
        const title = d.title || d.name || 'Unknown';
        const isGroup = d.isGroup || d.isChannel;
        const typeStr = isGroup ? '👥 Group' : '👤 DM';
        const isMon = isChatMonitored(id);
        const statusBadge = isMon ? '✅ Monitored' : '❌ Ignored';
        response += `• <b>${title}</b> (${typeStr})\n  ID: <code>${id}</code> — ${statusBadge}\n`;
      });
      response += '\n<i>Use <code>/monitor {chat_id}</code> to enable archival for a chat.</i>';
      await message.respond({ message: response, parseMode: 'html' });
      return true;
    }

    case '/monitor': {
      if (!targetId) {
        await message.respond({ message: '⚠️ Usage: <code>/monitor {chat_id}</code>', parseMode: 'html' });
        return true;
      }
      const chatEntity = await client?.getEntity(targetId).catch(() => null);
      const title = chatEntity ? (chatEntity.title || chatEntity.firstName || `Chat ${targetId}`) : `Chat ${targetId}`;
      const isGroup = chatEntity
        ? (chatEntity.className?.includes('Channel') || chatEntity.className?.includes('Chat'))
        : String(targetId).startsWith('-');
      const chatType = isGroup ? 'group' : 'user';

      setChatMonitoring(targetId, chatType, title, chatEntity?.username, true);
      await message.respond({
        message: `✅ <b>Monitoring ENABLED</b> for <b>${title}</b> (ID: <code>${targetId}</code>).\nFiles received in this chat will now be uploaded to Google Drive.`,
        parseMode: 'html'
      });
      return true;
    }

    case '/unmonitor': {
      if (!targetId) {
        await message.respond({ message: '⚠️ Usage: <code>/unmonitor {chat_id}</code>', parseMode: 'html' });
        return true;
      }
      const existing = getAllMonitoredChats().find((c) => String(c.chat_id) === String(targetId));
      setChatMonitoring(
        targetId,
        existing?.chat_type || 'user',
        existing?.title_or_name || `Chat ${targetId}`,
        existing?.username || null,
        false
      );
      await message.respond({
        message: `🔴 <b>Monitoring DISABLED</b> for chat ID <code>${targetId}</code>. Incoming files will be ignored.`,
        parseMode: 'html'
      });
      return true;
    }

    case '/groups': {
      const groups = getAllMonitoredChats().filter(c => c.chat_type === 'group' || c.chat_type === 'channel');
      let resp = '<b>👥 Group Archiving Status:</b>\n\n';
      if (groups.length === 0) {
        resp += '<i>No groups have been added yet. Use <code>/monitor {chat_id}</code> after <code>/chats</code>.</i>';
      } else {
        groups.forEach(g => {
          const badge = g.is_monitored ? '✅ Enabled' : '❌ Disabled';
          resp += `• <b>${g.title_or_name}</b>\n  ID: <code>${g.chat_id}</code> — ${badge}\n`;
        });
      }
      await message.respond({ message: resp, parseMode: 'html' });
      return true;
    }

    case '/monitored': {
      const monitored = getAllMonitoredChats().filter(c => c.is_monitored);
      if (monitored.length === 0) {
        await message.respond({ message: 'ℹ️ No chats are currently being monitored.\nUse <code>/chats</code> to select chats to monitor.', parseMode: 'html' });
        return true;
      }
      let resp = '<b>📌 Currently Monitored Chats:</b>\n\n';
      monitored.forEach(c => {
        resp += `• <b>${c.title_or_name}</b> [${c.chat_type.toUpperCase()}]\n  ID: <code>${c.chat_id}</code>\n`;
      });
      await message.respond({ message: resp, parseMode: 'html' });
      return true;
    }

    case '/status': {
      const allChats = getAllMonitoredChats();
      const activeCount = allChats.filter(c => c.is_monitored).length;
      const driveState = isDriveConnected() ? 'Active' : 'Mock mode (no credentials)';
      const resp = `<b>📊 Archiver Service Status:</b>\n\n` +
        `• <b>Telegram MTProto:</b> Connected\n` +
        `• <b>User ID:</b> <code>${currentUserId || 'N/A'}</code>\n` +
        `• <b>Monitored Chats:</b> ${activeCount} active\n` +
        `• <b>Default Monitoring Policy:</b> Whitelist ON (Ignore Unlisted)\n` +
        `• <b>Google Drive Sync:</b> ${driveState}\n` +
        `• <b>Parser .txt conversion:</b> ${conversionStateText()}`;
      await message.respond({ message: resp, parseMode: 'html' });
      return true;
    }

    default:
      return false;
  }
}

/**
 * Human-readable summary of the Parser conversion setting for /status.
 */
function conversionStateText() {
  const exts = convertibleExtensions();
  return exts.length ? `On (${exts.join(', ')})` : 'Off';
}

/**
 * Main New Message Event Handler
 */
export function registerMessageListener(clientInstance) {
  const telegramClient = clientInstance || client;
  if (!telegramClient) return;

  telegramClient.addEventHandler(async (event) => {
    const msg = event.message;
    if (!msg) return;

    // Check if message contains management command
    const isCmd = await handleManagementCommand(event);
    if (isCmd) return;

    // Filter incoming message: only real attachments (a document or a photo).
    // Link previews are MessageMediaWebPage and downloading them yields nothing.
    const mediaClass = msg.media?.className;
    if (mediaClass !== 'MessageMediaDocument' && mediaClass !== 'MessageMediaPhoto') return;

    const chatId = String(msg.chatId || msg.peerId?.userId || msg.peerId?.channelId || msg.peerId?.chatId);
    const messageId = msg.id;

    // 1. SELECTIVE CHAT MONITORING CHECK
    // Verification step: Default is OFF. If not explicitly in whitelist, IGNORE.
    if (!isChatMonitored(chatId)) {
      console.log(`[Archiver] Ignored file from chat ${chatId} (Chat is NOT in monitored whitelist).`);
      return;
    }

    // 2. DUPLICATE CHECK
    if (isFileAlreadyArchived(chatId, messageId)) {
      console.log(`[Archiver] Message ${messageId} in chat ${chatId} already archived. Skipping.`);
      return;
    }

    // 3. Sender Extraction
    const sender = await msg.getSender().catch(() => null);
    const senderId = String(sender?.id || msg.senderId || chatId);
    const senderInfo = {
      id: senderId,
      username: sender?.username || null,
      first_name: sender?.firstName || 'User',
      last_name: sender?.lastName || ''
    };
    saveSenderInfo(senderInfo);

    const isGroup = msg.isGroup || msg.isChannel;
    const conversationType = isGroup ? 'group' : 'user';

    // 4. File Metadata Extraction
    let originalFilename = 'file';
    let mimeType = 'application/octet-stream';
    let fileSize = 0;

    if (msg.document) {
      originalFilename = msg.document.attributes?.find(a => a.fileName)?.fileName || `file_${msg.id}`;
      mimeType = msg.document.mimeType || mimeType;
      fileSize = Number(msg.document.size || 0);
    } else if (msg.photo) {
      originalFilename = `photo_${msg.id}.jpg`;
      mimeType = 'image/jpeg';
    } else if (msg.video) {
      originalFilename = `video_${msg.id}.mp4`;
      mimeType = 'video/mp4';
    }

    const category = classifyFile(originalFilename, mimeType);
    const safeFilename = sanitizeFilename(originalFilename);

    console.log(`[Archiver] Processing incoming ${category} file "${safeFilename}" from ${conversationType} ${chatId} (Sender: ${senderId})...`);

    // Temp file path
    const tempDir = path.resolve('./temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    const tempFilePath = path.join(tempDir, `${Date.now()}_${safeFilename}`);

    // Parser conversion result, recorded alongside the original upload.
    const conversion = {
      status: 'skipped',
      txtName: null,
      txtFileId: null,
      txtFolderId: null,
      txtWebLink: null,
      pages: null,
      error: null
    };
    let convertedTxtPath = null;

    try {
      // 5. Download from Telegram
      console.log(`[Archiver] Downloading file from Telegram...`);
      await telegramClient.downloadMedia(msg, { outputFile: tempFilePath });

      // 6. Target Google Drive folder resolution
      // In a DM the folder identifies the chat partner; in a group it is the sender.
      const folderEntityId = conversationType === 'user' ? chatId : senderId;
      const targetFolderId = await getTargetArchiveFolder(conversationType, folderEntityId, category);

      // 7. Upload the original file to Google Drive
      console.log(`[Archiver] Uploading to Google Drive target folder: ${targetFolderId}...`);
      const uploadResult = await uploadFileToDrive(tempFilePath, safeFilename, mimeType, targetFolderId);

      // 7b. Myangustis Parser: PDF/DOCX -> .txt, uploaded to Google Drive separately.
      // A Parser failure must not lose the original archive, so it is caught here.
      if (isConvertibleFile(originalFilename, mimeType)) {
        try {
          console.log(`[Parser] Converting "${safeFilename}" to text with Myangustis Parser...`);
          const converted = await convertToText(tempFilePath, originalFilename, tempDir);
          convertedTxtPath = converted.txtPath;
          console.log(`[Parser] Converted ${converted.pages} page(s), ${converted.textChars} chars. Uploading "${converted.txtFilename}" to Google Drive...`);
          const txtFolderId = await getTargetArchiveFolder(conversationType, folderEntityId, 'Documents');
          const txtUpload = await uploadFileToDrive(converted.txtPath, converted.txtFilename, 'text/plain', txtFolderId);
          conversion.status = 'completed';
          conversion.txtName = converted.txtFilename;
          conversion.txtFileId = txtUpload.fileId;
          conversion.txtFolderId = txtFolderId;
          conversion.txtWebLink = txtUpload.webViewLink;
          conversion.pages = converted.pages;
          console.log(`[Parser SUCCESS] Text file "${converted.txtFilename}" uploaded to Google Drive.`);
        } catch (convErr) {
          conversion.status = 'failed';
          conversion.error = convErr.message;
          console.error(`[Parser ERROR] Could not convert "${safeFilename}":`, convErr.message);
        }
      }

      // 8. Record in SQLite Database
      recordArchivedFile({
        chatId,
        messageId,
        senderId,
        conversationType,
        originalFilename,
        sanitizedFilename: safeFilename,
        category,
        mimeType,
        fileSize,
        gdriveFileId: uploadResult.fileId,
        gdriveFolderId: targetFolderId,
        gdriveWebLink: uploadResult.webViewLink,
        uploadStatus: 'completed',
        conversionStatus: conversion.status,
        convertedTxtName: conversion.txtName,
        convertedTxtFileId: conversion.txtFileId,
        convertedTxtFolderId: conversion.txtFolderId,
        convertedTxtWebLink: conversion.txtWebLink,
        convertedPages: conversion.pages,
        conversionError: conversion.error
      });

      console.log(`[Archiver SUCCESS] File "${safeFilename}" archived${conversion.status === 'completed' ? ` with text "${conversion.txtName}"` : ''}.`);
    } catch (err) {
      console.error(`[Archiver ERROR] Failed processing message ${messageId}:`, err.message);
      recordArchivedFile({
        chatId,
        messageId,
        senderId,
        conversationType,
        originalFilename,
        sanitizedFilename: safeFilename,
        category,
        mimeType,
        fileSize,
        uploadStatus: 'failed',
        errorMessage: err.message,
        conversionStatus: conversion.status,
        conversionError: conversion.error
      });
    } finally {
      // Cleanup local temp files (downloaded original + converted text)
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
      if (convertedTxtPath && fs.existsSync(convertedTxtPath)) {
        fs.unlinkSync(convertedTxtPath);
      }
    }
  }, new NewMessage({}));
}
