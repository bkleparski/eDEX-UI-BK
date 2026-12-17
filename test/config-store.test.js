'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ConfigStore, defaultConfig } = require('../src/main/config-store');

function testSecretStorage({ available = true, backend = 'keychain', corruptDecrypt = false } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from([...Buffer.from(text)].reverse()),
    decryptString: (buffer) => {
      if (corruptDecrypt) return 'wrong';
      return Buffer.from([...buffer].reverse()).toString();
    }
  };
}

function encryptedConfig(secretStorage, secrets) {
  return JSON.stringify({ version: 1, selection: {}, endpoints: {}, storageVersion: 2,
    encryptedSecrets: secretStorage.encryptString(JSON.stringify(secrets)).toString('base64') });
}

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-config-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('ConfigStore returns defaults without writing until update', (t) => {
  const directory = temporaryDirectory(t);
  const store = new ConfigStore(directory);
  assert.deepEqual(store.get(), defaultConfig());
  assert.equal(fs.existsSync(path.join(directory, 'config.json')), false);
});

test('agent environment defaults to Herdr on macOS, direct elsewhere, and can be changed', (t) => {
  const mac = new ConfigStore(temporaryDirectory(t), { platform: 'darwin' });
  const linux = new ConfigStore(temporaryDirectory(t), { platform: 'linux' });
  assert.equal(mac.get().agentEnvironment, 'herdr');
  assert.equal(linux.get().agentEnvironment, 'direct');
  assert.equal(mac.update({ agentEnvironment: 'direct' }).agentEnvironment, 'direct');
  assert.equal(new ConfigStore(mac.directory, { platform: 'darwin' }).get().agentEnvironment, 'direct');
  assert.throws(() => mac.update({ agentEnvironment: 'unknown' }), /Invalid agent environment/);
});

test('agent permissions default to asking and accept only default or yolo', (t) => {
  const store = new ConfigStore(temporaryDirectory(t), { platform: 'darwin' });
  assert.equal(store.get().agentPermissions, 'default');
  assert.equal(store.getPublic().agentPermissions, 'default');
  assert.equal(store.update({ agentPermissions: 'yolo' }).agentPermissions, 'yolo');
  assert.equal(new ConfigStore(store.directory, { platform: 'darwin' }).get().agentPermissions, 'yolo');
  assert.throws(() => store.update({ agentPermissions: 'root' }), /Invalid agent permissions/);
  assert.equal(store.get().agentPermissions, 'yolo');
});

test('older configs inherit platform default for agent environment', () => {
  assert.equal(require('../src/main/config-store').normalizeConfig({ version: 1 }, 'darwin').agentEnvironment, 'herdr');
  assert.equal(require('../src/main/config-store').normalizeConfig({ version: 1 }, 'linux').agentEnvironment, 'direct');
  assert.equal(require('../src/main/config-store').normalizeConfig({ version: 1 }, 'darwin').agentPermissions, 'default');
  assert.equal(require('../src/main/config-store').normalizeConfig({ version: 1, agentPermissions: 'root' }, 'darwin').agentPermissions, 'default');
});

test('appearance settings persist as sanitized JSON and survive reload', (t) => {
  const directory = temporaryDirectory(t);
  const store = new ConfigStore(directory);
  const visible = store.update({ appearance: {
    style: 'signal', uiFont: 'mona', codeFont: 'geist', panelRadius: 14,
    controlRadius: 9, panelOpacity: 88, borderOpacity: 62, grid: false,
    unknown: 'not-css'
  } });
  assert.equal(visible.appearance.panelRadius, 14);
  assert.equal(visible.appearance.unknown, undefined);
  const onDisk = JSON.parse(fs.readFileSync(path.join(directory, 'config.json'), 'utf8'));
  assert.equal(onDisk.appearance.panelOpacity, 88);
  assert.equal(new ConfigStore(directory).getPublic().appearance.codeFont, 'geist');
  assert.throws(() => store.update({ appearance: [] }), /Invalid appearance settings/);
});

test('Desktop Next migration marker survives saving another style and reloading', (t) => {
  const directory = temporaryDirectory(t);
  const store = new ConfigStore(directory);
  store.update({ appearance: { style: 'next', mode: 'light', desktopNextIntroduced: true } });
  const migrated = new ConfigStore(directory);
  assert.equal(migrated.getPublic().appearance.style, 'next');
  migrated.update({ appearance: { style: 'signal', desktopNextIntroduced: true } });
  assert.deepEqual(new ConfigStore(directory).getPublic().appearance, {
    style: 'signal', desktopNextIntroduced: true
  });
});

