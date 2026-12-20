-- SQLite Database Schema for Telegram Automatic File Archiver

-- Table: Monitored Chats (Whitelist System)
CREATE TABLE IF NOT EXISTS monitored_chats (
  chat_id TEXT PRIMARY KEY,
  chat_type TEXT NOT NULL CHECK(chat_type IN ('user', 'group', 'channel')),
  title_or_name TEXT NOT NULL,
  username TEXT,
  is_monitored INTEGER NOT NULL DEFAULT 1,
  added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Table: Google Drive Folder Cache
CREATE TABLE IF NOT EXISTS gdrive_folders (
  folder_key TEXT PRIMARY KEY, -- e.g., "Users/1234567/Documents" or "Groups/-1001234/Videos"
  folder_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Table: Telegram Senders / Users Metadata Cache
CREATE TABLE IF NOT EXISTS telegram_senders (
  user_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  phone_number TEXT,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Table: Telegram Groups Metadata Cache
CREATE TABLE IF NOT EXISTS telegram_groups (
  group_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  username TEXT,
  member_count INTEGER,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Table: Uploaded Files Log (Prevents duplicates and records metadata)
CREATE TABLE IF NOT EXISTS archived_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  sender_id TEXT NOT NULL,
  conversation_type TEXT NOT NULL CHECK(conversation_type IN ('user', 'group')),
  original_filename TEXT NOT NULL,
  sanitized_filename TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('Documents', 'Images', 'Videos', 'Audio', 'Other')),
  mime_type TEXT,
  file_size INTEGER,
  gdrive_file_id TEXT,
  gdrive_folder_id TEXT,
  gdrive_web_link TEXT,
  upload_status font_status NOT NULL DEFAULT 'completed' CHECK(upload_status IN ('pending', 'completed', 'failed', 'ignored')),
  error_message TEXT,
  uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  -- Myangustis Parser conversion (PDF / DOCX -> .txt) of the archived file
  conversion_status TEXT NOT NULL DEFAULT 'skipped' CHECK(conversion_status IN ('skipped', 'completed', 'failed')),
  converted_txt_name TEXT,
  converted_txt_file_id TEXT,
  converted_txt_folder_id TEXT,
  converted_txt_web_link TEXT,
  converted_pages INTEGER,
  conversion_error TEXT,
  UNIQUE(chat_id, message_id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_archived_chat_msg ON archived_files(chat_id, message_id);
CREATE INDEX IF NOT EXISTS idx_archived_sender ON archived_files(sender_id);
CREATE INDEX IF NOT EXISTS idx_monitored_chats_active ON monitored_chats(is_monitored);
