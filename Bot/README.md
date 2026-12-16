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

---

## 📋 Technical Requirements

- **Runtime**: Node.js 18+ (ESM module system)
- **Telegram Integration**: GramJS (`telegram`)
- **Google Drive Storage**: `googleapis` (OAuth 2.0 or Service Account)
- **Database**: SQLite (`better-sqlite3`)

---

## 🚀 Quick Setup & Installation

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/your-repo/telegram-gdrive-archiver.git
cd telegram-gdrive-archiver
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Edit `.env` with your credentials:
```env
TELEGRAM_API_ID=1234567
TELEGRAM_API_HASH=0123456789abcdef0123456789abcdef
TELEGRAM_SESSION=your_gramjs_session_string
TELEGRAM_PHONE_NUMBER=+1234567890

# Google Drive OAuth 2.0 Credentials
GDRIVE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GDRIVE_CLIENT_SECRET=your_client_secret
GDRIVE_REFRESH_TOKEN=1//0g_your_oauth2_refresh_token
```

---

## 🔑 Telegram Setup Guide (API ID & Hash)

1. Go to [https://my.telegram.org](https://my.telegram.org) and log in with your Telegram phone number.
2. Select **API Development tools**.
3. Create a new application (App title e.g., `PersonalFileArchiver`).
4. Copy your `App api_id` and `App api_hash` into your `.env` file.
5. To generate a session string, run the app once; GramJS will prompt for your login code and print your `TELEGRAM_SESSION` token.

---

## 📁 Google Drive Setup Guide

### Option A: Service Account (Recommended for Server Deployment)
1. Go to Google Cloud Console → Create a project.
2. Enable the **Google Drive API**.
3. Create a **Service Account** under Credentials → Keys → Create new key (JSON).
4. Save the JSON file as `service-account.json` in project root.
5. In `.env`, set `GDRIVE_SERVICE_ACCOUNT_KEY_FILE=./service-account.json`.

### Option B: OAuth 2.0
1. In Google Cloud Console → Credentials → Create Credentials → **OAuth Client ID** (Desktop Application or Web Application).
2. Generate Refresh Token using OAuth Playground or Google Auth CLI.
3. Add `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET`, and `GDRIVE_REFRESH_TOKEN` to `.env`.

---

## 💬 Management Commands (In Telegram DM)

Send these commands directly to yourself or in any private chat with the archiver running:

- `/chats` — List recent private chats & groups with IDs and monitoring status.
- `/monitor {chat_id}` — Enable file archiving for a specific private chat or group.
- `/unmonitor {chat_id}` — Disable monitoring for a specific chat ID.
- `/monitored` — Show all currently authorized monitored chats.
- `/groups` — View group-specific monitoring preferences.
- `/status` — View service connection, active chats, and upload metrics.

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
