'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readProjectFile, MAX_PREVIEW_BYTES } = require('../src/main/project-file-preview');

async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'edex-preview-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  return fs.realpath(parent);
}

test('reads text and empty files up to and including the preview limit', async t => {
  const root = await fixture(t);
  const bytes = 'zażółć\r\n😀\r\n';
  await fs.writeFile(path.join(root, 'test.txt'), bytes);
  await fs.writeFile(path.join(root, 'empty.txt'), '');
  await fs.writeFile(path.join(root, 'limit.txt'), 'x'.repeat(MAX_PREVIEW_BYTES));
  assert.deepEqual(await readProjectFile(root, 'test.txt'), { status: 'ok', text: bytes });
  assert.deepEqual(await readProjectFile(root, 'empty.txt'), { status: 'ok', text: '' });
  assert.equal((await readProjectFile(root, 'limit.txt')).text.length, MAX_PREVIEW_BYTES);
  assert.equal(await fs.readFile(path.join(root, 'test.txt'), 'utf8'), bytes);
});

test('rejects binary, invalid UTF-8, oversized files and directories', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'nul.txt'), Buffer.from([0x61, 0x00]));
  await fs.writeFile(path.join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
  await fs.writeFile(path.join(root, 'large.txt'), Buffer.alloc(MAX_PREVIEW_BYTES + 1));
  await fs.mkdir(path.join(root, 'directory'));
  for (const [file, status] of Object.entries({
    'nul.txt': 'binary', 'invalid.txt': 'binary', 'large.txt': 'too-large', directory: 'unsupported'
  })) {
    const result = await readProjectFile(root, file);
    assert.equal(result.status, status);
    assert.ok(result.message);
    assert.equal(result.text, undefined);
  }
});

test('rejects missing paths, traversal, absolute paths and symlink components', async t => {
  const parent = await fixture(t);
  const root = path.join(parent, 'root');
  await fs.mkdir(root);
  const outside = path.join(parent, 'outside.txt');
  await fs.writeFile(outside, 'outside');
  for (const file of ['missing', outside, '..' + path.sep + 'outside.txt', 'x\0y']) {
    assert.equal((await readProjectFile(root, file)).status, 'stale');
  }
  if (process.platform !== 'win32') {
    await fs.symlink(outside, path.join(root, 'linked.txt'));
    await fs.symlink(parent, path.join(root, 'linked-dir'));
    assert.equal((await readProjectFile(root, 'linked.txt')).status, 'unsupported');
    assert.equal((await readProjectFile(root, path.join('linked-dir', 'outside.txt'))).status, 'unsupported');
  }
});
