'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { createClient } = require('../src/main/windows-tasks/client');
const { createSshTransport } = require('../src/main/windows-tasks/ssh');
const { MAX_OUTPUT_BYTES, socketPathFor } = require('../src/main/windows-tasks/store');
const exec = promisify(execFile);

const worker = path.join(__dirname, 'fixtures', 'windows-task-worker.js');
const clientSource = require.resolve('../src/main/windows-tasks/client');
const cliSource = require.resolve('../src/main/windows-tasks/cli');
const macTest = { skip: process.platform !== 'darwin', timeout: 15_000 };
const taskInput = script => ({ targetId: 'win11-cti', engine: 'pwsh', script });

async function until(call, predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const value = await call();
    if (predicate(value)) return value;
    await delay(50);
  }
  assert.fail('Timed out waiting for Windows task state');
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-task-test-'));
  const options = { directory, worker };
  const client = createClient(options);
  const file = name => path.join(directory, name);
  t.after(() => {
    try {
      process.kill(Number(fs.readFileSync(file('worker-pid'), 'utf8')), 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
    }
    fs.rmSync(path.dirname(socketPathFor(directory)), { recursive: true, force: true });
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const cli = (...args) => {
    const code = [
      'const { createClient } = require(' + JSON.stringify(clientSource) + ');',
      'const { runCli } = require(' + JSON.stringify(cliSource) + ');',
      'const client = createClient(' + JSON.stringify(options) + ');',
      'runCli(process.argv.slice(1), client).then(code => { process.exitCode = code; }).catch(error => {',
      '  console.error(error.message); process.exitCode = 1;',
      '});'
    ].join('\n');
    return exec(process.execPath, ['-e', code, '--', ...args]);
  };
  return { client, file, cli, directory };
}

test('CLI-created task keeps running after the client exits and shares its result and acknowledgement', macTest, async t => {
  const { client, file, cli, directory } = fixture(t);
  fs.writeFileSync(file('online'), '');
  const script = "# Zażółć 🍀\nWrite-Output 'test'";
  const creation = await cli('run', '--engine', 'pwsh', '--script', script);
  const id = creation.stdout.trim();
  const running = await until(() => client.get(id), task => task.status === 'running');
  assert.equal(running.script, script);
  assert.equal(running.host, 'WIN11-CTI');
  assert.equal(running.engineVersion, '7.7.0');
  assert.match((await cli('list')).stdout, new RegExp(id));
  assert.equal((await client.list())[0].script, '');

  fs.writeFileSync(file('finish'), '');
  const output = await cli('wait', id).catch(error => error);
  assert.equal(output.code, 7);
  const finished = JSON.parse(output.stdout);
  assert.equal(finished.stdout, 'Zażółć 🍀');
  assert.equal(finished.stderr, 'Błąd ąęź');
  assert.deepEqual(await client.get(id), finished);

  const first = JSON.parse((await cli('ack', id)).stdout);
  const second = await client.acknowledge(id);
  assert.equal(first.acknowledgedAt, second.acknowledgedAt);
  assert.equal(second.events.filter(item => item.type === 'acknowledged').length, 1);
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file(id + '.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(socketPathFor(directory)).mode & 0o777, 0o600);
});

test('worker restart marks a running task interrupted and does not replay it', macTest, async t => {
  const { client, file } = fixture(t);
  fs.writeFileSync(file('online'), '');
  const { id } = await client.create(taskInput('test'));
  await until(() => client.get(id), task => task.stdout === 'częściowy wynik');
  const pid = Number(fs.readFileSync(file('worker-pid'), 'utf8'));
  process.kill(pid, 'SIGKILL');
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      return true;
    }
  }, Boolean);
  const task = await client.get(id);
  assert.equal(task.status, 'interrupted');
  assert.equal(task.exitCode, null);
  assert.equal(task.stdout, 'częściowy wynik');
  assert.deepEqual(fs.readFileSync(file('executions'), 'utf8').trim().split('\n'), [id]);
});

test('concurrent clients share one worker and wait for an offline VM before starting tasks once', macTest, async t => {
  const { client, file, cli } = fixture(t);
  const results = await Promise.all([
    cli('run', '--engine', 'pwsh', '--script', 'first'),
    cli('run', '--engine', 'pwsh', '--script', 'second'),
    cli('run', '--engine', 'pwsh', '--script', 'third'), cli('list')
  ]);
  const ids = results.slice(0, 3).map(result => result.stdout.trim());
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(new Set((await client.list()).map(task => task.id)), new Set(ids));
  await until(() => client.list(), tasks => tasks.some(task => task.status === 'waiting_vm'));
  assert.equal(fs.existsSync(file('executions')), false);
  await assert.rejects(client.create({ ...taskInput('test'), targetId: 'win11-cti; other-host' }), /win11-cti/);
  await assert.rejects(client.create({ ...taskInput('test'), engine: ['pwsh'] }), /silnik/);
  await assert.rejects(client.get('../../outside'), /identyfikator/);
  await assert.rejects(client.acknowledge(ids[0]), /nie zostało zakończone/);

  fs.writeFileSync(file('online'), '');
  fs.writeFileSync(file('finish'), '');
  await until(() => client.list(), tasks => tasks.every(task => task.status === 'failed'));
  const executions = fs.readFileSync(file('executions'), 'utf8').trim().split('\n');
  assert.deepEqual(executions.slice().sort(), ids.slice().sort());
  assert.equal((await client.listTargets())[0].state, 'online');
});

test('SSH pins the target and parses exit metadata even after truncating Unicode output', async () => {
  const script = 'Write-Output "tekst zażółć"\nexit 321';
  let executeArguments;
  const transport = createSshTransport((binary, args) => {
    assert.equal(binary, '/usr/bin/ssh');
    assert.equal(args.includes('BatchMode=yes'), true);
    assert.equal(args.includes('StrictHostKeyChecking=yes'), true);
    assert.equal(args.includes('win11-cti'), true);
    executeArguments = args;
    const wrapper = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    assert.match(wrapper, /Get-Command 'pwsh\.exe'/);
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin.once('data', bytes => {
      assert.equal(Buffer.from(bytes.toString().trim(), 'base64').toString('utf8'), script);
      const tag = wrapper.match(/EBTASK_EXIT_[0-9a-f]{32}_/)[0];
      child.stdout.write('🧪'.repeat(MAX_OUTPUT_BYTES));
      child.stdout.write(tag + '321');
      child.stderr.write('#< CLIXML\r\nBłąd\r\n');
      child.emit('close', 0);
    });
    return child;
  });
  const result = await transport.execute(taskInput(script));
  assert.equal(result.exitCode, 321);
  assert.equal(result.status, 'failed');
  assert.equal(result.stderr, 'Błąd\r\n');
  assert.match(result.stdout, /dalsze wyjście pominięte/);
  assert.doesNotMatch(result.stdout, /EBTASK_EXIT_|�/);
  assert(!executeArguments.join(' ').includes(script));
  await assert.rejects(transport.execute({ ...taskInput(script), engine: 'pwsh.exe; whoami' }), /silnik/);
});

test('a disconnect after dispatch without the exit frame is interrupted', async () => {
  const transport = createSshTransport(() => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin.once('data', () => {
      child.stdout.write('częściowy wynik');
      child.stderr.write('Connection reset');
      child.emit('close', 255);
    });
    return child;
  });
  const result = await transport.execute(taskInput('test'));
  assert.equal(result.status, 'interrupted');
  assert.equal(result.stdout, 'częściowy wynik');
  assert.equal(result.exitCode, undefined);
});