test('ConfigStore writes secrets atomically with owner-only permissions and never exposes values', (t) => {
  const directory = temporaryDirectory(t);
  const store = new ConfigStore(directory);
  const visible = store.update({
    secrets: { braveApiKey: 'brave-secret', openRouterApiKey: 'router-secret', openCodeGoApiKey: 'go-secret' },
    selection: { localProvider: 'lmstudio', hudProvider: 'openrouter', models: { lmstudio: 'google/gemma-4-12b' } }
  });
  assert.deepEqual(visible.credentials, {
    braveConfigured: true,
    openRouterConfigured: true,
    openCodeGoConfigured: true,
    hermesConfigured: false,
    nvidiaConfigured: false
  });
  assert.equal(JSON.stringify(visible).includes('secret'), false);
  const filePath = path.join(directory, 'config.json');
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(directory).some((name) => name.includes('.tmp-')), false);
  const reloaded = new ConfigStore(directory).get();
  assert.equal(reloaded.secrets.braveApiKey, 'brave-secret');
  assert.equal(reloaded.selection.models.lmstudio, 'google/gemma-4-12b');
});

test('ConfigStore rejects unknown providers and schema versions', (t) => {
  const directory = temporaryDirectory(t);
  const store = new ConfigStore(directory);
  assert.throws(() => store.update({ selection: { hudProvider: 'remote-anything' } }), /Invalid HUD provider/);
  fs.writeFileSync(path.join(directory, 'config.json'), '{"version":99}\n');
  assert.throws(() => new ConfigStore(directory).get(), /invalid or unreadable configuration/);
});

test('Hermes URL/key settings migrate old configs and never expose the key', (t) => {
  const directory = temporaryDirectory(t);
  fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({ version: 1,
    secrets: { openRouterApiKey: 'existing' }, selection: { hudProvider: 'openrouter' } }));
  const store = new ConfigStore(directory);
  assert.equal(store.get().endpoints.hermesUrl, '');
  assert.equal(store.get().selection.models.hermes, 'hermes-agent');
  assert.equal(store.getPublic().credentials.hermesConfigured, false);
  const visible = store.update({ secrets: { hermesApiKey: 'hidden-hermes-key' },
    endpoints: { hermesUrl: ' https://hermes:8642/// ' }, selection: { hudProvider: 'hermes' } });
  assert.equal(visible.endpoints.hermesUrl, 'https://hermes:8642');
  assert.equal(visible.credentials.hermesConfigured, true);
  assert.equal(JSON.stringify(visible).includes('hidden-hermes-key'), false);
  assert.equal(new ConfigStore(directory).get().secrets.hermesApiKey, 'hidden-hermes-key');
  assert.equal(store.get().secrets.openRouterApiKey, 'existing');
  assert.equal(store.update({ secrets: { hermesApiKey: '' } }).credentials.hermesConfigured, false);
  assert.equal(store.update({ endpoints: { hermesUrl: '' } }).endpoints.hermesUrl, '');
});

test('Hermes URL validation rejects credentials, invalid protocols, malformed and excessive URLs', (t) => {
  const store = new ConfigStore(temporaryDirectory(t));
  for (const url of ['ftp://hermes', 'file:///tmp/a', 'http://user:password@hermes', 'http://user@hermes',
    'not a URL', 'http://', 'https://hermes/' + 'x'.repeat(300), 'http://hermes?token=secret', 'http://hermes#fragment', 123]) {
    assert.throws(() => store.update({ endpoints: { hermesUrl: url } }), /Invalid Hermes URL/);
    assert.equal(store.get().endpoints.hermesUrl, '');
  }
  assert.equal(store.update({ endpoints: { hermesUrl: 'http://100.64.0.1:8642/' } }).endpoints.hermesUrl, 'http://100.64.0.1:8642');
});

test('an invalid stored Hermes URL does not break loading the rest of the config', () => {
  const { normalizeConfig } = require('../src/main/config-store');
  const config = normalizeConfig({ secrets: { openRouterApiKey: 'kept' }, endpoints: { hermesUrl: 'ftp://nope' } });
  assert.equal(config.endpoints.hermesUrl, '');
  assert.equal(config.secrets.openRouterApiKey, 'kept');
});

test('desktop codec migrates plaintext settings to encrypted storage and reloads them', (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, secrets: {
    braveApiKey: 'existing-brave-value', openRouterApiKey: 'existing-router-value',
    openCodeGoApiKey: 'existing-go-value', hermesApiKey: 'existing-hermes-value',
    nvidiaApiKey: 'existing-nvidia-value'
  } }));
  const store = new ConfigStore(directory, { secretStorage: testSecretStorage() });
  const config = store.get();
  assert.equal(config.secrets.braveApiKey, 'existing-brave-value');
  const saved = fs.readFileSync(filePath, 'utf8');
  assert.equal(JSON.parse(saved).storageVersion, 2);
  assert.equal(JSON.parse(saved).secrets, undefined);
  for (const secret of Object.values(config.secrets)) assert.equal(saved.includes(secret), false);
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  assert.deepEqual(new ConfigStore(directory, { secretStorage: testSecretStorage() }).get().secrets, config.secrets);
});

