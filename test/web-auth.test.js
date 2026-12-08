'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const test = require('node:test');
const { WebSocket, WebSocketServer } = require('ws');
const { configuredOrigins, createRequestAuth, parseCookies } = require('../src/server/request-auth');

const token = 'fixture-token-not-a-real-credential';
const origin = 'https://terminal.example.test';
const auth = createRequestAuth({ token, cookieName: 'session', origins: configuredOrigins(origin, 3040) });

test('web origins are exact and explicitly configured for a proxy', () => {
  const defaults = configuredOrigins(undefined, 3040);
  assert.ok(defaults.has('http://127.0.0.1:3040'));
  assert.ok(defaults.has('http://localhost:3040'));
  for (const value of ['', '*', 'null', 'file:///tmp', 'https://user:pass@host', 'https://host/path', 'https://host?q=1']) {
    assert.throws(() => configuredOrigins(value, 3040));
  }
  for (const bad of [undefined, 'null', 'https://sibling.example.test', 'http://terminal.example.test',
    'https://terminal.example.test:444', `${origin}.evil.test`, `${origin}/`]) {
    assert.equal(auth({ url: `/ws?token=${token}`, headers: { origin: bad } }, { websocket: true }), null);
  }
  assert.ok(auth({ url: '/ws', headers: { origin, cookie: `session=${token}` } }, { websocket: true }));
  assert.equal(auth({ url: '/ws', headers: { origin } }, { websocket: true }), null);
  assert.equal(auth({ url: '/', headers: { origin, cookie: `session=${token}` } }, { websocket: true }), null);
});

test('malformed cookie/URL and duplicate cookie credentials fail safely', () => {
  for (const malformed of ['%', '%Q0', '%E0%A4%A', '%FF']) {
    assert.equal(parseCookies(`session=${malformed}`).size, 0);
    assert.equal(auth({ url: '/', headers: { cookie: `session=${malformed}` } }), null);
  }
  assert.equal(auth({ url: '/', headers: { cookie: `session=${token}; session=bad` } }), null);
  for (const url of [null, 'http://host/', '//host/', 'garbage']) {
    assert.equal(auth({ url, headers: { cookie: `session=${token}` } }), null);
  }
  assert.ok(auth({ url: '/', headers: { host: '[invalid', cookie: `session=${token}` } }));
  assert.ok(auth({ url: `/?token=${token}`, headers: { cookie: 'unrelated=%' } }));
});

test('real HTTP and WebSocket handshakes preserve auth and survive malformed inputs', async (t) => {
  const server = http.createServer((req, res) => res.writeHead(auth(req) ? 200 : 401).end());
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!auth(req, { websocket: true })) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => { ws.send('authenticated'); ws.close(); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { wss.close(); server.close(); });
  const port = server.address().port;
  const request = (cookie) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, headers: { cookie } }, (res) => {
      res.resume(); resolve(res.statusCode);
    }).on('error', reject);
  });
  for (const cookie of ['session=%', 'session=%FF', `session=${token}; other=%`]) {
    assert.equal(await request(cookie), 401);
    assert.equal(await request(`session=${token}`), 200);
  }
  const connect = (headers, query = '') => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`, { headers, handshakeTimeout: 2_000 });
    ws.on('unexpected-response', (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode); });
    ws.on('message', (data) => { ws.close(); resolve(data.toString()); });
    ws.on('error', (error) => { if (!error.message.includes('closed before')) reject(error); });
  });
  assert.equal(await connect({ cookie: `session=${token}`, origin }), 'authenticated');
  assert.equal(await connect({ cookie: `session=${token}`, origin: 'https://sibling.example.test' }), 403);
  assert.equal(await connect({ origin: 'https://sibling.example.test' }, `?token=${token}`), 403);
  assert.equal(await connect({ cookie: `session=${token}` }), 403);
  assert.equal(await connect({ origin, cookie: 'session=%' }), 403);
  assert.equal(await connect({ origin }), 403);
  assert.equal(await connect({ origin }, `?token=${token}`), 'authenticated');
  assert.equal(await request(`session=${token}`), 200);
});
