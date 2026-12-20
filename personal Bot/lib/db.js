import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

let db = null;

export function initDatabase(dbPath = './archive.db') {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');

  // Execute schema
  const schema = fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  db.exec(schema);

  migrate(db);

  console.log(`[Database] Initialized SQLite at ${dbPath}`);
  return db;
}

export function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

// Columns added for the Myangustis Parser conversion (PDF / DOCX -> .txt).
// CREATE TABLE IF NOT EXISTS does not alter an existing table, so older
// archive.db files get the columns here instead of failing on insert.
function migrate(database) {
  const columns = new Set(database.prepare('PRAGMA table_info(archived_files)').all().map((c) => c.name));
  const additions = [
    ['conversion_status', "TEXT NOT NULL DEFAULT 'skipped'"],
    ['converted_txt_name', 'TEXT'],
    ['converted_txt_file_id', 'TEXT'],
    ['converted_txt_folder_id', 'TEXT'],
    ['converted_txt_web_link', 'TEXT'],
    ['converted_pages', 'INTEGER'],
    ['conversion_error', 'TEXT']
  ];
  for (const [name, type] of additions) {
    if (!columns.has(name)) {
      database.exec('ALTER TABLE archived_files ADD COLUMN ' + name + ' ' + type);
    }
  }
  // Created here (not in schema.sql) so old databases get the column first.
  database.exec('CREATE INDEX IF NOT EXISTS idx_archived_conversion ON archived_files(conversion_status)');
}

// Whitelist / Monitored Chats helpers
export function isChatMonitored(chatId) {
  const row = getDb().prepare('SELECT is_monitored FROM monitored_chats WHERE chat_id = ?').get(String(chatId));
  return row ? Boolean(row.is_monitored) : false;
}

export function setChatMonitoring(chatId, chatType, titleOrName, username, isMonitored) {
  const stmt = getDb().prepare(`
    INSERT INTO monitored_chats (chat_id, chat_type, title_or_name, username, is_monitored, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(chat_id) DO UPDATE SET
      is_monitored = excluded.is_monitored,
      title_or_name = COALESCE(excluded.title_or_name, title_or_name),
      username = COALESCE(excluded.username, username),
      updated_at = CURRENT_TIMESTAMP
  `);
  stmt.run(String(chatId), chatType, titleOrName || `Chat ${chatId}`, username || null, isMonitored ? 1 : 0);
}

export function getAllMonitoredChats() {
  return getDb().prepare('SELECT * FROM monitored_chats ORDER BY updated_at DESC').all();
}

// Duplicate Detection & Upload Log
export function isFileAlreadyArchived(chatId, messageId) {
  const row = getDb().prepare("SELECT id, gdrive_file_id FROM archived_files WHERE chat_id = ? AND message_id = ? AND upload_status = 'completed'").get(String(chatId), messageId);
  return Boolean(row);
}

export function recordArchivedFile(data) {
  const stmt = getDb().prepare(`
    INSERT INTO archived_files (
      chat_id, message_id, sender_id, conversation_type, original_filename,
      sanitized_filename, category, mime_type, file_size, gdrive_file_id,
      gdrive_folder_id, gdrive_web_link, upload_status, error_message,
      conversion_status, converted_txt_name, converted_txt_file_id,
      converted_txt_folder_id, converted_txt_web_link, converted_pages,
      conversion_error
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(chat_id, message_id) DO UPDATE SET
      upload_status = excluded.upload_status,
      gdrive_file_id = excluded.gdrive_file_id,
      gdrive_folder_id = excluded.gdrive_folder_id,
      gdrive_web_link = excluded.gdrive_web_link,
      error_message = excluded.error_message,
      conversion_status = excluded.conversion_status,
      converted_txt_name = excluded.converted_txt_name,
      converted_txt_file_id = excluded.converted_txt_file_id,
      converted_txt_folder_id = excluded.converted_txt_folder_id,
      converted_txt_web_link = excluded.converted_txt_web_link,
      converted_pages = excluded.converted_pages,
      conversion_error = excluded.conversion_error,
      uploaded_at = CURRENT_TIMESTAMP
  `);

  return stmt.run(
    String(data.chatId),
    data.messageId,
    String(data.senderId),
    data.conversationType,
    data.originalFilename,
    data.sanitizedFilename,
    data.category,
    data.mimeType || null,
    data.fileSize || 0,
    data.gdriveFileId || null,
    data.gdriveFolderId || null,
    data.gdriveWebLink || null,
    data.uploadStatus || 'completed',
    data.errorMessage || null,
    data.conversionStatus || 'skipped',
    data.convertedTxtName || null,
    data.convertedTxtFileId || null,
    data.convertedTxtFolderId || null,
    data.convertedTxtWebLink || null,
    data.convertedPages ?? null,
    data.conversionError || null
  );
}

// Google Drive Folder Cache
export function getCachedFolderId(folderKey) {
  const row = getDb().prepare('SELECT folder_id FROM gdrive_folders WHERE folder_key = ?').get(folderKey);
  return row ? row.folder_id : null;
}

export function setCachedFolderId(folderKey, folderId, parentId, name) {
  const stmt = getDb().prepare(`
    INSERT INTO gdrive_folders (folder_key, folder_id, parent_id, name)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(folder_key) DO UPDATE SET folder_id = excluded.folder_id
  `);
  stmt.run(folderKey, folderId, parentId || null, name);
}

// Sender / Group Caches
export function saveSenderInfo(user) {
  const stmt = getDb().prepare(`
    INSERT INTO telegram_senders (user_id, username, first_name, last_name, phone_number, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      username = excluded.username,
      first_name = excluded.first_name,
      last_name = excluded.last_name,
      updated_at = CURRENT_TIMESTAMP
  `);
  stmt.run(
    String(user.id),
    user.username || null,
    user.firstName || user.first_name || null,
    user.lastName || user.last_name || null,
    user.phone || null
  );
}
