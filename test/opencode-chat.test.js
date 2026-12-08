'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { OpenCodeChat } = require('../src/main/opencode-chat');

function fakeTransport() {
  const calls = new EventEmitter();
  const requests = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  const emit = message => child.stdout.write(JSON.stringify(message) + '\n');
  child.stdin.on('data', chunk => {
    const request = JSON.parse(chunk);
    requests.push(request);
    calls.emit(request.method, request);
    switch (request.method) {
      case 'initialize':
        emit({ jsonrpc: '2.0', id: request.id,
          result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
        break;
      case 'session/new':
        emit({ jsonrpc: '2.0', id: request.id, result: { sessionId: 'ses_opencode' } });
        break;
      case 'session/set_config_option':
        emit({ jsonrpc: '2.0', id: request.id, result: {} });
        break;
      case 'session/prompt':
        emit({ jsonrpc: '2.0', method: 'session/update', params: {
          sessionId: request.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OpenCode answer' } }
        } });
        emit({ jsonrpc: '2.0', id: request.id, result: { stopReason: 'end_turn' } });
        break;
      default:
        throw Error('Unexpected ACP method: ' + request.method);
    }
  });
  return { child, calls, requests };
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

test('OpenCode runs over ACP, sets the model via config option, and sends image prompts', async t => {
  const server = fakeTransport();
  const chat = new OpenCodeChat({
    cwd: '/fixture', chatId: 'oc-test', model: 'anthropic/claude-sonnet-5-5', publish() {},
    launch(id, args) {
      assert.equal(id, 'opencode');
      assert.deepEqual(args, ['acp']);
      return server.child;
    }
  });
  t.after(() => chat.dispose());

  await chat.connect();
  assert.equal(chat.snapshot().providerId, 'opencode');
  assert.equal(chat.snapshot().conversationId, 'ses_opencode');
  assert.equal(chat.snapshot().model, 'anthropic/claude-sonnet-5-5');
  // Model idzie przez session/set_config_option, bez sztywnego trybu plan.
  assert.deepEqual(server.requests.map(request => request.method), [
    'initialize', 'session/new', 'session/set_config_option'
  ]);
  assert.deepEqual(server.requests.at(-1).params, {
    sessionId: 'ses_opencode', configId: 'model', value: 'anthropic/claude-sonnet-5-5'
  });

  chat.attach({ png: Buffer.from('image'), preview: 'data:image/png;base64,aW1hZ2U=' });
  chat.submit('Co jest na obrazku?', chat.snapshot().attachment.id);
  await waitForTurn(chat);
  const prompt = server.requests.find(request => request.method === 'session/prompt').params.prompt;
  assert.deepEqual(prompt[1], { type: 'image', mimeType: 'image/png', data: Buffer.from('image').toString('base64') });
  assert.deepEqual(chat.snapshot().rows.map(row => [row.label, row.text]), [
    ['Ty', 'Co jest na obrazku?'], ['OpenCode', 'OpenCode answer']
  ]);
});

test('OpenCode sends text attachments inline with the prompt', async t => {
  const server = fakeTransport();
  const chat = new OpenCodeChat({
    cwd: '/fixture', chatId: 'oc-text', publish() {},
    launch: () => server.child
  });
  t.after(() => chat.dispose());
  await chat.connect();
  chat.attach({ kind: 'text', name: 'notes.md', text: 'fixture content' });
  chat.submit('Podsumuj', chat.snapshot().attachment.id);
  await waitForTurn(chat);
  const prompt = server.requests.find(request => request.method === 'session/prompt').params.prompt;
  assert.equal(prompt.length, 1);
  assert.match(prompt[0].text, /Plik notes\.md/);
  assert.match(prompt[0].text, /fixture content/);
  assert.equal(chat.snapshot().rows[0].attachmentName, 'notes.md');
});
