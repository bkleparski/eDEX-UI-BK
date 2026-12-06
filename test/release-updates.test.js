'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  isNewerVersion, consumeInstalledVersionMarker, createReleaseUpdateController
} = require('../src/main/release-updates');

test('release update version comparison accepts only newer numeric versions', () => {
  assert.equal(isNewerVersion('0.4.9', '0.4.8'), true);
  assert.equal(isNewerVersion('1.0', '0.99.9'), true);
  assert.equal(isNewerVersion('0.4.8', '0.4.8'), false);
  assert.equal(isNewerVersion('0.4.7', '0.4.8'), false);
  assert.equal(isNewerVersion('latest', '0.4.8'), false);
});

test('installed-version marker is consumed once and matches the running version', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-release-update-'));
  const marker = path.join(directory, 'update-installed-version.txt');
  try {
    fs.writeFileSync(marker, '0.4.9\n');
    assert.equal(consumeInstalledVersionMarker(directory, '0.4.8'), null);
    assert.equal(fs.existsSync(marker), false);
    fs.writeFileSync(marker, '0.4.9\n');
    assert.equal(consumeInstalledVersionMarker(directory, '0.4.9'), '0.4.9');
    assert.equal(fs.existsSync(marker), false);
    assert.equal(consumeInstalledVersionMarker(directory, '0.4.9'), null);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function updateFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-release-update-dialog-'));
  const updates = path.join(root, 'EBARTNET-UI', 'updates');
  const app = path.join(updates, 'pending', 'EBARTNET-UI.app');
  fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
  const plist = path.join(app, 'Contents', 'Info.plist');
  const result = spawnSync('/usr/libexec/PlistBuddy', [
    '-c', 'Add :CFBundleShortVersionString string 0.4.9', plist
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  fs.writeFileSync(path.join(updates, 'pending', 'release-notes.txt'), 'Poprawki testowe.');
  return { root, updates };
}

function controllerFixture(updatesDirectory, response, spawnImpl) {
  const shown = [];
  const dialog = {
    showMessageBox: async (_window, options) => {
      shown.push(options);
      return { response };
    }
  };
  const app = {
    isPackaged: true,
    getVersion: () => '0.4.8',
    getPath: key => key === 'exe' ? '/Applications/EBARTNET-UI.app/Contents/MacOS/EBARTNET-UI' : path.dirname(path.dirname(updatesDirectory))
  };
  const child = new EventEmitter();
  child.unref = () => {};
  createReleaseUpdateController({
    app, dialog, spawn: spawnImpl || (() => child), installedPackage: true,
    browserWindow: {}, platform: 'darwin'
  });
  return { shown, child };
}

test('available local Info.plist presents update and Later leaves installer untouched', { skip: process.platform !== 'darwin' }, async (t) => {
  const fixture = updateFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  let spawnCount = 0;
  const { shown } = controllerFixture(fixture.updates, 1, () => { spawnCount += 1; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(shown.length, 1);
  assert.match(shown[0].message, /0\.4\.9/);
  assert.match(shown[0].detail, /zamknie otwarte terminale/i);
  assert.deepEqual(shown[0].buttons, ['Zaktualizuj', 'Później']);
  assert.equal(spawnCount, 0);
});

test('Update passes the selected version and reports Terminal.app refusal', { skip: process.platform !== 'darwin' }, async (t) => {
  const fixture = updateFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const shown = [];
  const child = new EventEmitter();
  child.unref = () => {};
  const dialog = { showMessageBox: async (_window, options) => { shown.push(options); return { response: 0 }; } };
  const app = {
    isPackaged: true,
    getVersion: () => '0.4.8',
    getPath: key => key === 'exe' ? '/Applications/EBARTNET-UI.app/Contents/MacOS/EBARTNET-UI' : path.dirname(path.dirname(fixture.updates))
  };
  let args;
  createReleaseUpdateController({
    app, dialog, browserWindow: {}, installedPackage: true, platform: 'darwin', resourcesPath: '/trusted',
    openApplication: '/usr/bin/open',
    spawn: (_command, spawnArgs) => { args = spawnArgs; return child; }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(args.slice(0, 3), ['-a', '/System/Applications/Utilities/Terminal.app', args[2]]);
  const wrapper = fs.readFileSync(args[2], 'utf8');
  assert.match(wrapper, /--install-candidate/);
  assert.match(wrapper, /0\.4\.9/);
  child.emit('exit', 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(shown.at(-1).title, /Nie uruchomiono aktualizacji/);
});

test('development startup does not consume an installed update notice', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-release-update-dev-'));
  const updates = path.join(root, 'updates');
  fs.mkdirSync(updates, { recursive: true });
  const marker = path.join(updates, 'update-installed-version.txt');
  fs.writeFileSync(marker, '0.4.9');
  const { app, dialog } = {
    app: { isPackaged: true, getVersion: () => '0.4.9', getPath: key => key === 'exe' ? '/Applications/EBARTNET-UI.app/Contents/MacOS/EBARTNET-UI' : root },
    dialog: { showMessageBox: () => assert.fail('should not show dialog') }
  };
  createReleaseUpdateController({ app, dialog, spawn: () => {}, installedPackage: false, platform: 'darwin' });
  assert.equal(fs.existsSync(marker), true);
  fs.rmSync(root, { recursive: true, force: true });
});
