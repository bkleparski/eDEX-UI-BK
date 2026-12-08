'use strict';

// Read-only parser for ~/.ssh/config (and its Include files) powering the
// quick SSH launcher (`⌘⇧H` / SSH button). Extracts only connection metadata
// (alias, hostName, user, port, proxyJump) — never reads private keys or
// credentials. Strict alias validation guarantees the launcher can safely run
// `ssh -- <alias>` without shell injection.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_INCLUDE_DEPTH = 2;
const MAX_HOSTS = 200;
const SAFE_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function expandHome(rawPath, homedir) {
  if (rawPath === '~') return homedir;
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(homedir, rawPath.slice(2));
  }
  return rawPath;
}

function globToRegExp(segment) {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
}

function resolveIncludePaths(patternToken, sshDir, homedir, fsImpl) {
  const expanded = expandHome(patternToken, homedir);
  const fullPattern = path.isAbsolute(expanded) ? expanded : path.join(sshDir, expanded);
  if (!fullPattern.includes('*') && !fullPattern.includes('?')) {
    return [fullPattern];
  }
  const dir = path.dirname(fullPattern);
  const basePattern = path.basename(fullPattern);
  if (dir.includes('*') || dir.includes('?')) return [];
  let entries;
  try {
    entries = fsImpl.readdirSync(dir);
  } catch {
    return [];
  }
  const matcher = globToRegExp(basePattern);
  return entries
    .filter((name) => matcher.test(name))
    .sort()
    .map((name) => path.join(dir, name));
}

function splitConfigLine(line) {
  // Strip comments (outside quotes) and parse "Keyword Value" or "Keyword=Value".
  let inQuotes = false;
  let cleaned = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cleaned += ch;
    } else if (ch === '#' && !inQuotes) {
      break;
    } else {
      cleaned += ch;
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^([A-Za-z][A-Za-z0-9_-]*)(?:\s*=\s*|\s+)(.+)$/);
  if (!match) return null;
  return { key: match[1].toLowerCase(), value: match[2].trim() };
}

function tokenizeValues(raw) {
  const tokens = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (/\s/.test(ch) && !inQuotes) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function isConcreteAlias(token) {
  if (!token || token.startsWith('!') || token.includes('*') || token.includes('?')) return false;
  return SAFE_ALIAS_PATTERN.test(token);
}

function cleanMetaValue(value, maxLen = 120) {
  if (typeof value !== 'string') return null;
  const stripped = value.replace(/^"(.*)"$/, '$1').replace(/[\x00-\x1f\x7f]/g, '').trim();
  return stripped ? stripped.slice(0, maxLen) : null;
}

function parseSshConfigFile(filePath, state) {
  if (state.depth > MAX_INCLUDE_DEPTH || state.hosts.length >= MAX_HOSTS) return;
  let realPath;
  try {
    realPath = state.fs.realpathSync(filePath);
  } catch {
    return;
  }
  if (state.visited.has(realPath)) return;
  state.visited.add(realPath);

  let content;
  try {
    const stat = state.fs.statSync(realPath);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return;
    content = state.fs.readFileSync(realPath, 'utf8');
  } catch {
    return;
  }

  let activeEntries = [];
  let inMatchBlock = false;

  for (const rawLine of content.split(/\r\n?|\n/)) {
    const parsed = splitConfigLine(rawLine);
    if (!parsed) continue;
    const { key, value } = parsed;

    if (key === 'include') {
      for (const token of tokenizeValues(value)) {
        const targets = resolveIncludePaths(token, state.sshDir, state.homedir, state.fs);
        for (const target of targets) {
          state.depth += 1;
          parseSshConfigFile(target, state);
          state.depth -= 1;
        }
      }
      continue;
    }

    if (key === 'match') {
      inMatchBlock = true;
      activeEntries = [];
      continue;
    }

    if (key === 'host') {
      inMatchBlock = false;
      activeEntries = [];
      for (const token of tokenizeValues(value)) {
        if (!isConcreteAlias(token)) continue;
        let entry = state.byAlias.get(token);
        if (!entry) {
          if (state.hosts.length >= MAX_HOSTS) continue;
          entry = { alias: token, hostName: null, user: null, port: null, proxyJump: null };
          state.byAlias.set(token, entry);
          state.hosts.push(entry);
        }
        activeEntries.push(entry);
      }
      continue;
    }

    if (inMatchBlock || activeEntries.length === 0) continue;

    // OpenSSH uses first-match-wins per option, so only fill fields not yet set.
    if (key === 'hostname') {
      const val = cleanMetaValue(value, 160);
      if (val) for (const entry of activeEntries) if (!entry.hostName) entry.hostName = val;
    } else if (key === 'user') {
      const val = cleanMetaValue(value, 64);
      if (val) for (const entry of activeEntries) if (!entry.user) entry.user = val;
    } else if (key === 'port') {
      const num = Number.parseInt(cleanMetaValue(value, 10) || '', 10);
      if (Number.isInteger(num) && num >= 1 && num <= 65535) {
        for (const entry of activeEntries) if (entry.port === null) entry.port = num;
      }
    } else if (key === 'proxyjump') {
      const val = cleanMetaValue(value, 120);
      if (val) for (const entry of activeEntries) if (!entry.proxyJump) entry.proxyJump = val;
    }
  }
}

function listSshHosts({ homedir = os.homedir(), sshDir = path.join(homedir, '.ssh'), fsImpl = fs } = {}) {
  const configPath = path.join(sshDir, 'config');
  const state = {
    fs: fsImpl,
    homedir,
    sshDir,
    depth: 0,
    visited: new Set(),
    byAlias: new Map(),
    hosts: []
  };
  parseSshConfigFile(configPath, state);
  return state.hosts;
}

module.exports = {
  listSshHosts,
  isConcreteAlias,
  SAFE_ALIAS_PATTERN,
  MAX_HOSTS
};
