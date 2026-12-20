import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_FILE_BYTES } from './telegram-api.js';
import { classifyFile, sanitizeFilename } from '../../personal Bot/lib/classifier.js';

export function parseOperatorIds(value) {
  const ids = String(value || '').split(',').map((id) => id.trim()).filter(Boolean);
  if (!ids.length || ids.some((id) => !/^[1-9]\d*$/.test(id))) throw new Error('BOT_OPERATOR_IDS must contain one or more numeric Telegram user IDs.');
  return new Set(ids);
}

function attachment(message) {
  for (const key of ['document', 'video', 'audio', 'voice', 'animation']) {
    const item = message[key];
    if (item?.file_id) return { id: item.file_id, size: item.file_size, filename: item.file_name || `${key}_${message.message_id}${key === 'voice' ? '.ogg' : ''}`, mime: item.mime_type || 'application/octet-stream' };
  }
  const photo = message.photo?.at(-1);
  if (photo?.file_id) return { id: photo.file_id, size: photo.file_size, filename: `photo_${message.message_id}.jpg`, mime: 'image/jpeg' };
  return null;
}

// Business chat IDs must not collide with normal bot chats or other connections.
export function businessArchiveKey(connectionId, chatId) {
  return `business_${Buffer.from(connectionId, 'utf8').toString('base64url')}_${chatId}`;
}

export function parseBusinessOwner(value) {
  const id = String(value || '').trim();
  if (id && !/^[1-9]\d*$/.test(id)) throw new Error('BUSINESS_OWNER_ID must be a numeric Telegram user ID, or left empty to disable business archiving.');
  return id;
}

