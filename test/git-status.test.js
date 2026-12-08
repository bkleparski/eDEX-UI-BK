'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { status, diff, stage, unstage, commitPreview, commit, syncPreview, fetch, pull, push, relativeFile, clip, parseStatus } = require('../src/main/git-status');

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

function repository(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'scm-write-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('checkout', '-q', '-b', 'test-branch');
  return { cwd, git };
}

test('stages, unstages and commits on a test branch with a preview', async t => {
  const { cwd, git } = repository(t);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(cwd, 'b.txt'), 'two\n');

  const empty = await commitPreview(cwd);
  assert.equal(empty.branch, 'test-branch');
  assert.deepEqual(empty.staged, []);
  await assert.rejects(() => commit(cwd, 'nic'), /Brak przygotowanych zmian/);

  await stage(cwd, 'a.txt');
  await stage(cwd, 'b.txt');
  const preview = await commitPreview(cwd);
  assert.deepEqual(preview.staged.map(f => f.name).sort(), ['a.txt', 'b.txt']);
  assert.equal(preview.detached, false);
  assert.deepEqual(preview.conflicts, []);
  assert.match(preview.stat, /a\.txt/);

  await unstage(cwd, 'b.txt');
  assert.deepEqual((await commitPreview(cwd)).staged.map(f => f.name), ['a.txt']);

  const result = await commit(cwd, 'Dodaj a.txt');
  assert.equal(result.branch, 'test-branch');
  assert.match(result.hash, /^[0-9a-f]{4,}$/);
  assert.equal(result.files, 1);
  assert.match(git('log', '-1', '--pretty=%s').toString(), /Dodaj a\.txt/);
  assert.equal((await status(cwd)).files.length, 1);
});

test('refuses traversal, bad messages, detached HEAD and conflicts', async t => {
  const { cwd, git } = repository(t);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
  await stage(cwd, 'a.txt');
  await assert.rejects(() => stage(cwd, '../outside'), /Niepoprawna ścieżka/);
  await assert.rejects(() => unstage(cwd, '/etc/passwd'), /Niepoprawna ścieżka|poza repozytorium/);
  for (const message of ['', '   ', null, 7, 'x'.repeat(2001), 'a\0b']) {
    await assert.rejects(() => commit(cwd, message), /Nieprawidłowa treść commita/);
  }

  await commit(cwd, 'Baza');
  git('checkout', '-q', '--detach');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'two\n');
  await stage(cwd, 'a.txt');
  assert.equal((await commitPreview(cwd)).detached, true);
  await assert.rejects(() => commit(cwd, 'W detached'), /odłączonej głowicy/);

  git('checkout', '-q', 'test-branch');
  git('checkout', '-q', '-b', 'other');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'other\n');
  git('commit', '-qam', 'Inna gałąź');
  git('checkout', '-q', 'test-branch');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'main\n');
  git('commit', '-qam', 'Nasza zmiana');
  try { git('merge', 'other'); } catch { /* konflikt jest celem testu */ }
  const conflicted = await commitPreview(cwd);
  assert.ok(conflicted.conflicts.length > 0);
  await assert.rejects(() => commit(cwd, 'Z konfliktem'), /nierozwiązane konflikty/);
});

test('unstage works on an unborn branch', async t => {
  const { cwd } = repository(t);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'one\n');
  await stage(cwd, 'a.txt');
  assert.equal((await commitPreview(cwd)).staged.length, 1);
  await unstage(cwd, 'a.txt');
  assert.equal((await commitPreview(cwd)).staged.length, 0);
});

test('fetch, preview, ff-only pull and push operate on a local bare remote', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scm-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bare = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  const cwd = path.join(root, 'work');
  fs.mkdirSync(seed);
  const run = (dir, ...args) => execFileSync('git', args, { cwd: dir });
  run(root, 'init', '-q', '--bare', bare);
  const alternate = path.join(root, 'alternate.git');
  run(root, 'init', '-q', '--bare', alternate);
  run(seed, 'init', '-q', '-b', 'test-sync');
  run(seed, 'config', 'user.email', 'test@example.invalid');
  run(seed, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(seed, 'base.txt'), 'base\n');
  run(seed, 'add', 'base.txt');
  run(seed, 'commit', '-qm', 'Base');
  run(seed, 'remote', 'add', 'origin', bare);
  run(seed, 'push', '-qu', 'origin', 'test-sync');
  run(root, 'clone', '-q', '-b', 'test-sync', bare, cwd);
  run(cwd, 'config', 'user.email', 'test@example.invalid');
  run(cwd, 'config', 'user.name', 'Test');
  run(cwd, 'remote', 'add', 'alternate', alternate);
  run(cwd, 'config', 'branch.test-sync.pushRemote', 'alternate');
  run(cwd, 'config', '--add', 'remote.origin.push', '+refs/heads/*:refs/heads/*');

  fs.writeFileSync(path.join(seed, 'remote.txt'), 'remote\n');
  run(seed, 'add', 'remote.txt');
  run(seed, 'commit', '-qm', 'Remote change');
  run(seed, 'push', 'origin', 'test-sync');
  const fetched = await fetch(cwd);
  assert.equal(fetched.behind, 1);
  assert.equal(fetched.upstream, 'origin/test-sync');
  fs.writeFileSync(path.join(cwd, 'local-dirty.txt'), 'leave me\n');
  await assert.rejects(() => pull(cwd, fetched), /Stan Git zmienił się/);
  const dirtyPreview = await syncPreview(cwd);
  await assert.rejects(() => pull(cwd, dirtyPreview), /czystego katalogu/);
  fs.rmSync(path.join(cwd, 'local-dirty.txt'));
  const pulled = await pull(cwd, await syncPreview(cwd));
  assert.equal(pulled.behind, 0);
  assert.equal(fs.readFileSync(path.join(cwd, 'remote.txt'), 'utf8'), 'remote\n');

  fs.writeFileSync(path.join(cwd, 'local.txt'), 'local\n');
  run(cwd, 'add', 'local.txt');
  run(cwd, 'commit', '-qm', 'Local change');
  assert.equal((await syncPreview(cwd)).ahead, 1);
  const pushPreview = await syncPreview(cwd);
  const pushed = await push(cwd, pushPreview);
  assert.equal(pushed.ahead, 0);
  assert.equal(pushed.behind, 0);
  assert.match(run(bare, 'log', '--oneline', 'refs/heads/test-sync').toString(), /Local change/);
  assert.throws(() => run(alternate, 'show-ref', '--verify', 'refs/heads/test-sync'));

  run(cwd, 'config', 'remote.origin.mirror', 'true');
  await assert.rejects(() => fetch(cwd), /mirror jest zablokowany/);
  run(cwd, 'config', '--unset', 'remote.origin.mirror');
});

test('network Git errors redact embedded URL credentials', async t => {
  const { cwd, git } = repository(t);
  fs.writeFileSync(path.join(cwd, 'base.txt'), 'base\n');
  git('add', 'base.txt');
  git('commit', '-qm', 'Base');
  git('update-ref', 'refs/remotes/origin/test-branch', 'HEAD');
  git('config', 'branch.test-branch.remote', 'origin');
  git('config', 'branch.test-branch.merge', 'refs/heads/test-branch');
  git('remote', 'add', 'origin', 'https://user:secret@example.invalid/repo.git');
  await assert.rejects(() => fetch(cwd), error => {
    assert.doesNotMatch(error.message, /user:secret/);
    assert.match(error.message, /example\.invalid/);
    return true;
  });
});
