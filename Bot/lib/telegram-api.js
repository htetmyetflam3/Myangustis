import fs from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

// Do not propagate fetch errors or URLs: Telegram embeds the bot token in them.
export function createTelegramApi(token, fetchImpl = fetch) {
  const base = `https://api.telegram.org/bot${token}`;
  async function call(method, data = {}, timeoutMs = 15000) {
    let response;
    let body;
    try {
      response = await fetchImpl(`${base}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(timeoutMs) });
      body = await response.json();
    } catch {
      throw new Error(`Telegram ${method} request failed`);
    }
    if (!response.ok || !body.ok) throw new Error(`Telegram ${method} failed (HTTP ${response.status})`);
    return body.result;
  }
  async function download(fileId, destination, maxBytes = MAX_FILE_BYTES) {
    const info = await call('getFile', { file_id: fileId });
    if (!info?.file_path || info.file_path.startsWith('/') || info.file_path.split('/').some((p) => p === '..') || !/^[\w./-]+$/.test(info.file_path)) {
      throw new Error('Telegram returned an invalid file path');
    }
    if (info.file_size > maxBytes) throw new Error('File exceeds the download limit');
    try {
      const response = await fetchImpl(`https://api.telegram.org/file/bot${token}/${info.file_path}`, { signal: AbortSignal.timeout(120000) });
      if (!response.ok || !response.body) throw new Error('download failed');
      let size = 0;
      const limit = new Transform({ transform(chunk, _encoding, callback) {
        size += chunk.length;
        callback(size > maxBytes ? new Error('File exceeds the download limit') : null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body), limit, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    } catch {
      throw new Error('Telegram download failed or exceeded the file size limit');
    }
  }
  return { call, download };
}
