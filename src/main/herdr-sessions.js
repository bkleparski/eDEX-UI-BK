'use strict';

// Read-only Herdr agent list for this app's own Herdr profile (see
// herdrProfileName in src/main.js), backing window.herdrSessions.list().
//
// The only command run here is `herdr --session <profile> agent list`: the
// CLI answers from an already running server and fails with
// `server_not_running` otherwise, so nothing in this module can start a
// Herdr server, launch a worker or attach to one. A server that cannot be
// read is an error — an empty array is a real answer and stays [].

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const HERDR_LIST_TIMEOUT_MS = 3_000;
const HERDR_LIST_MAX_BUFFER = 512 * 1024;
const MAX_AGENTS = 256;
const MAX_JSON_LINES = 64;
const MAX_NAME_LENGTH = 128;
const MAX_AGENT_LENGTH = 64;
const MAX_CWD_LENGTH = 4_096;
const MAX_CODE_LENGTH = 64;
const SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const IDENTITY_PATTERN = /^[a-zA-Z0-9._:-]{1,256}$/;
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/;
const AGENT_STATUSES = new Set(['idle', 'working', 'blocked', 'done', 'unknown']);
// Herdr error codes that mean "there is no server to read from" rather than
// "the server answered and this read failed".
const UNAVAILABLE_CODES = /not_running|unavailable|refused|no_server|connect|socket/i;

const UNAVAILABLE = 'herdr_unavailable';
const READ_FAILED = 'herdr_read_failed';

// Rejections cross IPC as plain messages (Electron keeps no custom
// properties), so the code is also the message prefix — the renderer can
// tell an unavailable server from a failed read with a substring check.
class HerdrSessionsError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = 'HerdrSessionsError';
    this.code = code;
  }
}

function herdrExecutable() {
  const candidates = [
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(directory => path.join(directory, 'herdr')),
    '/opt/homebrew/bin/herdr', '/usr/local/bin/herdr'
  ];
  return candidates.find(candidate => {
    try { return fs.statSync(candidate).isFile() && fs.accessSync(candidate, fs.constants.X_OK) === undefined; }
    catch { return false; }
  }) || null;
}

// Server-reported text is displayed by the renderer: bound it and drop
// anything carrying control characters rather than passing it on.
function boundedText(value, maxLength) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) return null;
  return CONTROL_CHARACTERS.test(value) ? null : value;
}

// A single JSON line, but a banner or warning printed before it must not
// break the read — scan back over the last lines for the first object.
function parseJsonDocument(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  try {
    const value = JSON.parse(trimmed);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Not a single document — fall through to the line scan below.
  }
  const lines = trimmed.split('\n').slice(-MAX_JSON_LINES);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith('{')) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
      // Keep looking at earlier lines.
    }
  }
  return null;
}

// `{"id":…,"result":{"agents":[…],"type":"agent_list"}}` from the CLI;
// a bare `{"agents":[…]}` (the socket API shape) is accepted too.
function agentListFrom(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const nested = payload.result;
  const result = nested && typeof nested === 'object' && !Array.isArray(nested) ? nested : payload;
  if (result.type !== undefined && result.type !== 'agent_list') return null;
  return Array.isArray(result.agents) ? result.agents : null;
}

// A row without a usable pane/workspace identity cannot be addressed by the
// sidebar (attach, Wxx label, pane focus all key off those ids), so it is
// dropped instead of being shown as a worker nothing can open.
function normalizeAgent(agent) {
  if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return null;
  const paneId = agent.pane_id;
  const workspaceId = agent.workspace_id;
  if (typeof paneId !== 'string' || !IDENTITY_PATTERN.test(paneId)) return null;
  if (typeof workspaceId !== 'string' || !IDENTITY_PATTERN.test(workspaceId)) return null;
  return {
    name: boundedText(agent.name, MAX_NAME_LENGTH),
    agent: boundedText(agent.agent, MAX_AGENT_LENGTH),
    status: typeof agent.agent_status === 'string' && AGENT_STATUSES.has(agent.agent_status) ? agent.agent_status : 'unknown',
    cwd: boundedText(agent.cwd, MAX_CWD_LENGTH),
    paneId,
    workspaceId
  };
}

