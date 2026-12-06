'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { BrowserCredentials, secureOrigin } = require('../src/main/browser-credentials');

const profile = '0123456789abcdef0123456789abcdef';
function storage(backend = 'keychain') {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: value => Buffer.from(value.split('').reverse().join('')),
    decryptString: value => value.toString().split('').reverse().join('')
  };
}

function fixture(backend) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-browser-credentials-'));
  return { directory, vault: new BrowserCredentials(directory, { storage: storage(backend) }) };
}

test('browser credential vault encrypts at rest and scopes credentials to profile and HTTPS origin', t => {
  const { directory, vault } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  vault.put(profile, 'https://login.example.com/path', 'bartek@example.com', 'synthetic-password');
  const raw = fs.readFileSync(path.join(directory, 'browser-credentials.v1.json'), 'utf8');
  assert.doesNotMatch(raw, /synthetic-password|bartek@example.com/);
  assert.deepEqual(vault.get(profile, 'https://login.example.com'), { username: 'bartek@example.com' });
  assert.equal(vault.get('fedcba9876543210fedcba9876543210', 'https://login.example.com'), null);
  assert.equal(vault.get(profile, 'https://other.example.com'), null);
  assert.deepEqual(new BrowserCredentials(directory, { storage: storage() })
    .get(profile, 'https://login.example.com'), { username: 'bartek@example.com' });
});

test('browser credentials reject insecure origins and the basic_text backend', t => {
  const { directory, vault } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.equal(secureOrigin('https://youtube.com/watch?v=123'), 'https://youtube.com');
  assert.throws(() => secureOrigin('http://youtube.com'), /HTTPS/);
  assert.throws(() => secureOrigin('https://user:pass@example.com'), /HTTPS/);
  assert.throws(() => vault.put(profile, 'http://example.com', 'user', 'pass'), /HTTPS/);
  const insecure = new BrowserCredentials(directory, { storage: storage('basic_text') });
  assert.throws(() => insecure.put(profile, 'https://example.com', 'user', 'pass'), /niedostępny/);
});

test('browser credential removal deletes only the current profile and origin', t => {
  const { directory, vault } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  vault.put(profile, 'https://a.example', 'user-a', 'pass-a');
  vault.put(profile, 'https://b.example', 'user-b', 'pass-b');
  vault.remove(profile, 'https://a.example');
  assert.equal(vault.get(profile, 'https://a.example'), null);
  assert.deepEqual(vault.get(profile, 'https://b.example'), { username: 'user-b' });
});

test('failed save leaves previously committed credentials unchanged', t => {
  const { directory, vault } = fixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  vault.put(profile, 'https://a.example', 'old-user', 'old-secret');
  vault.storage.encryptString = () => { throw Error('fixture encryption failure'); };
  assert.throws(() => vault.put(profile, 'https://a.example', 'new-user', 'new-secret'), /zaszyfrować/);
  const readable = new BrowserCredentials(directory, { storage: storage() });
  assert.deepEqual(readable.get(profile, 'https://a.example'), { username: 'old-user' });
});
