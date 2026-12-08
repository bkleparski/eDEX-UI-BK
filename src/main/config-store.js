'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { PROVIDER_IDS } = require('./assistant/contracts');
const { PROVIDERS: CHAT_PROVIDERS } = require('./workspace-providers');
const { normalizeAppearance } = require('./theme-file-validator');

const CONFIG_VERSION = 1;
const ENCRYPTED_CONFIG_VERSION = 2;
const CONFIG_FILE_NAME = 'config.json';
const CHAT_PROVIDER_IDS = Object.keys(CHAT_PROVIDERS);
const PROVIDERS = new Set(Object.values(PROVIDER_IDS));
const LOCAL_PROVIDERS = new Set([PROVIDER_IDS.OLLAMA, PROVIDER_IDS.LM_STUDIO]);
const REQUIRED_SECRET_KEYS = Object.freeze(['braveApiKey', 'openRouterApiKey', 'openCodeGoApiKey', 'hermesApiKey']);
const SECRET_KEYS = Object.freeze([...REQUIRED_SECRET_KEYS, 'nvidiaApiKey']);

function defaultConfig(platform = process.platform) {
  return {
    version: CONFIG_VERSION,
    agentEnvironment: platform === 'darwin' ? 'herdr' : 'direct',
    agentPermissions: 'default',
    windowTheme: 'tron',
    appearance: null,
    chatProviders: ['codex'],
    secrets: {
      braveApiKey: '',
      openRouterApiKey: '',
      openCodeGoApiKey: '',
      hermesApiKey: '',
      nvidiaApiKey: ''
    },
    endpoints: { hermesUrl: '' },
    selection: {
      localProvider: PROVIDER_IDS.OLLAMA,
      hudProvider: PROVIDER_IDS.OLLAMA,
      models: {
        [PROVIDER_IDS.OLLAMA]: 'gemma4:e4b',
        [PROVIDER_IDS.LM_STUDIO]: '',
        [PROVIDER_IDS.OPENROUTER]: '',
        [PROVIDER_IDS.OPENCODE_GO]: '',
        [PROVIDER_IDS.HERMES]: 'hermes-agent'
      }
    }
  };
}

function cleanString(value, max = 512) {
  return typeof value === 'string' && value.length <= max ? value.trim() : '';
}

