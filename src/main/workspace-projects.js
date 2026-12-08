'use strict';

// Backend launchera „Obszary robocze”: nowy projekt z `git init`, wskazanie
// istniejącego folderu i klonowanie repozytorium. Czysty Node — współdzielony
// przez proces główny Electron (src/main.js) i serwer WWW (src/server/index.js),
// dokładnie jak src/main/files-operations.js.
//
// Każda ścieżka, nazwa i URL przychodzą z renderera i są tu ponownie
// walidowane, zanim trafią do fs albo do `git`. `execFile` (bez powłoki) i `--`
// przed argumentami git clone odcinają wstrzykiwanie opcji/ poleceń.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const WORKSPACE_PROJECT_NAME_MAX = 64;
const WORKSPACE_PROJECT_PATH_MAX = 4_096;
const WORKSPACE_PROJECT_CLONE_TIMEOUT_MS = 120_000;
const WORKSPACE_PROJECT_GIT_TIMEOUT_MS = 10_000;
const WORKSPACE_PROJECT_MAX_ENTRIES = 1_000;
const WORKSPACE_PROJECT_CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;
const WORKSPACE_PROJECT_BAD_NAME = /[/\\:*?"<>|]/;
const WORKSPACE_PROJECT_GITHUB_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const WORKSPACE_PROJECT_SCP_URL = /^git@[A-Za-z0-9._-]+:[A-Za-z0-9._~/-]+\.git$/i;

function validProjectName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > WORKSPACE_PROJECT_NAME_MAX || name === '.' || name === '..'
    || name.startsWith('-') || WORKSPACE_PROJECT_CONTROL_CHARS.test(name)
    || WORKSPACE_PROJECT_BAD_NAME.test(name)) return null;
  return name;
}

function validProjectDirectory(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > WORKSPACE_PROJECT_PATH_MAX
    || WORKSPACE_PROJECT_CONTROL_CHARS.test(value) || !path.isAbsolute(value)) return null;
  return path.resolve(value);
}

function githubUrl(value) {
  if (typeof value !== 'string' || !WORKSPACE_PROJECT_GITHUB_SLUG.test(value.trim())) return null;
  return `https://github.com/${value.trim().replace(/\.git$/i, '')}.git`;
}

function validGitUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  if (raw.length > 2_048 || raw.startsWith('-') || WORKSPACE_PROJECT_CONTROL_CHARS.test(raw)
    || /\s/.test(raw)) return null;
  // `ext::`, `file://` i lokalne ścieżki są odrzucane: git traktuje część z
  // nich jako transport_helper wykonujący polecenie. Do lokalnych katalogów
  // służy „Folder lokalny”.
  if (WORKSPACE_PROJECT_SCP_URL.test(raw)) return raw;
  if (!/^(https?|ssh):\/\//i.test(raw)) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (!parsed.hostname || !parsed.pathname || parsed.pathname === '/') return null;
  return parsed.href;
}

function cloneName(raw, requested) {
  const cleaned = typeof raw === 'string' ? raw.replace(/\.git\/?$/i, '') : '';
  const tail = cleaned.split(/[/:]/).filter(Boolean).pop() || '';
  return validProjectName(requested) || validProjectName(tail) || 'repo';
}

function gitEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|git_)/i.test(key)));
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' };
}

