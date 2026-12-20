# Telegram Automatic File Archiver to Google Drive

A production-grade, continuous Node.js application built with **GramJS (MTProto)** and **Google Drive API** that automatically monitors incoming files and media in your personal Telegram account (private DMs and groups) and archives them into organized Google Drive folder hierarchies.

Features an explicit **Selective Chat Whitelist Monitoring System** to ensure full control over which chats trigger uploads.

---

## 🌟 Key Features

1. **Personal Telegram Account Monitoring (MTProto)**
   - Uses GramJS to listen to your personal inbox (Private DMs and Groups/Supergroups), unlike standard Telegram bot APIs which cannot access your user inbox.

2. **Selective Chat Monitoring (Whitelist)**
   - **Default: OFF**. Ignore all incoming messages until explicitly authorized.
   - Interactive management commands: `/chats`, `/monitor`, `/unmonitor`, `/monitored`, `/groups`, `/status`.
   - Preferences persist in SQLite.

3. **Automatic Media & Document Classification**
   - Automatically classifies incoming files into 5 target categories:
     - 📁 **Documents**: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, TXT, ZIP, RAR, 7Z, CSV.
     - 🖼️ **Images**: JPG, JPEG, PNG, GIF, WEBP, SVG, HEIC.
     - 🎬 **Videos**: MP4, MOV, AVI, MKV, WEBM.
     - 🎵 **Audio**: MP3, WAV, FLAC, AAC, OGG, M4A.
     - 📦 **Other**: Any unclassified or custom file type.

4. **Dynamic Google Drive Hierarchy**
   ```
   Telegram Archive/
   ├── Users/
   │   ├── {telegram_user_id}/
   │   │   ├── Documents/
   │   │   ├── Images/
   │   │   ├── Videos/
   │   │   ├── Audio/
   │   │   └── Other/
   └── Groups/
       ├── {group_id}/
       │   ├── Documents/
       │   ├── Images/
       │   ├── Videos/
       │   ├── Audio/
       │   └── Other/
   ```

5. **SQLite Persistence & Duplicate Prevention**
   - Caches Google Drive folder IDs so folders are never duplicated.
   - Caches message IDs per chat to prevent re-downloading or re-uploading identical messages.
   - Stores full metadata logs of sender info, file sizes, MIME types, and Google Drive links.

6. **Myangustis Parser: PDF/DOCX → .txt on Google Drive**
   - Incoming `.pdf` (and optionally `.docx`) files are converted to plain text with the in-repo **B.Parser** (`B.Parser/index.js` → `convert()`).
   - The `.txt` is uploaded to Google Drive separately, in the same `Telegram Archive/…/Documents/` folder, as `<original name>.txt`.
   - The original file is still archived as before. If the Parser fails, the original archive is kept and the row records `conversion_status = 'failed'` plus the error.
   - Configure with `PARSER_CONVERT_EXTENSIONS` (default `pdf`; use e.g. `pdf,docx`; leave empty to disable).

---

## 📋 Technical Requirements

- **Runtime**: Node.js 22+ (ESM module system; the Parser requires `>=22.13`)
- **Telegram Integration**: GramJS (`telegram`)
- **Google Drive Storage**: `googleapis` (OAuth 2.0 or Service Account)
- **Database**: SQLite (`better-sqlite3`)
- **Text conversion**: Myangustis Parser at `../B.Parser` (repository root `npm install`)

> **Two halves live in this folder.** The real archiver is the Node app (`index.js` + `lib/`).
> `src/index.ts` + `public/index.html` + `wrangler.json` are a Cloudflare Worker demo dashboard that
> serves a simulated UI only (no Telegram or Drive calls); it is not used by `npm start`.

---

## 🚀 Quick Setup & Installation

### 1. Install Dependencies
The bot lives inside the Myangustis repository (`personal Bot/`). The Parser conversion needs the
repository-root dependencies (`fflate`, `@jspawn/qpdf-wasm`, …), so install both:
```bash
# from the repository root
npm install

cd "personal Bot"
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Edit `.env` with your credentials (see `.env.example` for every option):
```env
TELEGRAM_API_ID=1234567
TELEGRAM_API_HASH=0123456789abcdef0123456789abcdef
# Optional: filled in after the first interactive login (see below)
TELEGRAM_SESSION=

# Google Drive OAuth (personal Drive)
GDRIVE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GDRIVE_CLIENT_SECRET=your_client_secret
GDRIVE_REDIRECT_URI=http://localhost:3000/oauth2callback
# Run `npm run drive:auth` once; it saves GDRIVE_REFRESH_TOKEN here.
GDRIVE_REFRESH_TOKEN=
# Optional advanced alternative: service account JSON file
# GDRIVE_SERVICE_ACCOUNT_KEY_FILE=./service-account.json

