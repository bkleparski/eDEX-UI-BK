'use strict';

const { spawn } = require('node:child_process');
const { accessSync, constants, statSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');

function cliDirectories() {
  const home = homedir();
  // Finder-launched apps have a minimal PATH. Never search cwd or execute
  // shell startup scripts to discover providers.
  const defaults = process.platform === 'win32'
    ? [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  return [...new Set([
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(home, '.local', 'bin'), path.join(home, 'bin'), ...defaults
  ].filter(directory => directory && path.isAbsolute(directory)))];
}

function resolveCli(id) {
  const executable = process.platform === 'win32' ? id + '.exe' : id;
  for (const directory of cliDirectories()) {
    const file = path.join(directory, executable);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Continue searching PATH. */ }
  }
  return null;
}

function launchCli(id, args, cwd, executable = resolveCli(id), stderr = 'ignore') {
  if (!executable) throw Error('Nie znaleziono lokalnego CLI: ' + id + '.');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|CODEX_HOME|CLAUDE_CONFIG_DIR|SSL_CERT_FILE|SSL_CERT_DIR|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(key)));
  env.PATH = cliDirectories().join(path.delimiter);
  return spawn(executable, args, { cwd, env, stdio: ['pipe', 'pipe', stderr], shell: false, windowsHide: true });
}

function runCli(id, args, cwd, executable) {
  return new Promise((resolve, reject) => {
    const child = launchCli(id, args, cwd, executable, 'pipe');
    const stdout = [];
    const stderr = [];
    let size = 0;
    let failed = false;
    const timeout = setTimeout(fail, 8_000);
    function fail() {
      if (failed) return;
      failed = true;
      clearTimeout(timeout);
      child.kill('SIGKILL');
      reject(Error('Nie udało się odczytać danych lokalnego CLI.'));
    }
    function collect(chunks, chunk) {
      size += chunk.length;
      if (size > 1024 * 1024) return fail();
      chunks.push(chunk);
    }
    child.stdin.on('error', () => {});
    child.stdin.end();
    child.stdout.on('data', chunk => collect(stdout, chunk));
    child.stderr.on('data', chunk => collect(stderr, chunk));
    child.on('error', fail);
    child.on('close', code => {
      clearTimeout(timeout);
      resolve({ code, output: Buffer.concat(stdout).toString('utf8'), errorOutput: Buffer.concat(stderr).toString('utf8') });
    });
  });
}

module.exports = { launchCli, resolveCli, runCli };
