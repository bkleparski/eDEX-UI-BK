'use strict';

// Saves an image from the OS clipboard as a temporary PNG file so users can
// press Cmd+V / Ctrl+V directly inside the terminal and paste a shell-quoted
// file path (handy for screenshots, logs, and multimodal CLI tools).
//
// Files live inside a private 0700 directory under os.tmpdir() with 0600
// permissions and bounded retention (oldest paste-*.png files are pruned).

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLIPBOARD_IMAGE_DIR_NAME = 'ebartnet-ui-clipboard';
const CLIPBOARD_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const CLIPBOARD_IMAGE_MAX_FILES = 30;

function formatTimestamp(now) {
  const iso = new Date(now).toISOString();
  return iso.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

function pruneOldClipboardImages(directory, maxFiles, fsImpl, keepFileName = null) {
  let names;
  try {
    names = fsImpl.readdirSync(directory).filter((name) => /^paste-[0-9A-Za-z_-]+\.png$/.test(name));
  } catch {
    return;
  }
  if (names.length <= maxFiles) return;
  const entries = names
    .filter((name) => name !== keepFileName)
    .map((name) => {
      const filePath = path.join(directory, name);
      let mtimeMs = 0;
      try {
        mtimeMs = fsImpl.statSync(filePath).mtimeMs;
      } catch {
        // Missing concurrently — sort oldest.
      }
      return { filePath, mtimeMs };
    });
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const excess = names.length - maxFiles;
  for (let i = 0; i < Math.min(excess, entries.length); i += 1) {
    try {
      fsImpl.unlinkSync(entries[i].filePath);
    } catch {
      // Ignore already-deleted files.
    }
  }
}

function saveClipboardImage({
  clipboardImpl,
  tempDir = os.tmpdir(),
  fsImpl = fs,
  now = Date.now(),
  maxBytes = CLIPBOARD_IMAGE_MAX_BYTES,
  maxFiles = CLIPBOARD_IMAGE_MAX_FILES
} = {}) {
  if (!clipboardImpl || typeof clipboardImpl.readImage !== 'function') {
    return { status: 'unsupported' };
  }
  let image;
  try {
    image = clipboardImpl.readImage();
  } catch {
    return { status: 'error', reason: 'Clipboard image unavailable.' };
  }
  if (!image || (typeof image.isEmpty === 'function' && image.isEmpty())) {
    return { status: 'empty' };
  }

  let png;
  try {
    png = image.toPNG();
  } catch {
    return { status: 'error', reason: 'Could not encode clipboard image as PNG.' };
  }
  if (!Buffer.isBuffer(png) || png.length === 0) {
    return { status: 'empty' };
  }
  if (png.length > maxBytes) {
    return { status: 'too-large', bytes: png.length, maxBytes };
  }

  const directory = path.join(tempDir, CLIPBOARD_IMAGE_DIR_NAME);
  fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dirStat = fsImpl.lstatSync(directory);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    return { status: 'error', reason: 'Clipboard image directory is unsafe.' };
  }
  if (typeof process.getuid === 'function' && dirStat.uid !== process.getuid()) {
    return { status: 'error', reason: 'Clipboard image directory is not owned by the current user.' };
  }
  if (process.platform !== 'win32') {
    try { fsImpl.chmodSync(directory, 0o700); } catch { /* ignore */ }
  }
  const suffix = randomBytes(3).toString('hex');
  const fileName = `paste-${formatTimestamp(now)}-${suffix}.png`;
  const filePath = path.join(directory, fileName);
  fsImpl.writeFileSync(filePath, png, { mode: 0o600, flag: 'wx' });
  pruneOldClipboardImages(directory, maxFiles, fsImpl, fileName);

  const size = typeof image.getSize === 'function' ? image.getSize() : { width: null, height: null };
  return {
    status: 'ok',
    filePath,
    fileName,
    bytes: png.length,
    width: Number.isInteger(size?.width) ? size.width : null,
    height: Number.isInteger(size?.height) ? size.height : null
  };
}

module.exports = {
  saveClipboardImage,
  CLIPBOARD_IMAGE_DIR_NAME,
  CLIPBOARD_IMAGE_MAX_BYTES,
  CLIPBOARD_IMAGE_MAX_FILES
};
