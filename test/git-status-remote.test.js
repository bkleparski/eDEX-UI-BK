'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  probe, remoteStatus, remoteDiff, statusCommand, rootCommand, diffCommand, validRemotePath
} = require('../src/main/git-status-remote');

const hosts = () => [{ alias: 'coding-local' }];
const porcelain = '# branch.head main\0# branch.upstream origin/main\0# branch.ab +1 -2\0'
  + '1 .M N... 100644 100644 100644 aaa bbb src/file.txt\0';

function buffer(text) {
  return { stdout: Buffer.from(text, 'utf8') };
}

test('remote commands carry paths as base64 data and run read-only git', () => {
  const tricky = "/tmp/a'; touch /tmp/pwned";
  for (const command of [statusCommand(tricky), rootCommand(tricky), diffCommand('/repo', tricky, true)]) {
    assert.equal(command.includes('touch /tmp/pwned'), false);
    assert.equal(command.includes(tricky), false);
    assert.match(command, /^sh -c '/);
    assert.ok(command.includes(Buffer.from(tricky, 'utf8').toString('base64')));
  }
  assert.match(statusCommand('~'), /status --porcelain=v2 --branch -z/);
  assert.match(statusCommand('~'), /--untracked-files=normal/);
  assert.match(statusCommand('~'), /case "\$p" in "~"\)/);
  assert.match(rootCommand('~/Projekty'), /p=\$HOME\/\$\{p#"~\/"\}/);
  assert.match(diffCommand('/repo', 'file', true), /diff .*--cached -- "\$f"/);
  assert.equal(diffCommand('/repo', 'file', false).includes('--cached'), false);
  for (const command of [statusCommand('~'), diffCommand('/repo', 'file', false)]) {
    assert.equal(/\b(push|pull|fetch|commit|add|reset|checkout)\b/.test(command), false);
  }
});

test('remote paths must be absolute or home-relative without control characters', () => {
  for (const value of ['~', '/home/bartek/Projekty', '~/Projekty']) assert.equal(validRemotePath(value), true);
  for (const value of ['', 'relative/path', '../escape', '/tmp/a\nb', '/tmp/' + 'x'.repeat(5000), null, 7]) {
    assert.equal(validRemotePath(value), false);
  }
});

test('remote status parses the repository root and porcelain records', async () => {
  const calls = [];
  const execFileAsync = async (file, args) => {
    calls.push({ file, args });
    return buffer('/home/bartek/Projekty/app\0' + porcelain);
  };
  const result = await remoteStatus('coding-local', '~/Projekty/app', { execFileAsync, listSshHosts: hosts });
  assert.equal(result.root, '/home/bartek/Projekty/app');
  assert.equal(result.alias, 'coding-local');
  assert.equal(result.branch, 'main');
  assert.equal(result.upstream, 'origin/main');
  assert.deepEqual([result.ahead, result.behind], [1, 2]);
  assert.deepEqual(result.files.map(f => f.name), ['src/file.txt']);
  const ssh = calls[0];
  assert.equal(ssh.file, 'ssh');
  assert.ok(ssh.args.includes('BatchMode=yes'));
  assert.ok(ssh.args.includes('ForwardAgent=no'));
  assert.equal(ssh.args[ssh.args.length - 2], 'coding-local');
});

test('remote status reports a missing repository and rejects unknown hosts and paths', async () => {
  const execFileAsync = async () => buffer('NOT_A_REPOSITORY');
  const missing = await remoteStatus('coding-local', '~', { execFileAsync, listSshHosts: hosts });
  assert.equal(missing.root, null);
  assert.deepEqual(missing.files, []);
  await assert.rejects(() => remoteStatus('other-host', '~', { execFileAsync, listSshHosts: hosts }), /\.ssh\/config/);
  await assert.rejects(() => remoteStatus('coding-local', 'relative', { execFileAsync, listSshHosts: hosts }), /Nieprawidłowa ścieżka/);
  await assert.rejects(() => remoteStatus('bad;host', '~', { execFileAsync, listSshHosts: hosts }), /Nieprawidłowy host/);
});

test('an oversized or timed out answer becomes a readable message', async () => {
  const tooBig = async () => { throw Object.assign(new Error('maxBuffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }); };
  await assert.rejects(() => remoteStatus('coding-local', '~', { execFileAsync: tooBig, listSshHosts: hosts }), /zbyt duże/);
  const slow = async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
  await assert.rejects(() => remoteStatus('coding-local', '~', { execFileAsync: slow, listSshHosts: hosts }), /Przekroczono czas/);
});

test('remote diff resolves the root, blocks traversal and passes the cached flag', async () => {
  const commands = [];
  const execFileAsync = async (file, args) => {
    const command = args[args.length - 1];
    commands.push(command);
    return command.includes('rev-parse') ? buffer('/repo') : buffer('diff --git a/a b/a\n+line\n');
  };
  const result = await remoteDiff('coding-local', '/repo', 'a', true, { execFileAsync, listSshHosts: hosts });
  assert.equal(result.text, 'diff --git a/a b/a\n+line\n');
  assert.equal(result.truncated, false);
  assert.match(commands[0], /rev-parse --show-toplevel/);
  assert.match(commands[1], /--cached/);
  await assert.rejects(() => remoteDiff('coding-local', '/repo', '../outside', false, { execFileAsync, listSshHosts: hosts }), /Niepoprawna ścieżka|Poza repozytorium/);
  await assert.rejects(() => remoteDiff('coding-local', '/repo', 'a', 'yes', { execFileAsync, listSshHosts: hosts }), /Nieprawidłowe żądanie diff/);
});

test('probe follows the session ssh process and refuses non-SSH sessions', async () => {
  const execFileAsync = async (file, args) => (args[args.length - 1] === 'tpgid='
    ? { stdout: '222\n' } : { stdout: '/usr/bin/ssh coding-local\n' });
  const available = await probe({ pid: 111 }, { platform: 'darwin', execFileAsync, listSshHosts: hosts });
  assert.deepEqual(available, { available: true, alias: 'coding-local', reason: null });

  const notSsh = async (file, args) => (args[args.length - 1] === 'tpgid='
    ? { stdout: '222\n' } : { stdout: '/usr/bin/ssh -p 22 coding-local\n' });
  const refused = await probe({ pid: 111 }, { platform: 'darwin', execFileAsync: notSsh, listSshHosts: hosts });
  assert.equal(refused.available, false);
  assert.equal(refused.alias, null);

  const unknownHost = await probe({ pid: 111 }, {
    platform: 'darwin', execFileAsync, listSshHosts: () => [{ alias: 'other' }]
  });
  assert.equal(unknownHost.available, false);
  assert.equal(unknownHost.alias, 'coding-local');

  const linux = await probe({ pid: 111 }, { platform: 'linux', execFileAsync, listSshHosts: hosts });
  assert.equal(linux.available, false);
});
