'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { sanitizePtyEnv } = require('../src/main/pty-env');

const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const registration = main.slice(main.indexOf('function registerTerminalIpc()'),
  main.indexOf('function registerHerdrSessionsIpc()'));

function terminalIpc(env) {
  const handlers = new Map();
  const external = [];
  let spawnedEnv;
  const spawnStopped = new Error('test captured spawn options');
  const context = {
    URL, path, sanitizePtyEnv,
    __dirname: path.join(__dirname, '../src'),
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    process: { platform: 'darwin', env },
    app: { isPackaged: false },
    requireTrustedSender: event => { assert.equal(event.trusted, true); },
    shell: { openExternal: async url => external.push(url) },
    validSessionId: id => id,
    terminals: new Map(),
    MAX_TERMINALS_PER_WINDOW: 12,
    defaultShell: () => '/bin/zsh',
    shellSpawnArgs: () => ['-l'],
    validDirectoryPath: () => null,
    workspaceTestCwd: '/tmp/test-cwd',
    browserGrants: { registerTerminal: () => 'fixture-browser-session', unregisterTerminal() {} },
    configStore: { get: () => ({}) },
    createZshNavigation: () => null,
    randomUUID: () => 'fixture-handoff',
    herdrProfileName: () => "fixture-desktop-next",

    localCliBridge: null,
    pty: { spawn: (_, __, options) => { spawnedEnv = options.env; throw spawnStopped; } }
  };
  vm.runInNewContext(registration + '\nregisterTerminalIpc();', context);
  return {
    external,
    open: url => handlers.get('terminal:open-link')({ trusted: true }, { url }),
    start: () => {
      const sender = { id: 1, once() {} };
      assert.throws(() => handlers.get('terminal:start')({ trusted: true, sender }, { sessionId: 'tty-01' }), spawnStopped);
      return spawnedEnv;
    }
  };
}

test('macOS terminal passes an existing BROWSER through and never supplies a default', () => {
  const inherited = terminalIpc({ BROWSER: '/fixture/custom-browser' }).start();
  assert.equal(inherited.BROWSER, '/fixture/custom-browser');
  const unset = terminalIpc({}).start();
  assert.equal(Object.hasOwn(unset, 'BROWSER'), false);
  assert.equal(unset.EDEX_BROWSER_SESSION, 'fixture-browser-session');
});

test('terminal link IPC sends only validated HTTP(S) to the system opener', async () => {
  const ipc = terminalIpc({});
  await ipc.open('http://127.0.0.1:8123/test');
  await ipc.open('https://example.test/fixture');
  await assert.rejects(ipc.open('file:///tmp/fixture'), /Unsupported terminal link URL/);
  await assert.rejects(ipc.open('/relative'), /Invalid terminal link URL/);
  assert.deepEqual(ipc.external, ['http://127.0.0.1:8123/test', 'https://example.test/fixture']);
});
