'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { terminalWorkingDirectory } = require('./terminal-metadata');

const MAX_PREVIEW_BYTES = 1024 * 1024;
const STALE_RESULT = Object.freeze({ status: 'stale', message: 'Wynik jest nieaktualny. Wyszukaj ponownie.' });

// OSC 7 describes a terminal label and can come from remote shell output.
// Windows has no OS CWD probe for ConPTY, so its project scope is the spawn directory.
function trustedProjectCwd(terminal, startupCwd, platform = process.platform) {
  return platform === 'win32' ? startupCwd : terminalWorkingDirectory(terminal, platform).catch(() => null);
}

function previewError(status, message) {
  return Object.assign(new Error(message), { status });
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function checkedPath(root, parts) {
  let target = root;
  let info;
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    info = await fs.lstat(target);
    if (info.isSymbolicLink()) throw previewError('unsupported', 'Podgląd dowiązań symbolicznych jest niedostępny.');
    const leaf = index === parts.length - 1;
    if (leaf ? !info.isFile() : !info.isDirectory()) {
      throw previewError('unsupported', 'Podgląd obsługuje zwykłe pliki tekstowe.');
    }
  }
  if (path.relative(target, await fs.realpath(target)) !== '') {
    throw previewError('unsupported', 'Podgląd dowiązań symbolicznych jest niedostępny.');
  }
  return { target, info };
}

async function readProjectFile(root, file, expectedRoot) {
  const parts = typeof file === 'string' ? file.split(path.sep) : [];
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || part.includes('\0'))
    || path.isAbsolute(file) || (process.platform === 'win32' && /[:/]/.test(file))) return STALE_RESULT;

  try {
    const canonicalRoot = await fs.realpath(root);
    const rootInfo = await fs.stat(canonicalRoot, { bigint: true });
    if (expectedRoot && !sameFile(expectedRoot, rootInfo)) return STALE_RESULT;
    const { target, info } = await checkedPath(canonicalRoot, parts);
    if (info.size > MAX_PREVIEW_BYTES) throw previewError('too-large', 'Plik przekracza limit podglądu (1 MiB).');

    // Keep the handle read-only and bound the read even if the file grows.
    // NOFOLLOW guards the leaf and NONBLOCK prevents waiting on a swapped FIFO.
    const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      const opened = await handle.stat();
      const current = await checkedPath(canonicalRoot, parts);
      if (!opened.isFile() || !sameFile(info, opened) || !sameFile(current.info, opened)) return STALE_RESULT;
      if (opened.size > MAX_PREVIEW_BYTES) throw previewError('too-large', 'Plik przekracza limit podglądu (1 MiB).');
      const buffer = Buffer.alloc(opened.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_PREVIEW_BYTES) throw previewError('too-large', 'Plik przekracza limit podglądu (1 MiB).');
      const after = await handle.stat();
      const latest = await checkedPath(canonicalRoot, parts);
      if (length !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
        || after.ctimeMs !== opened.ctimeMs || !sameFile(latest.info, opened)
        || !sameFile(rootInfo, await fs.stat(canonicalRoot, { bigint: true }))) return STALE_RESULT;

      const bytes = buffer.subarray(0, length);
      if (!bytes.includes(0)) {
        try {
          return { status: 'ok', text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
        } catch {
          // Invalid UTF-8 is handled like binary content.
        }
      }
      return { status: 'binary', message: 'Podgląd obsługuje pliki tekstowe w UTF-8.' };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.status) return { status: error.status, message: error.message };
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return STALE_RESULT;
    return { status: 'error', message: 'Nie udało się odczytać pliku.' };
  }
}

module.exports = { MAX_PREVIEW_BYTES, STALE_RESULT, trustedProjectCwd, readProjectFile, sameFile };
