'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const {
  CodexChat, listCodexConversations, validateCodexConversationId, codexResumeCommand
} = require('../src/main/codex-chat');

function fakeTransport() {
  const calls = new EventEmitter();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  const emit = message => {
    const bytes = Buffer.from(JSON.stringify(message) + '\n');
    // Fragment every message into short, sometimes split UTF-8 chunks.
    for (let offset = 0; offset < bytes.length; offset += 3) child.stdout.write(bytes.subarray(offset, offset + 3));
  };
  child.stdin.on('data', chunk => {
    const call = JSON.parse(chunk);
    calls.emit(call.method || 'decision', call);
    switch (call.method) {
      case 'initialize': emit({ id: call.id, result: { userAgent: 'synthetic' } }); break;
      case 'account/read': emit({ id: call.id, result: { account: { type: 'chatgpt' } } }); break;
      case 'thread/start': emit({ id: call.id, result: { thread: { id: 'one' } } }); break;
      case 'thread/resume': emit({ id: call.id, result: { model: 'fixture', thread: { id: call.params.threadId,
        turns: [{ items: [
          { id: 'history-user', type: 'userMessage', content: [{ type: 'text', text: 'CLI prompt' }] },
          { id: 'history-agent', type: 'agentMessage', text: 'CLI answer' }
        ] }] } } }); break;
      case 'thread/list': emit({ id: call.id, result: { data: [
        { id: '019c0000-0000-7000-8000-000000000003', cwd: call.params.cwd, name: 'CLI', preview: 'safe preview', updatedAt: 1_798_000_000, status: { type: 'notLoaded' } },
        { id: '019c0000-0000-7000-8000-000000000004', cwd: '/elsewhere', status: { type: 'idle' } },
        { id: '019c0000-0000-7000-8000-000000000005', cwd: call.params.cwd, status: { type: 'active' } }
      ] } }); break;
      case 'turn/start': emit({ id: call.id, result: { turn: { id: 'turn', status: 'inProgress' } } }); break;
      case 'turn/interrupt': emit({ id: call.id, result: {} }); break;
    }
  });
  return { child, calls, emit };
}

async function setup(t, model) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-codex-unit-'));
  const server = fakeTransport();
  const chat = new CodexChat({ cwd, tempRoot: cwd, version: 'test', launch: () => server.child, publish() {}, model });
  t.after(() => {
    chat.dispose();
    fs.rmSync(cwd, { force: true, recursive: true });
  });
  await chat.connect();
  return { chat, cwd, ...server };
}

test('Codex rejects stale or unsafe approval and answers only the selected request', async t => {
  const { chat, emit, calls } = await setup(t);
  await chat.submit('Test', null);
  const params = { threadId: 'one', turnId: 'turn' };
  const method = 'item/commandExecution/requestApproval';
  emit({ id: 8, method, params: { ...params, command: 'printf żółć' } });
  emit({ id: '8', method, params: { ...params, command: 'a'.repeat(12_001) } });
  const [first, second] = chat.snapshot().approvals;
  assert.equal(first.detail, 'printf żółć');
  assert.equal(second.canAccept, false);
  assert.throws(() => chat.decide(second.key, true), /nie można zatwierdzić/);
  const response = once(calls, 'decision');
  chat.decide(second.key, false);
  assert.deepEqual((await response)[0], { id: '8', result: { decision: 'decline' } });
  assert.throws(() => chat.decide(second.key, false), /nieaktualna/);
  assert.equal(chat.snapshot().approvals[0].key, first.key);
  emit({ method: 'serverRequest/resolved', params: { threadId: 'one', requestId: 8 } });
  assert.equal(chat.snapshot().approvals.length, 0);
});

