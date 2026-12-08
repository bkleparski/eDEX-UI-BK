'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const BYTE_LIMIT = 200 * 1024;

function git(cwd, args, maxBuffer = 16 * 1024 * 1024, timeout = 3000) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|git_)/i.test(key)));
  return exec('git', ['--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }, timeout, maxBuffer, encoding: 'buffer'
  });
}

function parseStatus(data) {
  const result = { branch: '', upstream: null, ahead: 0, behind: 0, files: [], more: 0 };
  const records = data.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith('# branch.')) {
      const [, key, value] = /^# branch\.(\S+) (.*)$/s.exec(record);
      if (key === 'head') result.branch = value;
      if (key === 'upstream') result.upstream = value;
      if (key === 'ab') [result.ahead, result.behind] = value.split(' ').map(n => Math.abs(Number(n)));
      continue;
    }
    const fields = { '1': 8, '2': 9, u: 10, '?': 1 }[record[0]];
    if (!fields) continue;
    const name = record.split(' ').slice(fields).join(' ');
    const original = record[0] === '2' ? records[++i] : null;
    if (result.files.length === 2000) { result.more++; continue; }
    result.files.push({ name, original, type: record[0], xy: record.split(' ')[1].slice(0, 2) });
  }
  return result;
}

function relativeFile(root, name) {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.split(path.sep).includes('..')) throw Error('Niepoprawna ścieżka');
  const rel = path.relative(root, path.resolve(root, name));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Plik poza repozytorium');
  return rel;
}

function clip(buffer, overflow = false) {
  const lines = buffer.subarray(0, BYTE_LIMIT).toString('utf8').split('\n');
  return { text: lines.slice(0, 5000).join('\n'), truncated: overflow || buffer.length > BYTE_LIMIT || lines.length > 5000 };
}

async function repository(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  try { return (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.toString().replace(/\n$/, ''); }
  catch (error) {
    if (error.stderr?.toString().includes('not a git repository')) return null;
    throw error;
  }
}

const diffArgs = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
async function status(cwd) {
  const root = await repository(cwd);
  if (!root) return { root: null };
  const [changes, stat] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
    git(root, [...diffArgs, '--stat'])
  ]);
  return { root, ...parseStatus(changes.stdout.toString()), stat: clip(stat.stdout).text };
}

async function diff(cwd, name, cached) {
  const root = await repository(cwd);
  if (!root || typeof cached !== 'boolean') throw Error('Niepoprawne żądanie diff');
  const file = relativeFile(root, name);
  try {
    return clip((await git(root, [...diffArgs, ...(cached ? ['--cached'] : []), '--', file], BYTE_LIMIT + 1)).stdout);
  } catch (error) {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && error.stdout?.length >= BYTE_LIMIT) return clip(error.stdout, true);
    throw error;
  }
}

const MAX_MESSAGE = 2_000;

function validMessage(message) {
  if (typeof message !== 'string') throw Error('Nieprawidłowa treść commita');
  const text = message.replace(/\s+$/, '');
  if (!text.trim() || text.length > MAX_MESSAGE || text.includes('\0')) throw Error('Nieprawidłowa treść commita');
  return text;
}

function safeGitFailure(error, action) {
  const output = error.stderr?.toString() || error.message || '';
  const clean = output
    .replace(/((?:https?|ssh|git):\/\/)[^\s/@]+@/gi, '$1[credentials]@')
    .replace(/([?&](?:access_token|token|password|passwd|key)=)[^&\s]+/gi, '$1[redacted]');
  throw Error(action + ': ' + (clean.trim() || 'operacja Git nie powiodła się'));
}

async function syncTarget(root, state) {
  const separator = state.upstream.indexOf('/');
  if (separator <= 0 || separator === state.upstream.length - 1) {
    throw Error('Upstream nie wskazuje remote i gałęzi zdalnej');
  }
  const remote = state.upstream.slice(0, separator);
  const branch = state.upstream.slice(separator + 1);
  await git(root, ['check-ref-format', 'refs/heads/' + branch]);
  const mirror = await git(root, ['config', '--bool', '--get', 'remote.' + remote + '.mirror']).then(
    result => result.stdout.toString().trim() === 'true', error => error.code === 1 ? false : Promise.reject(error)
  );
  if (mirror) throw Error('Remote mirror jest zablokowany dla synchronizacji z Source Control');
  return { remote, branch };
}

function stagedState(parsed) {
  return {
    staged: parsed.files.filter(f => '12'.includes(f.type) && f.xy[0] !== '.' && f.xy[0] !== '?'),
    conflicts: parsed.files.filter(f => f.type === 'u')
  };
}

async function stage(cwd, name) {
  const root = await repository(cwd);
  if (!root) throw Error('Brak repozytorium');
  const file = relativeFile(root, name);
  await git(root, ['add', '--', file]);
  return { root, file };
}

