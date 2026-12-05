'use strict';

const { StringDecoder } = require('node:string_decoder');
const { launchCli } = require('./local-agent-process');

const MAX_FRAME_LENGTH = 32 * 1024 * 1024;

function launchCodex(cwd) {
  return launchCli('codex', ['app-server', '--listen', 'stdio://'], cwd);
}

class CodexTransport {
  constructor(child, onMessage, onClose, {
    timeoutMs = 30_000, label = 'Codex CLI', decode = message => message,
    envelope = (id, method, params) => ({ id, method, params })
  } = {}) {
    this.child = child;
    this.onClose = onClose;
    this.timeoutMs = timeoutMs;
    this.label = label;
    this.envelope = envelope;
    this.pending = new Map();
    this.nextId = 0;
    this.closed = false;
    const decoder = new StringDecoder('utf8');
    let remainder = '';
    child.stdout.on('data', chunk => {
      if (this.closed) return;
      const lines = (remainder + decoder.write(chunk)).split('\n');
      remainder = lines.pop();
      if (remainder.length > MAX_FRAME_LENGTH) return this.close('Przekroczono limit odpowiedzi: ' + this.label + '.');
      for (const line of lines) {
        if (this.closed) return;
        if (line.length > MAX_FRAME_LENGTH) return this.close('Przekroczono limit odpowiedzi: ' + this.label + '.');
        if (!line.trim()) continue;
        try {
          const message = decode(JSON.parse(line));
          if (!message || typeof message !== 'object') throw Error();
          if (typeof message.method === 'string') onMessage(message);
          else this.resolve(message);
        } catch {
          this.close('Nieprawidłowa odpowiedź: ' + this.label + '.');
        }
      }
    });
    child.on('error', () => this.close('Nie udało się uruchomić: ' + this.label + '.'));
    child.on('exit', () => this.close('Połączenie zostało zakończone: ' + this.label + '.'));
    child.stdin.on('error', () => this.close('Utracono połączenie: ' + this.label + '.'));
  }

  write(message) {
    if (this.closed || !this.child.stdin.writable) throw Error('Utracono połączenie: ' + this.label + '.');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  request(method, params, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => this.close('Przekroczono czas oczekiwania: ' + this.label + '.'), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write(this.envelope(id, method, params)); }
      catch { this.close('Utracono połączenie: ' + this.label + '.'); }
    });
  }

  resolve({ id, result, error }) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error) {
      // Protocol errors may contain arbitrary user configuration or secrets.
      pending.reject(Object.assign(Error('CLI odrzucił żądanie: ' + this.label + '.'), { code: error.code }));
    } else {
      pending.resolve(result);
    }
  }

  close(reason = 'Połączenie zostało zamknięte: ' + this.label + '.') {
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
