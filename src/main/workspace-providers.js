'use strict';

const { homedir } = require('node:os');
const { CodexTransport, launchCodex } = require('./codex-transport');
const { initializeCodex } = require('./codex-chat');
const { initializeClaude, openClaude } = require('./claude-chat');
const { launchCli, resolveCli, runCli } = require('./local-agent-process');

const PROVIDERS = Object.freeze({ codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' });
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/+@-]{0,127}$/;
const CACHE_MS = 60_000;

function catalog(items, map) {
  const models = new Map();
  let defaultModel = null;
  for (const candidate of items) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { id, name, isDefault } = map(candidate);
    if (typeof id !== 'string' || !MODEL_ID.test(id)) continue;
    if (isDefault) defaultModel ??= id;
    const label = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim() : '';
    models.set(id, { id, name: label.slice(0, 100) || id });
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
      ...catalog(items, item => ({ id: item.model || item.id, name: item.displayName, isDefault: item.isDefault === true }))
    };
  } finally { transport.close(); }
}

async function claudeCatalog(cwd, executable, run, launch = launchCli) {
  const auth = await run('claude', ['auth', 'status'], cwd, executable);
  const { loggedIn } = JSON.parse(auth.output);
  if (loggedIn === false) return { status: 'login-required' };
  if (loggedIn !== true || auth.code !== 0) return { status: 'unavailable' };
  const transport = openClaude(cwd, null, () => {}, () => {}, (id, args, dir) => launch(id, args, dir, executable));
  try {
    const result = await initializeClaude(transport);
    if (!Array.isArray(result?.models)) return { status: 'unavailable' };
    return {
      status: 'ready',
      ...catalog(result.models, item => ({ id: item.value, name: item.displayName, isDefault: item.value === 'default' }))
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

class WorkspaceProviders {
  constructor({ version, resolve = resolveCli, run = runCli, launchCodex: codex = launchCodex, launch } = {}) {
    Object.assign(this, { version, resolve, run, codex, launch });
    this.cache = new Map();
    this.pending = new Map();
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
        : id === 'claude' ? await claudeCatalog(cwd, executable, this.run, this.launch)
          : await agyCatalog(cwd, executable, this.run);
      return { ...record, ...detected };
    } catch { return record; }
  }

  localStatus(id) {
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

module.exports = { WorkspaceProviders, PROVIDERS, MODEL_ID };
