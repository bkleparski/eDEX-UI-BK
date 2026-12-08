'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { AgyChat } = require('../src/main/agy-chat');

const SESSION_ID = 'e9e8b41b-a672-4def-801c-3346cb2915b6';

function fakeTransport({ sessionId = SESSION_ID, history = [], answer = '394', loadError = false } = {}) {
  const calls = new EventEmitter();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  const emit = message => child.stdout.write(JSON.stringify(message) + '\n');
  child.stdin.on('data', chunk => {
    const request = JSON.parse(chunk);
    calls.emit(request.method, request);
    switch (request.method) {
      case 'initialize':
        emit({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1 } });
        break;
      case 'session/new':
        emit({ jsonrpc: '2.0', id: request.id, result: { sessionId, models: { currentModelId: 'fixture' } } });
        break;
      case 'session/load':
        for (const [kind, text] of history) {
          emit({ jsonrpc: '2.0', method: 'session/update', params: {
            sessionId: request.params.sessionId,
            update: { sessionUpdate: kind, content: { type: 'text', text } }
          } });
        }
        emit(loadError
          ? { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Fixture load failure' } }
          : { jsonrpc: '2.0', id: request.id, result: { sessionId: request.params.sessionId } });
        break;
      case 'session/set_mode':
      case 'session/set_model':
        emit({ jsonrpc: '2.0', id: request.id, result: {} });
        break;
      case 'session/prompt':
        emit({ jsonrpc: '2.0', method: 'session/update', params: {
          sessionId: request.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } }
        } });
        emit({ jsonrpc: '2.0', id: request.id, result: { stopReason: 'end_turn' } });
        break;
      default:
        throw Error('Unexpected ACP method: ' + request.method);
    }
  });
  return { child, calls };
}

function waitForTurn(chat) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (!chat.turn) return resolve();
      if (Date.now() - started > 5_000) return reject(Error('Timed out waiting for fixture turn.'));
      setTimeout(poll, 10);
    };
    poll();
  });
}

test('Antigravity resumes an exact ACP session, restores history, and reconnects after suspension', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chat-resume-'));
  const fixtures = [
    fakeTransport({ history: [
      ['user_message_chunk', 'Calculate 17 times 23.'],
      ['agent_message_chunk', '3'],
      ['agent_message_chunk', '91']
    ] }),
    fakeTransport({ history: [
      ['user_message_chunk', 'Calculate 17 times 23.'],
      ['agent_message_chunk', '391']
    ] })
  ];
  const chat = new AgyChat({ cwd, chatId: 'agy-resume', conversationId: SESSION_ID,
    launch: () => fixtures.shift().child, publish() {} });
  t.after(() => { chat.dispose(); fs.rmSync(cwd, { force: true, recursive: true }); });

  await chat.connect();
  assert.equal(chat.sessionId, SESSION_ID);
  assert.equal(chat.snapshot().conversationId, SESSION_ID);
  assert.deepEqual(chat.snapshot().rows.map(row => [row.label, row.text]), [
    ['Ty', 'Calculate 17 times 23.'], ['Antigravity', '391']
  ]);
  chat.suspend();
  assert.equal(chat.snapshot().state, 'suspended');
  assert.deepEqual(chat.snapshot().rows.map(row => row.text), ['Calculate 17 times 23.', '391']);

  await chat.connect();
  assert.equal(chat.snapshot().state, 'ready');
  assert.equal(chat.snapshot().conversationId, SESSION_ID);
  assert.deepEqual(chat.snapshot().rows.map(row => row.text), ['Calculate 17 times 23.', '391']);
  await chat.submit('What is the next result?');
  await waitForTurn(chat);
  assert.deepEqual(chat.snapshot().rows.map(row => row.text), [
    'Calculate 17 times 23.', '391', 'What is the next result?', '394'
  ]);
});

test('Antigravity creates a new session and retains its ACP-provided ID', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chat-new-'));
  const fixture = fakeTransport({ sessionId: 'acp-session-one' });
  const chat = new AgyChat({ cwd, chatId: 'agy-new', launch: () => fixture.child, publish() {} });
  t.after(() => { chat.dispose(); fs.rmSync(cwd, { force: true, recursive: true }); });

  const modeRequest = new Promise(resolve => fixture.calls.once('session/set_mode', resolve));
  await chat.connect();
  const { params } = await modeRequest;
  assert.equal(params.modeId, 'plan');
  assert.equal(chat.sessionId, 'acp-session-one');
  assert.equal(chat.snapshot().conversationId, 'acp-session-one');
});

test('Antigravity keeps its previous transcript if session/load fails after a partial replay', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chat-load-error-'));
  const fixtures = [
    fakeTransport({ sessionId: SESSION_ID, answer: '391' }),
    fakeTransport({ history: [['user_message_chunk', 'Partial replay']], loadError: true })
  ];
  const chat = new AgyChat({ cwd, chatId: 'agy-load-error', launch: () => fixtures.shift().child, publish() {} });
  t.after(() => { chat.dispose(); fs.rmSync(cwd, { force: true, recursive: true }); });

  await chat.connect();
  await chat.submit('Calculate 17 times 23.');
  await waitForTurn(chat);
  const originalRows = chat.snapshot().rows.map(row => ({ ...row }));
  chat.suspend();

  await assert.rejects(chat.connect(), /CLI odrzucił żądanie: Antigravity CLI/);
  assert.deepEqual(chat.snapshot().rows, originalRows);
  assert.equal(chat.snapshot().state, 'disconnected');
});
