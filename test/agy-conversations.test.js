'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const {
  agyResumeCommand, listAgyConversations, validateAgyConversationId
} = require('../src/main/agy-conversations');

const ID = 'e9e8b41b-a672-4def-801c-3346cb2915b6';
const ALIAS_ID = 'e2b9ee88-8a3c-4c8a-9c2a-f9ad6456e5f4';
const OTHER_ID = '9801b155-833f-4ec1-9fd8-12d44cf71226';

function fakeTransport(sessions) {
  const calls = new EventEmitter();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  const emit = message => child.stdout.write(JSON.stringify(message) + '\n');
  child.stdin.on('data', chunk => {
    const request = JSON.parse(chunk);
    calls.emit(request.method, request);
    if (request.method === 'initialize') {
      emit({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1 } });
    } else if (request.method === 'session/list') {
      emit({ jsonrpc: '2.0', id: request.id, result: { sessions } });
    } else {
      throw Error('Unexpected ACP method: ' + request.method);
    }
  });
  return { child, calls };
}

test('Antigravity lists only sessions whose cwd resolves to the selected workspace', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-conversations-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'workspace');
  const alias = path.join(root, 'workspace-alias');
  const other = path.join(root, 'other');
  await Promise.all([fs.mkdir(project), fs.mkdir(other)]);
  await fs.symlink(project, alias);
  const updatedAt = '2026-12-06T15:00:00Z';
  const fixture = fakeTransport([
    { sessionId: ID, cwd: project, title: 'Current workspace', updatedAt },
    { sessionId: ALIAS_ID, cwd: alias, title: 'Workspace alias', updatedAt: '2026-12-06T16:00:00Z' },
    { sessionId: OTHER_ID, cwd: other, title: 'Private other workspace', updatedAt },
    { sessionId: 'invalid-id', cwd: project, title: 'Invalid ID', updatedAt },
    { sessionId: OTHER_ID, cwd: path.join(root, 'deleted'), title: 'Deleted workspace', updatedAt }
  ]);

  const listRequest = new Promise(resolve => fixture.calls.once('session/list', resolve));
  const conversations = await listAgyConversations(alias, () => fixture.child);
  const { params } = await listRequest;
  const projectRoot = await fs.realpath(project);
  assert.equal(params.cwd, projectRoot);
  assert.deepEqual(conversations, [
    { id: ALIAS_ID, name: 'Workspace alias', preview: '', cwd: projectRoot, updatedAt: Date.parse('2026-12-06T16:00:00Z'), source: 'agy' },
    { id: ID, name: 'Current workspace', preview: '', cwd: projectRoot, updatedAt: Date.parse(updatedAt), source: 'agy' }
  ]);
  assert(!JSON.stringify(conversations).includes('Private other workspace'));
  assert.equal(validateAgyConversationId(ID), ID);
  assert.deepEqual(agyResumeCommand(ID), { executable: 'agy', args: ['--conversation', ID] });
  assert.throws(() => agyResumeCommand('latest'), /identyfikator/);
});

test('Antigravity skips the ACP process when the workspace directory is unavailable', async () => {
  let launched = false;
  const result = await listAgyConversations('/a/path/that/does/not/exist', () => { launched = true; });
  assert.deepEqual(result, []);
  assert.equal(launched, false);
});
