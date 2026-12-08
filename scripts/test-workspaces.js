'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electron = process.env.EDEX_WORKSPACES_RUNNER_CHILD || require('electron');
const childEnv = { ...process.env, EDEX_WORKSPACES_TEST: '1' };
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.'], {
  cwd: root,
  env: childEnv,
  stdio: ['inherit', 'pipe', 'pipe']
});

let output = '';
let timedOut = false;
const timeout = setTimeout(() => {
  timedOut = true;
  console.error('Workspaces UI test failed: Electron exceeded the 240-second timeout.');
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
}, 240_000);

for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    output += chunk;
    (stream === child.stdout ? process.stdout : process.stderr).write(chunk);
  });
}

child.once('error', (error) => {
  clearTimeout(timeout);
  console.error(`Workspaces UI test failed: could not launch Electron (${error.message}).`);
  process.exitCode = 1;
});

child.once('close', (code, signal) => {
  clearTimeout(timeout);
  const marker = output.match(/^WORKSPACES_E2E_PASS ([1-9]\d*)\s*$/m);
  if (timedOut || code !== 0 || !marker) {
    if (!marker && !timedOut) {
      console.error(`Workspaces UI test failed: expected success marker missing (exit=${code}, signal=${signal || 'none'}).`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Workspaces E2E runner verified all ${marker[1]} assertions and Electron exit code 0.`);
});
