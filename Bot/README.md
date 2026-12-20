# BotFather Telegram archiver

This is a separate Telegram **bot account** that you can add to selected groups.
The original personal-account MTProto app is now in [`../personal Bot`](../personal%20Bot/README.md).
This bot can only receive what Telegram sends it. Normal bot chats require
explicit opt-in. Optionally, it can archive files from the configured owner's
Telegram Business private chats selected in Telegram Chat Automation. It cannot
import historical messages from before the connection.

**Privacy:** this initial version uses ONE Google Drive account for the entire
bot instance, not separate Drive accounts per user. The Drive owner can access all
files archived from enabled chats. Tell group members and get appropriate consent
before enabling it. The bot can receive group messages even when archiving is off,
but ignores attachments from disabled chats. Do not run this as a public
multi-user Drive service: it has no per-user OAuth or isolation.

## Set up

1. Install Node.js 22.13 or newer. In the repository root, install parser dependencies:
   ```sh
   npm install
   cd 'personal Bot' && npm install && cd ..
   cd Bot && npm install
   ```
   The new bot reuses the personal app's local Drive, database, and parser modules;
   both dependency installs and both directories are required.
2. In Telegram, talk to **@BotFather**, use `/newbot`, and follow its instructions.
   Copy the bot token privately. Use `/setprivacy` in BotFather and disable privacy
   mode for this bot so it can receive ordinary group attachments. Follow Telegram's
   instructions if you need to remove and re-add it after changing privacy mode.
3. From `Bot/`, create a config file if one does not exist:
   `test -e .env || cp .env.example .env`, then run `chmod 600 .env`.
   An existing `.env` may be from the old personal app; back it up first.
   Edit it with `nano .env` and set `TELEGRAM_BOT_TOKEN`. Never send your token to
   anyone. Do not run both this bot and another instance with the same token.
4. From `Bot/`, run `npm run identify`, then open your new bot in Telegram and send
   `/start` privately. The script replies with your numeric Telegram user ID and
   prints it in the terminal. Put this number in `BOT_OPERATOR_IDS` in `.env`.
   Multiple trusted operators can be comma-separated. Run identify only while the
   main bot is stopped; it consumes pending updates. In groups, an operator must
   also be a group admin to change archiving. A non-operator cannot enable it.
5. Configure Google Drive credentials in `Bot/.env`. If you already used the setup
   wizard for the personal bot, privately copy the `GDRIVE_CLIENT_ID`,
   `GDRIVE_CLIENT_SECRET`, `GDRIVE_REDIRECT_URI`, and `GDRIVE_REFRESH_TOKEN`
   values from `personal Bot/.env` into `Bot/.env`. Alternatively run the wizard
   from `personal Bot/` and copy those values. Do not copy the Telegram session.
   This instance needs its own database; the default is `Bot/botfather-archive.db`.
   Temporary files use the operating system temporary directory. Never paste credentials into chats or commit them.
6. Run `npm start` from `Bot/`. Add the bot to the desired group, ensure a
   configured operator is a group admin, then send `/archive_on` in that group.
   For your own DM with the bot, use `/archive_on` there instead. Send a small
   PDF as a new message and check Google Drive for the original and its text.
   Use `/archive_status` or `/archive_off` in that same chat. The bot must stay
   running. `/archive_off` does not delete existing uploads.

To test another group, repeat step 6 in that group. The bot ignores files from
chats where archiving was not enabled. If removed from a group, it disables that
chat when it receives the removal update. Commands are restricted to configured
operators, and group membership is checked with Telegram each time.

## Telegram Business: your own selected private chats

This is an optional **single-owner** feature using the one configured Drive account.
It is disabled until `BUSINESS_OWNER_ID` is set. Other people's Business connections
are ignored, even if they add this bot. It is not per-user Drive integration.

1. Complete steps 1–5 above. Turn on Business/Secretary Mode for your existing bot
   in @BotFather. The bot must have permission to receive the Business connection.
