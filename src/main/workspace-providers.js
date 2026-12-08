'use strict';

const { homedir } = require('node:os');
const { CodexTransport, launchCodex } = require('./codex-transport');
const { initializeCodex } = require('./codex-chat');
const { resolveCli, runCli } = require('./local-agent-process');
const { NVIDIA_BASE_URL, DEFAULT_NVIDIA_MODEL, FEATURED_NVIDIA_MODELS } = require('./nvidia-chat');

const PROVIDERS = Object.freeze({ codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', nvidia: 'NVIDIA' });
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/+@-]{0,127}$/;
const EFFORT_ID = /^[a-z]{3,16}$/;
const CACHE_MS = 60_000;

function catalog(items, map) {
  const models = new Map();
  let defaultModel = null;
  for (const candidate of items) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { id, name, isDefault, efforts, defaultEffort } = map(candidate);
    if (typeof id !== 'string' || !MODEL_ID.test(id)) continue;
    if (isDefault) defaultModel ??= id;
    const label = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim() : '';
    const entry = { id, name: label.slice(0, 100) || id };
    if (Array.isArray(efforts) && efforts.length) {
      entry.efforts = efforts.filter(item => item && typeof item.id === 'string' && EFFORT_ID.test(item.id)).slice(0, 8);
      if (typeof defaultEffort === 'string' && entry.efforts.some(item => item.id === defaultEffort)) {
        entry.defaultEffort = defaultEffort;
      }
    }
    models.set(id, entry);
    if (models.size === 128) break;
  }
  return { models: [...models.values()], defaultModel };
}

async function codexCatalog(cwd, version, launch) {
  const transport = new CodexTransport(launch(cwd), () => {}, () => {}, { timeoutMs: 8_000 });
  try {
    const account = await initializeCodex(transport, version);
    if (!account?.account) return { status: 'login-required' };
    const items = [];
    let cursor = null;
    for (let page = 0; page < 4; page++) {
      const result = await transport.request('model/list', { cursor, limit: 100, includeHidden: false });
      if (!Array.isArray(result?.data)) return { status: 'unavailable' };
      items.push(...result.data.slice(0, 128 - items.length));
      cursor = result.nextCursor;
      if (typeof cursor !== 'string' || !cursor || items.length === 128) break;
    }
    return {
      status: 'ready',
      ...catalog(items, item => ({
        id: item.model || item.id,
        name: item.displayName,
        isDefault: item.isDefault === true,
        efforts: (Array.isArray(item.supportedReasoningEfforts) ? item.supportedReasoningEfforts : []).map(effort => ({
          id: typeof effort?.reasoningEffort === 'string' ? effort.reasoningEffort : null,
          description: typeof effort?.description === 'string' ? effort.description.slice(0, 200) : ''
        })),
        defaultEffort: typeof item.defaultReasoningEffort === 'string' ? item.defaultReasoningEffort : null
      }))
    };
  } finally { transport.close(); }
}

async function agyCatalog(cwd, executable, run) {
  const { code, output, errorOutput } = await run('agy', ['models'], cwd, executable);
  if (code !== 0) return {
    status: /not logged in|authentication required|login required|please (?:log|sign) in/i.test(output + '\n' + (errorOutput || '')) ? 'login-required' : 'unavailable'
  };
  const items = output.split(/\r?\n/).flatMap(line => {
    const [id, name] = line.trim().split('\t');
    return name ? [{ id, name }] : [];
  });
  const result = catalog(items, item => item);
  return { status: result.models.length ? 'ready' : 'unavailable', ...result };
}

// `opencode models` wypisuje po jednym identyfikatorze provider/model na linię.
async function opencodeCatalog(cwd, executable, run) {
  const { code, output, errorOutput } = await run('opencode', ['models'], cwd, executable);
  if (code !== 0) return {
    status: /not logged in|authentication required|login required|please (?:log|sign) in|unauthorized/i
      .test(output + '\n' + (errorOutput || '')) ? 'login-required' : 'unavailable'
  };
  const items = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(id => ({ id, name: id }));
  const result = catalog(items, item => item);
  return { status: result.models.length ? 'ready' : 'unavailable', ...result };
}