function createWorkspaceProjects(deps = {}) {
  const fsp = deps.fsPromises || fs.promises;
  const run = deps.run || promisify(execFile);
  const homedir = deps.homedir || (() => os.homedir());

  async function isDirectory(target) {
    try { return (await fsp.stat(target)).isDirectory(); } catch { return false; }
  }

  async function defaultLocation() {
    const home = homedir();
    const projects = path.join(home, 'Projekty');
    return { location: await isDirectory(projects) ? projects : home };
  }

  async function requireParent(value) {
    const parent = validProjectDirectory(value);
    if (!parent || !await isDirectory(parent)) throw new Error('Lokalizacja nie istnieje lub nie jest folderem.');
    return parent;
  }

  async function inspect(rootPath) {
    const root = validProjectDirectory(rootPath);
    if (!root || !await isDirectory(root)) throw new Error('Folder nie istnieje lub nie jest katalogiem.');
    const entries = await fsp.readdir(root, { withFileTypes: true });
    let repositories = entries.some(entry => entry.name === '.git' && (entry.isFile() || entry.isDirectory())) ? 1 : 0;
    let githubOwner;
    if (repositories) {
      try {
        const { stdout } = await run('git', ['config', '--get', 'remote.origin.url'], {
          cwd: root, env: gitEnvironment(), timeout: WORKSPACE_PROJECT_GIT_TIMEOUT_MS, maxBuffer: 8192
        });
        const match = stdout.trim().match(/^(?:https?:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/(?:git@)?github\.com(?::22)?\/|git@github\.com:)([a-z0-9][a-z0-9-]{0,38})\/[a-z0-9._-]+\/?$/i);
        githubOwner = match?.[1];
      } catch { /* Local repositories can have no origin. */ }
    }
    for (const entry of entries.filter(entry => entry.name !== '.git').slice(0, WORKSPACE_PROJECT_MAX_ENTRIES)) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try {
        await fsp.lstat(path.join(root, entry.name, '.git'));
        repositories += 1;
      } catch { /* nie jest repozytorium */ }
    }
    return { root, name: path.basename(root), repositories, ...(githubOwner && { githubOwner }) };
  }

  async function create(payload = {}) {
    const parent = await requireParent(payload.parent);
    const name = validProjectName(payload.name);
    if (!name) throw new Error('Niepoprawna nazwa projektu.');
    const root = path.join(parent, name);
    // mkdir bez recursive: nigdy nie nadpisujemy istniejącego katalogu.
    try { await fsp.mkdir(root); } catch (error) {
      if (error?.code === 'EEXIST') throw new Error('Folder o tej nazwie już istnieje.', { cause: error });
      throw new Error(`Nie udało się utworzyć folderu: ${error?.message || error}`, { cause: error });
    }
    let gitInitialized = false;
    let warning = null;
    if (payload.gitInit !== false) {
      try {
        await run('git', ['init', '--quiet'], {
          cwd: root, env: gitEnvironment(), timeout: WORKSPACE_PROJECT_GIT_TIMEOUT_MS,
          maxBuffer: 1024 * 1024, windowsHide: true
        });
        gitInitialized = true;
      } catch (error) {
        warning = `Folder utworzony, ale git init nie powiódł się: ${error?.message || error}`;
      }
    }
    return { root, name, gitInitialized, ...(warning && { warning }) };
  }

  async function clone(payload = {}) {
    const parent = await requireParent(payload.parent);
    const url = payload.github ? githubUrl(payload.github) : validGitUrl(payload.url);
    if (!url) throw new Error('Niepoprawny adres repozytorium Git.');
    const name = cloneName(url, payload.name);
    const root = path.join(parent, name);
    if (await fsp.lstat(root).then(() => true).catch(() => false)) {
      throw new Error('Folder o tej nazwie już istnieje.');
    }
    try {
      await run('git', ['clone', '--', url, root], {
        cwd: parent, env: gitEnvironment(), timeout: WORKSPACE_PROJECT_CLONE_TIMEOUT_MS,
        maxBuffer: 1024 * 1024, windowsHide: true
      });
    } catch (error) {
      throw new Error(`Nie udało się sklonować repozytorium: ${error?.message || error}`, { cause: error });
    }
    return { root, name };
  }

  return Object.freeze({
    defaultLocation, inspect, create, clone,
    validProjectName, validProjectDirectory, validGitUrl, githubUrl
  });
}

module.exports = { createWorkspaceProjects, validProjectName, validProjectDirectory, validGitUrl, githubUrl };
