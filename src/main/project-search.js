'use strict';

// Wyszukiwanie tekstu w projekcie (tylko odczyt). Katalog = git toplevel
// bieżącego cwd sesji, poza repo - samo cwd. Silnik: rg (--json), a gdy go
// nie ma w PATH - `git grep` w repo; poza repo bez rg czytelny komunikat.
// Zapytanie zawsze idzie po `-e` (nigdy jako opcja), execFile bez shella.

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readProjectFile, sameFile, STALE_RESULT } = require('./project-file-preview');
const { execFile } = require('node:child_process');
const { repository } = require('./git-status');

const LIMITS = Object.freeze({
  matches: 500,
  files: 200,
  perFile: 50,
  columns: 300,
  queryLength: 200,
  rangesPerLine: 50,
  timeoutMs: 5000,
  maxBuffer: 8 * 1024 * 1024
});

function validateQuery(query) {
  if (typeof query !== 'string' || query.length < 1 || query.length > LIMITS.queryLength) {
    return `Zapytanie musi mieć od 1 do ${LIMITS.queryLength} znaków.`;
  }
  if (/\p{Cc}/u.test(query)) return 'Zapytanie nie może zawierać znaków sterujących.';
  return null;
}

function normalizeOptions(options = {}) {
  return {
    caseSensitive: options?.caseSensitive === true,
    wholeWord: options?.wholeWord === true,
    regex: options?.regex === true
  };
}

function rgArgs(query, options) {
  const { caseSensitive, wholeWord, regex } = normalizeOptions(options);
  return [
    '--json', '--line-number', '--no-config', '--hidden', '--glob', '!.git',
    '--max-columns', String(LIMITS.columns), '--max-count', String(LIMITS.perFile), '--max-filesize', '1M',
    caseSensitive ? '--case-sensitive' : '--ignore-case',
    ...(wholeWord ? ['--word-regexp'] : []),
    ...(regex ? [] : ['--fixed-strings']),
    '-e', query, '--', '.'
  ];
}

function gitGrepArgs(query, options) {
  const { caseSensitive, wholeWord, regex } = normalizeOptions(options);
  return [
    '--no-pager', '-c', 'core.fsmonitor=false', 'grep', '-n', '-I', '--no-color', '-z',
    ...(caseSensitive ? [] : ['-i']),
    ...(wholeWord ? ['-w'] : []),
    regex ? '-E' : '-F',
    '-e', query, '--'
  ];
}

// Ścieżka wyniku musi zostać w katalogu wyszukiwania (bez '..' i ścieżek
// absolutnych); zwraca ścieżkę względną albo null.
function safeRelative(root, file) {
  if (typeof file !== 'string' || !file || file.includes('\0') || path.isAbsolute(file)) return null;
  const rel = path.relative(root, path.resolve(root, file));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
  return rel;
}

function decodeRgText(value) {
  if (typeof value?.text === 'string') return Buffer.from(value.text, 'utf8');
  if (typeof value?.bytes === 'string') return Buffer.from(value.bytes, 'base64');
  return null;
}

function trimEol(text) {
  return text.replace(/\r?\n$/, '');
}

// rg podaje zakresy w bajtach UTF-8 linii; renderer potrzebuje indeksów znaków JS.
function* parseRgJson(output) {
  for (const line of output.toString().split('\n')) {
    if (!line.startsWith('{')) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message?.type !== 'match') continue;
    const data = message.data;
    const file = decodeRgText(data?.path);
    const raw = decodeRgText(data?.lines);
    if (!file || !raw || !Number.isInteger(data.line_number) || data.line_number < 1) continue;
    // A non-UTF-8 path must not resolve to a different file via U+FFFD.
    let name;
    try { name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file); } catch { continue; }
    const toChars = offset => raw.subarray(0, offset).toString('utf8').length;
    const text = trimEol(raw.toString('utf8'));
    const ranges = (Array.isArray(data.submatches) ? data.submatches : [])
      .filter(sub => Number.isInteger(sub?.start) && Number.isInteger(sub?.end) && sub.end >= sub.start)
      .map(sub => [toChars(sub.start), Math.min(toChars(sub.end), text.length)])
      .filter(([start, end]) => end > start);
    yield { file: name, line: data.line_number, text, ranges };
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

