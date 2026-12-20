import 'dotenv/config';
import { createTelegramApi } from './lib/telegram-api.js';

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error('Set TELEGRAM_BOT_TOKEN in Bot/.env first.');
  const api = createTelegramApi(token);
  const me = await api.call('getMe');
  console.log(`Open @${me.username} in Telegram and send /start in a private chat. Press Ctrl+C to stop.`);
  console.log('Use this only when the main bot is stopped; it consumes pending Telegram updates.');
  let offset = 0;
  while (true) {
    const updates = await api.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 35000);
    for (const update of updates) {
      offset = update.update_id + 1;
      const msg = update.message;
      if (msg?.chat?.type === 'private' && msg.from?.id && /^\/start(?:@\w+)?(?:\s|$)/.test(msg.text || '')) {
        await api.call('sendMessage', { chat_id: msg.chat.id, text: `Your Telegram user ID is ${msg.from.id}. Give this number (not your login code) to the bot operator.` });
        console.log(`Received a private /start. User ID: ${msg.from.id}`);
        return;
      }
    }
  }
}
main().catch(() => { console.error('Could not identify user. Check your token, connection, and whether another bot instance or webhook is running.'); process.exitCode = 1; });
