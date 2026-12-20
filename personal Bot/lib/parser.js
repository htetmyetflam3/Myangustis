/**
 * Myangustis Parser bridge.
 *
 * Converts supported Telegram documents (PDF / DOCX) to plain text with the
 * in-repo B.Parser chain door (`B.Parser/index.js` → `convert()`), so the bot
 * can archive both the original file and its extracted `.txt` to Google Drive.
 *
 * The Parser lives at the repository root, next to `personal Bot/`; its dependencies
 * (fflate, @jspawn/qpdf-wasm, …) are installed by running `npm install` at the
 * repository root. The module is loaded lazily so the bot can still archive
 * non-convertible files when the Parser is not installed.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'node:crypto';

const PARSER_ENTRY = fileURLToPath(new URL('../../B.Parser/index.js', import.meta.url));

const DEFAULT_EXTENSIONS = 'pdf';

const MIME_BY_EXTENSION = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
};

let converterPromise = null;

async function loadConverter() {
  if (!converterPromise) {
    converterPromise = import(PARSER_ENTRY)
      .then((mod) => {
        if (typeof mod.convert !== 'function') {
          throw new Error('B.Parser/index.js does not export convert()');
        }
        return mod.convert;
      })
      .catch((err) => {
        converterPromise = null;
        throw new Error(
          `Myangustis Parser is unavailable (${PARSER_ENTRY}): ${err.message}. `
            + 'Run "npm install" at the repository root so the B.Parser dependencies are installed.'
        );
      });
  }
  return converterPromise;
}

/**
 * Extensions the bot converts to .txt, from PARSER_CONVERT_EXTENSIONS
 * (comma separated, default "pdf"). Set it to an empty string to disable.
 */
export function convertibleExtensions() {
  const raw = process.env.PARSER_CONVERT_EXTENSIONS ?? DEFAULT_EXTENSIONS;
  return raw
    .split(',')
    .map((value) => value.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean);
}

/**
 * True when an incoming Telegram file should be run through the Parser.
 */
export function isConvertibleFile(filename = '', mimeType = '') {
  const extensions = convertibleExtensions();
  if (extensions.length === 0) return false;
  const ext = path.extname(filename || '').slice(1).toLowerCase();
  if (ext && extensions.includes(ext)) return true;
  if (!ext && mimeType) {
    for (const candidate of extensions) {
      if (MIME_BY_EXTENSION[candidate] === mimeType) return true;
    }
  }
  return false;
}

/**
 * Run the Myangustis Parser on one downloaded file and write a `.txt` next to
 * where the caller asks. The original file name is passed to the Parser so
 * the txt header (`# Source: …`) keeps it.
 *
 * @returns {Promise<{txtPath: string, txtFilename: string, pages: number, textChars: number, counts: object, from: string, to: string}>}
 */
export async function convertToText(inputPath, originalFilename, outputDir) {
  const convert = await loadConverter();
  fs.mkdirSync(outputDir, { recursive: true });

  const fallbackName = path.basename(inputPath) || 'document';
  const sourceName = originalFilename || fallbackName;
  const baseName = path.basename(sourceName).replace(/\.[^.]+$/, '') || 'document';
  const txtFilename = `${baseName}.txt`;
  const txtPath = path.join(outputDir, `${randomUUID()}_${txtFilename}`);

  const result = await convert(
    { bytes: fs.createReadStream(inputPath), filename: sourceName },
    txtPath,
    { includeText: false }
  );

  return {
    txtPath,
    txtFilename,
    pages: result.pages,
    textChars: result.textChars,
    counts: result.counts,
    from: result.from,
    to: result.to
  };
}

/**
 * Startup probe: reports whether the Parser can be loaded without throwing.
 */
export async function probeParser() {
  try {
    await loadConverter();
    return { ok: true, entry: PARSER_ENTRY };
  } catch (err) {
    return { ok: false, entry: PARSER_ENTRY, error: err.message };
  }
}
