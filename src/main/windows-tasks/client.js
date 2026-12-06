'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { defaultStorePath, ensurePrivateDirectory, socketPathFor, validId, validateSubmission } = require('./store');

function launchWorker(directory, worker, runtime) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(runtime, [worker, directory], {
    cwd: os.homedir(), detached: true, stdio: 'ignore', env
  });
  child.unref();
  return new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
}

function send(socketPath, method, argument) {
  const body = JSON.stringify({ method, argument });
  return new Promise((resolve, reject) => {
    const request = http.request({
      socketPath, path: '/', method: 'POST', agent: false, timeout: 12_000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.once('error', reject);
      response.once('end', () => {
        try {
          const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (message.error) throw new Error(message.error);
          resolve(message.result);
        } catch (error) {
          reject(error);
        }
      });
    });
    let connected = false;
    request.once('socket', socket => {
      socket.once('connect', () => { connected = true; });
    });
    request.once('timeout', () => request.destroy(new Error('Worker zadań Windows nie odpowiedział na czas.')));
    request.once('error', error => {
      if (!connected && (error.code === 'ENOENT' || error.code === 'ECONNREFUSED')) resolve(undefined);
      else reject(error);
    });
    request.end(body);
  });
}

function createClient({
  directory = defaultStorePath(), worker = path.join(__dirname, 'worker.js'), runtime = process.execPath
} = {}) {
  const socket = process.platform === 'darwin' ? socketPathFor(directory) : null;
  let launchInProgress;

  async function waitForWorker() {
    await launchWorker(directory, worker, runtime);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await delay(50);
      if (await send(socket, 'ready')) return;
    }
    throw new Error('Nie udało się uruchomić workera zadań Windows.');
  }

  async function invoke(method, argument) {
    if (!socket) throw new Error('Zadania Windows są dostępne z EBARTNET-UI na MacBooku.');
    ensurePrivateDirectory(path.dirname(socket));
    const result = await send(socket, method, argument);
    if (result !== undefined) return result;
    launchInProgress ??= waitForWorker().finally(() => { launchInProgress = null; });
    await launchInProgress;
    const ready = await send(socket, method, argument);
    if (ready === undefined) throw new Error('Worker zadań Windows zakończył pracę przed przyjęciem żądania.');
    return ready;
  }

  return {
    wake: () => socket && fs.existsSync(directory) ? invoke('list') : Promise.resolve(),
    listTargets: () => socket ? invoke('listTargets') : Promise.resolve([]),
    create: async input => {
      validateSubmission(input);
      const { targetId, engine, script } = input;
      return invoke('create', { targetId, engine, script });
    },
    list: () => socket ? invoke('list') : Promise.resolve([]),
    get: async id => invoke('get', validId(id)),
    acknowledge: async id => invoke('acknowledge', validId(id))
  };
}

module.exports = { createClient };