function herdrReportedError(error) {
  const code = boundedText(error?.code, MAX_CODE_LENGTH);
  const detail = code ? ` (${code})` : '';
  if (code && UNAVAILABLE_CODES.test(code)) {
    return new HerdrSessionsError(UNAVAILABLE, `Serwer Herdr profilu EBARTNET-UI jest niedostępny${detail}.`);
  }
  return new HerdrSessionsError(READ_FAILED, `Herdr odrzucił odczyt listy agentów${detail}.`);
}

function parseHerdrAgentList(text) {
  const payload = parseJsonDocument(text);
  if (!payload) throw new HerdrSessionsError(READ_FAILED, 'Odpowiedź Herdr nie jest czytelnym JSON.');
  if (payload.error !== undefined && payload.error !== null) throw herdrReportedError(payload.error);
  const agents = agentListFrom(payload);
  if (!agents) throw new HerdrSessionsError(READ_FAILED, 'Herdr nie zwrócił listy agentów.');
  if (agents.length > MAX_AGENTS) {
    throw new HerdrSessionsError(READ_FAILED, `Herdr zwrócił więcej niż ${MAX_AGENTS} agentów.`);
  }
  return agents.map(normalizeAgent).filter(Boolean);
}

// herdr reports `server_not_running` (and transport failures) as a JSON
// error object on stderr with a non-zero exit status.
function executionFailure(error) {
  if (error?.code === 'ENOENT') return new HerdrSessionsError(UNAVAILABLE, 'Nie znaleziono programu herdr.');
  if (error?.code === 'ETIMEDOUT' || (error?.killed === true && error?.signal === 'SIGKILL')) {
    return new HerdrSessionsError(UNAVAILABLE, 'Serwer Herdr nie odpowiedział w wyznaczonym czasie.');
  }
  const payload = parseJsonDocument(error?.stdout) || parseJsonDocument(error?.stderr);
  if (payload?.error) return herdrReportedError(payload.error);
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return new HerdrSessionsError(READ_FAILED, 'Odpowiedź Herdr przekroczyła dopuszczalny rozmiar.');
  }
  return new HerdrSessionsError(UNAVAILABLE, 'Nie udało się odczytać listy agentów z serwera Herdr.');
}

function createHerdrSessionsReader({
  profile,
  resolveExecutable = herdrExecutable,
  run = execFileAsync,
  timeoutMs = HERDR_LIST_TIMEOUT_MS
} = {}) {
  let inFlight = null;

  async function read() {
    let session;
    try {
      session = typeof profile === 'function' ? profile() : profile;
    } catch {
      throw new HerdrSessionsError(UNAVAILABLE, 'Nie udało się ustalić profilu Herdr.');
    }
    // The profile is derived from this app's userData path in main.js, never
    // from the renderer — and it still has to look like a session name
    // before it reaches argv.
    if (typeof session !== 'string' || !SESSION_PATTERN.test(session)) {
      throw new HerdrSessionsError(UNAVAILABLE, 'Nieprawidłowa nazwa profilu Herdr.');
    }
    const executable = resolveExecutable();
    if (!executable) throw new HerdrSessionsError(UNAVAILABLE, 'Nie znaleziono programu herdr.');
    let result;
    try {
      result = await run(executable, ['--session', session, 'agent', 'list'], {
        timeout: timeoutMs,
        maxBuffer: HERDR_LIST_MAX_BUFFER,
        encoding: 'utf8',
        killSignal: 'SIGKILL',
        windowsHide: true
      });
    } catch (error) {
      throw executionFailure(error);
    }
    return parseHerdrAgentList(result?.stdout);
  }

  return {
    // The sidebar polls; one read at a time keeps a slow server from
    // stacking up herdr processes.
    list() {
      inFlight ??= read().finally(() => { inFlight = null; });
      return inFlight;
    }
  };
}

module.exports = {
  HERDR_LIST_TIMEOUT_MS,
  HERDR_LIST_MAX_BUFFER,
  MAX_AGENTS,
  UNAVAILABLE,
  READ_FAILED,
  HerdrSessionsError,
  herdrExecutable,
  parseHerdrAgentList,
  createHerdrSessionsReader
};
