'use strict';

const { spawn } = require('node:child_process');
const { accessSync, constants, statSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

const MAX_FRAME_LENGTH = 32 * 1024 * 1024;

function launchCodex(cwd) {
  // Finder-launched applications lack the user's interactive PATH. Resolve the
  // executable without evaluating shell startup files or searching cwd.
  const directories = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(homedir(), '.local/bin'), path.join(homedir(), 'bin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'
  ].filter(directory => path.isAbsolute(directory));
  const executable = directories.map(directory => path.join(directory, 'codex')).find(file => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch { return false; }
  });
  if (!executable) throw Error('Nie znaleziono polecenia codex. Zainstaluj Codex CLI i udostępnij je w PATH.');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|CODEX_HOME|SSL_CERT_FILE|SSL_CERT_DIR)$/.test(key)));
  env.PATH = [...new Set(directories)].join(path.delimiter);
  return spawn(executable, ['app-server', '--listen', 'stdio://'], {
    cwd, env, stdio: ['pipe', 'pipe', 'ignore'], shell: false
  });
}

class CodexTransport {
  constructor(child, onMessage, onClose, timeoutMs = 30_000) {
    this.child = child;
    this.onClose = onClose;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.nextId = 0;
    this.closed = false;
    const decoder = new StringDecoder('utf8');
    let remainder = '';
    child.stdout.on('data', chunk => {
      if (this.closed) return;
      const lines = (remainder + decoder.write(chunk)).split('\n');
      remainder = lines.pop();
      if (remainder.length > MAX_FRAME_LENGTH) return this.close('Przekroczono limit odpowiedzi Codex CLI.');
      for (const line of lines) {
        if (this.closed) return;
        if (line.length > MAX_FRAME_LENGTH) return this.close('Przekroczono limit odpowiedzi Codex CLI.');
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line);
          if (!message || typeof message !== 'object') throw Error();
          if (typeof message.method === 'string') onMessage(message);
          else this.resolve(message);
        } catch {
          this.close('Nieprawidłowa odpowiedź Codex CLI.');
        }
      }
    });
    child.on('error', () => this.close('Nie udało się uruchomić Codex CLI.'));
    child.on('exit', () => this.close('Połączenie z Codex CLI zostało zakończone.'));
    child.stdin.on('error', () => this.close('Utracono połączenie z Codex CLI.'));
  }

  write(message) {
    if (this.closed || !this.child.stdin.writable) throw Error('Codex CLI jest rozłączony.');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => this.close('Codex CLI nie odpowiedział na czas.'), this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ id, method, params }); }
      catch { this.close('Utracono połączenie z Codex CLI.'); }
    });
  }

  resolve({ id, result, error }) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error) {
      // Protocol errors may contain arbitrary user configuration or secrets.
      pending.reject(Error('Codex CLI odrzucił żądanie.'));
    } else {
      pending.resolve(result);
    }
  }

  close(reason = 'Połączenie z Codex CLI zostało zamknięte.') {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(Error(reason));
    }
    this.pending.clear();
    this.child.stdin.end();
    if (this.child.pid && this.child.exitCode === null && this.child.signalCode === null) {
      // Give app-server a chance to end its own tools on stdin EOF. A hung
      // process still gets a hard stop before Electron's shutdown deadline.
      const stop = setTimeout(() => this.child.kill('SIGKILL'), 150);
      stop.unref();
      this.child.once('exit', () => clearTimeout(stop));
    }
    this.onClose(reason);
  }
}

module.exports = { launchCodex, CodexTransport };
