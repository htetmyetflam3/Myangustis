# Google Drive and cloud setup

This guide is for the real Node.js archiver (`personal Bot/index.js`), not the simulated
Cloudflare Worker dashboard. The Google Drive connection in Arena is separate:
connecting Arena to Drive does not supply credentials to this application.

## 1. Prepare the application

Install Node.js 22.13 or newer. From the repository root, run:

```sh
npm install
cd "personal Bot"
npm install
cp .env.example .env
```

Keep `personal Bot/.env`, the Telegram session, OAuth credentials and the database private;
never commit them or paste them into chat. Configure Telegram API credentials and
sign in as described in [README.md](README.md#-telegram-setup-guide-api-id--hash).

## 2. Use the guided setup tool

From `personal Bot/` on a computer with a browser, run:

```sh
npm run drive:setup
```

The wizard explains the Google Cloud steps, imports a downloaded **Web application**
OAuth client JSON, preserves your other `.env` settings, starts sign-in, and checks
Drive API access without uploading a file. You must create the Google Cloud project,
enable the API, configure consent and download the JSON yourself; the tool cannot
perform those console steps. Keep the downloaded JSON private and remove it securely
when no longer needed. Never put it in the repository. The wizard needs an interactive
terminal. For a headless VM, run it on your computer and transfer `.env` securely.

A successful check is not an upload test. Follow section 3 below before relying on
archiving. If a service account is configured, the bot prioritizes it over OAuth.

### Manual alternative: Google Cloud and Drive

1. In Google Cloud Console, create or select a project and enable the **Google Drive API**.
2. Configure the OAuth consent screen in **Google Auth Platform**. For an external
   app in Testing, add the Google account you will sign in with as a test user.
3. Create an OAuth client of type **Web application**. Add the exact authorized
   redirect URI `http://localhost:3000/oauth2callback`. This is a local callback,
   not your deployed server URL. If you change it, use the identical local URI in
   both Google Cloud and `GDRIVE_REDIRECT_URI`.
4. Put the client ID and client secret in `personal Bot/.env` as `GDRIVE_CLIENT_ID` and
   `GDRIVE_CLIENT_SECRET`. Do not share them.
5. On a computer with a browser, from `personal Bot/`, run `npm run drive:auth`. Open the
   printed link if needed, sign in as the test user and approve the requested
   Drive access. The helper saves `GDRIVE_REFRESH_TOKEN` in `personal Bot/.env`.
6. Run `npm start`. Normal starts reuse the refresh token. In Testing, refresh
   tokens may expire after seven days; rerun the authorization if needed.

The app requests broad Drive access. Use a dedicated account if appropriate and
review the permissions before approving. Optionally set `GDRIVE_PARENT_FOLDER_ID`
to an accessible folder ID. The app creates `Telegram Archive` beneath it.

## 3. Verify before relying on it

- Check startup logs for the OAuth client and `[Parser] Myangustis Parser ready`.
  Creating a Drive client does not prove the token works: verify a real upload.
- In Telegram Saved Messages, use `/chats` and `/monitor <chat_id>` to explicitly
  enable a test chat. Monitoring is off by default. Send a small PDF to that chat
  from another account, then check Drive for the original and its `.txt` file.
  PDF conversion is on by default; set `PARSER_CONVERT_EXTENSIONS=pdf,docx` for
  DOCX as well. Conversion errors do not remove the archived original.
- If the logs say **mock mode** or **simulation**, no actual Drive upload occurred.
  Mock mode can also cache fake folder IDs and mark messages as archived in SQLite.
  Before a fresh live test, stop the app and use a new, empty `DATABASE_PATH`;
  preserve any existing database you need and resend a new test message.
- `redirect_uri_mismatch`: compare the complete URI, including port and path, in
  Cloud Console and `.env`. If port 3000 is occupied, use a free local port in
  both places. `access_denied`: check the test-user account and consent screen.

## 4. Run continuously on a cloud VM

Use an always-on Linux VM with Node.js 22.13+, enough disk for temporary files,
and outbound access to Telegram and Google APIs. A serverless dashboard or static
hosting service does not run this persistent MTProto listener. Install the full
repository and both sets of dependencies on the VM. Authorize Drive locally first,
then transfer the credentials to the VM through a secure channel; restrict access
(e.g. `chmod 600 "personal Bot/.env"`) and never put secrets in a repository or image.

Run the first Telegram login interactively on the VM, then save the printed session
in the private `.env`. Configure a service manager such as systemd with the actual
absolute path to `personal Bot/` as its working directory; see the example in README.md.
Keep `archive.db` (or your configured `DATABASE_PATH`) on persistent storage and
back it up securely: it contains monitoring settings, folder IDs and archive records.
Inspect service logs and perform the real-upload check above after deployment.

The optional service-account path is a separate advanced configuration; ensure the
destination and Drive API support the intended access before relying on it. OAuth
is the simpler choice for a personal My Drive.