async function unstage(cwd, name) {
  const root = await repository(cwd);
  if (!root) throw Error('Brak repozytorium');
  const file = relativeFile(root, name);
  try {
    await git(root, ['restore', '--staged', '--', file]);
  } catch (error) {
    // An unborn HEAD has nothing to restore from; drop the index entry instead.
    const hasHead = await git(root, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false);
    if (hasHead) throw error;
    await git(root, ['rm', '--cached', '-q', '--', file]);
  }
  return { root, file };
}

// What a commit would contain right now: target branch, staged files, diff
// stat and the reasons a commit is refused.
async function commitPreview(cwd) {
  const root = await repository(cwd);
  if (!root) throw Error('Brak repozytorium');
  const changes = await git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  const parsed = parseStatus(changes.stdout.toString());
  const { staged, conflicts } = stagedState(parsed);
  const stat = clip((await git(root, [...diffArgs, '--cached', '--stat'])).stdout).text;
  return {
    root,
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    detached: parsed.branch === '(detached)',
    staged: staged.map(f => ({ name: f.name, original: f.original, status: f.xy[0] })),
    conflicts: conflicts.map(f => f.name),
    stat
  };
}

async function commit(cwd, message) {
  const root = await repository(cwd);
  if (!root) throw Error('Brak repozytorium');
  const text = validMessage(message);
  const preview = await commitPreview(cwd);
  if (preview.detached) throw Error('Commit w odłączonej głowicy (detached HEAD) jest zablokowany');
  if (preview.conflicts.length) throw Error('Repo ma nierozwiązane konflikty');
  if (!preview.staged.length) throw Error('Brak przygotowanych zmian do commita');
  await git(root, ['commit', '-m', text]);
  const hash = (await git(root, ['rev-parse', '--short', 'HEAD'])).stdout.toString().trim();
  return { root, branch: preview.branch, hash, files: preview.staged.length };
}

async function syncPreview(cwd) {
  const state = await status(cwd);
  if (!state.root) throw Error('Brak repozytorium');
  if (!state.upstream) throw Error('Bieżąca gałąź nie ma skonfigurowanej gałęzi remote');
  const [head, upstreamHead] = await Promise.all([
    git(state.root, ['rev-parse', 'HEAD']),
    git(state.root, ['rev-parse', '--verify', state.upstream])
  ]);
  return {
    root: state.root, branch: state.branch, upstream: state.upstream,
    ahead: state.ahead, behind: state.behind, files: state.files.length,
    clean: state.files.length === 0,
    head: head.stdout.toString().trim(), upstreamHead: upstreamHead.stdout.toString().trim()
  };
}

async function fetch(cwd) {
  const preview = await syncPreview(cwd);
  const target = await syncTarget(preview.root, preview);
  try { await git(preview.root, ['fetch', '--', target.remote], undefined, 60_000); }
  catch (error) { safeGitFailure(error, 'Fetch nie powiódł się'); }
  return syncPreview(cwd);
}

async function pull(cwd, expected) {
  let preview = await syncPreview(cwd);
  assertFreshPreview(preview, expected);
  const target = await syncTarget(preview.root, preview);
  try { await git(preview.root, ['fetch', '--', target.remote], undefined, 60_000); }
  catch (error) { safeGitFailure(error, 'Fetch przed pull nie powiódł się'); }
  preview = await syncPreview(cwd);
  assertFreshPreview(preview, expected);
  if (!preview.clean) throw Error('Pull wymaga czystego katalogu roboczego i indeksu');
  if (preview.ahead) throw Error('Pull zablokowany: bieżąca gałąź ma lokalne commity do wysłania');
  if (!preview.behind) throw Error('Brak commitów do pobrania');
  try { await git(preview.root, ['merge', '--ff-only', 'refs/remotes/' + target.remote + '/' + target.branch]); }
  catch (error) { safeGitFailure(error, 'Pull fast-forward nie powiódł się'); }
  return syncPreview(cwd);
}

function assertFreshPreview(current, expected) {
  if (!expected || current.root !== expected.root || current.branch !== expected.branch || current.upstream !== expected.upstream
    || current.ahead !== expected.ahead || current.behind !== expected.behind
    || current.clean !== expected.clean || current.head !== expected.head
    || current.upstreamHead !== expected.upstreamHead) {
    throw Error('Stan Git zmienił się od podglądu. Odśwież Source Control i ponów operację');
  }
}

async function push(cwd, expected) {
  const preview = await syncPreview(cwd);
  assertFreshPreview(preview, expected);
  if (!preview.clean) throw Error('Push wymaga czystego katalogu roboczego i indeksu');
  if (preview.behind) throw Error('Push zablokowany: najpierw pobierz zmiany z remote');
  if (!preview.ahead) throw Error('Brak lokalnych commitów do wysłania');
  const target = await syncTarget(preview.root, preview);
  try { await git(preview.root, ['push', '--no-follow-tags', '--', target.remote, preview.head + ':refs/heads/' + target.branch], undefined, 60_000); }
  catch (error) { safeGitFailure(error, 'Push niepowodzenie'); }
  return syncPreview(cwd);
}

module.exports = { status, diff, stage, unstage, commitPreview, commit, syncPreview, fetch, pull, push, repository, relativeFile, parseStatus, clip };
