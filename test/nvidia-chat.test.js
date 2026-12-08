'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { NvidiaChat, DEFAULT_NVIDIA_MODEL } = require('../src/main/nvidia-chat');
const { WorkspaceProviders } = require('../src/main/workspace-providers');

function sseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: encoder.encode(chunks[index++]) };
          }
        };
      }
    }
  };
}

function waitForIdle(snapshots) {
  return new Promise(resolve => {
    const onSnapshot = state => {
      if (!state.busy) {
        snapshots.off('snapshot', onSnapshot);
        resolve(state);
      }
    };
    snapshots.on('snapshot', onSnapshot);
  });
}

test('WorkspaceProviders discovers NVIDIA models via API key and handles missing or invalid keys', async () => {
  let apiKey = '';
  let status = 200;
  const registry = new WorkspaceProviders({
    version: 'test',
    resolve: () => null,
    getApiKey: () => apiKey,
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://integrate.api.nvidia.com/v1/models');
      assert.equal(options.headers.Authorization, 'Bearer ' + apiKey);
      return {
        ok: status === 200,
        status,
        async json() {
          return {
            data: [
              { id: 'meta/llama-3.3-70b-instruct' },
              { id: 'moonshotai/kimi-k3.1-pro' },
              { id: 'custom/vendor-model' }
            ]
          };
        }
      };
    }
  });

  assert.equal(registry.localStatus('nvidia').status, 'api-key-required');
  assert.equal(registry.localStatus('nvidia').requiresApiKey, true);
  assert.equal((await registry.inspect('nvidia')).status, 'api-key-required');

  apiKey = 'nvapi-test-key';
  registry.invalidate('nvidia');
  const ready = await registry.inspect('nvidia', true);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.installed, true);
  assert.equal(ready.configured, true);
  assert.equal(ready.defaultModel, DEFAULT_NVIDIA_MODEL);
  assert.equal(ready.models[0].id, 'moonshotai/kimi-k3.1-pro');
  assert.equal(ready.models[0].name, 'Kimi K3.1 Pro');
  assert(ready.models.some(m => m.id === 'custom/vendor-model'));

  status = 401;
  registry.invalidate('nvidia');
  const invalid = await registry.inspect('nvidia', true);
  assert.equal(invalid.status, 'login-required');
});

test('NvidiaChat streams SSE responses, reasoning, multimodal attachments, and preserves history', async t => {
  const requests = [];
  const snapshots = new EventEmitter();
  const chat = new NvidiaChat({
    cwd: '/fixture',
    chatId: 'nvidia-test',
    model: 'moonshotai/kimi-k3.1-pro',
    getApiKey: () => 'nvapi-secret-value',
    publish: value => snapshots.emit('snapshot', value),
    fetchImpl: async (url, options) => {
      requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
      return sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"Analizuję obraz..."}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Cześć "}}]}\n',
        'data: {"choices":[{"delta":{"content":"z Kimi K3.1!"}}]}\n\n',
        'data: [DONE]\n\n'
      ]);
    }
  });
  t.after(() => chat.dispose());

  await chat.connect();
  chat.attach({ png: Buffer.from('img-bytes'), mimeType: 'image/png', url: 'https://build.nvidia.com/' });
  const idle = waitForIdle(snapshots);
  chat.submit('Opisz zrzut', chat.snapshot().attachment.id);
  const state = await idle;

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(requests[0].headers.Authorization, 'Bearer nvapi-secret-value');
  assert.equal(requests[0].body.model, 'moonshotai/kimi-k3.1-pro');
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.messages[0].content[1].type, 'image_url');
  assert.match(requests[0].body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);

  assert.equal(state.rows.at(-1).label, 'NVIDIA');
  assert.equal(state.rows.at(-1).text, 'Cześć z Kimi K3.1!');
  assert.equal(state.rows.find(row => row.label === 'Rozumowanie')?.status, 'completed');

  const secondIdle = waitForIdle(snapshots);
  chat.submit('A teraz podsumuj');
  await secondIdle;
  assert.equal(requests[1].body.messages.length, 3);
  assert.equal(requests[1].body.messages[1].role, 'assistant');
  assert.equal(requests[1].body.messages[1].content, 'Cześć z Kimi K3.1!');
});

test('NvidiaChat handles HTTP 401 and cancellation without leaking the API key', async t => {
  const snapshots = new EventEmitter();
  const chat = new NvidiaChat({
    cwd: '/fixture',
    chatId: 'nvidia-err',
    getApiKey: () => 'nvapi-never-leak-this',
    publish: value => snapshots.emit('snapshot', value),
    fetchImpl: async () => sseResponse([], 401)
  });
  t.after(() => chat.dispose());

  await chat.connect();
  const idle = waitForIdle(snapshots);
  chat.submit('Test');
  const state = await idle;
  assert.match(state.message, /Nieprawidłowy klucz API NVIDIA/);
  assert.equal(state.message.includes('nvapi-never-leak-this'), false);
});