test('desktop codec encrypts empty secrets and web ConfigStore remains plaintext-compatible', (t) => {
  const directory = temporaryDirectory(t);
  new ConfigStore(directory, { secretStorage: testSecretStorage() }).update({ selection: { hudProvider: 'hermes' } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'config.json'), 'utf8')).storageVersion, 2);
  const webDirectory = temporaryDirectory(t);
  new ConfigStore(webDirectory).update({ secrets: { braveApiKey: 'web-value' } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(webDirectory, 'config.json'), 'utf8')).secrets.braveApiKey, 'web-value');
  assert.equal(new ConfigStore(webDirectory).get().secrets.braveApiKey, 'web-value');
  assert.throws(() => new ConfigStore(directory).get(), /invalid or unreadable configuration/);
});

test('encrypted empty key round-trips and remains absent from public settings', (t) => {
  const directory = temporaryDirectory(t);
  const storage = testSecretStorage();
  const store = new ConfigStore(directory, { secretStorage: storage });
  store.update({ secrets: { braveApiKey: 'set-value' } });
  const visible = store.update({ secrets: { braveApiKey: '' } });
  assert.equal(visible.credentials.braveConfigured, false);
  assert.equal(JSON.stringify(visible).includes('set-value'), false);
  const reloaded = new ConfigStore(directory, { secretStorage: testSecretStorage() });
  assert.equal(reloaded.get().secrets.braveApiKey, '');
  assert.equal(reloaded.getPublic().credentials.braveConfigured, false);
});

test('desktop fails closed for unavailable or basic-text storage and retains plaintext on failed migration', (t) => {
  for (const storage of [testSecretStorage({ available: false }), testSecretStorage({ backend: 'basic_text' })]) {
    const directory = temporaryDirectory(t);
    const filePath = path.join(directory, 'config.json');
    const original = JSON.stringify({ version: 1, secrets: { braveApiKey: 'keep-me' } });
    fs.writeFileSync(filePath, original);
    assert.throws(() => new ConfigStore(directory, { secretStorage: storage }).get(), /invalid or unreadable configuration/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), original);
  }
});

test('desktop rejects corrupted ciphertext without resetting or overwriting it', (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  const valid = new ConfigStore(directory, { secretStorage: testSecretStorage() });
  valid.update({ secrets: { openRouterApiKey: 'preserve-me' } });
  const saved = fs.readFileSync(filePath, 'utf8');
  assert.throws(() => new ConfigStore(directory, { secretStorage: testSecretStorage({ corruptDecrypt: true }) }).get(), /invalid or unreadable configuration/);
  assert.equal(fs.readFileSync(filePath, 'utf8'), saved);
  assert.throws(() => new ConfigStore(directory).get(), /invalid or unreadable configuration/);
});

test('failed encrypted update leaves cached and persisted settings unchanged', (t) => {
  const directory = temporaryDirectory(t);
  const storage = testSecretStorage();
  const store = new ConfigStore(directory, { secretStorage: storage });
  store.update({ secrets: { braveApiKey: 'old-value' } });
  const original = fs.readFileSync(path.join(directory, 'config.json'), 'utf8');
  storage.isEncryptionAvailable = () => false;
  assert.throws(() => store.update({ secrets: { braveApiKey: 'new-value' } }), /unavailable/);
  assert.equal(store.get().secrets.braveApiKey, 'old-value');
  assert.equal(fs.readFileSync(path.join(directory, 'config.json'), 'utf8'), original);
});

test('encrypted envelope markers are strict and malformed representations never normalize to empty secrets', (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  const invalid = [
    { version: 1, storageVersion: 99, encryptedSecrets: 'eA==' },
    { version: 1, encryptedSecrets: 'eA==' },
    { version: 1, storageVersion: 2, secrets: {}, encryptedSecrets: 'eA==' },
    { version: 1, storageVersion: 2, encryptedSecrets: 'not-base64!' }
  ];
  for (const stored of invalid) {
    const serialized = JSON.stringify(stored);
    fs.writeFileSync(filePath, serialized);
    assert.throws(() => new ConfigStore(directory, { secretStorage: testSecretStorage() }).get(), /invalid or unreadable configuration/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), serialized);
  }
});

