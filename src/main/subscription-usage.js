'use strict';

const { execFile } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { CodexTransport, launchCodex } = require('./codex-transport');
const { launchCli } = require('./local-agent-process');

const runFile = promisify(execFile);
const AGY_TIMEOUT_MS = 15_000;
const CLAUDE_TIMEOUT_MS = 15_000;
const CLAUDE_USAGE_ARGS = [
  '--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--verbose', '--no-session-persistence',
  '--safe-mode', '--restricted', '--strict-mcp-config', '--disable-slash-commands',
  '--no-chrome', '--tools', '', '--permission-mode', 'dontAsk', '--permission-prompts', 'none'
];
const READ_INTERVAL_MS = 5 * 60_000;
const STALE_AFTER_MS = 2 * READ_INTERVAL_MS;
const CODEX_WINDOWS = new Map([[10_080, 'weekly'], [300, 'fiveHour']]);
const AGY_WINDOWS = new Map([['weekly', 'weekly'], ['5h', 'fiveHour']]);
const AGY_TSV_WINDOWS = new Map([
  ['Weekly Limit Remaining', 'weekly'],
  ['Five Hour Limit Remaining', 'fiveHour']
]);

function validPercent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function resetTimestamp(value) {
  return Number.isFinite(value) && value > 0 && value <= 8.64e15 ? value : null;
}

function parseCodexUsage(result) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const group = { name: 'Codex' };
  for (const window of [limits?.primary, limits?.secondary]) {
    const key = CODEX_WINDOWS.get(window?.windowDurationMins);
    if (key && validPercent(window.usedPercent)) {
      group[key] = { remaining: 100 - window.usedPercent, resetsAt: resetTimestamp(window.resetsAt * 1000) };
    }
  }
  return group.weekly || group.fiveHour ? [group] : [];
}

function agyGroup(name, buckets) {
  const label = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').slice(0, 100) : '';
  if (!label || !Object.keys(buckets).length) return null;
  return { name: label, gemini: /^gemini\b/i.test(label), ...buckets };
}

function readAgyBucket(value, reset, disabled) {
  const resetsAt = resetTimestamp(Date.parse(typeof reset === 'string' ? reset : ''));
  if (disabled) return { disabled: true, resetsAt };
  return validPercent(value) ? { remaining: value, resetsAt } : null;
}

function parseAgyTsv(response) {
  if (typeof response !== 'string') return [];
  const groups = new Map();
  for (const line of response.split(/\r?\n/)) {
    const [name, bucket, value, reset] = line.split('\t').map(field => field.trim());
    const key = AGY_TSV_WINDOWS.get(bucket);
    if (!name || !key) continue;
    const percent = /^(\d+(?:\.\d+)?)%$/.exec(value);
    const limit = readAgyBucket(percent ? Number(percent[1]) : null, reset, value === 'disabled');
    if (!limit) continue;
    if (!groups.has(name)) groups.set(name, {});
    groups.get(name)[key] = limit;
  }
  return [...groups].map(([name, buckets]) => agyGroup(name, buckets)).filter(Boolean);
}

function parseAgyUsage(result) {
  if (typeof result?.status === 'string' && result.status.toUpperCase() !== 'SUCCESS') return [];
  const groups = result?.command?.data?.groups;
  if (Array.isArray(groups)) {
    const parsed = groups.flatMap(group => {
      if (!Array.isArray(group?.buckets)) return [];
      const buckets = {};
      for (const bucket of group.buckets) {
        const key = AGY_WINDOWS.get(bucket?.window);
        if (!key) continue;
        const percent = Number.isFinite(bucket.remaining_fraction) ? bucket.remaining_fraction * 100 : null;
        const limit = readAgyBucket(percent, bucket.reset_time, bucket.disabled === true);
        if (limit) buckets[key] = limit;
      }
      return agyGroup(group.name, buckets) ?? [];
    });
    if (parsed.length) return parsed;
  }
  return parseAgyTsv(result?.response);
}

function readClaudeBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const used = validPercent(bucket.utilization_precise)
    ? bucket.utilization_precise
    : (validPercent(bucket.utilization) ? bucket.utilization : null);
  if (used === null) return null;
  const resetsAt = typeof bucket.resets_at === 'string'
    ? resetTimestamp(Date.parse(bucket.resets_at))
    : resetTimestamp(bucket.resets_at * 1000);
  return { remaining: 100 - used, resetsAt };
}

