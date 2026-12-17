/**
 * File Classifier Utility
 * Classifies media and document files into 5 target categories:
 * - Documents
 * - Images
 * - Videos
 * - Audio
 * - Other
 */

const EXTENSION_MAP = {
  // Documents
  pdf: 'Documents', doc: 'Documents', docx: 'Documents',
  xls: 'Documents', xlsx: 'Documents', ppt: 'Documents',
  pptx: 'Documents', txt: 'Documents', zip: 'Documents',
  rar: 'Documents', '7z': 'Documents', tar: 'Documents',
  gz: 'Documents', csv: 'Documents', rtf: 'Documents',
  epub: 'Documents', log: 'Documents', md: 'Documents',

  // Images
  jpg: 'Images', jpeg: 'Images', png: 'Images',
  gif: 'Images', webp: 'Images', svg: 'Images',
  heic: 'Images', bmp: 'Images', tiff: 'Images', ico: 'Images',

  // Videos
  mp4: 'Videos', mov: 'Videos', avi: 'Videos',
  mkv: 'Videos', webm: 'Videos', flv: 'Videos',
  wmv: 'Videos', m4v: 'Videos', '3gp': 'Videos',

  // Audio
  mp3: 'Audio', wav: 'Audio', flac: 'Audio',
  aac: 'Audio', ogg: 'Audio', m4a: 'Audio',
  wma: 'Audio', opus: 'Audio'
};

const MIME_MAP = {
  'application/pdf': 'Documents',
  'application/msword': 'Documents',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Documents',
  'application/vnd.ms-excel': 'Documents',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Documents',
  'application/vnd.ms-powerpoint': 'Documents',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Documents',
  'text/plain': 'Documents',
  'application/zip': 'Documents',
  'application/x-rar-compressed': 'Documents',
  'application/x-7z-compressed': 'Documents'
};

export function classifyFile(filename = '', mimeType = '') {
  const ext = filename.split('.').pop()?.toLowerCase() || '';

  // 1. Check exact extension match
  if (ext && EXTENSION_MAP[ext]) {
    return EXTENSION_MAP[ext];
  }

  // 2. Check exact MIME type match
  if (mimeType && MIME_MAP[mimeType]) {
    return MIME_MAP[mimeType];
  }

  // 3. Fallback check MIME prefix
  if (mimeType) {
    if (mimeType.startsWith('image/')) return 'Images';
    if (mimeType.startsWith('video/')) return 'Videos';
    if (mimeType.startsWith('audio/')) return 'Audio';
    if (mimeType.startsWith('text/') || mimeType.includes('pdf') || mimeType.includes('document')) return 'Documents';
  }

  return 'Other';
}

export function sanitizeFilename(filename = 'unnamed_file') {
  // Replace invalid filesystem/drive chars, keep extensions clean
  let clean = filename.replace(/[\\/:*?"<>|]/g, '_').trim();
  if (!clean) clean = 'unnamed_file';
  return clean;
}
