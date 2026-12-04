'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const BYTE_LIMIT = 200 * 1024;

function git(cwd, args, maxBuffer = 16 * 1024 * 1024) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|git_)/i.test(key)));
  return exec('git', ['--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }, timeout: 3000, maxBuffer, encoding: 'buffer'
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

module.exports = { status, diff, repository, relativeFile, parseStatus, clip };
