'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { startWorker } = require('../../src/main/windows-tasks/worker');

const directory = process.argv[2];
const file = name => path.join(directory, name);
const transport = {
  async probe() {
    return fs.existsSync(file('online'))
      ? { state: 'online', host: 'WIN11-CTI', engineVersion: '7.7.0' }
      : { state: 'offline' };
  },
  async execute(task, capture) {
    fs.appendFileSync(file('executions'), task.id + '\n');
    capture('częściowy wynik', '');
    while (!fs.existsSync(file('finish'))) await delay(50);
    return { status: 'failed', exitCode: 7, stdout: 'Zażółć 🍀', stderr: 'Błąd ąęź' };
  }
};
const server = startWorker({ directory, transport, retryMs: 100 });
if (server) fs.writeFileSync(file('worker-pid'), String(process.pid));