test('decrypted payload requires every known secret key and rejects unknown fields', (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  const storage = testSecretStorage();
  fs.writeFileSync(filePath, encryptedConfig(storage, { braveApiKey: 'keep-me' }));
  assert.throws(() => new ConfigStore(directory, { secretStorage: storage }).get(), /invalid or unreadable configuration/);
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).encryptedSecrets.length > 0, true);
});

test('storage availability is required to decrypt and codec exceptions do not expose their messages', (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  const writer = testSecretStorage();
  fs.writeFileSync(filePath, encryptedConfig(writer, defaultConfig().secrets));
  const unavailable = testSecretStorage({ available: false });
  assert.throws(() => new ConfigStore(directory, { secretStorage: unavailable }).get(), /invalid or unreadable configuration/);
  const throwing = { ...writer, decryptString() { throw new Error('private-key-value'); } };
  assert.throws(() => new ConfigStore(directory, { secretStorage: throwing }).get(), (error) => {
    assert.equal(error.message.includes('private-key-value'), false);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('malformed JSON does not appear in errors or causes', (t) => {
  const directory = temporaryDirectory(t);
  fs.writeFileSync(path.join(directory, 'config.json'), '{"secrets":"private-key-value", BROKEN');
  assert.throws(() => new ConfigStore(directory, { secretStorage: testSecretStorage() }).get(), (error) => {
    assert.equal(error.message.includes('private-key-value'), false);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('failed encrypted write or rename preserves cached and on-disk values and allows retry', (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  const storage = testSecretStorage();
  const store = new ConfigStore(directory, { secretStorage: storage });
  store.update({ secrets: { braveApiKey: 'old-value' } });
  for (const failure of ['writeFileSync', 'renameSync']) {
    if (failure === 'renameSync') store.update({ secrets: { braveApiKey: 'old-value' } });
    const prior = fs.readFileSync(filePath, 'utf8');
    let fail = true;
    const fsImpl = new Proxy(fs, { get(target, property) {
      if (property === failure) return (...args) => {
        if (fail) {
          const error = new Error('failure');
          error.code = 'EIO';
          throw error;
        }
        return fs[property](...args);
      };
      const value = target[property];
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const failingStore = new ConfigStore(directory, { secretStorage: storage, fsImpl });
    failingStore.get();
    assert.throws(() => failingStore.update({ secrets: { braveApiKey: 'new-value' } }), /Cannot save config.json/);
    assert.equal(failingStore.get().secrets.braveApiKey, 'old-value');
    assert.equal(fs.readFileSync(filePath, 'utf8'), prior);
    assert.equal(fs.readdirSync(directory).some((name) => name.includes('.tmp-')), false);
    fail = false;
    assert.equal(failingStore.update({ secrets: { braveApiKey: 'recovered-value' } }).credentials.braveConfigured, true);
    assert.equal(new ConfigStore(directory, { secretStorage: storage }).get().secrets.braveApiKey, 'recovered-value');
  }
});

test('ENOENT while writing missing-file defaults is not mistaken for a missing config', (t) => {
  const directory = temporaryDirectory(t);
  const fsImpl = new Proxy(fs, { get(target, property) {
    if (property === 'writeFileSync') return () => {
      const error = new Error('path includes no secret');
      error.code = 'ENOENT';
      throw error;
    };
    const value = target[property];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  assert.throws(() => new ConfigStore(directory, { secretStorage: testSecretStorage(), fsImpl }).get(), /Cannot save config.json/);
  assert.equal(fs.existsSync(path.join(directory, 'config.json')), false);
});

test('chat provider choices survive reopening the config, including disabling all providers', t => {
  const directory = temporaryDirectory(t);
  const options = { secretStorage: testSecretStorage() };
  const store = new ConfigStore(directory, options);
  for (const chatProviders of [['codex', 'agy', 'opencode'], ['codex', 'opencode'], []]) {
    store.update({ chatProviders });
    assert.deepEqual(new ConfigStore(directory, options).get().chatProviders, chatProviders);
  }
});

test('workspace config removes Claude from stored choices and rejects it in updates', t => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, 'config.json');
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, chatProviders: ['claude', 'codex', 'agy', 'opencode'] }));
  const store = new ConfigStore(directory);
  assert.deepEqual(store.get().chatProviders, ['codex', 'agy', 'opencode']);
  assert.throws(() => store.update({ chatProviders: ['claude'] }), /Invalid chat providers/);
  assert.deepEqual(store.get().chatProviders, ['codex', 'agy', 'opencode']);
});

test('Removed Tron style is ignored while retaining terminal preferences', t => {
  const store = new ConfigStore(temporaryDirectory(t));
  store.update({ appearance: { style: 'tron', terminalScrollback: 50000 } });
  assert.deepEqual(store.getPublic().appearance, { terminalScrollback: 50000 });
});