function normalizeHermesUrl(value) {
  if (typeof value !== 'string' || value.length > 300) throw new TypeError('Invalid Hermes URL.');
  const url = value.trim().replace(/\/+$/, '');
  if (!url) return '';
  let parsed;
  try { parsed = new URL(url); } catch { throw new TypeError('Invalid Hermes URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || parsed.search || parsed.hash) throw new TypeError('Invalid Hermes URL.');
  return url;
}

function normalizeConfig(input, platform = process.platform) {
  const defaults = defaultConfig(platform);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return defaults;
  if (input.version !== undefined && input.version !== CONFIG_VERSION) {
    throw new Error(`Unsupported config version: ${input.version}`);
  }
  const config = structuredClone(defaults);
  if (Array.isArray(input.chatProviders)) {
    config.chatProviders = CHAT_PROVIDER_IDS.filter(id => input.chatProviders.includes(id));
  }
  if (['light', 'dark', 'tron'].includes(input.windowTheme)) config.windowTheme = input.windowTheme;
  if (input.appearance !== undefined && input.appearance !== null) {
    config.appearance = normalizeAppearance(input.appearance);
  }
  if (input.agentEnvironment === 'herdr' || input.agentEnvironment === 'direct') {
    config.agentEnvironment = input.agentEnvironment;
  }
  if (input.agentPermissions === 'default' || input.agentPermissions === 'yolo') {
    config.agentPermissions = input.agentPermissions;
  }
  for (const key of SECRET_KEYS) config.secrets[key] = cleanString(input.secrets?.[key], 4_096);
  // A bad stored URL (hand-edited file) only drops Hermes back to
  // unconfigured — it must not make the whole config, with every other
  // provider's key, fail to load.
  try {
    config.endpoints.hermesUrl = normalizeHermesUrl(input.endpoints?.hermesUrl ?? '');
  } catch {
    config.endpoints.hermesUrl = '';
  }
  const localProvider = input.selection?.localProvider;
  if (LOCAL_PROVIDERS.has(localProvider)) config.selection.localProvider = localProvider;
  const hudProvider = input.selection?.hudProvider;
  if (PROVIDERS.has(hudProvider)) config.selection.hudProvider = hudProvider;
  for (const provider of PROVIDERS) {
    config.selection.models[provider] = cleanString(input.selection?.models?.[provider], 240)
      || defaults.selection.models[provider];
  }
  return config;
}

function publicConfig(config) {
  return {
    version: config.version,
    agentEnvironment: config.agentEnvironment,
    agentPermissions: config.agentPermissions,
    appearance: config.appearance ? structuredClone(config.appearance) : null,
    selection: structuredClone(config.selection),
    endpoints: structuredClone(config.endpoints),
    credentials: {
      braveConfigured: Boolean(config.secrets.braveApiKey),
      openRouterConfigured: Boolean(config.secrets.openRouterApiKey),
      openCodeGoConfigured: Boolean(config.secrets.openCodeGoApiKey),
      hermesConfigured: Boolean(config.secrets.hermesApiKey),
      nvidiaConfigured: Boolean(config.secrets.nvidiaApiKey)
    }
  };
}

class ConfigStore {
  constructor(userDataPath, { fsImpl = fs, secretStorage = null, platform = process.platform } = {}) {
    if (typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) {
      throw new TypeError('ConfigStore requires an absolute userData path.');
    }
    this.fs = fsImpl;
    this.secretStorage = secretStorage;
    this.platform = platform;
    this.directory = userDataPath;
    this.filePath = path.join(userDataPath, CONFIG_FILE_NAME);
    this.config = null;
  }

  load() {
    if (this.config) return structuredClone(this.config);
    let raw;
    try {
      raw = this.fs.readFileSync(this.filePath, 'utf8');
    } catch (error) {
      // eslint-disable-next-line preserve-caught-error -- Avoid exposing filesystem paths in runtime errors.
      if (error?.code !== 'ENOENT') throw new Error(`Cannot read ${CONFIG_FILE_NAME}.`);
      const config = defaultConfig(this.platform);
      if (this.secretStorage) this.writeConfig(config);
      this.config = config;
      return structuredClone(config);
    }

    let stored;
    try {
      stored = JSON.parse(raw);
    } catch {
      throw new Error(`Cannot parse ${CONFIG_FILE_NAME}.`);
    }
    try {
      const hasStorageVersion = Object.hasOwn(stored || {}, 'storageVersion');
      const hasEncryptedSecrets = Object.hasOwn(stored || {}, 'encryptedSecrets');
      const encrypted = hasStorageVersion || hasEncryptedSecrets;
      let input = stored;
      if (encrypted) {
        if (stored?.storageVersion !== ENCRYPTED_CONFIG_VERSION || !hasEncryptedSecrets
            || !this.secretStorage || stored.version !== CONFIG_VERSION || stored.secrets !== undefined) {
          throw new Error('Invalid encrypted configuration envelope.');
        }
        const secrets = this.decryptSecrets(stored.encryptedSecrets);
        input = { ...stored, secrets };
        delete input.encryptedSecrets;
        delete input.storageVersion;
      }
      const config = normalizeConfig(input, this.platform);
      // Migrate existing plaintext settings on first desktop read. Keep the
      // original file intact unless encryption and the atomic write succeed.
      if (this.secretStorage && !encrypted) this.writeConfig(config);
      this.config = config;
    } catch {
      throw new Error(`Cannot load ${CONFIG_FILE_NAME}: invalid or unreadable configuration.`);
    }
    return structuredClone(this.config);
  }

  get() {
    return this.load();
  }

  getPublic() {
    return publicConfig(this.load());
  }

  update(patch = {}) {
    const next = this.load();
    if (patch.chatProviders !== undefined) {
      if (!Array.isArray(patch.chatProviders) || patch.chatProviders.some(id => !CHAT_PROVIDER_IDS.includes(id))) {
        throw new TypeError('Invalid chat providers.');
      }
      next.chatProviders = patch.chatProviders;
    }
    if (patch.windowTheme !== undefined) next.windowTheme = patch.windowTheme;
    if (patch.appearance !== undefined) {
      if (patch.appearance === null) next.appearance = null;
      else {
        const appearance = normalizeAppearance(patch.appearance);
        if (!appearance) throw new TypeError('Invalid appearance settings.');
        next.appearance = appearance;
      }
    }
    if (patch.agentEnvironment !== undefined) {
      if (!['herdr', 'direct'].includes(patch.agentEnvironment)) {
        throw new TypeError('Invalid agent environment.');
      }
      next.agentEnvironment = patch.agentEnvironment;
    }
    if (patch.agentPermissions !== undefined) {
      if (!['default', 'yolo'].includes(patch.agentPermissions)) {
        throw new TypeError('Invalid agent permissions.');
      }
      next.agentPermissions = patch.agentPermissions;
    }
    if (patch.selection && typeof patch.selection === 'object') {
      if (patch.selection.localProvider !== undefined) {
        if (!LOCAL_PROVIDERS.has(patch.selection.localProvider)) throw new TypeError('Invalid local provider.');
        next.selection.localProvider = patch.selection.localProvider;
      }
      if (patch.selection.hudProvider !== undefined) {
        if (!PROVIDERS.has(patch.selection.hudProvider)) throw new TypeError('Invalid HUD provider.');
        next.selection.hudProvider = patch.selection.hudProvider;
      }
      if (patch.selection.models && typeof patch.selection.models === 'object') {
        for (const [provider, model] of Object.entries(patch.selection.models)) {
          if (!PROVIDERS.has(provider)) throw new TypeError('Invalid model provider.');
          if (typeof model !== 'string' || model.length > 240) throw new TypeError('Invalid model ID.');
          next.selection.models[provider] = model.trim();
        }
      }
    }
    if (patch.secrets && typeof patch.secrets === 'object') {
      for (const [key, value] of Object.entries(patch.secrets)) {
        if (!SECRET_KEYS.includes(key)) throw new TypeError('Invalid secret setting.');
        if (typeof value !== 'string' || value.length > 4_096) throw new TypeError('Invalid secret value.');
        next.secrets[key] = value.trim();
      }
    }
    if (patch.endpoints?.hermesUrl !== undefined) {
      next.endpoints.hermesUrl = normalizeHermesUrl(patch.endpoints.hermesUrl);
    }
    const config = normalizeConfig(next);
    this.writeConfig(config);
    this.config = config;
    return this.getPublic();
  }

  save() {
    const config = this.config || defaultConfig();
    this.writeConfig(config);
    this.config = config;
  }

  decryptSecrets(ciphertext) {
    this.assertSecretStorageAvailable();
    if (typeof ciphertext !== 'string' || ciphertext.length === 0
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(ciphertext)) {
      throw new Error('Encrypted configuration is malformed.');
    }
    const encrypted = Buffer.from(ciphertext, 'base64');
    if (encrypted.toString('base64') !== ciphertext) throw new Error('Encrypted configuration is malformed.');
    let secrets;
    try { secrets = this.secretStorage.decryptString(encrypted); } catch {
      throw new Error('OS secret storage could not decrypt the configuration.');
    }
    let parsed;
    try { parsed = JSON.parse(secrets); } catch {
      throw new Error('Encrypted configuration could not be decoded.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || Object.keys(parsed).some((key) => !SECRET_KEYS.includes(key))
        || REQUIRED_SECRET_KEYS.some((key) => typeof parsed[key] !== 'string' || parsed[key].length > 4_096)
        || SECRET_KEYS.some((key) => parsed[key] !== undefined && (typeof parsed[key] !== 'string' || parsed[key].length > 4_096))) {
      throw new Error('Encrypted configuration contains invalid secrets.');
    }
    return parsed;
  }

  encodeConfig(config) {
    if (!this.secretStorage) return config;
    this.assertSecretStorageAvailable();
    const plaintext = JSON.stringify(config.secrets);
    let encrypted;
    try {
      encrypted = this.secretStorage.encryptString(plaintext);
      if (!Buffer.isBuffer(encrypted) || encrypted.length === 0
          || this.secretStorage.decryptString(encrypted) !== plaintext) {
        throw new Error('verification failed');
      }
    } catch {
      throw new Error('OS secret storage could not encrypt the configuration; configuration was not saved.');
    }
    const publicSettings = Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'secrets'));
    return { ...publicSettings, storageVersion: ENCRYPTED_CONFIG_VERSION, encryptedSecrets: encrypted.toString('base64') };
  }

  assertSecretStorageAvailable() {
    let available;
    let backend;
    try {
      available = typeof this.secretStorage.isEncryptionAvailable === 'function'
        && this.secretStorage.isEncryptionAvailable();
      if (typeof this.secretStorage.getSelectedStorageBackend === 'function') {
        backend = this.secretStorage.getSelectedStorageBackend();
      }
    } catch {
      throw new Error('OS secret storage is unavailable.');
    }
    if (!available) {
      throw new Error('OS secret storage is unavailable.');
    }
    if (backend === 'basic_text') {
      throw new Error('OS secret storage backend is not secure.');
    }
  }

  writeConfig(config) {
    const temporaryPath = `${this.filePath}.tmp-${randomUUID()}`;
    const contents = `${JSON.stringify(this.encodeConfig(config), null, 2)}\n`;
    try {
      this.fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.fs.writeFileSync(temporaryPath, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      this.fs.renameSync(temporaryPath, this.filePath);
      this.fs.chmodSync(this.filePath, 0o600);
    } catch {
      try {
        this.fs.unlinkSync(temporaryPath);
      } catch {
        // The temporary file may not have been created.
      }
      throw new Error(`Cannot save ${CONFIG_FILE_NAME}.`);
    }
  }
}

module.exports = {
  CONFIG_FILE_NAME,
  CONFIG_VERSION,
  ENCRYPTED_CONFIG_VERSION,
  ConfigStore,
  LOCAL_PROVIDERS,
  SECRET_KEYS,
  defaultConfig,
  normalizeConfig,
  publicConfig
};
