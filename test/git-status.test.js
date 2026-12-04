'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { status, diff, relativeFile, clip, parseStatus } = require('../src/main/git-status');

test('porcelain preserves rename paths, conflicts and detached HEAD', () => {
  const result = parseStatus('# branch.head (detached)\0' +
    '2 R. N... 1 1 1 a b R100 new\n name\0old [x]\0u UU N... 1 1 1 1 a b c conflict\0');
  assert.equal(result.branch, '(detached)');
  assert.equal(result.upstream, null);
  assert.deepEqual(result.files[0], { type: '2', xy: 'R.', name: 'new\n name', original: 'old [x]' });
  assert.equal(result.files[1].name, 'conflict');
});

test('rejects traversal and clips large diffs', () => {
  for (const name of ['../foo', '/outside', 'foo/../x']) assert.throws(() => relativeFile('/repo', name));
  assert.equal(relativeFile('/repo', '/repo/--name'), '--name');
  assert.ok(clip(Buffer.alloc(205000)).truncated);
  assert.equal(clip(Buffer.from('a\n'.repeat(6000))).text.split('\n').length, 5000);
});

test('reads unborn repository, index, working tree and literal pathspecs', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'scm-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  assert.equal((await status(cwd)).root, null);
  git('init', '-q');
  assert.equal((await status(cwd)).files.length, 0);
  fs.writeFileSync(path.join(cwd, '[x]'), 'first\n');
  git('add', '--', '[x]');
  fs.appendFileSync(path.join(cwd, '[x]'), 'second\n');
  fs.writeFileSync(path.join(cwd, 'loose'), '');
  const result = await status(cwd);
  assert.deepEqual(result.files.map(f => f.type), ['1', '?']);
  assert.equal(result.files[0].xy, 'AM');
  assert.match((await diff(cwd, '[x]', true)).text, /\+first/);
  assert.match((await diff(cwd, '[x]', false)).text, /\+second/);
});
