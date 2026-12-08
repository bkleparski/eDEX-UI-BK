'use strict';

const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { listSshHosts, SAFE_ALIAS_PATTERN } = require('./ssh-hosts');

const execFileAsync = promisify(execFile);
const MAX_ENTRIES = 1_000;
const MAX_OUTPUT = 512 * 1024;
const MAX_PATH = 4_096;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

function errorResult(message, alias = null) {
  return { status: 'error', alias, cwd: null, parentPath: null, entries: [], totalCount: 0, truncated: false, error: message };
}

function parseSimpleSshCommand(command) {
  if (typeof command !== 'string' || command.length > 4_096 || CONTROL_CHARS.test(command)) return null;
  const args = command.trim().split(/\s+/);
  const executable = args[0].split('/').pop().toLowerCase();
  if (executable !== 'ssh') return null;
  const alias = args.length === 2 ? args[1] : args.length === 3 && args[1] === '--' ? args[2] : null;
  if (!alias || !SAFE_ALIAS_PATTERN.test(alias)) return null;
  return alias;
}

function remoteListingCommand(directoryPath, showHidden) {
  const script = String.raw`
    import base64
    import json
    import os
    import sys

    requested = os.fsdecode(base64.b64decode(sys.argv[1]))
    path = os.path.realpath(os.path.expanduser(requested))
    show_hidden = sys.argv[2] == "1"
    entries = []

    with os.scandir(path) as directory:
        for entry in directory:
            name = entry.name
            if not show_hidden and name.startswith("."):
                continue
            if any(ord(character) < 32 or ord(character) == 127 for character in name):
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    kind = "directory"
                elif entry.is_symlink():
                    kind = "link"
                elif entry.is_file(follow_symlinks=False):
                    kind = "file"
                else:
                    kind = "other"
            except OSError:
                kind = "other"
            entries.append({"name": name, "type": kind})
            if len(entries) >= ${MAX_ENTRIES}:
                break

    entries.sort(key=lambda item: (item["type"] != "directory", item["name"].casefold()))
    print(json.dumps({
        "cwd": path,
        "parentPath": os.path.dirname(path) if path != os.path.dirname(path) else None,
        "entries": entries,
    }, ensure_ascii=True))
  `.trim().replace(/^ {4}/gm, '');
  const encodedScript = Buffer.from(script, 'utf8').toString('base64');
  const encodedPath = Buffer.from(directoryPath, 'utf8').toString('base64');
  return `python3 -c 'exec(__import__("base64").b64decode("${encodedScript}"))' '${encodedPath}' '${showHidden ? '1' : '0'}'`;
}

function parseRemoteListing(stdout, alias) {
  if (typeof stdout !== 'string' || stdout.length > MAX_OUTPUT) return errorResult('Odpowiedź hosta jest zbyt duża.', alias);
  let value;
  try { value = JSON.parse(stdout); } catch { return errorResult('Nie udało się odczytać katalogu z hosta.', alias); }
  if (!value || typeof value !== 'object' || typeof value.cwd !== 'string' || !value.cwd.startsWith('/') || value.cwd.length > MAX_PATH
      || CONTROL_CHARS.test(value.cwd) || !Array.isArray(value.entries)) {
    return errorResult('Host zwrócił nieprawidłowy katalog.', alias);
  }
  const entries = value.entries.filter(entry => entry && typeof entry.name === 'string'
      && entry.name !== '.' && entry.name !== '..' && !entry.name.includes('/') && entry.name.length <= 255
      && !CONTROL_CHARS.test(entry.name) && ['directory', 'link', 'file', 'other'].includes(entry.type))
    .slice(0, MAX_ENTRIES);
  const parentPath = value.parentPath === null ? null
    : typeof value.parentPath === 'string' && value.parentPath.startsWith('/') && value.parentPath.length <= MAX_PATH
      && !CONTROL_CHARS.test(value.parentPath) ? value.parentPath : null;
  return { status: 'ok', alias, cwd: value.cwd, parentPath, entries,
    totalCount: entries.length, truncated: entries.length >= MAX_ENTRIES };
}

// Foreground `ssh <alias>` of a live PTY session, or null when the session is
// not a plain SSH login. Throws when the process list cannot be read.
async function detectSshAlias(terminal, dependencies = {}) {
  const exec = dependencies.execFileAsync || execFileAsync;
  if (!terminal || !Number.isInteger(terminal.pid)) return null;
  const processOutput = async (pid, field) => (await exec('ps', ['-ww', '-p', String(pid), '-o', field + '='],
    { timeout: 500, maxBuffer: 128 * 1024 })).stdout.trim();
  const group = await processOutput(terminal.pid, 'tpgid');
  if (!/^[1-9]\d*$/.test(group)) return null;
  return parseSimpleSshCommand(await processOutput(Number(group), 'args'));
}

async function listRemoteDirectory(terminal, directoryPath = null, showHidden = false, expectedAlias = null, dependencies = {}) {
  const platform = dependencies.platform || process.platform;
  const exec = dependencies.execFileAsync || execFileAsync;
  if (platform !== 'darwin' || !terminal || !Number.isInteger(terminal.pid)) {
    return errorResult('Zdalny panel plików wymaga aktywnej sesji SSH na macOS.');
  }
  let alias;
  try {
    alias = await detectSshAlias(terminal, { execFileAsync: exec });
  } catch {
    return errorResult('Nie udało się ustalić aktywnego polecenia SSH.');
  }
  if (!alias) return errorResult('Panel pokazuje katalogi tylko dla prostego polecenia ssh <alias>.');
  if (directoryPath !== null && directoryPath !== undefined && !expectedAlias) {
    return errorResult('Brakuje potwierdzenia hosta dla nawigacji zdalnej.', alias);
  }
  if (expectedAlias && expectedAlias !== alias) return errorResult('Aktywna sesja SSH zmieniła host.', alias);
  const hosts = (dependencies.listSshHosts || listSshHosts)({ homedir: dependencies.homedir || os.homedir() });
  if (!hosts.some(host => host.alias === alias)) return errorResult('Host SSH nie występuje w ~/.ssh/config.', alias);

  const requestedPath = directoryPath || '~';
  const validPath = typeof requestedPath === 'string'
    && (requestedPath === '~' || requestedPath.startsWith('/') || requestedPath.startsWith('~/'));
  if (!validPath || requestedPath.length > MAX_PATH
      || CONTROL_CHARS.test(requestedPath)) return errorResult('Nieprawidłowa ścieżka katalogu.', alias);
  try {
    const { stdout } = await exec('ssh', [
      '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'RequestTTY=no',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes',
      '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no',
      '-o', 'RemoteCommand=none', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
      '--', alias, remoteListingCommand(requestedPath, showHidden === true)
    ], { timeout: 8_000, maxBuffer: MAX_OUTPUT, encoding: 'utf8' });
    return parseRemoteListing(stdout.trim(), alias);
  } catch (error) {
    const message = error?.code === 'ETIMEDOUT'
      ? 'Przekroczono czas połączenia z hostem.'
      : 'Nie udało się pobrać katalogu z hosta przez SSH.';
    return errorResult(message, alias);
  }
}

module.exports = { listRemoteDirectory, parseSimpleSshCommand, parseRemoteListing, remoteListingCommand, detectSshAlias };