// Podświetlenie dla git grep liczone w JS. Dla trybu regex to przybliżenie
// (ERE git vs RegExp JS) - przy niezgodnej składni po prostu brak podświetlenia.
function createMatcher(query, options) {
  const { caseSensitive, wholeWord, regex } = normalizeOptions(options);
  const source = regex ? query : escapeRegExp(query);
  const attempts = [
    [wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source, 'gu'],
    [wholeWord ? `(?<!\\w)(?:${source})(?!\\w)` : source, 'g']
  ];
  for (const [pattern, flags] of attempts) {
    try { return new RegExp(pattern, flags + (caseSensitive ? '' : 'i')); } catch { /* następna próba */ }
  }
  return null;
}

function findRanges(matcher, text) {
  if (!matcher) return [];
  const ranges = [];
  matcher.lastIndex = 0;
  let match;
  while (ranges.length < LIMITS.rangesPerLine && (match = matcher.exec(text))) {
    if (match[0].length === 0) { matcher.lastIndex += 1; continue; }
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

// Format `git grep -n -z`: ścieżka\0numer\0treść\n. Ostatni niepełny rekord
// (obcięty bufor/timeout) jest pomijany.
function* parseGitGrep(output, matcher) {
  const bytes = Buffer.isBuffer(output) ? output : Buffer.from(output);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let position = 0;
  while (position < bytes.length) {
    const pathEnd = bytes.indexOf('\0', position);
    if (pathEnd < 0) return;
    const numberEnd = bytes.indexOf('\0', pathEnd + 1);
    if (numberEnd < 0) return;
    const lineEnd = bytes.indexOf('\n', numberEnd + 1);
    if (lineEnd < 0) return;
    const fileBytes = bytes.subarray(position, pathEnd);
    position = lineEnd + 1;
    let file;
    try { file = decoder.decode(fileBytes); } catch { continue; }
    const line = Number(bytes.toString('utf8', pathEnd + 1, numberEnd));
    const text = bytes.toString('utf8', numberEnd + 1, lineEnd).replace(/\r$/, '');
    if (!Number.isInteger(line) || line < 1) continue;
    yield { file, line, text, ranges: findRanges(matcher, text) };
  }
}

// Długie linie (np. zminifikowane pliki) przycinane do okna wokół pierwszego trafienia.
function clipLine(text, ranges) {
  if (text.length <= LIMITS.columns) return { text, ranges };
  const start = Math.max(0, Math.min((ranges[0]?.[0] ?? 0) - 40, text.length - LIMITS.columns));
  const end = start + LIMITS.columns;
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const shift = prefix.length - start;
  return {
    text: prefix + text.slice(start, end) + suffix,
    ranges: ranges
      .filter(([from, to]) => to > start && from < end)
      .map(([from, to]) => [Math.max(from, start) + shift, Math.min(to, end) + shift])
  };
}

function collect(records, root) {
  const files = new Map();
  let total = 0;
  let truncated = false;
  for (const record of records) {
    const rel = safeRelative(root, record.file);
    if (!rel) continue;
    let entry = files.get(rel);
    if (!entry) {
      if (files.size >= LIMITS.files) { truncated = true; continue; }
      entry = { path: rel, absolutePath: path.join(root, rel), matches: [], limited: false };
      files.set(rel, entry);
    }
    if (entry.matches.length >= LIMITS.perFile) { entry.limited = true; continue; }
    if (total >= LIMITS.matches) { truncated = true; break; }
    const clipped = clipLine(record.text, record.ranges);
    entry.matches.push({ line: record.line, ...clipped, ...(clipped.text !== record.text ? { clipped: true } : {}) });
    total += 1;
  }
  for (const entry of files.values()) {
    if (entry.matches.length >= LIMITS.perFile) entry.limited = true;
  }
  const list = [...files.values()].filter(entry => entry.matches.length)
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: list, total, fileCount: list.length, truncated };
}

function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|git_|ripgrep_)/i.test(key)));
}

function run(command, args, cwd, signal) {
  return new Promise(resolve => {
    execFile(command, args, {
      cwd, env: cleanEnv(), signal, timeout: LIMITS.timeoutMs, maxBuffer: LIMITS.maxBuffer,
      encoding: 'buffer', windowsHide: true
    }, (error, stdout, stderr) => {
      resolve({ error, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0), stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.alloc(0) });
    });
  });
}

// rg/git piszą błąd na kilku liniach (np. "regex parse error:" ... "error: unclosed group").
function errorSummary(buffer) {
  const lines = buffer.toString('utf8').split('\n').map(line => line.trim()).filter(Boolean);
  const summary = lines.length > 1 ? `${lines[0]} ${lines.at(-1)}` : lines[0] || '';
  return summary.slice(0, 240);
}

