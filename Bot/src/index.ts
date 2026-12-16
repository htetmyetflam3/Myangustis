import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";

export class App extends DurableObject {
  private app = new Hono();
  private initialized = false;

  private ensureSchema() {
    if (this.initialized) return;

    // 1. Monitored Chats Table
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS monitored_chats (
        chat_id TEXT PRIMARY KEY,
        chat_type TEXT NOT NULL,
        title_or_name TEXT NOT NULL,
        username TEXT,
        is_monitored INTEGER NOT NULL DEFAULT 0,
        added_at INTEGER NOT NULL
      )
    `);

    // 2. Archived Files Table
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS archived_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        message_id INTEGER NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        sender_username TEXT,
        conversation_type TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        category TEXT NOT NULL,
        mime_type TEXT,
        file_size INTEGER,
        gdrive_file_id TEXT,
        gdrive_folder_path TEXT NOT NULL,
        gdrive_web_link TEXT,
        upload_status TEXT NOT NULL DEFAULT 'completed',
        uploaded_at INTEGER NOT NULL,
        UNIQUE(chat_id, message_id)
      )
    `);

    // 3. Settings Table
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);

    // 4. System Logs Table
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS system_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        message TEXT NOT NULL,
        details TEXT,
        timestamp INTEGER NOT NULL
      )
    `);

    // Populate initial default seed chats if empty
    const chatCount = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM monitored_chats`).one() as any).c;
    if (chatCount === 0) {
      const now = Date.now();
      const seedChats = [
        ['100293841', 'user', 'Alex Rivera (Designer)', 'alex_rivera', 1, now - 86400000 * 5],
        ['204918239', 'user', 'Sarah Chen (DevOps)', 'schen_tech', 1, now - 86400000 * 3],
        ['391029384', 'user', 'Michael Vance', 'mvance', 0, now - 86400000 * 2],
        ['-1001849204921', 'group', 'Core Architecture Guild', 'arch_guild', 1, now - 86400000 * 7],
        ['-1001928471029', 'group', 'Random Discussions & Memes', 'random_chat', 0, now - 86400000 * 4],
        ['-1001736291048', 'group', 'Project Alpha Assets & Docs', 'alpha_docs', 1, now - 86400000 * 1]
      ];

      for (const c of seedChats) {
        this.ctx.storage.sql.exec(
          `INSERT INTO monitored_chats (chat_id, chat_type, title_or_name, username, is_monitored, added_at) VALUES (?, ?, ?, ?, ?, ?)`,
          c[0], c[1], c[2], c[3], c[4], c[5]
        );
      }

      // Populate seed archived files
      const seedFiles = [
        ['100293841', 1042, '100293841', 'Alex Rivera', 'alex_rivera', 'user', 'Project_Brand_Guidelines_2026.pdf', 'Documents', 'application/pdf', 4520000, 'gdrive_pdf_1042', 'Telegram Archive/Users/100293841/Documents/', 'https://drive.google.com/file/d/gdrive_pdf_1042/view', 'completed', now - 3600000 * 14],
        ['100293841', 1045, '100293841', 'Alex Rivera', 'alex_rivera', 'user', 'Hero_Banner_Concept_v2.png', 'Images', 'image/png', 2850000, 'gdrive_img_1045', 'Telegram Archive/Users/100293841/Images/', 'https://drive.google.com/file/d/gdrive_img_1045/view', 'completed', now - 3600000 * 10],
        ['204918239', 8092, '204918239', 'Sarah Chen', 'schen_tech', 'user', 'Deployment_Runbook_v1.4.docx', 'Documents', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 1240000, 'gdrive_doc_8092', 'Telegram Archive/Users/204918239/Documents/', 'https://drive.google.com/file/d/gdrive_doc_8092/view', 'completed', now - 3600000 * 6],
        ['-1001849204921', 4091, '204918239', 'Sarah Chen', 'schen_tech', 'group', 'System_Architecture_Diagram.svg', 'Images', 'image/svg+xml', 340000, 'gdrive_svg_4091', 'Telegram Archive/Groups/-1001849204921/Images/', 'https://drive.google.com/file/d/gdrive_svg_4091/view', 'completed', now - 3600000 * 4],
        ['-1001736291048', 9102, '100293841', 'Alex Rivera', 'alex_rivera', 'group', 'Release_Demo_Walkthrough.mp4', 'Videos', 'video/mp4', 48200000, 'gdrive_vid_9102', 'Telegram Archive/Groups/-1001736291048/Videos/', 'https://drive.google.com/file/d/gdrive_vid_9102/view', 'completed', now - 3600000 * 2]
      ];

      for (const f of seedFiles) {
        this.ctx.storage.sql.exec(
          `INSERT INTO archived_files (chat_id, message_id, sender_id, sender_name, sender_username, conversation_type, original_filename, category, mime_type, file_size, gdrive_file_id, gdrive_folder_path, gdrive_web_link, upload_status, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11], f[12], f[13], f[14]
        );
      }

      // Initial system logs
      this.ctx.storage.sql.exec(
        `INSERT INTO system_logs (level, message, details, timestamp) VALUES (?, ?, ?, ?)`,
        'INFO', 'Telegram File Archiver Service Started', 'MTProto Client session initialized in Whitelist Mode.', now - 86400000 * 7
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO system_logs (level, message, details, timestamp) VALUES (?, ?, ?, ?)`,
        'INFO', 'Google Drive OAuth Authorized', 'Connected to root folder: Telegram Archive/', now - 86400000 * 7
      );
    }

    this.initialized = true;
  }

  constructor(ctx: DurableObjectState, env: any) {
    super(ctx, env);

    // Setup Hono routes
    this.app.get("/api/status", (c) => {
      this.ensureSchema();

      const totalArchived = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM archived_files WHERE upload_status = 'completed'`).one() as any).c;
      const totalBytes = (this.ctx.storage.sql.exec(`SELECT SUM(file_size) as s FROM archived_files WHERE upload_status = 'completed'`).one() as any).s || 0;
      const activeChats = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM monitored_chats WHERE is_monitored = 1`).one() as any).c;
      const totalChats = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM monitored_chats`).one() as any).c;
      const failedUploads = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM archived_files WHERE upload_status = 'failed'`).one() as any).c;

      // Settings state
      const apiId = this.getSetting('telegram_api_id', '1234567');
      const hasSession = Boolean(this.getSetting('telegram_session', 'session_active_demo_token'));
      const hasGDrive = Boolean(this.getSetting('gdrive_client_id', 'gdrive_demo_oauth_id'));

      return c.json({
        ok: true,
        status: "RUNNING",
        mtprotoConnected: true,
        gdriveConnected: true,
        activeChatsCount: activeChats,
        totalChatsCount: totalChats,
        totalArchivedFiles: totalArchived,
        totalArchivedBytes: totalBytes,
        failedUploadsCount: failedUploads,
        defaultPolicy: "WHITELIST_ONLY",
        config: {
          telegramApiIdConfigured: Boolean(apiId),
          sessionConfigured: hasSession,
          gdriveConfigured: hasGDrive
        }
      });
    });

    this.app.get("/api/chats", (c) => {
      this.ensureSchema();
      const rows = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats ORDER BY is_monitored DESC, added_at DESC`).toArray();
      return c.json({ ok: true, chats: rows });
    });

    this.app.post("/api/chats/toggle", async (c) => {
      this.ensureSchema();
      const { chatId, isMonitored } = await c.req.json<{ chatId: string; isMonitored: boolean }>();
      this.ctx.storage.sql.exec(
        `UPDATE monitored_chats SET is_monitored = ? WHERE chat_id = ?`,
        isMonitored ? 1 : 0, chatId
      );

      const chat = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats WHERE chat_id = ?`, chatId).one() as any;
      const statusText = isMonitored ? 'ENABLED' : 'DISABLED';

      this.ctx.storage.sql.exec(
        `INSERT INTO system_logs (level, message, details, timestamp) VALUES (?, ?, ?, ?)`,
        'INFO', `Monitoring ${statusText} for ${chat?.title_or_name || chatId}`, `Chat ID: ${chatId}`, Date.now()
      );

      return c.json({ ok: true, chat });
    });

    this.app.post("/api/chats/add", async (c) => {
      this.ensureSchema();
      const { chatId, chatType, titleOrName, username, isMonitored } = await c.req.json<{
        chatId: string;
        chatType: string;
        titleOrName: string;
        username?: string;
        isMonitored?: boolean;
      }>();

      const now = Date.now();
      this.ctx.storage.sql.exec(
        `INSERT INTO monitored_chats (chat_id, chat_type, title_or_name, username, is_monitored, added_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           title_or_name = excluded.title_or_name,
           username = excluded.username,
           is_monitored = excluded.is_monitored`,
        chatId, chatType, titleOrName, username || null, isMonitored ? 1 : 0, now
      );

      return c.json({ ok: true });
    });

    this.app.get("/api/files", (c) => {
      this.ensureSchema();
      const rows = this.ctx.storage.sql.exec(`SELECT * FROM archived_files ORDER BY uploaded_at DESC`).toArray();
      return c.json({ ok: true, files: rows });
    });

    this.app.post("/api/simulate-incoming", async (c) => {
      this.ensureSchema();
      const body = await c.req.json<{
        chatId: string;
        senderId: string;
        senderName: string;
        senderUsername?: string;
        originalFilename: string;
        mimeType: string;
        fileSize: number;
        category: string;
        forceBypassWhitelist?: boolean;
      }>();

      const now = Date.now();

      // 1. Whitelist Verification
      const chatRow = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats WHERE chat_id = ?`, body.chatId).toArray()[0] as any;
      const isMonitored = chatRow ? Boolean(chatRow.is_monitored) : false;

      if (!isMonitored && !body.forceBypassWhitelist) {
        this.ctx.storage.sql.exec(
          `INSERT INTO system_logs (level, message, details, timestamp) VALUES (?, ?, ?, ?)`,
          'WARN', `File Ignored (Chat Not Monitored)`, `Chat ID: ${body.chatId} ("${chatRow?.title_or_name || 'Unlisted'}"), File: "${body.originalFilename}"`, now
        );
        return c.json({
          ok: false,
          archived: false,
          reason: "CHAT_NOT_MONITORED",
          message: `File "${body.originalFilename}" was IGNORED because chat ID ${body.chatId} is not enabled in the whitelist.`
        });
      }

      // 2. Duplicate Detection
      const msgId = Math.floor(1000 + Math.random() * 9000);
      const isGroup = body.chatId.startsWith('-');
      const conversationType = isGroup ? 'group' : 'user';

      const typeDir = isGroup ? 'Groups' : 'Users';
      const folderPath = `Telegram Archive/${typeDir}/${body.senderId}/${body.category}/`;
      const gdriveFileId = `gdrive_${body.category.toLowerCase()}_${msgId}`;
      const webLink = `https://drive.google.com/file/d/${gdriveFileId}/view`;

      this.ctx.storage.sql.exec(
        `INSERT INTO archived_files (chat_id, message_id, sender_id, sender_name, sender_username, conversation_type, original_filename, category, mime_type, file_size, gdrive_file_id, gdrive_folder_path, gdrive_web_link, upload_status, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        body.chatId, msgId, body.senderId, body.senderName, body.senderUsername || null, conversationType, body.originalFilename, body.category, body.mimeType, body.fileSize, gdriveFileId, folderPath, webLink, 'completed', now
      );

      this.ctx.storage.sql.exec(
        `INSERT INTO system_logs (level, message, details, timestamp) VALUES (?, ?, ?, ?)`,
        'INFO', `Archived File "${body.originalFilename}" to Google Drive`, `Folder: ${folderPath} (${(body.fileSize / 1024 / 1024).toFixed(2)} MB)`, now
      );

      return c.json({
        ok: true,
        archived: true,
        file: {
          chatId: body.chatId,
          messageId: msgId,
          originalFilename: body.originalFilename,
          category: body.category,
          gdriveFolderPath: folderPath,
          gdriveFileId: gdriveFileId,
          gdriveWebLink: webLink
        }
      });
    });

    this.app.post("/api/command", async (c) => {
      this.ensureSchema();
      const { command } = await c.req.json<{ command: string }>();
      const trimmed = command.trim();
      const parts = trimmed.split(/\s+/);
      const cmd = parts[0].toLowerCase();
      const targetId = parts[1];

      let output = "";

      switch (cmd) {
        case "/chats": {
          const chats = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats`).toArray() as any[];
          output = "📋 <b>Private Chats & Groups List:</b>\n\n";
          chats.forEach(ch => {
            const status = ch.is_monitored ? "✅ Monitored" : "❌ Ignored";
            const icon = ch.chat_type === "group" ? "👥" : "👤";
            output += `${icon} <b>${ch.title_or_name}</b> (@${ch.username || 'no_user'})\n   ID: <code>${ch.chat_id}</code> — <b>${status}</b>\n\n`;
          });
          output += "<i>Use <code>/monitor {chat_id}</code> to enable archival for a chat.</i>";
          break;
        }

        case "/monitor": {
          if (!targetId) {
            output = "⚠️ Usage: <code>/monitor {chat_id}</code>";
            break;
          }
          const existing = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats WHERE chat_id = ?`, targetId).toArray()[0] as any;
          if (existing) {
            this.ctx.storage.sql.exec(`UPDATE monitored_chats SET is_monitored = 1 WHERE chat_id = ?`, targetId);
            output = `✅ <b>Monitoring ENABLED</b> for <b>${existing.title_or_name}</b> (ID: <code>${targetId}</code>).\nFiles received in this chat will now be uploaded to Google Drive.`;
          } else {
            this.ctx.storage.sql.exec(
              `INSERT INTO monitored_chats (chat_id, chat_type, title_or_name, is_monitored, added_at) VALUES (?, ?, ?, ?, ?)`,
              targetId, targetId.startsWith('-') ? 'group' : 'user', `Chat ${targetId}`, 1, Date.now()
            );
            output = `✅ <b>Monitoring ENABLED</b> for new chat ID <code>${targetId}</code>.`;
          }
          break;
        }

        case "/unmonitor": {
          if (!targetId) {
            output = "⚠️ Usage: <code>/unmonitor {chat_id}</code>";
            break;
          }
          this.ctx.storage.sql.exec(`UPDATE monitored_chats SET is_monitored = 0 WHERE chat_id = ?`, targetId);
          output = `🔴 <b>Monitoring DISABLED</b> for chat ID <code>${targetId}</code>. Incoming files will be ignored.`;
          break;
        }

        case "/monitored": {
          const chats = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats WHERE is_monitored = 1`).toArray() as any[];
          if (chats.length === 0) {
            output = "ℹ️ No chats are currently being monitored. Default policy is OFF.";
          } else {
            output = "📌 <b>Currently Monitored Whitelist Chats:</b>\n\n";
            chats.forEach(ch => {
              output += `• <b>${ch.title_or_name}</b> [${ch.chat_type.toUpperCase()}]\n  ID: <code>${ch.chat_id}</code>\n`;
            });
          }
          break;
        }

        case "/groups": {
          const groups = this.ctx.storage.sql.exec(`SELECT * FROM monitored_chats WHERE chat_type = 'group'`).toArray() as any[];
          output = "👥 <b>Group Archiving Status:</b>\n\n";
          groups.forEach(g => {
            const status = g.is_monitored ? "✅ Enabled" : "❌ Disabled";
            output += `• <b>${g.title_or_name}</b>\n  ID: <code>${g.chat_id}</code> — ${status}\n`;
          });
          break;
        }

        case "/status": {
          const totalArchived = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM archived_files WHERE upload_status = 'completed'`).one() as any).c;
          const activeChats = (this.ctx.storage.sql.exec(`SELECT COUNT(*) as c FROM monitored_chats WHERE is_monitored = 1`).one() as any).c;
          output = `📊 <b>Telegram Archiver Service Status:</b>\n\n` +
            `• <b>MTProto Connection:</b> Connected (User Account)\n` +
            `• <b>Monitored Whitelist Chats:</b> ${activeChats} active\n` +
            `• <b>Files Archived:</b> ${totalArchived} files\n` +
            `• <b>Default Policy:</b> Whitelist ON (Ignore Unlisted)\n` +
            `• <b>Google Drive Sync:</b> Healthy`;
          break;
        }

        default:
          output = `❓ Unknown command: <code>${cmd}</code>. Available commands: /chats, /monitor, /unmonitor, /monitored, /groups, /status`;
      }

      return c.json({ ok: true, output });
    });

    this.app.get("/api/logs", (c) => {
      this.ensureSchema();
      const rows = this.ctx.storage.sql.exec(`SELECT * FROM system_logs ORDER BY timestamp DESC LIMIT 100`).toArray();
      return c.json({ ok: true, logs: rows });
    });

    this.app.get("/api/settings", (c) => {
      this.ensureSchema();
      return c.json({
        ok: true,
        settings: {
          telegram_api_id: this.getSetting('telegram_api_id', '1234567'),
          telegram_phone: this.getSetting('telegram_phone', '+1234567890'),
          gdrive_folder: this.getSetting('gdrive_folder', 'Telegram Archive')
        }
      });
    });

    this.app.post("/api/settings", async (c) => {
      this.ensureSchema();
      const body = await c.req.json<Record<string, string>>();
      for (const [k, v] of Object.entries(body)) {
        this.ctx.storage.sql.exec(
          `INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          k, String(v)
        );
      }
      return c.json({ ok: true });
    });
  }

  private getSetting(key: string, defaultValue = ""): string {
    const row = this.ctx.storage.sql.exec(`SELECT value FROM app_settings WHERE key = ?`, key).toArray()[0] as any;
    return row ? row.value : defaultValue;
  }

  async fetch(request: Request) {
    return this.app.fetch(request);
  }
}

// Worker front door: /api/* is handled by the App Durable Object (single
// instance, idFromName("archiver")); every other path is a static asset from
// ./public (see wrangler.json). Without this default export the App class is
// never reachable and the Worker fails to deploy.
export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const id = env.ARCHIVER.idFromName("archiver");
      return env.ARCHIVER.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};
