'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createInterface } = require('node:readline');

const printable = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => printable({ id, result });
const threadId = '019c0000-0000-7000-8000-000000000001';
const externalThreadId = '019c0000-0000-7000-8000-000000000002';
const notify = (method, params) => printable({ method, params: { threadId, ...params } });
let negotiate = 0;
let approval;
let turnId;
let turnNumber = 0;
let threadStarted = false;

function completed(status, text) {
  const turn = { id: turnId, status, items: [] };
  if (text) {
    const item = { id: 'agent-' + turnId, type: 'agentMessage', text };
    notify('item/agentMessage/delta', { turnId, itemId: item.id, delta: text.slice(0, 7) });
    notify('item/agentMessage/delta', { turnId, itemId: item.id, delta: text.slice(7) });
    notify('item/completed', { turnId, item });
  }
  notify('turn/completed', { turn });
}

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result, error } = JSON.parse(line);
  switch (method) {
    case 'initialize':
      assert.equal(negotiate++, 0);
      assert.equal(params.capabilities.requiredHumanApproval, true);
      reply(id, { userAgent: 'fake-codex/1' });
      break;
    case 'initialized':
      assert.equal(negotiate++, 1);
      break;
    case 'account/read':
      assert.equal(negotiate++, 2);
      assert.equal(params.refreshToken, false);
      reply(id, { requiresOpenaiAuth: true, account: { type: 'chatgpt' } });
      break;
    case 'thread/list':
      reply(id, { data: [{
        id: externalThreadId, sessionId: externalThreadId, name: 'Syntetyczna rozmowa CLI',
        preview: 'Wiadomość z lokalnego Codex CLI', cwd: params.cwd, updatedAt: 1_798_000_000,
        ephemeral: false, status: { type: 'notLoaded' }, source: 'cli'
      }], nextCursor: null, backwardsCursor: null });
      break;
    case 'thread/resume':
      assert.equal(params.cwd, process.cwd());
      reply(id, { model: 'fixture-model', thread: { id: params.threadId, turns: [{ items: [
        { id: 'external-user', type: 'userMessage', content: [{ type: 'text', text: 'Wiadomość z lokalnego Codex CLI' }] },
        { id: 'external-agent', type: 'agentMessage', text: 'Odpowiedź z lokalnego Codex CLI' }
      ] }] } });
      break;
    case 'thread/start':
      assert.equal(negotiate, 3);
      assert.equal(threadStarted, false);
      threadStarted = true;
      assert.equal(params.cwd, process.cwd());
      assert.equal(params.approvalsReviewer, 'user');
      assert.equal(params.sandbox, 'workspace-write');
      reply(id, { thread: { id: threadId } });
      break;
    case 'turn/start': {
      assert.equal(params.threadId, threadId);
      assert.equal(params.approvalPolicy, 'untrusted');
      assert.equal(params.approvalsReviewer, 'user');
      assert.deepEqual(params.sandboxPolicy.writableRoots, [process.cwd()]);
      assert.equal(params.sandboxPolicy.networkAccess, false);
      turnId = String(++turnNumber);
      const turn = { id: turnId, status: 'inProgress', items: [] };
      const [text, image] = params.input;
      notify('turn/started', { turn });
      reply(id, { turn });

      if (text.text.startsWith('SYNTETYCZNY ZRZUT')) {
        const png = fs.readFileSync(image.path);
        assert.equal(image.type, 'localImage');
        assert.equal(png.subarray(1, 4).toString(), 'PNG');
        assert.equal(fs.statSync(image.path).mode & 0o777, 0o600);
        assert.match(text.text, /Adres widoczny na zrzucie: http:\/\/127\.0\.0\.1:[0-9]+\/one/);
        setTimeout(() => completed('completed', 'Zweryfikowano PNG z lokalnej strony'), 500);
        return;
      }

      assert.equal(image, undefined);
      if (text.text === 'SYNTETYCZNE ANULOWANIE') return;
      if (text.text === 'Szkic istniejącego czatu') {
        setTimeout(() => completed('completed', 'Codex: fixture-model / ' + text.text), 500);
        return;
      }

      assert.equal(text.text, 'SYNTETYCZNE DYKTOWANIE\ndruga linia\n');
      const command = 'printf fixture';
      const item = { id: 'command-' + turnId, type: 'commandExecution', command, status: 'inProgress' };
      notify('item/started', { turnId, item });
      approval = { expected: 'accept', id: 'command-approval' };
      printable({
        method: 'item/commandExecution/requestApproval', id: approval.id,
        params: { threadId, itemId: item.id, turnId, command, cwd: process.cwd(), kind: 'humanCommand' }
      });
      return;
    }
    case 'turn/interrupt':
      assert.equal(params.turnId, turnId);
      assert.equal(params.threadId, threadId);
      reply(id, {});
      completed('interrupted');
      break;
    case undefined:
      assert.equal(id, approval.id);
      if (approval.expected === 'error') {
        assert.equal(error.code, -32601);
        notify('serverRequest/resolved', { requestId: id });
        completed('completed', 'Odpowiedź syntetyczna');
      } else {
        assert.equal(result.decision, approval.expected);
        notify('serverRequest/resolved', { requestId: id });
        if (approval.expected === 'accept') {
          approval = { expected: 'decline', id: 501 };
          notify('item/started', { turnId, item: {
            id: 'change', type: 'fileChange', status: 'inProgress',
            changes: [{ path: 'fixture.txt', diff: '+syntetyczny wpis' }]
          } });
          printable({ id: 501, method: 'item/fileChange/requestApproval', params: { threadId, turnId, itemId: 'change' } });
        } else {
          approval = { expected: 'error', id: 502 };
          printable({ id: 502, method: 'item/tool/call', params: { threadId, turnId, tool: 'browser.capture' } });
        }
      }
      break;
    default:
      throw Error('Unexpected method: ' + method);
  }
});