async function nvidiaCatalog(apiKey, baseUrl, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetchImpl(`${String(baseUrl || NVIDIA_BASE_URL).replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: controller.signal
    });
    if (response.status === 401 || response.status === 403) return { status: 'login-required' };
    if (!response.ok) return { status: 'unavailable' };
    const body = await response.json();
    const remote = Array.isArray(body?.data) ? body.data : [];
    const featuredLabels = new Map(FEATURED_NVIDIA_MODELS.map(item => [item.id, item.name]));
    const remoteIds = new Set(remote.map(item => item?.id).filter(id => typeof id === 'string'));
    const prioritized = FEATURED_NVIDIA_MODELS
      .filter(item => !remoteIds.size || remoteIds.has(item.id) || item.id === DEFAULT_NVIDIA_MODEL)
      .map(item => ({ id: item.id, name: item.name, isDefault: item.id === DEFAULT_NVIDIA_MODEL }));
    const rest = remote
      .filter(item => typeof item?.id === 'string' && !featuredLabels.has(item.id))
      .map(item => ({ id: item.id, name: item.id, isDefault: false }));
    const result = catalog([...prioritized, ...rest], item => item);
    return {
      status: result.models.length ? 'ready' : 'unavailable',
      ...result,
      defaultModel: result.defaultModel || result.models[0]?.id || null
    };
  } catch {
    return { status: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

class WorkspaceProviders {
  constructor({
    version, resolve = resolveCli, run = runCli, launchCodex: codex = launchCodex,
    getApiKey = null, fetchImpl = globalThis.fetch, nvidiaBaseUrl = NVIDIA_BASE_URL
  } = {}) {
    Object.assign(this, { version, resolve, run, codex, getApiKey, fetchImpl, nvidiaBaseUrl });
    this.cache = new Map();
    this.pending = new Map();
  }

  invalidate(id) {
    if (id) {
      this.cache.delete(id);
      this.pending.delete(id);
    } else {
      this.cache.clear();
      this.pending.clear();
    }
  }

  nvidiaKey() {
    if (typeof this.getApiKey !== 'function') return '';
    const value = this.getApiKey('nvidia');
    return typeof value === 'string' ? value.trim() : '';
  }

  inspect(id, refresh = false) {
    if (!Object.hasOwn(PROVIDERS, id)) throw Error('Nieznany dostawca czatu.');
    const running = this.pending.get(id);
    if (running) return running;
    const cached = this.cache.get(id);
    if (!refresh && cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
    const operation = this.detect(id).then(value => {
      this.cache.set(id, { at: Date.now(), value });
      return value;
    }).finally(() => this.pending.delete(id));
    this.pending.set(id, operation);
    return operation;
  }

  async detect(id) {
    if (id === 'nvidia') {
      const apiKey = this.nvidiaKey();
      const record = {
        id, name: PROVIDERS[id], installed: Boolean(apiKey), requiresApiKey: true,
        configured: Boolean(apiKey), version: apiKey ? 'API' : null,
        status: apiKey ? 'unavailable' : 'api-key-required', models: [], defaultModel: null
      };
      if (!apiKey) return record;
      const detected = await nvidiaCatalog(apiKey, this.nvidiaBaseUrl, this.fetchImpl);
      return { ...record, ...detected };
    }
    const record = { id, name: PROVIDERS[id], installed: false, version: null, status: 'missing', models: [], defaultModel: null };
    try {
      const executable = this.resolve(id);
      if (!executable) return record;
      record.installed = true;
      record.status = 'unavailable';
      const cwd = homedir();
      const { code, output } = await this.run(id, ['--version'], cwd, executable);
      if (code !== 0) return record;
      record.version = output.match(/\b\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?\b/)?.[0] || null;
      const detected = id === 'codex' ? await codexCatalog(cwd, this.version, this.codex)
        : id === 'agy' ? await agyCatalog(cwd, executable, this.run)
          : await opencodeCatalog(cwd, executable, this.run);
      return { ...record, ...detected };
    } catch { return record; }
  }

  localStatus(id) {
    if (id === 'nvidia') {
      const configured = Boolean(this.nvidiaKey());
      const cached = configured ? this.cache.get(id)?.value : null;
      return {
        id,
        name: PROVIDERS[id],
        installed: configured,
        requiresApiKey: true,
        configured,
        version: configured ? (cached?.version ?? 'API') : null,
        status: configured ? cached?.status : 'api-key-required'
      };
    }
    const installed = Boolean(this.resolve(id));
    const cached = installed ? this.cache.get(id)?.value : null;
    return {
      id,
      name: PROVIDERS[id],
      installed,
      version: cached?.version ?? null,
      status: installed ? cached?.status : 'missing'
    };
  }

  list(refresh) {
    return Promise.all(Object.keys(PROVIDERS).map(id => this.inspect(id, refresh)));
  }
}

module.exports = { WorkspaceProviders, PROVIDERS, MODEL_ID, EFFORT_ID };