// Zamienia wynik procesu na odpowiedź. Kod 1 = brak trafień (rg i git grep);
// przy przekroczeniu bufora/czasu zwraca częściowe wyniki z flagą obcięcia.
function interpret(execution, engine, root, parse) {
  const { error } = execution;
  if (error?.name === 'AbortError') return { status: 'cancelled' };
  let reason = null;
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reason = 'buffer';
  else if (error?.killed) reason = 'timeout';
  const result = collect(parse(execution.stdout), root);
  if (error && !reason && error.code !== 1 && result.total === 0) {
    return { status: 'error', engine, root, message: errorSummary(execution.stderr) || `${engine} zakończył się błędem (${error.code}).` };
  }
  if (reason) result.truncated = true;
  return { status: 'ok', engine, root, ...result, reason: reason || (result.truncated ? 'limit' : null) };
}

async function resolveRoot(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  try {
    const physicalCwd = await fs.promises.realpath(cwd);
    if (!(await fs.promises.stat(physicalCwd)).isDirectory()) return null;
    const repo = await repository(physicalCwd).catch(() => null);
    const root = repo ? await fs.promises.realpath(repo) : physicalCwd;
    return { root, repo: Boolean(repo), info: await fs.promises.stat(root, { bigint: true }) };
  } catch {
    return null;
  }
}

// Aplikacja uruchomiona z Findera/Docka dostaje okrojony PATH (bez Homebrew),
// więc poza PATH sprawdzamy typowe lokalizacje ripgrepa.
const RG_FALLBACK_PATHS = ['/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg'];

function defaultRgCommand({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  if (platform === 'win32') return 'rg';
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  if (dirs.some((dir) => exists(path.join(dir, 'rg')))) return 'rg';
  return RG_FALLBACK_PATHS.find((candidate) => exists(candidate)) || 'rg';
}

function createProjectSearch({ rgCommand = defaultRgCommand(), gitCommand = 'git' } = {}) {
  let current = null;
  let latest = null;

  function cancel() {
    current?.abort();
    current = null;
    latest = null;
  }

  function remember(result, sessionId, rootInfo) {
    if (result.status !== 'ok' || !sessionId) return result;
    latest = { id: randomUUID(), root: result.root, rootInfo, sessionId, files: new Set(result.files.map(file => file.path)) };
    return { ...result, id: latest.id };
  }

  async function search(cwd, query, options = {}, sessionId) {
    cancel();
    const problem = validateQuery(query);
    if (problem) return { status: 'invalid', message: problem };
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    try {
      const target = await resolveRoot(await cwd);
      if (signal.aborted) return { status: 'cancelled' };
      if (!target) return { status: 'error', message: 'Brak katalogu roboczego aktywnej sesji.' };
      const { root, info } = target;
      const viaRg = await run(rgCommand, rgArgs(query, options), root, signal);
      if (signal.aborted) return { status: 'cancelled' };
      if (viaRg.error?.code !== 'ENOENT') return remember(interpret(viaRg, 'rg', root, parseRgJson), sessionId, info);
      if (!target.repo) {
        return { status: 'unavailable', root, message: 'Brak rg (ripgrep) w PATH - poza repozytorium Git wyszukiwanie wymaga rg.' };
      }
      const matcher = createMatcher(query, options);
      const viaGit = await run(gitCommand, gitGrepArgs(query, options), root, signal);
      if (signal.aborted) return { status: 'cancelled' };
      return remember(interpret(viaGit, 'git grep', root, output => parseGitGrep(output, matcher)), sessionId, info);
    } finally {
      if (current === controller) current = null;
    }
  }

  async function preview(cwd, sessionId, id, file) {
    const result = latest;
    if (!result || result.id !== id || result.sessionId !== sessionId || !result.files.has(file)) return STALE_RESULT;
    const target = await resolveRoot(await cwd);
    if (result !== latest || target?.root !== result.root || !sameFile(result.rootInfo, target.info)) return STALE_RESULT;
    const preview = await readProjectFile(target.root, file, result.rootInfo);
    return result === latest ? preview : STALE_RESULT;
  }

  return Object.freeze({ search, cancel, preview });
}

module.exports = {
  LIMITS, createProjectSearch, defaultRgCommand, validateQuery, rgArgs, gitGrepArgs, parseRgJson, parseGitGrep,
  createMatcher, findRanges, clipLine, collect, safeRelative
};
