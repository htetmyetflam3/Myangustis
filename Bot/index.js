import 'dotenv/config';
import fs from 'node:fs';
import { createTelegramApi } from './lib/telegram-api.js';
import { createBot, parseOperatorIds, parseBusinessOwner } from './lib/bot.js';
import * as db from '../personal Bot/lib/db.js';
import * as drive from '../personal Bot/lib/gdrive.js';
import * as parser from '../personal Bot/lib/parser.js';

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error('Set TELEGRAM_BOT_TOKEN in Bot/.env.');
  const operators = parseOperatorIds(process.env.BOT_OPERATOR_IDS);
  const businessOwnerId = parseBusinessOwner(process.env.BUSINESS_OWNER_ID);
  const serviceKey = process.env.GDRIVE_SERVICE_ACCOUNT_KEY_FILE;
  const oauthConfigured = process.env.GDRIVE_CLIENT_ID && process.env.GDRIVE_CLIENT_SECRET && process.env.GDRIVE_REFRESH_TOKEN;
  if (serviceKey && !fs.existsSync(serviceKey)) throw new Error('The configured Google service account key file does not exist.');
  if (!serviceKey && !oauthConfigured) throw new Error('Configure Google Drive credentials in Bot/.env. Mock Drive mode is not allowed.');
  const api = createTelegramApi(token);
  const me = await api.call('getMe');
  if (!me.username || !me.is_bot) throw new Error('Telegram did not return a valid bot account.');
  db.initDatabase(process.env.DATABASE_PATH || './botfather-archive.db');
  if (!drive.initGoogleDrive()) throw new Error('Google Drive credentials are not configured.');
  const bot = createBot({ api, db, drive, parser, operators, businessOwnerId, botUsername: me.username });
  console.log(`[Bot] @${me.username} is running. Normal bot chats require explicit opt-in.`);
  console.log(businessOwnerId ? '[Bot] Business archiving is enabled for the configured owner and Telegram-selected private chats.' : '[Bot] Business archiving is disabled (BUSINESS_OWNER_ID is empty).');
  if (businessOwnerId && !me.can_connect_to_business) console.warn('[Bot] Telegram does not report business support for this bot. Check its business/secretary mode in BotFather.');
  console.log('[Bot] Drive credentials loaded; test a real upload to verify access.');
  let offset = 0;
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });
  while (!stopping) {
    try {
      const updates = await api.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'my_chat_member', 'business_connection', 'business_message'] }, 35000);
      for (const update of updates) {
        try { await bot.processUpdate(update); }
        catch { console.error('[Bot] Could not process an update.'); }
        offset = update.update_id + 1;
      }
    } catch {
      console.error('[Bot] Telegram polling failed. Check connectivity, token, and whether a webhook or another instance is using this bot. Retrying in 5 seconds.');
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  console.log('[Bot] Stopped.');
}
main().catch((error) => {
  console.error(`[Bot] Startup failed: ${error.message}`);
  process.exitCode = 1;
});