function parseClaudeUsage(result) {
  if (result?.rate_limits_available === false) return [];
  const limits = result?.rate_limits;
  if (!limits || typeof limits !== 'object') return [];
  const group = { name: 'Claude' };
  const weekly = readClaudeBucket(limits.seven_day);
  const fiveHour = readClaudeBucket(limits.five_hour);
  if (weekly) group.weekly = weekly;
  if (fiveHour) group.fiveHour = fiveHour;
  const groups = group.weekly || group.fiveHour ? [group] : [];
  for (const [key, label] of [['seven_day_sonnet', 'Sonnet'], ['seven_day_opus', 'Opus']]) {
    const modelWeekly = readClaudeBucket(limits[key]);
    if (modelWeekly) groups.push({ name: label, weekly: modelWeekly });
  }
  return groups;
}

async function readClaudeUsage(launch = launchCli) {
  const transport = new CodexTransport(launch('claude', CLAUDE_USAGE_ARGS, homedir()), () => {}, () => {}, {
    label: 'Claude Code',
    envelope: (id, method, params) => ({
      type: 'control_request', request_id: String(id), request: { subtype: method, ...params }
    }),
    decode: event => event.type === 'control_response' ? {
      id: Number(event.response?.request_id),
      result: event.response?.response,
      error: event.response?.subtype !== 'success'
    } : { method: 'claude/event', params: event }
  });
  try {
    await transport.request('initialize', { hooks: null }, CLAUDE_TIMEOUT_MS);
    return parseClaudeUsage(await transport.request('get_usage', {}, CLAUDE_TIMEOUT_MS));
  } finally {
    transport.close();
  }
}

async function readCodexUsage(version) {
  const transport = new CodexTransport(launchCodex(homedir()), () => {}, () => {});
  try {
    await transport.request('initialize', {
      clientInfo: { name: 'ebartnet_usage', title: 'EBARTNET-UI', version },
      capabilities: { experimentalApi: true }
    });
    transport.write({ method: 'initialized' });
    return parseCodexUsage(await transport.request('account/rateLimits/read'));
  } finally {
    transport.close();
  }
}

async function readAgyUsage() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:HOME|USER|USERPROFILE|LOGNAME|TMPDIR|TEMP|TMP|SYSTEMROOT|APPDATA|LOCALAPPDATA|LANG|LC_\w+|XDG_CONFIG_HOME|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(key)));
  const directories = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(homedir(), '.local', 'bin'), path.join(homedir(), 'bin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'
  ].filter(directory => path.isAbsolute(directory));
  env.PATH = [...new Set(directories)].join(path.delimiter);
  const { stdout } = await runFile(process.platform === 'win32' ? 'agy.exe' : 'agy', ['usage', '--json'], {
    cwd: homedir(), env, timeout: AGY_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 512 * 1024, windowsHide: true
  });
  return parseAgyUsage(JSON.parse(stdout));
}

function parseOpenCodeUsage(result) {
  const group = { name: 'OpenCode Go' };
  for (const [source, target] of [['rolling', 'fiveHour'], ['weekly', 'weekly'], ['monthly', 'monthly']]) {
    const meter = result?.usage?.[source];
    if (!validPercent(meter?.percent)) continue;
    group[target] = {
      remaining: meter.status === 'rate-limited' ? 0 : 100 - meter.percent,
      resetsAt: resetTimestamp(Date.parse(meter.resetsAt))
    };
  }
  return group.weekly || group.fiveHour || group.monthly ? [group] : [];
}

async function cliGoKey() {
  const dataRoot = process.env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share');
  try {
    const auth = JSON.parse(process.env.OPENCODE_AUTH_CONTENT || await readFile(path.join(dataRoot, 'opencode', 'auth.json'), 'utf8'));
    const entry = auth?.['opencode-go'];
    if (entry?.type === 'api' && entry.key) return entry.key;
  } catch { /* The CLI can also take its key from the environment. */ }
  return process.env.OPENCODE_API_KEY;
}

function fetchGoUsage(key) {
  return fetch('https://opencode.ai/inference/go/v1/usage', {
    headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(10000)
  });
}

