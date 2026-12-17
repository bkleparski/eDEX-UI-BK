'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TARGET = Object.freeze({ id: 'win11-cti', name: 'win11-cti' });
const ENGINES = Object.freeze({ powershell: 'powershell.exe', pwsh: 'pwsh.exe' });
const MAX_SCRIPT_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024;
const HISTORY_LIMIT = 40;
const FINAL_STATES = new Set(['succeeded', 'failed', 'interrupted']);
const ID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function defaultStorePath() {
  const home = os.homedir();
  const profile = require('../../../package.json').name;
  return process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', profile, 'windows-tasks')
    : path.join(home, '.local', 'share', profile, 'windows-tasks');
}

function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error('Katalog zadań Windows musi należeć do bieżącego użytkownika i mieć uprawnienia 0700.');
  }
}

function socketPathFor(directory) {
  const key = crypto.createHash('sha256').update(directory).digest('hex').slice(0, 20);
  return path.join('/tmp', 'eb-task-' + process.getuid() + '-' + key, 'worker.sock');
}

function validId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('Nieprawidłowy identyfikator zadania.');
  return id;
}

function executableFor(engine) {
  if (typeof engine !== 'string' || !Object.hasOwn(ENGINES, engine)) throw new Error('Wybierz silnik powershell albo pwsh.');
  return ENGINES[engine];
}

function validateSubmission(input) {
  if (!input || input.targetId !== TARGET.id) throw new Error('Dostępny cel to win11-cti.');
  executableFor(input.engine);
  if (typeof input.script !== 'string' || !input.script.trim() ||
      Buffer.byteLength(input.script, 'utf8') > MAX_SCRIPT_BYTES || input.script.includes('\0')) {
    throw new Error('Skrypt musi zawierać od 1 do 64 KiB tekstu UTF-8 bez bajtów NUL.');
  }
}

function newTask(input) {
  validateSubmission(input);
  const createdAt = new Date().toISOString();
  return {
    id: crypto.randomUUID(), targetId: TARGET.id, targetName: TARGET.name,
    engine: input.engine, script: input.script, status: 'queued',
    createdAt, startedAt: null, finishedAt: null, exitCode: null,
    host: null, engineVersion: null, stdout: '', stderr: '', error: null,
    events: [{ at: createdAt, type: 'queued', message: 'Dodano do kolejki.' }],
    acknowledgedAt: null
  };
}

function addEvent(task, type, message) {
  task.events.push({ at: new Date().toISOString(), type, message });
}

class TaskStore {
  constructor(directory) {
    this.directory = directory;
    ensurePrivateDirectory(directory);
  }

  get(id) {
    const file = path.join(this.directory, validId(id) + '.json');
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Nie znaleziono zadania ' + id + '.', { cause: error });
      throw error;
    }
  }

  *all() {
    for (const file of fs.readdirSync(this.directory)) {
      const id = file.slice(0, -5);
      if (file.endsWith('.json') && ID_PATTERN.test(id)) yield this.get(id);
    }
  }

  save(task) {
    const file = path.join(this.directory, validId(task.id) + '.json');
    const temporary = file + '.tmp';
    const fd = fs.openSync(temporary, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(task));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
    const directoryFd = fs.openSync(this.directory, 'r');
    try {
      fs.fsyncSync(directoryFd);
    } finally {
      fs.closeSync(directoryFd);
    }
    return task;
  }
}

module.exports = {
  TARGET, MAX_SCRIPT_BYTES, MAX_OUTPUT_BYTES, HISTORY_LIMIT, FINAL_STATES,
  TaskStore, defaultStorePath, ensurePrivateDirectory, socketPathFor,
  validId, executableFor, validateSubmission, newTask, addEvent
};
