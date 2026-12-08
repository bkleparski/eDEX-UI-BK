'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { listRemoteDirectory, parseSimpleSshCommand, parseRemoteListing, remoteListingCommand } = require('../src/main/ssh-directory');

test('parseSimpleSshCommand accepts only a bare ssh alias invocation', () => {
  assert.equal(parseSimpleSshCommand('/usr/bin/ssh coding-local'), 'coding-local');
  assert.equal(parseSimpleSshCommand('/usr/bin/ssh -- coding-local'), 'coding-local');
  for (const command of ['ssh -p 22 coding-local', 'ssh coding-local;whoami', 'echo ssh coding-local', 'ssh bad;host', 'ssh coding local']) {
    assert.equal(parseSimpleSshCommand(command), null);
  }
});

test('parseRemoteListing accepts bounded POSIX paths and filters malformed entries', () => {
  assert.deepEqual(parseRemoteListing(JSON.stringify({ cwd: '/home/user', parentPath: '/home', entries: [
    { name: 'project', type: 'directory' }, { name: '../escape', type: 'file' }, { name: 'bad\nname', type: 'file' }
  ] }), 'coding-local'), {
    status: 'ok', alias: 'coding-local', cwd: '/home/user', parentPath: '/home',
    entries: [{ name: 'project', type: 'directory' }], totalCount: 1, truncated: false
  });
  assert.equal(parseRemoteListing('not json', 'coding-local').status, 'error');
});

test('remote listing command encodes paths as data and has only read-only operations', () => {
  const command = remoteListingCommand("/tmp/a'; touch /tmp/pwned", false);
  assert.equal(command.includes("touch /tmp/pwned"), false);
  assert.match(command, /^python3 -c /);
  assert.ok(Buffer.from(command.match(/b64decode\("([^"]+)/)[1], 'base64').toString().includes('os.scandir'));
});

test('listRemoteDirectory validates the active alias and executes bounded SSH listing', async () => {
  const calls = [];
  const execFileAsync = async (file, args, options) => {
    calls.push({ file, args, options });
    if (file === 'ps' && args[args.length - 1] === 'tpgid=') return { stdout: '222\n' };
    if (file === 'ps') return { stdout: '/usr/bin/ssh coding-local\n' };
    return { stdout: JSON.stringify({ cwd: '/home/bartek/Projekty', parentPath: '/home/bartek', entries: [] }) };
  };
  const result = await listRemoteDirectory({ pid: 111 }, '/home/bartek/Projekty', false, 'coding-local', {
    platform: 'darwin', execFileAsync, homedir: '/Users/test', listSshHosts: () => [{ alias: 'coding-local' }]
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.alias, 'coding-local');
  const ssh = calls.find(call => call.file === 'ssh');
  assert.ok(ssh);
  assert.equal(ssh.args[ssh.args.indexOf('StrictHostKeyChecking=yes') - 1], '-o');
  assert.equal(ssh.args[ssh.args.indexOf('ClearAllForwardings=yes') + 1], '-o');
  assert.ok(ssh.options.timeout <= 8_000);
});

test('null directoryPath requests the remote home and needs no prior alias', async () => {
  const calls = [];
  const execFileAsync = async (file, args) => {
    calls.push({ file, args });
    if (file === 'ps' && args.at(-1) === 'tpgid=') return { stdout: '222' };
    if (file === 'ps') return { stdout: '/usr/bin/ssh -- coding-local' };
    return { stdout: JSON.stringify({ cwd: '/home/bartek', parentPath: '/home', entries: [] }) };
  };
  const result = await listRemoteDirectory({ pid: 111 }, null, false, null, {
    platform: 'darwin', execFileAsync, listSshHosts: () => [{ alias: 'coding-local' }]
  });
  assert.equal(result.status, 'ok');
  const ssh = calls.find(call => call.file === 'ssh');
  assert.ok(ssh.args.at(-1).includes("'fg=='"));
  assert.ok(ssh.args.at(-1).includes("'fg=='"));
});

test('non-null directory navigation requires its expected SSH alias', async () => {
  const execFileAsync = async (_file, args) => ({ stdout: args.at(-1) === 'tpgid=' ? '222' : '/usr/bin/ssh coding-local' });
  const result = await listRemoteDirectory({ pid: 111 }, '/home/bartek', false, null, {
    platform: 'darwin', execFileAsync, listSshHosts: () => [{ alias: 'coding-local' }]
  });
  assert.equal(result.status, 'error');
  assert.match(result.error, /Brakuje potwierdzenia hosta/);
});

test('listRemoteDirectory refuses an alias that is absent from SSH config', async () => {
  const execFileAsync = async (_file, args) => ({ stdout: args.at(-1) === 'tpgid=' ? '222' : '/usr/bin/ssh coding-local' });
  const result = await listRemoteDirectory({ pid: 111 }, '/', false, 'coding-local', {
    platform: 'darwin', execFileAsync, listSshHosts: () => []
  });
  assert.equal(result.status, 'error');
  assert.match(result.error, /~\/\.ssh\/config/);
});
