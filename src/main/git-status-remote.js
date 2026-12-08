'use strict';

// Read-only Git status and diff for a repository that lives on a host reached
// over SSH. The host alias always comes from the active session's own
// `ssh <alias>` process (see detectSshAlias) and must exist in ~/.ssh/config;
// the renderer only supplies the remote path. Every remote command encodes
// paths as base64 data and runs read-only git.

const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { listSshHosts, SAFE_ALIAS_PATTERN } = require('./ssh-hosts');
const { detectSshAlias } = require('./ssh-directory');
const { parseStatus, clip, relativeFile } = require('./git-status');

const execFileAsync = promisify(execFile);
const MAX_PATH = 4_096;
const MAX_OUTPUT = 16 * 1024 * 1024;
const SSH_TIMEOUT_MS = 10_000;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const NOT_A_REPOSITORY = 'NOT_A_REPOSITORY';
const GIT = 'env LC_ALL=C GIT_OPTIONAL_LOCKS=0 git --no-pager --literal-pathspecs -c core.fsmonitor=false';

function encode(value) {
  return Buffer.from(value, 'utf8').toString('base64');
}

function validRemotePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH
    && !CONTROL_CHARS.test(value)
    && (value === '~' || value.startsWith('/') || value.startsWith('~/'));
}

function sshArgs(alias, command) {
  return ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'RequestTTY=no',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no',
    '-o', 'RemoteCommand=none', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
    '--', alias, command];
}

function shell(script) {
  return `sh -c '${script}'`;
}

// The path travels as base64 data; the shell never sees it as code. A leading
// `~` is expanded on the host, where $HOME is the remote user's home.
function resolveRoot(encodedPath) {
  return `p=$(printf %s "${encodedPath}" | base64 -d) || exit 1; `
    + 'case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#"~/"};; esac; '
    + `root=$(${GIT} -C "$p" rev-parse --show-toplevel 2>/dev/null) || { printf "${NOT_A_REPOSITORY}"; exit 0; }; `;
}

// Untracked directories stay collapsed: a home-directory repository answers
// tens of megabytes with --untracked-files=all.
function statusCommand(remotePath) {
  return shell(resolveRoot(encode(remotePath))
    + `printf "%s\\0" "$root"; `
    + `exec ${GIT} -C "$root" status --porcelain=v2 --branch -z --untracked-files=normal`);
}

function rootCommand(remotePath) {
  return shell(resolveRoot(encode(remotePath)) + `printf "%s" "$root"`);
}

function diffCommand(root, file, cached) {
  return shell(`r=$(printf %s "${encode(root)}" | base64 -d) || exit 1; `
    + `f=$(printf %s "${encode(file)}" | base64 -d) || exit 1; `
    + `exec ${GIT} -C "$r" diff --no-color --no-ext-diff --no-textconv${cached ? ' --cached' : ''} -- "$f"`);
}

function requireAlias(alias, dependencies) {
  if (typeof alias !== 'string' || !SAFE_ALIAS_PATTERN.test(alias)) throw Error('Nieprawidłowy host SSH.');
  const hosts = (dependencies.listSshHosts || listSshHosts)({ homedir: dependencies.homedir || os.homedir() });
  if (!hosts.some(host => host.alias === alias)) throw Error('Host SSH nie występuje w ~/.ssh/config.');
}

async function runSsh(alias, command, dependencies = {}) {
  const exec = dependencies.execFileAsync || execFileAsync;
  try {
    return await exec('ssh', sshArgs(alias, command), { timeout: SSH_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, encoding: 'buffer' });
  } catch (error) {
    if (error?.code === 'ETIMEDOUT' || error?.killed) {
      throw new Error('Przekroczono czas połączenia z hostem.', { cause: error });
    }
    if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error('Repozytorium na hoście jest zbyt duże, aby je wczytać.', { cause: error });
    }
    throw new Error('Nie udało się odczytać repozytorium z hosta przez SSH.', { cause: error });
  }
}

// `{ available, alias, reason }` for the active session — the panel switches to
// the remote view only when a plain `ssh <alias>` runs in the foreground.
async function probe(terminal, dependencies = {}) {
  if ((dependencies.platform || process.platform) !== 'darwin') {
    return { available: false, alias: null, reason: 'Zdalny Source Control wymaga aplikacji na macOS.' };
  }
  let alias;
  try {
    alias = await detectSshAlias(terminal, dependencies);
  } catch {
    return { available: false, alias: null, reason: 'Nie udało się ustalić aktywnego polecenia SSH.' };
  }
  if (!alias) return { available: false, alias: null, reason: 'Aktywna sesja nie jest prostym poleceniem ssh <alias>.' };
  try {
    requireAlias(alias, dependencies);
  } catch (error) {
    return { available: false, alias, reason: error.message };
  }
  return { available: true, alias, reason: null };
}

async function remoteStatus(alias, remotePath, dependencies = {}) {
  requireAlias(alias, dependencies);
  if (!validRemotePath(remotePath)) throw Error('Nieprawidłowa ścieżka repozytorium na hoście.');
  const { stdout } = await runSsh(alias, statusCommand(remotePath), dependencies);
  const data = stdout.toString();
  if (data.startsWith(NOT_A_REPOSITORY)) {
    return { root: null, alias, path: remotePath, branch: '', upstream: null, ahead: 0, behind: 0, files: [], more: 0 };
  }
  const separator = data.indexOf('\0');
  if (separator === -1) throw Error('Host zwrócił nieprawidłową odpowiedź Git.');
  const root = data.slice(0, separator);
  if (!root.startsWith('/') || CONTROL_CHARS.test(root)) throw Error('Host zwrócił nieprawidłową ścieżkę repozytorium.');
  return { root, alias, path: remotePath, ...parseStatus(data.slice(separator + 1)) };
}

async function remoteDiff(alias, remotePath, name, cached, dependencies = {}) {
  requireAlias(alias, dependencies);
  if (!validRemotePath(remotePath) || typeof cached !== 'boolean') throw Error('Nieprawidłowe żądanie diff.');
  const rootResult = await runSsh(alias, rootCommand(remotePath), dependencies);
  const root = rootResult.stdout.toString();
  if (root.startsWith(NOT_A_REPOSITORY)) throw Error('Na hoście nie ma repozytorium w tej ścieżce.');
  if (!root.startsWith('/') || CONTROL_CHARS.test(root)) throw Error('Host zwrócił nieprawidłową ścieżkę repozytorium.');
  const file = relativeFile(root, name);
  const { stdout } = await runSsh(alias, diffCommand(root, file, cached), dependencies);
  return clip(stdout);
}

module.exports = {
  probe, remoteStatus, remoteDiff, statusCommand, rootCommand, diffCommand, validRemotePath
};
