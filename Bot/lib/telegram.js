import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { NewMessage } from 'telegram/events/NewMessage.js';
import fs from 'fs';
import path from 'path';
import { classifyFile, sanitizeFilename } from './classifier.js';
import {
  isChatMonitored,
  setChatMonitoring,
  getAllMonitoredChats,
  isFileAlreadyArchived,
  recordArchivedFile,
  saveSenderInfo
} from './db.js';
import { getTargetArchiveFolder, uploadFileToDrive } from './gdrive.js';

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

  const stringSession = new StringSession(sessionString);
  client = new TelegramClient(stringSession, apiId, apiHash, {
    connectionRetries: 5,
    useWSS: true
  });

  await client.connect();

  if (!await client.isUserAuthorized()) {
    console.warn('[Telegram MTProto] User is NOT authorized. Please provide a valid TELEGRAM_SESSION or perform initial login.');
  } else {
    const me = await client.getMe();
    currentUserId = String(me.id);
    console.log(`[Telegram MTProto] Connected successfully as ${me.firstName} (@${me.username || 'no_username'}) [ID: ${me.id}]`);
  }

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
      const isGroup = chatEntity?.className?.includes('Channel') || chatEntity?.className?.includes('Chat');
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
      setChatMonitoring(targetId, 'user', 'Chat', null, false);
      await message.respond({
        message: `🔴 <b>Monitoring DISABLED</b> for chat ID <code>${targetId}</code>. Incoming files will be ignored.`,
        parseMode: 'html'
      });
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
      const resp = `<b>📊 Archiver Service Status:</b>\n\n` +
        `• <b>Telegram MTProto:</b> Connected\n` +
        `• <b>User ID:</b> <code>${currentUserId || 'N/A'}</code>\n` +
        `• <b>Monitored Chats:</b> ${activeCount} active\n` +
        `• <b>Default Monitoring Policy:</b> Whitelist ON (Ignore Unlisted)\n` +
        `• <b>Google Drive Sync:</b> Active`;
      await message.respond({ message: resp, parseMode: 'html' });
      return true;
    }

    default:
      return false;
  }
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

    // Filter incoming message: verify media/file exists
    if (!msg.media && !msg.document) return;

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

    try {
      // 5. Download from Telegram
      console.log(`[Archiver] Downloading file from Telegram...`);
      await telegramClient.downloadMedia(msg, { outputFile: tempFilePath });

      // 6. Target Google Drive folder resolution
      const targetFolderId = await getTargetArchiveFolder(conversationType, senderId, category);

      // 7. Upload to Google Drive
      console.log(`[Archiver] Uploading to Google Drive target folder: ${targetFolderId}...`);
      const uploadResult = await uploadFileToDrive(tempFilePath, safeFilename, mimeType, targetFolderId);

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
        uploadStatus: 'completed'
      });

      console.log(`[Archiver SUCCESS] File "${safeFilename}" uploaded and logged to database.`);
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
        errorMessage: err.message
      });
    } finally {
      // Cleanup local temp file
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
    }
  }, new NewMessage({}));
}
