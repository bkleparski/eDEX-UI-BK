'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  herdrSession,
  workerLaunchCommand,
  safeServerEnvironment,
  writeLaunchPayload,
  normalizeWorker,
  writeWorkerMetadata
} = require('../resources/bin/eb-herdr');

test('Herdr shell command passes only the one-use payload path', () => {
  const command = workerLaunchCommand('/private/tmp/launch file.sh');
  assert.match(command, /^exec zsh -lic /);
  assert.match(command, /launch file\.sh/);
  assert.doesNotMatch(command, /codex|--no-daemon/);
});

test('Codex launch payload adds one no-daemon flag and preserves shell arguments', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-herdr-test-'));
  try {
    const payloadPath = writeLaunchPayload('codex', ['--no-daemon', "O'Brien; echo unsafe"], {});
    const payload = fs.readFileSync(payloadPath, 'utf8');
    assert.equal((payload.match(/--no-daemon/g) || []).length, 1);
    assert.match(payload, /'O'\\''Brien; echo unsafe'/);
    assert.equal(fs.statSync(payloadPath).mode & 0o777, 0o600);
    fs.unlinkSync(payloadPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('server environment excludes per-terminal credentials and sessions', () => {
  const safe = safeServerEnvironment({
    HOME: '/Users/test', PATH: '/usr/bin', EDEX_AI_TOKEN: 'secret', EDEX_BROWSER_SESSION: 'private',
    EDEX_AI_SOCKET: '/tmp/assistant.sock', EB_HERDR_HANDOFF_TOKEN: 'handoff'
  });
  assert.deepEqual(safe, { HOME: '/Users/test', PATH: '/usr/bin' });
});

test('worker IDs accept Herdr sequence numbers and reject altered identifiers', () => {
  assert.deepEqual(normalizeWorker({ pane_id: 'w9:p1', workspace_id: 'w9', name: 'worker-9' }), {
    paneId: 'w9:p1', workspaceId: 'w9', agentName: 'worker-9'
  });
  assert.deepEqual(normalizeWorker({ pane_id: 'wG:pA', workspace_id: 'wG', name: 'worker-_g' }), {
    paneId: 'wG:pA', workspaceId: 'wG', agentName: 'worker-_g'
  });
  assert.throws(() => normalizeWorker({ pane_id: 'w9:p1;rm', workspace_id: 'w9', name: 'worker-9' }));
});

test('unnamed agents attach by pane in the reported workspace', () => {
  const agent = { pane_id: 'w9:p2', workspace_id: 'w9' };
  assert.deepEqual(normalizeWorker(agent, true), { paneId: 'w9:p2', workspaceId: 'w9', agentName: 'w9:p2' });
  assert.throws(() => normalizeWorker({ ...agent, workspace_id: 'w1' }, true));
  assert.throws(() => normalizeWorker(agent));
});

test('worker metadata records only validated Herdr IDs and the handoff token', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-herdr-meta-'));
  const filePath = path.join(directory, 'worker.json');
  try {
    writeWorkerMetadata(filePath, 'ebartnet-ui-test', 'codex', {
      paneId: 'w9:p1', workspaceId: 'w9', agentName: 'worker-9'
    }, 'attached', { EB_HERDR_HANDOFF_TOKEN: 'private-token' });
    const metadata = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(metadata.agentName, 'Codex');
    assert.equal(metadata.herdrPaneId, 'w9:p1');
    assert.equal(metadata.herdrWorkspaceId, 'w9');
    assert.equal(metadata.herdrHandoffToken, 'private-token');
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    writeWorkerMetadata(filePath, 'ebartnet-ui-test', 'codex', {
      paneId: 'w9:p1', workspaceId: 'w9', agentName: 'worker-9'
    }, 'detached', {});
    assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).herdrHandoffToken, 'private-token');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Herdr session names are bounded and path-safe', () => {
  assert.equal(herdrSession({ EDEX_HERDR_SESSION: 'edex-profile-123' }), 'edex-profile-123');
  assert.equal(herdrSession({}), 'ebartnet-ui');
  assert.throws(() => herdrSession({ EDEX_HERDR_SESSION: '../default' }));
});