# Myangustis Parser conversion (default pdf; empty string disables)
# PARSER_CONVERT_EXTENSIONS=pdf,docx
```

For your personal Drive, run `npm run drive:auth` **once** from `personal Bot/` after setting the client ID and
secret. It opens Google sign-in and saves the refresh token to `.env`. Normal launches only need `npm start`;
Google refreshes its short-lived access token automatically. Without valid credentials, Drive is in mock mode
and uploads are not real. If the Myangustis Parser is unavailable, original files are still archived.

---

## 🔑 Telegram Setup Guide (API ID & Hash)

1. Go to [https://my.telegram.org](https://my.telegram.org) and log in with your Telegram phone number.
2. Select **API Development tools**.
3. Create a new application (App title e.g., `PersonalFileArchiver`).
4. Copy your `App api_id` and `App api_hash` into your `.env` file.
5. To generate a session string, run `npm start` in a terminal with `TELEGRAM_SESSION` empty:
   the bot asks for your phone number, the login code Telegram sends, and your 2FA password if set,
   then prints a `TELEGRAM_SESSION=…` line to paste into `.env` (starts with `1`).
   If the stored session is invalid the bot says so and exits; remove the value and run again to log in.

---

## 📁 Google Drive Setup Guide

For a step-by-step walkthrough, live-upload verification, and cloud VM notes, see [GOOGLE_DRIVE_SETUP.md](GOOGLE_DRIVE_SETUP.md).

### Simple setup: connect your personal Google Drive once

For a guided wizard, run `npm run drive:setup` from `personal Bot/` after installing dependencies.

1. In Google Cloud Console, create/select a project and enable **Google Drive API**.
2. In **Google Auth Platform → Audience**, add the Google account you will use as a **Test user** while the app is in Testing.
3. Create a **Web application** OAuth client. Add this exact **Authorized redirect URI** (leave JavaScript origins blank):
   `http://localhost:3000/oauth2callback`
   If you already made a client for OAuth Playground, add this URI to it; you do not need Playground anymore.
4. Put the OAuth client ID and secret in `personal Bot/.env` as `GDRIVE_CLIENT_ID` and `GDRIVE_CLIENT_SECRET`.
5. From `personal Bot/`, run `npm run drive:auth` once. It opens Google sign-in; approve access with the same test-user account.
   The command saves the refresh token to `.env` and exits. It does not need to run again on normal starts.
   For a headless VPS, authorize on your computer, then securely copy `personal Bot/.env` to the server.
6. Start the bot with `npm start`. It reuses the saved refresh token and refreshes access tokens automatically.

If the app stays in Testing, Google may expire Drive refresh tokens after seven days; reauthorize if that happens.

### Advanced alternative: service account

For a server/shared-drive deployment, you can use a service account instead: enable the Drive API, create a JSON key,
save it as `service-account.json` in `personal Bot/`, then set `GDRIVE_SERVICE_ACCOUNT_KEY_FILE=./service-account.json` in `.env`.
The destination must be accessible to the service account; for a personal My Drive, OAuth above is usually simpler.

---

## 🔁 What Happens to an Incoming File

For every new message in a monitored chat that carries a document or photo (link previews are ignored):

1. **Whitelist check** — chats not enabled with `/monitor` are ignored.
2. **Duplicate check** — a message already archived is skipped (SQLite `archived_files` unique on chat + message).
3. **Download** — the file is saved to `./temp/`.
4. **Upload original** — sent to `Telegram Archive/{Users|Groups}/{id}/{Documents|Images|…}/` in Google Drive.
5. **Parser conversion** (only when the extension is in `PARSER_CONVERT_EXTENSIONS`, default `pdf`):
   `B.Parser` `convert()` turns the file into text; the `.txt` (same base name) is uploaded to the same
   `Documents/` folder as a second file. The header records `# Source: <original name>` and page count.
6. **Record** — the SQLite row stores the original upload plus `conversion_status`, `converted_txt_name`,
   `converted_txt_file_id`, `converted_txt_folder_id`, `converted_txt_web_link`, `converted_pages`,
   `conversion_error`. A conversion failure does not stop step 4 or lose the original.
7. **Cleanup** — both temporary files are deleted.

Converted `.txt` files land next to the original in `Documents/` — for example:
```
Telegram Archive/Users/123456/Documents/My Book.pdf
Telegram Archive/Users/123456/Documents/My Book.txt
```

---

## 💬 Management Commands (In Telegram DM)

Send these commands directly to yourself or in any private chat with the archiver running:

Commands are accepted only from the account owner — messages you send yourself (`out = true`)
or messages in your Saved Messages (chat id equals your own user id). Commands from other
people in shared chats are ignored.

- `/chats` — List recent private chats & groups with IDs and monitoring status.
- `/monitor {chat_id}` — Enable file archiving for a specific private chat or group. IDs starting with `-100` are groups.
- `/unmonitor {chat_id}` — Disable monitoring for a specific chat ID (keeps the stored name).
- `/monitored` — Show all currently authorized monitored chats.
- `/groups` — View group-specific monitoring preferences.
- `/status` — View Telegram/Drive connection state, active chats, Parser conversion setting, and archived counts.

---

## 🧪 Tests

```bash
cd "personal Bot" && npm test
```

Runs `node --test test/*.test.js`: classifier, local Google OAuth helper, Parser bridge (needs the repository-root
`npm install`), the full listener flow against a fake GramJS client (a real sample PDF goes through
`B.Parser` and a mocked Drive), and management commands.

---

## 🐧 Linux Server Deployment (Systemd)

To keep the application running continuously as a system daemon on Linux (Ubuntu/Debian):

1. Create a service file:
```bash
sudo nano /etc/systemd/system/telegram-archiver.service
```

2. Add the following content:
```ini
[Unit]
Description=Telegram Automatic File Archiver to Google Drive
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/telegram-gdrive-archiver
ExecStart=/usr/bin/node index.js
Restart=always
RestartSec=10
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

3. Enable and start service:
```bash
sudo systemctl daemon-reload
sudo systemctl enable telegram-archiver
sudo systemctl start telegram-archiver
sudo systemctl status telegram-archiver
```

---

## 🐳 Docker Deployment

```bash
# Build Docker image
docker build -t telegram-archiver .

# Run container with environment file and database persistence
docker run -d \
  --name telegram-archiver \
  --restart always \
  --env-file .env \
  -v $(pwd)/archive.db:/app/archive.db \
  telegram-archiver
```

---

## 🔒 Security Best Practices

- `.env` and `*.db` files are included in `.gitignore`.
- Session strings and OAuth credentials are stored exclusively in environment variables or restricted file system locations.
- Never commit session tokens or Google private keys to version control.