async function readOpenCodeUsage(configuredKey) {
  const key = configuredKey || await cliGoKey();
  if (!key) return [{ name: 'OpenCode Go', account: 'unconfigured' }];
  let response = await fetchGoUsage(key);
  if (configuredKey && response.status === 401) {
    const fallback = await cliGoKey();
    if (fallback && fallback !== key) response = await fetchGoUsage(fallback);
  }
  if (response.status === 401) return [{ name: 'OpenCode Go', account: 'invalid-key' }];
  if (response.status === 403) return [{ name: 'OpenCode Go', account: 'no-entitlement' }];
  if (!response.ok) return [];
  return parseOpenCodeUsage(await response.json());
}

const GROK_USAGE_STATES = new Map([
  ['managedByTeam', 'grok-team'],
  ['apiKey', 'grok-api-key'],
  ['modelEndpoint', 'grok-endpoint'],
  ['selfMetered', 'grok-self-metered'],
  ['noBillingData', 'grok-no-billing']
]);

function grokAccount(account) {
  return [{ name: 'Grok', account }];
}

function parseGrokUsage(result) {
  const account = GROK_USAGE_STATES.get(result?.status);
  if (account) return grokAccount(account);
  if (result?.status !== 'ok') return [];

  // Grok 2.0.9 serializes one tagged UsageLimit, with an explicit period.
  const group = { name: 'Grok' };
  const plan = typeof result.plan === 'string' ? result.plan.trim() : '';
  if (/^[\p{L}][\p{L}\d .()+-]{0,47}$/u.test(plan)) group.plan = plan;
  if (result.partialFailure) group.partial = true;
  if (result.period === 'weekly' || result.period === 'monthly') {
    const limit = {};
    if (validPercent(result.usedPercent)) limit.remaining = 100 - result.usedPercent;
    // The CLI's resetsAt is separate from the daemon's internal resetsAtMs.
    if (typeof result.resetsAt === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(result.resetsAt)) {
      const resetsAt = resetTimestamp(Date.parse(result.resetsAt));
      if (resetsAt !== null) limit.resetsAt = resetsAt;
    }
    if (Object.keys(limit).length) group[result.period] = limit;
  }
  return [group];
}

async function readGrokUsage(run = runFile) {
  try {
    const { stdout } = await run(path.join(homedir(), '.local', 'bin', 'grok'), ['usage', '--json'], {
      cwd: homedir(), timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024
    });
    if (/^Usage limits are managed by your team\.$/m.test(stdout.trim())) return grokAccount('grok-team');
    return parseGrokUsage(JSON.parse(stdout));
  } catch (error) {
    if (error?.code === 'ENOENT') return grokAccount('grok-not-installed');
    if (error?.code !== 1) return [];
    const diagnostic = error.stderr || '';
    if (/^(?:Error:\s*)?Not signed in\b/m.test(diagnostic)) return grokAccount('grok-signed-out');
    if (diagnostic.includes("can't show your plan's usage here yet. Run /usage inside grok instead.")) {
      return grokAccount('grok-shell-route');
    }
    if (diagnostic.includes("background service can't report usage yet")) return grokAccount('grok-old-service');
    return [];
  }
}

function createUsageReader(read, now = Date.now) {
  let lastAttempt = -Infinity;
  let cache = null;
  let failed = false;
  let inFlight;

  function snapshot() {
    if (!cache) return null;
    const expired = cache.groups.some(group => [group.weekly, group.fiveHour, group.monthly].some(
      limit => limit?.resetsAt && limit.resetsAt <= now()
    ));
    return { ...cache, stale: failed || expired || now() - cache.readAt >= STALE_AFTER_MS };
  }

  return async (visible) => {
    if (!visible) return snapshot();
    if (!inFlight && now() - lastAttempt >= READ_INTERVAL_MS) {
      lastAttempt = now();
      inFlight = Promise.resolve().then(read).then(groups => {
        if (!groups.length) throw Error('Brak limitów w odpowiedzi CLI.');
        cache = { groups, readAt: now() };
        failed = false;
      }).catch(() => {
        // CLI output/errors may contain private account information.
        failed = true;
      }).finally(() => { inFlight = null; });
    }
    await inFlight;
    return snapshot();
  };
}

module.exports = {
  createUsageReader, parseAgyUsage, parseClaudeUsage, parseCodexUsage, parseGrokUsage, parseOpenCodeUsage,
  readAgyUsage, readClaudeUsage, readCodexUsage, readGrokUsage, readOpenCodeUsage
};
