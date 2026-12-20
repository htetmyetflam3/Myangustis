import 'dotenv/config';
import { initDatabase } from './lib/db.js';
import { initGoogleDrive } from './lib/gdrive.js';
import { initTelegramClient, registerMessageListener } from './lib/telegram.js';
import { probeParser, convertibleExtensions } from './lib/parser.js';

async function main() {
  console.log('====================================================');
  console.log('  Telegram Automatic File Archiver to Google Drive  ');
  console.log('====================================================');

  // 1. Initialize Database
  const dbPath = process.env.DATABASE_PATH || './archive.db';
  initDatabase(dbPath);

  // 2. Initialize Google Drive Service
  initGoogleDrive();

  // 2b. Check the Myangustis Parser (PDF/DOCX -> .txt conversion)
  const parser = await probeParser();
  if (parser.ok) {
    const exts = convertibleExtensions();
    console.log(`[Parser] Myangustis Parser ready (${parser.entry}). Converting: ${exts.length ? exts.join(", ") : "disabled"}`);
  } else {
    console.warn(`[Parser] Not available: ${parser.error}`);
    console.warn("[Parser] Original files will still be archived; .txt conversion is skipped.");
  }

  // 3. Connect Telegram MTProto Client
  const client = await initTelegramClient();

  if (client) {
    // 4. Register Incoming Message Listener
    registerMessageListener(client);
    console.log('[App] Archiver service is RUNNING. Waiting for incoming Telegram messages...');
    console.log('[App] Management commands available in Telegram DM: /chats, /monitor, /unmonitor, /monitored, /status');
  } else {
    console.warn('[App] Telegram client in simulation/standby mode. Fill out .env to connect live MTProto stream.');
  }
}

main().catch(err => {
  console.error('[App Fatal Error]:', err);
  process.exit(1);
});
