'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { saveClipboardImage, CLIPBOARD_IMAGE_DIR_NAME } = require('../src/main/clipboard-image');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

test('saveClipboardImage writes a 0600 PNG in a private 0700 folder and prunes oldest files', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-clip-img-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const fakeClipboard = {
    readImage: () => ({
      isEmpty: () => false,
      toPNG: () => TINY_PNG,
      getSize: () => ({ width: 1, height: 1 })
    })
  };

  const baseTime = Date.now() - 60_000;
  const savedPaths = [];
  for (let i = 0; i < 4; i += 1) {
    const result = saveClipboardImage({
      clipboardImpl: fakeClipboard,
      tempDir,
      now: baseTime + i * 1_000,
      maxFiles: 2
    });
    assert.equal(result.status, 'ok');
    assert.equal(result.bytes, TINY_PNG.length);
    assert.equal(result.width, 1);
    assert.equal(result.height, 1);
    assert.ok(result.filePath.startsWith(path.join(tempDir, CLIPBOARD_IMAGE_DIR_NAME)));
    assert.deepEqual(fs.readFileSync(result.filePath), TINY_PNG);
    savedPaths.push(result.filePath);
    // Space mtimes deterministically for pruning verification.
    const ts = new Date(baseTime + i * 10_000);
    fs.utimesSync(result.filePath, ts, ts);
  }

  const remaining = fs.readdirSync(path.join(tempDir, CLIPBOARD_IMAGE_DIR_NAME));
  assert.equal(remaining.length, 2);
  assert.equal(fs.existsSync(savedPaths[0]), false);
  assert.equal(fs.existsSync(savedPaths[1]), false);
  assert.equal(fs.existsSync(savedPaths[2]), true);
  assert.equal(fs.existsSync(savedPaths[3]), true);

  if (process.platform !== 'win32') {
    const dirMode = fs.statSync(path.join(tempDir, CLIPBOARD_IMAGE_DIR_NAME)).mode & 0o777;
    const fileMode = fs.statSync(savedPaths[3]).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);
  }
});

test('saveClipboardImage handles empty, unsupported and oversized clipboard images cleanly', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-clip-edge-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  assert.equal(saveClipboardImage({ clipboardImpl: null, tempDir }).status, 'unsupported');
  assert.equal(saveClipboardImage({
    clipboardImpl: { readImage: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }) },
    tempDir
  }).status, 'empty');

  const tooBig = saveClipboardImage({
    clipboardImpl: { readImage: () => ({ isEmpty: () => false, toPNG: () => Buffer.alloc(1024) }) },
    tempDir,
    maxBytes: 512
  });
  assert.equal(tooBig.status, 'too-large');
});