test('Image temp files are deleted on cancel and on process loss', async t => {
  const { chat, cwd, child, emit } = await setup(t);
  const attach = () => {
    chat.attach({ png: Buffer.from('synthetic image'), url: 'http://localhost:3000/', preview: 'data:image/png;base64,AA==' });
    return chat.snapshot().attachment.id;
  };
  const first = attach();
  assert.deepEqual(fs.readdirSync(cwd), []);
  await assert.rejects(chat.submit('Test', 'stale'), /Załącznik uległ zmianie/);
  await chat.submit('Test', first);
  assert.equal(fs.readdirSync(cwd).length, 1);
  chat.cancel();
  emit({ method: 'turn/completed', params: { threadId: 'one', turn: { id: 'turn', status: 'interrupted' } } });
  assert.deepEqual(fs.readdirSync(cwd), []);
  assert.equal(chat.snapshot().busy, false);

  await chat.submit('Test 2', attach());
  assert.equal(fs.readdirSync(cwd).length, 1);
  child.emit('exit');
  assert.deepEqual(fs.readdirSync(cwd), []);
  assert.equal(chat.snapshot().state, 'disconnected');
  assert.equal(chat.snapshot().busy, false);
});

test('Codex passes the chosen model through thread/start with its existing permission policy', async t => {
  const { chat, calls } = await setup(t, 'fixture-model');
  const start = once(calls, 'thread/start');
  await chat.submit('Fixture', null);
  const [{ params }] = await start;
  assert.equal(params.model, 'fixture-model');
  assert.equal(params.approvalPolicy, 'untrusted');
  assert.equal(params.sandbox, 'workspace-write');
  assert.equal(chat.snapshot().providerId, 'codex');
  assert.equal(chat.snapshot().model, 'fixture-model');
});

test('Codex validates the effort level and passes the override to turn/start', async t => {
  const { chat, calls, emit } = await setup(t, 'fixture-model');
  await assert.rejects(chat.submit('Fixture', null, 'no-pe'), /wysiłku/);
  const first = once(calls, 'turn/start');
  await chat.submit('Fixture', null);
  assert.equal((await first)[0].params.effort, undefined);
  emit({ method: 'turn/completed', params: { threadId: 'one', turn: { id: 'turn', status: 'completed' } } });
  const second = once(calls, 'turn/start');
  await chat.submit('Fixture 2', null, 'xhigh');
  assert.equal((await second)[0].params.effort, 'xhigh');
});

test('Codex resumes an exact CLI thread, hydrates history once, and suspends for terminal handoff', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-codex-resume-'));
  const servers = [fakeTransport(), fakeTransport()];
  const id = '019c0000-0000-7000-8000-000000000003';
  const chat = new CodexChat({ cwd, tempRoot: cwd, version: 'test', conversationId: id,
    launch: () => servers.shift().child, publish() {} });
  t.after(() => { chat.dispose(); fs.rmSync(cwd, { force: true, recursive: true }); });
  await chat.connect();
  assert.equal(chat.snapshot().conversationId, id);
  assert.deepEqual(chat.snapshot().rows.map(row => row.text), ['CLI prompt', 'CLI answer']);
  chat.suspend();
  assert.equal(chat.snapshot().state, 'suspended');
  assert.equal(chat.threadId, id);
  await chat.connect();
  assert.equal(chat.snapshot().state, 'ready');
  assert.deepEqual(chat.snapshot().rows.map(row => row.text), ['CLI prompt', 'CLI answer']);
});

test('Codex lists only exact-cwd inactive sessions and validates explicit resume IDs', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-codex-list-'));
  const server = fakeTransport();
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const rows = await listCodexConversations(cwd, () => server.child, 'test');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cwd, cwd);
  assert.equal(rows[0].updatedAt, 1_798_000_000_000);
  const id = rows[0].id;
  assert.equal(validateCodexConversationId(id), id);
  assert.deepEqual(codexResumeCommand(id), { executable: 'codex', args: ['resume', id] });
  assert.throws(() => validateCodexConversationId('latest'), /identyfikator/);
});
