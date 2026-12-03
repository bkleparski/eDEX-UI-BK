'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { ConfigStore } = require('../config-store');

async function runStorageTest({ app, safeStorage }) {
  const directory = app.getPath('userData');
  const file = path.join(directory, 'config.json');
  const fixture = 'EDEX_TEST_ONLY_KEYCHAIN_ROUNDTRIP';
  if (process.env.EDEX_STORAGE_TEST === 'verify') {
    const store = new ConfigStore(directory, { secretStorage: safeStorage });
    assert.equal(store.get().secrets.hermesApiKey, fixture);
    assert.equal(store.getPublic().credentials.hermesConfigured, true);
    store.update({ secrets: { hermesApiKey: '' } });
    assert.equal(new ConfigStore(directory, { secretStorage: safeStorage }).get().secrets.hermesApiKey, '');
    console.log('OS storage restart/decryption/clear: PASS');
    return;
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ version: 1, secrets: { hermesApiKey: fixture } }), { mode: 0o600 });
  const store = new ConfigStore(directory, { secretStorage: safeStorage });
  assert.equal(store.get().secrets.hermesApiKey, fixture);
  const stored = fs.readFileSync(file, 'utf8');
  assert.equal(JSON.parse(stored).storageVersion, 2);
  assert.equal(JSON.parse(stored).secrets, undefined);
  assert.equal(stored.includes(fixture), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.stringify(store.getPublic()).includes(fixture), false);
  console.log('OS storage plaintext migration/encrypted file/permissions: PASS');
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, app.isPackaged ? [] : [app.getAppPath()], {
      env: { ...process.env, EDEX_STORAGE_TEST: 'verify', EDEX_STORAGE_TEST_DIR: directory },
      stdio: 'inherit'
    });
    const timeout = setTimeout(() => { child.kill(); reject(new Error('OS storage restart test timed out')); }, 60_000);
    child.on('error', (error) => { clearTimeout(timeout); reject(error); });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error('OS storage restart test failed'));
    });
  });
}

module.exports = { runStorageTest };
