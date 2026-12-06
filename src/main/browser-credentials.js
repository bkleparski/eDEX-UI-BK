'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const FILE_NAME = 'browser-credentials.v1.json';
const PROFILE_ID = /^[a-f0-9]{32}$/;

function secureOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Otwórz bezpieczną stronę HTTPS.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.origin === 'null') {
    throw Error('Poświadczenia można zapisać tylko dla strony HTTPS.');
  }
  return url.origin;
}

class BrowserCredentials {
  constructor(directory, { storage, fsImpl = fs } = {}) {
    if (!path.isAbsolute(directory) || !storage) throw new TypeError('BrowserCredentials requires storage and an absolute directory.');
    this.directory = directory;
    this.filePath = path.join(directory, FILE_NAME);
    this.storage = storage;
    this.fs = fsImpl;
  }

  assertSecureStorage() {
    try {
      if (!this.storage.isEncryptionAvailable()
          || this.storage.getSelectedStorageBackend?.() === 'basic_text') throw Error();
    } catch { throw Error('Bezpieczny magazyn systemowy jest niedostępny.'); }
  }

  load() {
    let envelope;
    try { envelope = JSON.parse(this.fs.readFileSync(this.filePath, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return {};
      // eslint-disable-next-line preserve-caught-error -- Do not expose storage paths or low-level errors.
      throw Error('Nie można odczytać magazynu poświadczeń.');
    }
    this.assertSecureStorage();
    if (envelope.version !== 1 || typeof envelope.data !== 'string') throw Error('Nieprawidłowy magazyn poświadczeń.');
    try {
      const decrypted = this.storage.decryptString(Buffer.from(envelope.data, 'base64'));
      const records = JSON.parse(decrypted);
      if (!records || typeof records !== 'object' || Array.isArray(records)
          || Object.entries(records).some(([key, record]) => {
            const profileId = key.slice(0, 32);
            const origin = key.slice(33);
            try {
              return key[32] !== ':' || !PROFILE_ID.test(profileId) || secureOrigin(origin) !== origin
                || !record || typeof record !== 'object' || Array.isArray(record)
                || typeof record.username !== 'string' || !record.username || record.username.length > 320
                || typeof record.password !== 'string' || !record.password || record.password.length > 4096
                || Object.keys(record).some(field => field !== 'username' && field !== 'password');
            } catch { return true; }
          })) throw Error();
      return records;
    } catch {
      throw Error('Nie można odszyfrować magazynu poświadczeń.');
    }
  }

  save(records) {
    this.assertSecureStorage();
    const plaintext = JSON.stringify(records);
    let encrypted;
    try {
      encrypted = this.storage.encryptString(plaintext);
      if (!Buffer.isBuffer(encrypted) || encrypted.length === 0 || this.storage.decryptString(encrypted) !== plaintext) throw Error();
    } catch { throw Error('Nie można bezpiecznie zaszyfrować poświadczeń.'); }
    const temporary = this.filePath + '.tmp-' + randomUUID();
    try {
      this.fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.fs.writeFileSync(temporary, JSON.stringify({ version: 1, data: encrypted.toString('base64') }) + '\n',
        { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      this.fs.renameSync(temporary, this.filePath);
    } catch {
      try { this.fs.unlinkSync(temporary); } catch { /* temporary file was not created */ }
      throw Error('Nie można zapisać magazynu poświadczeń.');
    }
  }

  key(profileId, origin) {
    if (typeof profileId !== 'string' || !PROFILE_ID.test(profileId)) throw Error('Nieprawidłowy profil przeglądarki.');
    return profileId + ':' + secureOrigin(origin);
  }

  get(profileId, origin) {
    const record = this.load()[this.key(profileId, origin)];
    return record ? { username: record.username } : null;
  }

  put(profileId, origin, username, password) {
    if (typeof username !== 'string' || !username.trim() || username.length > 320
        || typeof password !== 'string' || !password || password.length > 4096) {
      throw Error('Wpisz login i hasło.');
    }
    const records = this.load();
    records[this.key(profileId, origin)] = { username: username.trim(), password };
    this.save(records);
    return { username: username.trim() };
  }

  remove(profileId, origin) {
    const records = this.load();
    if (delete records[this.key(profileId, origin)]) this.save(records);
    return true;
  }
}

module.exports = { BrowserCredentials, secureOrigin };