export function createBot({ api, db, drive, parser, operators, botUsername, businessOwnerId = '', tempRoot = os.tmpdir(), logger = console }) {
  const reply = (chatId, text) => api.call('sendMessage', { chat_id: chatId, text });
  async function isActiveBusinessConnection(connectionId) {
    try {
      const connection = await api.call('getBusinessConnection', { business_connection_id: connectionId });
      return connection.id === connectionId && connection.is_enabled === true && String(connection.user?.id) === businessOwnerId;
    } catch {
      logger.error('[Bot] Could not verify the business connection; file ignored.');
      return false;
    }
  }
  async function canManage(message) {
    if (!message.from?.id || !operators.has(String(message.from.id))) return false;
    if (message.chat.type === 'private') return String(message.chat.id) === String(message.from.id);
    if (!['group', 'supergroup'].includes(message.chat.type)) return false;
    try {
      const member = await api.call('getChatMember', { chat_id: message.chat.id, user_id: message.from.id });
      return member.status === 'creator' || member.status === 'administrator';
    } catch { return false; }
  }
  async function processUpdate(update) {
    if (update.my_chat_member && ['left', 'kicked'].includes(update.my_chat_member.new_chat_member?.status)) {
      const chat = update.my_chat_member.chat;
      db.setChatMonitoring(String(chat.id), chat.type === 'private' ? 'user' : 'group', chat.title || chat.first_name, chat.username, false);
      return;
    }
    if (update.business_connection) {
      // Do not store an enabled connection as an authorization grant: check the
      // current connection with Telegram again before every business file.
      const connection = update.business_connection;
      if (businessOwnerId && String(connection.user?.id) === businessOwnerId) {
        logger.log?.(`[Bot] Configured business connection ${connection.is_enabled ? 'enabled or updated' : 'disabled'}.`);
      }
      return;
    }
    const isBusiness = Boolean(update.business_message);
    const message = isBusiness ? update.business_message : update.message;
    if (!message?.chat || !['private', 'group', 'supergroup'].includes(message.chat.type)) return;
    if (isBusiness && message.chat.type !== 'private') return;
    const chat = message.chat;
    const id = String(chat.id);
    const match = !isBusiness && message.text?.match(/^\/(start|archive_on|archive_off|archive_status)(?:@([A-Za-z0-9_]+))?(?:\s|$)/i);
    if (match && (!match[2] || match[2].toLowerCase() === botUsername.toLowerCase())) {
      const cmd = match[1].toLowerCase();
      if (cmd === 'start') {
        await reply(id, 'This bot archives files to the operator’s configured Google Drive. Archiving is off by default. An authorized operator (also a group admin in groups) can use /archive_on, /archive_off and /archive_status. Files in enabled chats may be visible to the Drive owner.');
        return;
      }
      if (!await canManage(message)) {
        await reply(id, 'Only a configured operator can manage archiving; in groups the operator must also be an administrator.');
        return;
      }
      if (cmd === 'archive_status') {
        await reply(id, `Archiving is ${db.isChatMonitored(id) ? 'ON' : 'OFF'} in this chat. Files go to the operator’s configured Google Drive.`);
        return;
      }
      const enabled = cmd === 'archive_on';
      db.setChatMonitoring(id, chat.type === 'private' ? 'user' : 'group', chat.title || chat.first_name, chat.username, enabled);
      await reply(id, enabled ? 'Archiving ON for this chat. Files will be saved to the operator’s configured Google Drive. Use /archive_off to stop.' : 'Archiving OFF for this chat. Previously archived files remain in Drive.');
      return;
    }
    const file = attachment(message);
    if (!file) return;
    let archiveId = id;
    if (isBusiness) {
      const connectionId = message.business_connection_id;
      if (!businessOwnerId || typeof connectionId !== 'string' || !connectionId) return;
      if (!await isActiveBusinessConnection(connectionId)) return;
      archiveId = businessArchiveKey(connectionId, id);
    } else if (!db.isChatMonitored(id)) return;
    if (db.isFileAlreadyArchived(archiveId, message.message_id)) return;
    if (file.size > MAX_FILE_BYTES) {
      if (isBusiness) logger.error('[Bot] Business file exceeds the download limit and was not archived.');
      else await reply(id, 'This file exceeds the 20 MiB Bot API download limit and was not archived.');
      return;
    }
    const filename = sanitizeFilename(file.filename);
    const category = classifyFile(filename, file.mime);
    const conversationType = chat.type === 'private' ? 'user' : 'group';
    const row = { chatId: archiveId, messageId: message.message_id, senderId: message.from?.id || chat.id, conversationType, originalFilename: file.filename, sanitizedFilename: filename, category, mimeType: file.mime, fileSize: file.size || 0 };
    let directory;
    try {
      directory = await fs.mkdtemp(path.join(tempRoot, 'myangustis-bot-'));
      const input = path.join(directory, 'input');
      await api.download(file.id, input);
      if (isBusiness && !await isActiveBusinessConnection(message.business_connection_id)) return;
      const folderId = await drive.getTargetArchiveFolder(conversationType, archiveId, category);
      const original = await drive.uploadFileToDrive(input, filename, file.mime, folderId);
      Object.assign(row, { uploadStatus: 'completed', gdriveFileId: original.fileId, gdriveFolderId: folderId, gdriveWebLink: original.webViewLink, conversionStatus: 'skipped' });
      db.recordArchivedFile(row);
      if (parser.isConvertibleFile(filename, file.mime)) {
        try {
          const converted = await parser.convertToText(input, filename, directory);
          const txt = await drive.uploadFileToDrive(converted.txtPath, converted.txtFilename, 'text/plain', folderId);
          Object.assign(row, { conversionStatus: 'completed', convertedTxtName: converted.txtFilename, convertedTxtFileId: txt.fileId, convertedTxtFolderId: folderId, convertedTxtWebLink: txt.webViewLink, convertedPages: converted.pages });
        } catch {
          row.conversionStatus = 'failed';
          row.conversionError = 'Conversion or text upload failed; original was archived.';
          logger.error('[Bot] Text conversion or upload failed.');
        }
        db.recordArchivedFile(row);
      }
    } catch {
      logger.error('[Bot] File archive failed. Check Drive credentials, file size and connectivity.');
      if (!isBusiness) await reply(id, 'The file could not be archived. Please contact the bot operator.');
    } finally {
      if (directory) await fs.rm(directory, { recursive: true, force: true });
    }
  }
  return { processUpdate };
}
