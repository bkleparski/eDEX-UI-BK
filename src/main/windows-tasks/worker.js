'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  TARGET, FINAL_STATES, HISTORY_LIMIT, TaskStore, ensurePrivateDirectory,
  socketPathFor, newTask, addEvent
} = require('./store');
const { createSshTransport } = require('./ssh');

const MAX_REQUEST_BYTES = 512 * 1024;
const MAX_PENDING = 64;
const IDLE_TIMEOUT = 30_000;

function sortTasks(a, b) {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

class TaskQueue {
  constructor(store, transport, { retryMs = 5000 } = {}) {
    this.store = store;
    this.transport = transport;
    this.retryMs = retryMs;
    this.queue = [];
    this.recentTasks = [];
    this.active = false;
    this.retry = null;
    this.target = 'unknown';
    this.targetCheckedAt = 0;
    this.targetProbe = null;
    for (const task of store.all()) {
      if (FINAL_STATES.has(task.status)) {
        this.index(task);
        continue;
      }
      if (task.status === 'running') {
        this.finish(task, {
          status: 'interrupted',
          error: 'Worker został przerwany. Stan wykonania skryptu na Windows jest nieznany.'
        });
      } else {
        this.index(task);
        this.queue.push(task);
      }
    }
    this.queue.sort(sortTasks);
  }

  index(task) {
    const summary = { ...task, script: '', stdout: '', stderr: '', events: [] };
    const recent = this.recentTasks.filter(item => item.id !== task.id);
    recent.push(summary);
    this.recentTasks = recent.sort((a, b) => sortTasks(b, a)).slice(0, HISTORY_LIMIT);
  }

  save(task) {
    this.store.save(task);
    this.index(task);
    return task;
  }

  get busy() {
    return this.active || this.queue.length > 0 || this.targetProbe !== null;
  }

  storeTarget(result) {
    this.target = result.state === 'error' ? 'unknown' : result.state;
    this.targetCheckedAt = Date.now();
  }

  async listTargets() {
    if (!this.active && !this.targetProbe && Date.now() - this.targetCheckedAt >= this.retryMs) {
      this.targetProbe = this.transport.probe().then(result => this.storeTarget(result)).finally(() => {
        this.targetProbe = null;
        this.processNext();
      });
    }
    await this.targetProbe;
    return [{ ...TARGET, state: this.target }];
  }

  create(input) {
    if (this.queue.length >= MAX_PENDING) throw new Error('Kolejka zadań Windows jest pełna.');
    const task = this.save(newTask(input));
    this.queue.push(task);
    setImmediate(() => this.processNext());
    return task;
  }

  list() {
    return this.recentTasks;
  }

  get(id) {
    return this.store.get(id);
  }

  acknowledge(id) {
    const task = this.store.get(id);
    if (!FINAL_STATES.has(task.status)) throw new Error('Zadanie nie zostało zakończone.');
    if (task.acknowledgedAt) return task;
    task.acknowledgedAt = new Date().toISOString();
    addEvent(task, 'acknowledged', 'Odebrano wynik zadania.');
    return this.save(task);
  }

  finish(task, result) {
    Object.assign(task, result, { finishedAt: new Date().toISOString() });
    const label = task.status === 'succeeded' ? 'Zadanie zakończone.' : 'Zadanie ' +
      (task.status === 'interrupted' ? 'przerwane.' : 'zakończone błędem.');
    addEvent(task, task.status, task.error || label);
    this.save(task);
  }

  processNext() {
    if (this.active || this.targetProbe || this.retry || this.queue.length === 0) return;
    this.active = true;
    const task = this.queue[0];
    this.run(task).then(dequeue => {
      if (dequeue) this.queue.shift();
      this.active = false;
      this.processNext();
    }).catch(error => {
      // The persisted running snapshot permits safe recovery if saving output
      // or committing the final state fails.
      console.error('Windows task worker failed:', error.message);
      process.exit(1);
    });
  }

  async run(task) {
    const result = await this.transport.probe(task.engine);
    this.storeTarget(result);
    if (result.state === 'offline') {
      if (task.status !== 'waiting_vm') {
        task.status = 'waiting_vm';
        addEvent(task, 'waiting_vm', 'Oczekiwanie na połączenie z win11-cti.');
        this.save(task);
      }
      this.retry = setTimeout(() => {
        this.retry = null;
        this.processNext();
      }, this.retryMs);
      return false;
    }
    if (result.state !== 'online') {
      this.finish(task, { status: 'failed', error: result.error });
      return true;
    }

    Object.assign(task, {
      status: 'running', startedAt: new Date().toISOString(), host: result.host, engineVersion: result.engineVersion
    });
    addEvent(task, 'running', 'Uruchomiono skrypt przez SSH.');
    this.save(task);
    let lastSave = 0;
    const outcome = await this.transport.execute(task, (stdout, stderr) => {
      const now = Date.now();
      if (now - lastSave >= 500 && (stdout !== task.stdout || stderr !== task.stderr)) {
        task.stdout = stdout;
        task.stderr = stderr;
        this.store.save(task);
        lastSave = now;
      }
    });
    this.finish(task, outcome);
    return true;
  }
}

async function readRequest(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new Error('Żądanie przekracza limit rozmiaru.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function acquireLock(directory) {
  // A separate SQLite database is only used for its OS-held exclusive lock.
  // Abrupt process termination releases ownership without a PID or stale-lock race.
  const { DatabaseSync } = require('node:sqlite');
  const lock = new DatabaseSync(path.join(directory, 'worker-lock.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    return lock;
  } catch (error) {
    lock.close();
    if (error.errcode === 5 || error.errcode === 6) return null;
    throw error;
  }
}

function startWorker({ directory, transport = createSshTransport(), retryMs } = {}) {
  process.umask(0o077);
  const store = new TaskStore(directory);
  const lock = acquireLock(directory);
  if (!lock) return;
  const socket = socketPathFor(directory);
  ensurePrivateDirectory(path.dirname(socket));
  // Only the lock holder may remove the previous worker's socket.
  fs.rmSync(socket, { force: true });
  const queue = new TaskQueue(store, transport, { retryMs });
  const methods = new Map([
    ['ready', () => true], ['listTargets', () => queue.listTargets()], ['create', value => queue.create(value)],
    ['list', () => queue.list()], ['get', id => queue.get(id)], ['acknowledge', id => queue.acknowledge(id)]
  ]);
  let lastRequest = Date.now();
  let requests = 0;
  const server = http.createServer({ requestTimeout: 10_000 }, async (request, response) => {
    requests += 1;
    lastRequest = Date.now();
    try {
      if (request.method !== 'POST' || request.url !== '/') throw new Error('Nieobsługiwane żądanie.');
      const { method, argument } = await readRequest(request);
      if (!methods.has(method)) throw new Error('Nieznana operacja zadania Windows.');
      const result = await methods.get(method)(argument);
      response.end(JSON.stringify({ result }));
    } catch (error) {
      response.end(JSON.stringify({ error: error.message }));
    } finally {
      requests -= 1;
    }
  });
  const idleTimer = setInterval(() => {
    if (!requests && !queue.busy && Date.now() - lastRequest >= IDLE_TIMEOUT) server.close();
  }, 1000);
  server.once('close', () => {
    clearInterval(idleTimer);
    lock.close();
  });
  server.listen(socket, () => {
    fs.chmodSync(socket, 0o600);
    queue.processNext();
  });
  return server;
}

if (require.main === module) startWorker({ directory: process.argv[2] });

module.exports = { startWorker };