2. Use `npm run identify` while the main bot is stopped to get **your own** numeric
   Telegram user ID. In `Bot/.env`, set both `BOT_OPERATOR_IDS` and
   `BUSINESS_OWNER_ID` to that ID. Do not put the bot username or the chat ID there.
   Keep your existing Google Drive credentials; do not share the `.env` file.
3. Run `npm start` from `Bot/`. In Telegram Business → Chatbots / Chat Automation,
   connect the bot by username and choose **only the private chats** you wish it to
   access. When `BUSINESS_OWNER_ID` is set, files Telegram delivers from those chats
   are automatically archived; `/archive_on` is not required and is not used in
   business chats. This includes any supported new attachment Telegram delivers,
   potentially including messages sent by the owner. Don't select chats unless you
   intend their files to go to this Drive. Tell other participants as appropriate.
4. Send a new small PDF in a selected chat and check the bot logs and Google Drive.
   Files are placed under `Telegram Archive/Users/business_.../Documents/` (the
   folder ID contains a connection-scoped encoding, not a contact name). A PDF gets
   a text file if conversion succeeds. The bot does **not** reply in business chats.
5. To stop, remove/pause the connection or change selected chats in Telegram, or
   clear `BUSINESS_OWNER_ID` and restart the process. Files already uploaded remain
   in Drive. Telegram only supplies updates while permitted; queued or in-progress
   files may still complete when chat selections change. This implementation checks
   the connection owner and enabled state with Telegram before downloading and again
   before uploading, but Telegram does not expose the selected-chat list in that
   check. Stop the process to halt immediately and review Drive afterward.

The bot ignores edited and deleted business messages; deleting a Telegram message
will not delete an archived Drive file. It handles new updates only and does not
backfill old messages. Business failures are logged, not sent into private chats.
Updates are processed sequentially and are not durably queued; outages, permission
changes, download limits and processing failures can cause missed files. Verify
uploads and resend a new file if needed. See the main app's 20 MiB download limit.

## Limits and operation

- Telegram's hosted Bot API limits `getFile` downloads to 20 MB. This bot enforces
  a 20 MiB maximum, including while streaming, and reports oversized files. Telegram
  may enforce a smaller limit. No large-file workaround is included.
- PDF conversion is enabled by default; set `PARSER_CONVERT_EXTENSIONS=pdf,docx`
  for DOCX or empty to disable. An original upload is recorded before conversion;
  conversion failure does not delete it. Files are processed sequentially.
- File content is sent to the configured Drive account and may be processed by the
  parser. File names and metadata are stored in SQLite; temporary downloads are
  deleted after processing. Back up and protect the database and `.env`.
- Drive configuration is required: the new bot refuses mock mode. Loading credentials
  does not prove they work; verify a real upload. If a Drive upload fails, the bot
  reports a failure; resend the file to retry. A crash between an upload and the
  SQLite record may create a duplicate on retry.
- Use only one polling process per token, with no active webhook. If polling fails,
  check for another instance or a configured webhook. If Google OAuth is in Testing,
  refresh tokens may expire after seven days; reauthorize using the personal wizard
  and privately copy the new token into this bot's `.env`.
- This bot does not provide a web interface, per-user Drive setup, multi-tenant
  access controls, historical message import, or production hosting automatically.

## Migrating an existing installation

The old tracked `Bot/` was renamed to `personal Bot/`. Git-ignored `.env`, SQLite
files, service account files, and `node_modules` are not moved by Git. Before
updating your checkout, stop the old app and securely back up those files. Move
or copy them manually to `personal Bot/` if you want to keep using the personal
app; then install its dependencies again. Keep the new bot's `.env` and database
separate. Never overwrite either app's existing data without a backup.

## Tests

```sh
cd Bot && npm test
```

Tests use fake Telegram and Drive clients; a live upload requires your own accounts.
