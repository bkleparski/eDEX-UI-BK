'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, nativeImage, session, shell } = require('electron');
const { waitForRendererCondition } = require('./visual-test');
const { BrowserCredentials } = require('../browser-credentials');

function createTestBrowserCredentials(directory) {
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'workspace-test',
    encryptString: value => Buffer.from('fixture:' + Buffer.from(value).toString('base64')),
    decryptString: value => {
      const encoded = value.toString();
      if (!encoded.startsWith('fixture:')) throw Error('Invalid fixture ciphertext.');
      return Buffer.from(encoded.slice(8), 'base64').toString();
    }
  };
  return new BrowserCredentials(directory, { storage });
}

function launchFakeCodex(cwd) {
  const code = fs.readFileSync(path.join(__dirname, 'fake-codex-server.js'), 'utf8');
  return spawn(process.execPath, ['-e', code], {
    cwd, stdio: ['pipe', 'pipe', 'inherit'], env: { ELECTRON_RUN_AS_NODE: '1' }
  });
}

function fakeAgent(provider, model) {
  if (provider !== 'agy') throw Error('Workspace fixture supports only the active Antigravity adapter.');
  const lines = require('node:readline').createInterface({ input: process.stdin });
  const reply = message => process.stdout.write(JSON.stringify(message) + '\n');
  lines.on('line', line => {
    const { id, method, params } = JSON.parse(line);
    const sessionId = '019c0000-0000-7000-8000-000000000003';
    let result = {};
    if (method === 'initialize') {
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: { image: true } } };
    } else if (method === 'session/new') {
      result = { sessionId: require('node:crypto').randomUUID(), models: { currentModelId: 'agy-default' } };
    } else if (method === 'session/list') {
      result = { sessions: [{ sessionId, cwd: process.cwd(), title: 'Rozmowa AGY z CLI',
        updatedAt: '2026-12-01T10:00:00Z' }] };
    } else if (method === 'session/load') {
      require('node:assert/strict').equal(params.sessionId, sessionId);
      for (const [sessionUpdate, text] of [
        ['user_message_chunk', 'Pytanie z terminala AGY'], ['agent_message_chunk', 'Odpowiedź z terminala AGY']
      ]) {
        reply({ method: 'session/update', params: { sessionId, update: {
          sessionUpdate, content: { type: 'text', text }
        } } });
      }
      result = { models: { currentModelId: 'agy-default' } };
    } else if (method === 'session/set_model') {
      if (params.modelId === 'agy-failure') {
        reply({ id, error: { code: -32602, message: 'Fixture odmówiła zmiany modelu' } });
        return;
      }
      model = params.modelId;
    } else if (method === 'session/prompt') {
      const [text, image] = params.prompt;
      require('node:assert/strict').match(text.text, /^Szkic pustego czatu/);
      require('node:assert/strict').equal(Buffer.from(image.data, 'base64').subarray(1, 4).toString(), 'PNG');
      reply({ method: 'session/update', params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Antigravity: ' + model } }
      } });
      result = { stopReason: 'end_turn' };
    }
    reply({ id, result });
  });
}

function launchFakeAgent(provider, args, cwd) {
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'default';
  const code = '(' + fakeAgent.toString() + ')(' + JSON.stringify(provider) + ', ' + JSON.stringify(model) + ')';
  return spawn(process.execPath, ['-e', code], {
    cwd, stdio: ['pipe', 'pipe', 'inherit'], env: { ELECTRON_RUN_AS_NODE: '1' }
  });
}

function fixtureProviders() {
  const available = [
    { id: 'codex', name: 'Codex', installed: true, version: '1.0.0', status: 'ready',
      models: [{ id: 'fixture-model', name: 'Fixture model' }], defaultModel: 'fixture-model' },
    { id: 'agy', name: 'Antigravity', installed: true, version: '1.0.0', status: 'ready',
      models: [{ id: 'agy-fast', name: 'Fast' }, { id: 'agy-pro', name: 'Pro' }, { id: 'agy-failure', name: 'Failure' }],
      defaultModel: null }
  ];
  const find = id => available.find(provider => provider.id === id);
  return { list: async () => available, inspect: async id => find(id), localStatus: find };
}

function createTestConfigStore() {
  let handoffReads = 0;
  return {
    get: () => ({ chatProviders: ['codex', 'agy'],
      get agentEnvironment() { handoffReads += 1; return handoffReads > 1 ? 'herdr' : 'direct'; }
    }),
    update() {}
  };
}

function createHerdrWorkerStatus() {
  let checks = 0;
  return async (_senderId, terminalSessionId, previousContext, handoffToken) => {
    if (!terminalSessionId) return { managed: false };
    assert.match(handoffToken, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    const workerContext = previousContext || {
      herdrPaneId: 'w1:p1', herdrWorkspaceId: 'w1', herdrAgentName: 'codex', herdrHandoffToken: handoffToken
    };
    assert.equal(workerContext.herdrHandoffToken, handoffToken);
    return { managed: true, active: checks++ === 0, workerContext };
  };
}

function setupWorkspaceToolsTest(root) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const sandbox = fs.mkdtempSync(path.join(root, 'workspace-fixture-'));
  return fs.realpathSync(sandbox);
}

async function startFixture() {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url);
    if (request.url === '/redirect') {
      response.writeHead(302, { location: 'file:///private/tmp' }).end();
      return;
    }
    const color = request.url === '/two' ? '#21562e' : '#2c436e';
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>Local workspace fixture</title><body style="background:${color};color:white">
      <a id="next" style="color:white" href="/two">Next</a>
      <a id="file" style="color:white" href="file:///private/tmp">Forbidden</a>
      <a id="data" style="color:white" href="data:text/html,Forbidden">Forbidden data</a>
      <input aria-label="Browser input"></body>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, requests, root: 'http://127.0.0.1:' + server.address().port };
}

async function startSecureCredentialFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-credential-cert-'));
  const key = path.join(directory, 'key.pem');
  const cert = path.join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  const requests = [];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
    requests.push(request.url);
    response.setHeader('content-type', 'text/html');
    response.end(request.url === '/password'
      ? '<form><input type="password" autocomplete="current-password"></form>'
      : request.url === '/register'
        ? '<form><input type="email" autocomplete="username"><input type="password" autocomplete="new-password"></form>'
        : request.url === '/mfa'
          ? '<form><input type="email" autocomplete="username"><input type="password" autocomplete="current-password"><input name="otp" autocomplete="one-time-code"></form>'
          : '<form><input type="email" autocomplete="username"><input type="password" autocomplete="current-password"></form>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const secondServer = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end('<form><input type="email" autocomplete="username"><input type="password"></form>');
  });
  await new Promise(resolve => secondServer.listen(0, '127.0.0.1', resolve));
  return {
    server, secondServer, requests, directory,
    origin: 'https://localhost:' + server.address().port,
    secondOrigin: 'https://localhost:' + secondServer.address().port
  };
}

async function run(window, ownerFor, cwd) {
  const { server, requests, root } = await startFixture();
  let credentialFixture;
  let credentialSession;
  let openBotProtocol;
  const hud = window.webContents;
  const js = code => hud.executeJavaScript(code);
  const el = id => `document.getElementById('workspace${id}')`;
  const click = id => js(el(id) + '.click()');
  const clickVisible = async id => {
    const point = await js(`(() => {
      const element = ${el(id)};
      const rect = element.getBoundingClientRect();
      if (element.hidden || rect.width <= 0 || rect.height <= 0) throw Error('Element nie jest widoczny: ' + element.id);
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    hud.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    hud.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  };
  const wait = async (condition, label) => {
    assert(await waitForRendererCondition(hud, condition, { timeoutMs: 9_000 }), 'Brak: ' + label);
  };
  const entry = () => ownerFor(window).entries.get('default');
  const chat = () => entry().chats.values().next().value?.chat;
  const browser = () => entry().browser;
  const tabs = kind => js(`[...document.querySelectorAll('#workspaceTabs .workspace-tab${kind ? `[data-kind="${kind}"]` : ''}')].map(tab => tab.textContent)`);

  // Opcjonalne zrzuty do porównania przed/po: EDEX_WORKSPACE_TOOLS_SHOTS=<katalog>.
  async function shot(name) {
    const directory = process.env.EDEX_WORKSPACE_TOOLS_SHOTS;
    if (!directory) return;
    fs.mkdirSync(directory, { recursive: true });
    await delay(250);
    fs.writeFileSync(path.join(directory, name + '.png'), (await window.webContents.capturePage()).toPNG());
  }

  async function waitBrowserVisibility(visible) {
    const deadline = Date.now() + 5_000;
    while (browser().visible !== visible && Date.now() < deadline) await delay(50);
    assert.equal(browser().visible, visible);
  }

  async function navigateCredential(url) {
    const contents = browser().contents;
    const loaded = once(contents, 'did-finish-load');
    await address(url);
    await loaded;
    await waitBrowserVisibility(true);
    assert.equal(new URL(contents.getURL()).pathname, new URL(url).pathname);
    assert.equal(await contents.executeJavaScript('document.readyState'), 'complete');
    return contents;
  }

  async function waitBrowserBounds() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const expected = await js(`(() => {
        const r = ${el('Viewport')}.getBoundingClientRect();
        return { x: Math.ceil(r.left), y: Math.ceil(r.top), width: Math.floor(r.right) - Math.ceil(r.left), height: Math.floor(r.bottom) - Math.ceil(r.top) };
      })()`);
      const actual = browser().view.getBounds();
      if (browser().visible && JSON.stringify(actual) === JSON.stringify(expected)) return;
      await delay(30);
    }
    throw Error('Natywny widok nie zwolnił miejsca dla panelu poświadczeń.');
  }

  async function choose(id) {
    await click('Add');
    await click('Add' + id);
  }

  async function pick(id, value) {
    await js(`(() => {
      const field = ${el(id)};
      if (field.disabled) throw Error('Selektor zablokowany: ' + field.id);
      field.value = ${JSON.stringify(value)};
      if (field.value !== ${JSON.stringify(value)}) throw Error('Brak opcji: ' + field.id);
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait('!' + el(id) + '.disabled', 'zakończenie zmiany w ' + id);
  }

  async function address(url) {
    await js(`(() => {
      ${el('Address')}.value = ${JSON.stringify(url)};
      ${el('Address')}.dispatchEvent(new Event('input'));
      ${el('AddressForm')}.requestSubmit();
    })()`);
  }

  async function paste(value) {
    // VoiceInk's paste uses the platform edit path. A synthetic paste event
    // verifies multiline text handling without touching the actual clipboard.
    await js(`(() => {
      const field = ${el('Prompt')};
      field.focus();
      const range = new DataTransfer();
      range.setData('text/plain', ${JSON.stringify(value)});
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: range, bubbles: true }));
      document.execCommand('insertText', false, range.getData('text/plain'));
    })()`);
  }

  try {
    window.show();
    await wait("document.body.classList.contains('boot-complete') && window.tabsApi.activeSession()?.online", 'terminal gotowy');
    await wait(`(() => {
      const session = window.tabsApi.activeSession();
      const screen = session?.container.querySelector('.xterm-screen');
      const rect = screen?.getBoundingClientRect();
      const fit = session?.fitAddon.proposeDimensions();
      return session?.id === window.tabsApi.activeSessionId && screen?.getClientRects().length
        && rect?.width > 0 && rect?.height > 0 && session.terminal.cols > 0 && session.terminal.rows > 0
        && fit?.cols === session.terminal.cols && fit?.rows === session.terminal.rows;
    })()`, 'widoczny terminal jest dopasowany');
    await js(`window.terminalApi.write(window.tabsApi.activeSessionId, ${JSON.stringify('cd ' + cwd + '\n')})`);
    await wait(`window.tabsApi.activeSession()?.lastCwd === ${JSON.stringify(cwd)}`, 'katalog terminala');
    await wait(`(() => {
      const session = window.tabsApi.activeSession();
      const buffer = session?.terminal.buffer.active;
      const current = buffer?.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true).trim();
      return Boolean(current) && session?.id === window.tabsApi.activeSessionId;
    })()`, 'gotowy prompt na aktywnym terminalu');
    if (process.env.EDEX_SOURCE_CONTROL_ONLY === '1') {
      const fixture = path.join(cwd, 'source-control-fixture');
      fs.mkdirSync(fixture, { recursive: true });
      const git = args => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' });
      git(['init', '--quiet', '--initial-branch=main']);
      git(['config', 'user.name', 'EBARTNET UI fixture']);
      git(['config', 'user.email', 'fixture@example.invalid']);
      fs.writeFileSync(path.join(fixture, 'staged-visible.txt'), 'base\n');
      git(['add', '.']); git(['commit', '--quiet', '-m', 'Initial']);
      fs.writeFileSync(path.join(fixture, 'staged-visible.txt'), 'staged update\n');
      git(['add', '.']);
      for (let i = 0; i < 12; i++) {
        const name = `long-${i}-${'project-file-name-'.repeat(2)}.txt`;
        fs.writeFileSync(path.join(fixture, name), 'staged fixture\n'); git(['add', name]);
      }
      const session = await js('window.tabsApi.activeSessionId');
      await js(`window.terminalApi.write(${JSON.stringify(session)}, ${JSON.stringify('cd ' + fixture + '\r')})`);
      await wait(`window.gitApi.status(${JSON.stringify(session)}).then(data => data.root === ${JSON.stringify(fixture)}, () => false)`, 'repo fixture');
      window.setSize(960, 640); await delay(250); await js("window.actionsApi.run('scm.toggle')");
      await wait("document.querySelector('.scm-panel section h3')?.textContent === 'main'", 'panel SCM');
      const initial = await js(`(() => { const p=document.querySelector('.scm-panel'),s=p.querySelector('section'),r=p.getBoundingClientRect(),sync=s.querySelector('.scm-commit'); return {bounds:r.toJSON(), viewport:{width:innerWidth,height:innerHeight}, hidden:p.querySelector(':scope > pre').hidden, scroll:s.scrollHeight>s.clientHeight&&s.tabIndex===0, neutral:s.textContent.includes('Brak skonfigurowanego upstreamu'), disabled:[...sync.querySelectorAll('button')].every(b=>b.disabled)} })()`);
      assert(initial.bounds.left >= 0 && initial.bounds.top >= 0 && initial.bounds.right <= initial.viewport.width + 1 && initial.bounds.bottom <= initial.viewport.height + 1);
      assert(initial.hidden && initial.scroll && initial.neutral && initial.disabled, JSON.stringify(initial));
      assert(await js(`(() => { const p=document.querySelector('.scm-panel'),r=p.getBoundingClientRect(); return [...p.querySelectorAll('button')].every(b=>{const x=b.getBoundingClientRect();return x.left>=r.left-1&&x.right<=r.right+1}) })()`), 'przyciski mieszczą się w panelu');
      await js(`(() => { const b=[...document.querySelectorAll('.scm-row button')].find(x=>x.textContent.includes('staged-visible.txt')); b.scrollIntoView({block:'center'}); const r=b.getBoundingClientRect(); window.__scmPoint={x:r.left+r.width/2,y:r.top+r.height/2} })()`);
      const pt = await js('window.__scmPoint');
      hud.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...pt}); hud.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...pt});
      await wait("document.querySelector('.scm-panel > pre')?.textContent.includes('+staged update')", 'diff staged');
      fs.writeFileSync('/private/tmp/edex-source-control-small-diff.png', (await hud.capturePage()).toPNG());
      await js(`(() => { const b=[...document.querySelectorAll('.scm-panel button')].find(x=>x.textContent.trim()==='Podgląd commita'); b.scrollIntoView({block:'center'}); const r=b.getBoundingClientRect(); window.__scmPoint={x:r.left+r.width/2,y:r.top+r.height/2} })()`);
      const commitPoint = await js('window.__scmPoint'); hud.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...commitPoint}); hud.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...commitPoint});
      await wait("[...document.querySelectorAll('.scm-commit')].some(box => box.textContent.includes('Gałąź docelowa: main'))", 'podgląd commita');
      assert(await js(`(() => { const p=document.querySelector('.scm-panel'),r=p.getBoundingClientRect(); return [...p.querySelectorAll('button')].every(b=>{const x=b.getBoundingClientRect();return x.left>=r.left-1&&x.right<=r.right+1}) })()`), 'przyciski podglądu mieszczą się w panelu');
      fs.writeFileSync('/private/tmp/edex-source-control-small-commit.png', (await hud.capturePage()).toPNG());
      console.log('Source Control standalone GUI: PASS ' + JSON.stringify(initial));
      fs.rmSync(fixture, {recursive:true,force:true}); app.quit(); return;
    }
    const isMac = process.platform === 'darwin';
    const openedExternally = [];
    const openExternal = shell.openExternal;
    shell.openExternal = async url => { openedExternally.push(url); };
    try {
      for (const kind of ['OSC 8', 'plain']) {
        const terminalUrl = root + '/one?link=' + encodeURIComponent(kind);
        const label = kind === 'OSC 8' ? 'Kliknij' : terminalUrl;
        const link = kind === 'OSC 8'
          ? '\r\n\x1b]8;;' + terminalUrl + '\x1b\\' + label + '\x1b]8;;\x1b\\'
          : '\r\n' + label + ' \r\n';
        const point = await js(`(() => new Promise((resolve, reject) => {
          const { terminal, container } = window.tabsApi.activeSession();
          terminal.write(${JSON.stringify(link)}, () => {
            const buffer = terminal.buffer.active;
            for (let row = 0; row < terminal.rows; row++) {
              const line = buffer.getLine(buffer.viewportY + row)?.translateToString(true) || '';
              const column = line.indexOf(${JSON.stringify(label)});
              if (column < 0) continue;
              const rect = container.querySelector('.xterm-screen').getBoundingClientRect();
              resolve({
                x: Math.round(rect.left + (column + 2.5) * rect.width / terminal.cols),
                y: Math.round(rect.top + (row + 0.5) * rect.height / terminal.rows)
              });
              return;
            }
            reject(Error('Link nie trafił do widocznego bufora xterm.'));
          });
        }))()`);
        for (const external of [true, false]) {
          const modifiers = external === isMac ? [] : ['alt'];
          hud.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y - 20, modifiers });
          hud.sendInputEvent({ type: 'mouseMove', ...point, modifiers });
          await wait("window.tabsApi.activeSession().container.querySelector('.xterm-cursor-pointer')",
            'aktywny link ' + kind);
          for (const type of ['mouseDown', 'mouseUp']) {
            hud.sendInputEvent({ type, ...point, button: 'left', clickCount: 1, modifiers });
          }
          if (external) {
            for (let attempt = 0; attempt < 75 && !openedExternally.includes(terminalUrl); attempt++) await delay(40);
            assert.equal(openedExternally.filter(url => url === terminalUrl).length, 1, kind + ' przez shell.openExternal');
            assert.deepEqual(await tabs('browser'), []);
          } else {
            await wait(el('Address') + '.value === ' + JSON.stringify(terminalUrl), 'adres linku ' + kind + ' w karcie');
            await waitBrowserVisibility(true);
            const linkedPage = browser().contents;
            assert(await waitForRendererCondition(linkedPage, 'location.href === ' + JSON.stringify(terminalUrl)));
            const linkedPageClosed = once(linkedPage, 'destroyed');
            await click('BrowserClose');
            await linkedPageClosed;
            await wait(`(() => {
              const session = window.tabsApi.activeSession();
              const dimensions = session?.fitAddon.proposeDimensions();
              return dimensions && dimensions.cols === session.terminal.cols && dimensions.rows === session.terminal.rows;
            })()`, 'ponowne dopasowanie terminala po zamknięciu karty');
            assert.equal(openedExternally.filter(url => url === terminalUrl).length, 1, kind + ' w karcie bez shell.openExternal');
          }
        }
      }
    } finally {
      shell.openExternal = openExternal;
    }
    console.log('Terminal link routing: PASS (plain and OSC 8, normal and Alt mouse events, shell.openExternal stubbed)');
    if (process.env.EDEX_LINK_ROUTING_ONLY === '1') return;
    const multi = await js("typeof window.workspaceToolsApi.listProviders === 'function'");
    await choose('Chat');
    await wait(el('Prompt') + ' === document.activeElement', 'fokus pola czatu');
    assert.equal(await js(`${el('Add')}.previousElementSibling === ${el('Tabs')} && ${el('Tabs')}.lastElementChild.querySelector('.workspace-tab') !== null`), true, '+ tuż za ostatnią kartą');
    assert.deepEqual(await tabs('chat'), ['Nowy czat']);
    assert.equal(await js(`${el('ChatHide')}.textContent === '←' && ${el('ChatHide')}.getAttribute('aria-label') === 'Wróć do terminala'`), true,
      'nagłówek czatu ma jawny powrót do terminala');
    await click('ChatHide');
    await wait(el('Chat') + '.hidden && document.getElementById("terminalSessions").offsetWidth > 0', 'powrót z czatu do terminala');
    await js(`document.querySelector('#workspaceTabs .workspace-tab[data-kind="chat"]').click()`);
    await wait('!' + el('Chat') + '.hidden', 'ponowne otwarcie rozmowy z karty');
    if (multi) {
      await wait(`!${el('Provider')}.hidden && ${el('Provider')}.options.length > 0`, 'lista dostawców w pickerze');
      assert.equal(chat(), undefined, 'rozmowa nie może powstać przed pierwszym wysłaniem');
      assert.equal(await js(`${el('Provider')}.value`), 'codex');
      const detected = await js("window.workspaceToolsApi.listProviders('default')");
      assert.deepEqual(detected.map(provider => provider.id), ['codex', 'agy']);
      assert(detected.every(provider => provider.enabled));
    }
    await paste('SYNTETYCZNE DYKTOWANIE\ndruga linia');
    await wait('!' + el('ChatSend') + '.disabled', 'gotowe do wysłania');
    if (!multi) {
      assert.equal(chat().cwd, cwd);
      assert.equal(chat().threadId, undefined);
      assert.equal(chat().turn, null);
    }
    const pressEnter = (modifiers = []) => {
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers });
      if (modifiers.includes('shift')) window.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers });
    };
    assert.equal(await js(el('Prompt') + '.value'), 'SYNTETYCZNE DYKTOWANIE\ndruga linia');
    pressEnter(['shift']);
    await wait(el('Prompt') + ".value.endsWith('\\n')", 'Shift+Enter dodaje nowy wiersz');
    pressEnter();
    await wait(el('Approvals') + ".textContent.includes('printf fixture')", 'zgoda na polecenie');
    assert.equal(chat().cwd, cwd);
    assert.equal(chat().approvals.size, 1);
    const approvalContext = await js(el('Approvals') + '.textContent');
    assert.match(approvalContext, /Dostawca:.*Codex.*fixture-model/);
    assert(approvalContext.includes('Katalog: ' + cwd));
    const closeConfirm = await js(`(() => {
      window.__originalConfirm = window.confirm;
      window.__confirmMessage = '';
      window.confirm = message => { window.__confirmMessage = message; return false; };
      const tab = document.querySelector('#workspaceTabs .workspace-tab[data-kind="chat"]')?.parentElement;
      tab?.querySelector('.workspace-tab-close')?.click();
      return window.__confirmMessage;
    })()`);
    assert.match(closeConfirm, /nadal pracuje.*przerwie jej działanie/s);
    assert.equal((await tabs('chat')).length, 1, 'odmowa potwierdzenia zachowuje kartę pracującej rozmowy');
    await js('window.confirm = window.__originalConfirm; delete window.__originalConfirm');
    assert(await js(`${el('Provider')}.disabled && ${el('Model')}.disabled`));
    const approvedChat = chat();
    const pendingApproval = [...approvedChat.approvals.values()][0];
    await assert.rejects(js(`window.workspaceToolsApi.switchChat('default', {
      chatId: ${JSON.stringify(approvedChat.chatId)}, providerId: 'agy', model: 'agy-pro'
    })`), /Poczekaj na zakończenie/);
    assert.equal(chat(), approvedChat);
    assert.equal([...approvedChat.approvals.values()][0], pendingApproval);

    await choose('Terminal');
    await wait('window.tabsApi.tabs.size === 2 && ' + el('Chat') + '.hidden', 'nowy terminal z menu');
    assert.match((await tabs('chat'))[0], /^SYNTETYCZNE.*\(1\)$/);
    await js(`document.querySelector('#workspaceTabs .workspace-tab[data-kind="chat"]').click()`);
    await wait('!' + el('Chat') + '.hidden', 'powrót do czatu z karty');
    await js(el('Approvals') + '.querySelectorAll("button")[1].click()');
    await wait(el('Approvals') + ".textContent.includes('+syntetyczny wpis')", 'zgoda na zmianę pliku z diffem');
    await js(el('Approvals') + '.querySelector("button").click()');
    await wait(el('Transcript') + ".textContent.includes('Odpowiedź syntetyczna')", 'wynik i odrzucenie wywołania narzędzia');
    assert.match(await js(el('Transcript') + '.textContent'), /Zatwierdzono.*Odmówiono.*Odrzucono/s);

    const modifiers = [process.platform === 'darwin' ? 'meta' : 'control', 'shift'];
    const pressPanelKey = (contents, keyCode) => {
      contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    };
    const pressBrowserKey = contents => pressPanelKey(contents, 'B');
    hud.focus();
    pressBrowserKey(hud);
    await wait(el('Address') + ' === document.activeElement', 'fokus adresu');
    const captureTitle = await js(el('Capture') + '.title');
    const activeChatTitle = await js(el('ChatTitle') + '.textContent');
    assert(captureTitle.includes(activeChatTitle) && /Codex.*fixture-model/.test(captureTitle),
      'etykieta zrzutu wskazuje aktywny czat, provider i model');
    assert.equal(await js(el('Address') + '.type'), 'text');
    await shot('browser-blank');
    assert.equal(await js(`${el('Add')}.previousElementSibling === ${el('Tabs')} && ${el('Tabs')}.lastElementChild.querySelector('[data-kind="browser"]') !== null`), true, '+ za kartą przeglądarki');
    assert.equal(await js(`!${el('Chat')}.hidden && !${el('Browser')}.hidden`), true, 'przeglądarka obok czatu');
    const list = el('HomeList');
    assert.equal(await js(list + '.querySelector("button").title'), 'https://admin.cloud.microsoft/');
    await js(`(() => {
      ${el('HomeEditor')}.open = true;
      ${el('HomeName')}.value = 'Fixture';
      ${el('HomeUrl')}.value = ${JSON.stringify(root + '/one')};
      ${el('HomeForm')}.requestSubmit();
    })()`);
    assert.equal(await js(list + '.children.length'), 2);
    const savedPages = () => js("JSON.parse(localStorage.getItem('edex-ui-bk.browserStartPages.v1'))");
    assert.equal((await savedPages())[1].url, root + '/one');
    await js(list + '.lastElementChild.firstElementChild.click()');
    await wait('!' + el('Capture') + '.disabled', 'strona startowa gotowa');
    let page = browser().contents;
    await waitBrowserVisibility(true);
    assert.equal(page.getURL(), root + '/one');
    await click('ChatHide');
    const previousWindowBounds = window.getBounds();
    for (const fromPlayer of [false, true]) {
      const expanded = once(window, 'enter-full-screen');
      if (fromPlayer) {
        const entered = once(page, 'enter-html-full-screen');
        await page.executeJavaScript(`(() => {
          const canvas = document.createElement('canvas');
          const video = document.createElement('video');
          video.id = 'fullscreen-test-player';
          video.srcObject = canvas.captureStream(10);
          video.muted = true;
          video.controls = true;
          document.body.append(video);
          const play = document.createElement('button');
          play.id = 'fullscreen-test-control';
          play.style.cssText = 'position:fixed;top:0;left:0;width:90px;height:40px;z-index:100';
          play.textContent = 'Pełny ekran';
          play.onclick = () => {
            canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
            video.play();
            video.requestFullscreen();
          };
          document.body.append(play);
        })()`);
        page.focus();
        for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x: 30, y: 20, button: 'left', clickCount: 1 });
        await entered;
        assert.equal(await page.executeJavaScript('document.fullscreenElement.tagName'), 'VIDEO');
        assert(await waitForRendererCondition(page, '!document.fullscreenElement.paused', { timeoutMs: 3000 }));
      } else {
        await clickVisible('BrowserFullscreen');
      }
      for (let i = 0; i < 80 && !browser().fullscreen; i++) await delay(50);
      assert.equal(browser().fullscreen, true, 'Pełny ekran przeglądarki');
      await expanded;
      const host = window.getContentBounds();
      assert.deepEqual(browser().view.getBounds(), { x: 0, y: 0, width: host.width, height: host.height });
      const restored = once(window, 'leave-full-screen');
      page.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      page.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      for (let i = 0; i < 80 && browser().fullscreen; i++) await delay(50);
      assert.equal(browser().fullscreen, false, 'Esc opuszcza pełny ekran');
      await restored;
      assert(await waitForRendererCondition(page, '!document.fullscreenElement', { timeoutMs: 3000 }));
      await waitBrowserBounds();
      assert.deepEqual(window.getBounds(), previousWindowBounds);
      const footerTop = await js("document.querySelector('.bottom-hud').getBoundingClientRect().top");
      const pane = browser().view.getBounds();
      assert(pane.y + pane.height <= footerTop, 'Przeglądarka zasłania stopkę');
      const terminalBottom = await js("window.tabsApi.activeSession().container.querySelector('.xterm-screen').getBoundingClientRect().bottom");
      assert(terminalBottom > 0 && terminalBottom <= footerTop, 'Wiersze terminala wychodzą poza panel');
      if (fromPlayer) await page.executeJavaScript(`(() => {
        const video = document.getElementById('fullscreen-test-player');
        video.srcObject.getTracks().forEach(track => track.stop());
        video.remove();
        document.getElementById('fullscreen-test-control').remove();
      })()`);
    }
    await js("document.querySelector('#workspaceTabs .workspace-tab[data-kind=chat]').click()");
    await click('BrowserHome');
    await waitBrowserVisibility(false);
    await js(list + '.lastElementChild.lastElementChild.click()');
    assert.equal((await savedPages()).length, 1);
    hud.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    hud.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await waitBrowserVisibility(true);
    assert.equal(await js(el('BrowserHome') + ' === document.activeElement'), true);
    assert.equal(page.getURL(), root + '/one');
    const grantButton = el('BrowserGrant');
    await wait(grantButton + ".getAttribute('aria-pressed') === 'true'", 'automatyczny dostęp CLI');
    const grants = require('../browser-grants');
    const fixtureToken = grants.registerTerminal(hud.id);
    try {
      assert.equal((await grants.browserCommand(fixtureToken, ['read'])).title, 'Local workspace fixture');
      if (process.platform === 'darwin') {
        const binDir = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.resolve(__dirname, '../../../resources/bin');
        const runHelper = require('node:util').promisify(require('node:child_process').execFile);
        const { stdout } = await runHelper(path.join(binDir, 'eb-browser'), ['read'], {
          env: { ...process.env, EDEX_BROWSER_SESSION: fixtureToken, EDEX_AI_SOCKET: path.join(app.getPath('userData'), 'run', 'assistant.sock') }
        });
        assert.equal(JSON.parse(stdout).title, 'Local workspace fixture');
        const exchange = runHelper(path.join(binDir, 'eb-browser-mcp'), [], {
          env: { ...process.env, EDEX_BROWSER_SESSION: fixtureToken, EDEX_AI_SOCKET: path.join(app.getPath('userData'), 'run', 'assistant.sock') },
          maxBuffer: 8 * 1024 * 1024
        });
        exchange.child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'screenshot' } }) + '\n');
        const image = JSON.parse((await exchange).stdout).result.content[0];
        assert.equal(image.type, 'image');
        assert.equal(Buffer.from(image.data, 'base64').readUInt32BE(), 0x89504e47);
      }
      await grants.browserCommand(fixtureToken, ['fill', 'input', 'verified']);
      assert.equal(await page.executeJavaScript("document.querySelector('input').value"), 'verified');
      const point = await page.executeJavaScript("(() => {const e=document.querySelector('input'); e.scrollIntoView(); const r=e.getBoundingClientRect();return [String(r.x+3),String(r.y+3)]})()");
      await grants.browserCommand(fixtureToken, ['click-at', ...point]);
      await grants.browserCommand(fixtureToken, ['key', 'End']);
      await grants.browserCommand(fixtureToken, ['type', 'TEST']);
      assert((await page.executeJavaScript("document.querySelector('input').value")).includes('TEST'));
      await page.executeJavaScript("document.body.style.minHeight='300vh'");
      assert(await grants.browserCommand(fixtureToken, ['scroll', '', '160']) > 0);
      assert.equal(Buffer.from(await grants.browserCommand(fixtureToken, ['screenshot']), 'base64').readUInt32BE(), 0x89504e47);
      await page.executeJavaScript("document.body.style.minHeight=''; document.scrollingElement.scrollTop=0");
      await grants.browserCommand(fixtureToken, ['fill', 'input', 'verified']);
      const snapshot = await grants.browserCommand(fixtureToken, ['read']);
      assert(snapshot.controls.some(control => control.tag === 'input' && control.value === 'verified'));
    } finally { grants.unregisterTerminal(fixtureToken); }
    await shot('browser-page');
    assert.notEqual(page.session, hud.session);
    assert.equal(await page.executeJavaScript('[typeof require, typeof process, typeof workspaceToolsApi, typeof terminalApi].join()'), 'undefined,undefined,undefined,undefined');
    assert.equal(await page.executeJavaScript("navigator.permissions.query({name:'geolocation'}).then(p => p.state)"), 'denied');
    assert.equal(await page.executeJavaScript("window.open('/two') === null"), true);
    await wait(el('BrowserTabs') + '.children.length >= 2 && ' + el('Address') + '.value.endsWith("/two")', 'otwarcie nowej karty');
    await shot('browser-tabs');
    await js(el('BrowserTabs') + '.querySelector(".browser-tab-title").click()');
    await wait(el('Address') + '.value.endsWith("/one")', 'wybór pierwszej karty');
    await js(el('BrowserTabs') + '.querySelector(".browser-tab-item:not(.is-active) .browser-tab-dismiss").click()');
    await wait(el('BrowserTabs') + '.children.length === 1', 'zamknięcie karty w tle');
    await wait(el('Address') + '.value.endsWith("/one")', 'powrót do pierwszej karty');
    for (const id of ['file', 'data']) {
      await page.executeJavaScript(`document.getElementById('${id}').click()`);
      assert.equal(page.getURL(), root + '/one');
    }
    await address('file:///private/tmp');
    await wait(el('BrowserStatus') + ".textContent.includes('HTTP lub HTTPS')", 'odrzucenie URL');
    assert.equal(page.getURL(), root + '/one');
    await page.executeJavaScript("document.getElementById('next').click()", true);
    await wait(el('Address') + '.value.endsWith("/two")', 'nawigacja po stronie');
    await wait('!' + el('BrowserBack') + '.disabled', 'dostępna historia wstecz').catch(error => {
      throw Error('Historia: ' + JSON.stringify(page.navigationHistory.getAllEntries()), { cause: error });
    });
    await click('BrowserBack');
    await wait(el('Address') + '.value.endsWith("/one")', 'wstecz');
    await wait('!' + el('BrowserForward') + '.disabled', 'dostępna historia dalej');
    await click('BrowserForward');
    await wait(el('Address') + '.value.endsWith("/two")', 'dalej');
    await wait('!' + el('BrowserBack') + '.disabled', 'dostępna historia wstecz');
    await click('BrowserBack');
    await wait(el('Address') + '.value.endsWith("/one")', 'wstecz do zrzutu');
    const visits = requests.filter(url => url === '/one').length;
    const reloaded = once(page, 'did-finish-load');
    await click('BrowserReload');
    await reloaded;
    await wait('!' + el('Capture') + '.disabled', 'po przeładowaniu');
    assert(requests.filter(url => url === '/one').length > visits);
    if (process.platform === 'darwin') app.focus({ steal: true });
    window.focus();
    await waitBrowserVisibility(true);
    await wait('!' + el('PageFocus') + '.disabled', 'fokus strony dostępny po przeładowaniu');
    await click('PageFocus');

    credentialFixture = await startSecureCredentialFixture();
    credentialSession = browser().session;
    credentialSession.setCertificateVerifyProc((request, callback) => {
      callback(request.hostname === 'localhost' ? 0 : -2);
    });
    console.log('Credential test: opening HTTPS fixture');
    page = await navigateCredential(credentialFixture.origin + '/login');
    await wait(el('Credentials') + '.hidden === false', 'panel poświadczeń HTTPS');
    await waitBrowserVisibility(true);
    await clickVisible('Credentials');
    await waitBrowserBounds();
    console.log('Credential test: form opened');
    await wait(el('CredentialSave') + '.disabled === false', 'formularz poświadczeń');
    await js(`(() => {
      ${el('CredentialUsername')}.value = 'synthetic@example.test';
      ${el('CredentialPassword')}.value = 'synthetic-secret';
    })()`);
    await clickVisible('CredentialSave');
    console.log('Credential test: save clicked');
    await wait(el('CredentialStatus') + ".textContent.includes('Zapisane dla')", 'zapis fikcyjnego poświadczenia');
    const vault = createTestBrowserCredentials(app.getPath('userData'));
    const profileId = browser().profileId;
    assert.deepEqual(vault.get(profileId, credentialFixture.origin), { username: 'synthetic@example.test' });
    await clickVisible('CredentialFill');
    assert.equal(await waitForRendererCondition(page,
      "document.querySelector('input[type=email]').value === 'synthetic@example.test' && document.querySelector('input[type=password]').value === 'synthetic-secret'"), true);
    assert.deepEqual(await page.executeJavaScript('[...document.querySelectorAll("input")].map(field => field.value)'),
      ['synthetic@example.test', 'synthetic-secret']);
    assert.deepEqual(credentialFixture.requests, ['/login'], 'wypełnienie nie wysyła formularza');
    page = await navigateCredential(credentialFixture.origin + '/password');
    await wait('!' + el('CredentialFill') + '.hidden', 'zapisane poświadczenie na kroku hasła');
    await clickVisible('CredentialFill');
    assert.equal(await waitForRendererCondition(page,
      "document.querySelector('input[type=password]').value === 'synthetic-secret'"), true);
    assert.equal(await page.executeJavaScript("document.querySelector('input[type=password]').value"), 'synthetic-secret');
    page = await navigateCredential(credentialFixture.origin + '/register');
    await wait(el('CredentialFill') + '.hidden === false', 'zapis dla strony rejestracji');
    await clickVisible('CredentialFill');
    assert.equal(await waitForRendererCondition(page,
      "document.querySelector('input[type=email]').value === 'synthetic@example.test'"), true);
    assert.equal(await page.executeJavaScript("document.querySelector('input[type=password]').value"), '',
      'hasło nie trafia do pola new-password');
    page = await navigateCredential(credentialFixture.origin + '/mfa');
    await wait(el('CredentialFill') + '.hidden === false', 'zapis przy formularzu MFA');
    await clickVisible('CredentialFill');
    await wait(el('CredentialStatus') + ".textContent.includes('MFA')", 'zatrzymanie na polu MFA');
    assert.deepEqual(await page.executeJavaScript('[...document.querySelectorAll("input")].map(field => field.value)'),
      ['', '', ''], 'formularz MFA pozostaje bez wypełnienia');
    const closedPage = once(page, 'destroyed');
    await click('BrowserClose');
    await closedPage;
    if (process.platform === 'darwin') {
      const token = grants.registerTerminal(hud.id, url => hud.send('browser:open-url', url));
      const bin = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.resolve(__dirname, '../../../resources/bin');
      const run = require('node:util').promisify(require('node:child_process').execFile);
      const env = { ...process.env, EDEX_BROWSER_SESSION: token, EDEX_AI_SOCKET: path.join(app.getPath('userData'), 'run', 'assistant.sock') };
      try {
        await run(path.join(bin, 'open'), [root + '/one'], { env });
        await wait(el('Address') + ".value.endsWith('/one')", 'utworzenie karty z linku w terminalu');
        await waitBrowserVisibility(true);
        const firstView = browser().contents;
        await run(path.join(bin, 'eb-browser'), ['open', root + '/two'], { env });
        await wait(el('Address') + ".value.endsWith('/two')", 'drugi link w otwartej karcie');
        const deadline = Date.now() + 5000;
        while (firstView.getURL() !== root + '/two' && Date.now() < deadline) await delay(50);
        assert.equal(firstView.getURL(), root + '/two');
        assert.equal(browser().contents, firstView);
        assert.equal((await tabs('browser')).length, 1);
        console.log('CLI URL: created a closed tab and navigated the same view to a second URL');
      } finally { grants.unregisterTerminal(token); }
    } else {
      await click('Add');
      await click('AddBrowser');
    }
    page = await navigateCredential(credentialFixture.origin + '/login');
    await wait('!' + el('CredentialDelete') + '.hidden', 'odzyskanie sejfu po ponownym otwarciu przeglądarki');
    await waitBrowserVisibility(true);
    page = browser().contents;
    assert.equal(browser().profileId, profileId, 'profil logowania pozostaje przypisany do workspace');
    await clickVisible('Credentials');
    await waitBrowserBounds();
    await clickVisible('CredentialFill');
    assert.equal(await waitForRendererCondition(page,
      "document.querySelector('input[type=email]').value === 'synthetic@example.test'"), true);
    page = await navigateCredential(credentialFixture.secondOrigin + '/login');
    await wait(el('CredentialFill') + '.hidden', 'poświadczenie ukryte dla innego origin');
    assert.equal(await js(`workspaceToolsApi.fillBrowserCredential('default', ${JSON.stringify(credentialFixture.origin)}).then(result => result.stopped === 'origin-changed', () => false)`), true,
      'stary origin nie może dostać poświadczenia');
    page = await navigateCredential(credentialFixture.origin + '/login');
    await wait('!' + el('CredentialDelete') + '.hidden', 'odzyskanie poświadczenia po powrocie');
    await clickVisible('Credentials');
    await waitBrowserBounds();
    await clickVisible('CredentialDelete');
    await wait(el('CredentialStatus') + ".textContent.includes('Usunięto zapisane poświadczenie')", 'usunięcie fikcyjnego poświadczenia');
    assert.equal(vault.get(profileId, credentialFixture.origin), null);
    await address(root + '/one');
    await wait(el('Address') + '.value === ' + JSON.stringify(root + '/one') + ' && !' + el('PageFocus') + '.disabled', 'powrót na stronę testową');
    await click('PageFocus');
    assert(await waitForRendererCondition(page, 'document.hasFocus()', { timeoutMs: 3000 }) && page.isFocused(), 'Strona powinna dostać fokus po kliknięciu');
    page.sendInputEvent({ type: 'keyDown', keyCode: 'F6' });
    await wait(el('Address') + ' === document.activeElement', 'F6 wraca do adresu');
    await click('PageFocus');
    assert(await waitForRendererCondition(page, 'document.hasFocus()'));
    pressBrowserKey(page);
    await wait(el('Browser') + '.hidden', 'skrót z natywnej strony ukrywa panel');
    await waitBrowserVisibility(false);
    assert.equal(browser().contents, page, 'ukrycie zachowuje natywną kartę');
    assert.equal(page.getURL(), root + '/one');
    pressBrowserKey(hud);
    await wait('!' + el('Browser') + '.hidden && ' + el('Address') + ' === document.activeElement',
      'ponowne naciśnięcie pokazuje panel i ustawia fokus adresu');
    await waitBrowserVisibility(true);
    assert.equal(browser().contents, page);
    await js(`(() => {
      const address = ${el('Address')};
      address.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'KeyB', shiftKey: true, ${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}: true,
        bubbles: true, repeat: true
      }));
    })()`);
    assert.equal(await js(el('Browser') + '.hidden'), false, 'autorepeat w pasku adresu nie przełącza');
    pressBrowserKey(hud);
    await wait(el('Browser') + '.hidden', 'skrót działa także z paska adresu');
    pressBrowserKey(hud);
    await waitBrowserVisibility(true);

    openBotProtocol = session.fromPartition('persist:desktop-next-openbot').protocol;
    openBotProtocol.handle('https', () => new Response('<title>OpenBot fixture</title><textarea></textarea>',
      { headers: { 'Content-Type': 'text/html' } }));
    await click('PageFocus');
    assert(await waitForRendererCondition(page, 'document.hasFocus()'));
    pressPanelKey(page, 'O');
    await wait('!' + el('OpenBot') + '.hidden && !' + el('Browser') + '.hidden', 'OpenBot otwiera się obok przeglądarki');
    const botDeadline = Date.now() + 5_000;
    while (!ownerFor(window).openBot?.getVisible() && Date.now() < botDeadline) await delay(50);
    const botView = ownerFor(window).openBot;
    assert(botView?.getVisible(), 'natywna treść OpenBot jest widoczna');
    const bot = botView.webContents;
    assert(await waitForRendererCondition(bot, "document.title === 'OpenBot fixture'"));
    await js("document.querySelector('#workspaceTabs .workspace-tab[data-kind=openbot]').click()");
    assert(await waitForRendererCondition(bot, 'document.hasFocus()'));
    await bot.executeJavaScript("document.querySelector('textarea').value = 'zachowaj wersję roboczą'");
    pressBrowserKey(bot);
    await wait(el('Browser') + '.hidden && !' + el('OpenBot') + '.hidden', 'przeglądarka ukryta z treści OpenBot');
    await waitBrowserVisibility(false);
    pressBrowserKey(hud);
    await waitBrowserVisibility(true);
    await js("document.querySelector('#workspaceTabs .workspace-tab[data-kind=openbot]').click()");
    assert(await waitForRendererCondition(bot, 'document.hasFocus()'));
    pressPanelKey(bot, 'O');
    await wait(el('OpenBot') + '.hidden && !' + el('Browser') + '.hidden', 'OpenBot ukryty z własnej treści');
    pressPanelKey(hud, 'O');
    await wait('!' + el('OpenBot') + '.hidden', 'ponowne otwarcie OpenBot');
    assert.equal(ownerFor(window).openBot, botView);
    assert.equal(await bot.executeJavaScript("document.querySelector('textarea').value"), 'zachowaj wersję roboczą');
    pressPanelKey(hud, 'O');
    await wait(el('OpenBot') + '.hidden', 'powrót do widoku z samą przeglądarką');
    await waitBrowserVisibility(true);

    const expectedBounds = await js(`(() => {
      const r = ${el('Viewport')}.getBoundingClientRect();
      return { x: Math.ceil(r.left), y: Math.ceil(r.top), width: Math.floor(r.right) - Math.ceil(r.left), height: Math.floor(r.bottom) - Math.ceil(r.top) };
    })()`);
    assert.deepEqual(browser().view.getBounds(), expectedBounds);
    // ---- dzielnik: prawdziwe zdarzenia wejścia, oba kierunki, natywny widok ----
    const divider = el('BrowserDivider');
    const dividerState = () => js(`(() => { const d = ${divider}; const r = d.getBoundingClientRect(); return {
      now: Number(d.getAttribute('aria-valuenow')), min: Number(d.getAttribute('aria-valuemin')), max: Number(d.getAttribute('aria-valuemax')),
      stored: Number(localStorage.getItem('edex-ui-bk.browserWidth.v1')), role: d.getAttribute('role'), focusable: d.tabIndex === 0,
      center: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 60) },
      surface: document.querySelector('.terminal-surface').clientWidth } })()`);
    const mouse = (type, x, y, extra = {}) => hud.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra });
    const before = await dividerState();
    assert.equal(before.role, 'separator');
    assert.equal(before.focusable, true);
    assert(before.now >= before.min && before.now <= before.max);
    await shot('browser-split-before-drag');

    mouse('mouseDown', before.center.x, before.center.y);
    await wait("document.body.classList.contains('is-resizing-browser')", 'start przeciągania');
    await waitBrowserVisibility(false);
    for (let step = 1; step <= 6; step++) {
      mouse('mouseMove', before.center.x - step * 25, before.center.y, { modifiers: ['leftButtonDown'] });
      await delay(30);
    }
    mouse('mouseUp', before.center.x - 150, before.center.y);
    await wait("!document.body.classList.contains('is-resizing-browser')", 'koniec przeciągania w lewo');
    const wider = await dividerState();
    assert(wider.now > before.now + 100 || wider.now === wider.max, `przeglądarka powinna się poszerzyć: ${before.now} -> ${wider.now}`);
    assert.equal(wider.stored, wider.now, 'szerokość zapisana');
    await waitBrowserVisibility(true);
    const viewportAfter = await js(`(() => { const r = ${el('Viewport')}.getBoundingClientRect(); return { x: Math.ceil(r.left), width: Math.floor(r.right) - Math.ceil(r.left) }; })()`);
    assert.equal(browser().view.getBounds().x, viewportAfter.x, 'natywny widok na nowych granicach');
    assert.equal(browser().view.getBounds().width, viewportAfter.width);

    // Z powrotem w prawo, aż nad obszar, gdzie wcześniej leżał natywny widok.
    mouse('mouseDown', wider.center.x, wider.center.y);
    await waitBrowserVisibility(false);
    for (let step = 1; step <= 8; step++) {
      mouse('mouseMove', wider.center.x + Math.round(step * 220 / 8), wider.center.y, { modifiers: ['leftButtonDown'] });
      await delay(30);
    }
    mouse('mouseUp', wider.center.x + 220, wider.center.y);
    await wait("!document.body.classList.contains('is-resizing-browser')", 'koniec przeciągania w prawo');
    const narrower = await dividerState();
    assert(narrower.now < wider.now - 100 || narrower.now === narrower.min, `przeglądarka powinna się zwęzić: ${wider.now} -> ${narrower.now}`);
    await waitBrowserVisibility(true);
    await shot('browser-split-after-drag');

    // Klawiatura: strzałki, Home/End.
    await js(`${divider}.focus()`);
    const key = async keyCode => { hud.sendInputEvent({ type: 'keyDown', keyCode }); hud.sendInputEvent({ type: 'keyUp', keyCode }); await delay(80); };
    const base = (await dividerState()).now;
    await key('Left');
    assert.equal((await dividerState()).now, Math.min(base + 16, narrower.max));
    await key('Right');
    assert.equal((await dividerState()).now, base);
    await key('End');
    assert.equal((await dividerState()).now, narrower.max);
    await key('Home');
    const atMin = await dividerState();
    assert.equal(atMin.now, atMin.min);
    assert.equal(atMin.stored, atMin.min, 'klawiatura zapisuje szerokość');

    // Terminal obok przeglądarki przelicza kolumny po zmianie szerokości.
    await js('window.workbenchUi.showTerminal()');
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await wait(`!${el('Browser')}.hidden && ${el('Chat')}.hidden`, 'terminal obok przeglądarki');
    await js(`${divider}.focus()`);
    await key('End');
    await wait(`Number(${divider}.getAttribute('aria-valuenow')) === Number(${divider}.getAttribute('aria-valuemax')) && window.tabsApi.activeSession().terminal.cols === window.tabsApi.activeSession().fitAddon.proposeDimensions()?.cols`, 'xterm dopasowany do wąskiego panelu przed pomiarem');
    const colsNarrow = await js('window.tabsApi.activeSession().terminal.cols');
    await key('Home');
    await wait(`window.tabsApi.activeSession().terminal.cols > ${colsNarrow}`, 'xterm przeliczony po zwężeniu przeglądarki');
    await key('End');
    await wait(`window.tabsApi.activeSession().terminal.cols === ${colsNarrow}`, 'xterm wraca po poszerzeniu przeglądarki');

    // Responsywność 960 px: przycięcie bez utraty zapisanej preferencji.
    const [oldWidth, oldHeight] = window.getSize();
    const storedBefore = (await dividerState()).stored;
    const sidePanelsBefore = await js(`(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect();
      return {
        workspaces: rect('workspacesPanel').width,
        telemetry: getComputedStyle(document.getElementById('telemetryPanel')).display,
        herdrHidden: document.getElementById('herdrSessionsPanel').hidden
      };
    })()`);
    window.setSize(960, 720);
    await wait('window.innerWidth <= 960', 'okno 960 px');
    await waitBrowserBounds();
    await delay(300);
    const narrow = await dividerState();
    assert(narrow.now <= narrow.max && narrow.now >= narrow.min);
    const narrowGeometry = await js(`(() => {
      const surface = document.querySelector('.terminal-surface');
      const panes = [...document.querySelectorAll('#terminalSessions .terminal-instance')]
        .filter(pane => pane.getClientRects().length);
      const terminal = panes.map(pane => pane.getBoundingClientRect()).sort((a, b) => a.width - b.width)[0];
      const browser = document.getElementById('workspaceBrowser').getBoundingClientRect();
      const divider = document.getElementById('workspaceBrowserDivider').getBoundingClientRect();
      const workspaces = document.getElementById('workspacesPanel').getBoundingClientRect();
      return {
        terminalWidth: terminal?.width || 0,
        terminalRight: terminal?.right || 0,
        browserLeft: browser.left,
        browserRight: browser.right,
        browserWidth: browser.width,
        dividerLeft: divider.left,
        dividerRight: divider.right,
        surface: surface.getBoundingClientRect().toJSON(),
        sidePanelWidth: workspaces.width,
        telemetryDisplay: getComputedStyle(document.getElementById('telemetryPanel')).display,
        herdrHidden: document.getElementById('herdrSessionsPanel').hidden,
        separated: terminal && terminal.right <= divider.left + 1 && divider.right <= browser.left + 1
      };
    })()`);
    await shot('browser-960');
    assert(narrowGeometry.terminalWidth >= 270, `rzeczywisty terminal zachowuje min. szerokość: ${JSON.stringify({ ...narrow, ...narrowGeometry })}`);
    assert(narrowGeometry.browserWidth >= 350, `przeglądarka zachowuje użyteczną szerokość: ${JSON.stringify(narrowGeometry)}`);
    assert(narrowGeometry.sidePanelWidth >= 195 && narrowGeometry.sidePanelWidth <= 215,
      `Obszary pozostają dostępne: ${JSON.stringify(narrowGeometry)}`);
    assert.equal(narrowGeometry.telemetryDisplay, 'none', 'telemetria zwalnia miejsce tylko w wąskim układzie z przeglądarką');
    assert.equal(narrowGeometry.separated, true, 'terminal i przeglądarka są obok siebie w tej samej powierzchni');
    assert.equal(narrowGeometry.herdrHidden, sidePanelsBefore.herdrHidden, 'stan panelu Herdr nie zmienia się');
    assert.equal(narrow.stored, storedBefore, 'przycięcie nie nadpisuje preferencji');
    console.log(`Split at 960 px: terminal=${narrowGeometry.terminalWidth}, browser=${narrowGeometry.browserWidth}, workspaces=${narrowGeometry.sidePanelWidth}`);
    const toolbarFits = await js(`(() => { const bar = document.getElementById('workspaceAddressForm'); const centers = [...bar.children].filter(c => c.offsetParent !== null).map(c => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; }); return { rows: Math.max(...centers) - Math.min(...centers) < 4 ? 1 : 2, overflow: bar.scrollWidth > bar.clientWidth }; })()`);
    assert.deepEqual(toolbarFits, { rows: 1, overflow: false }, 'toolbar w jednym rzędzie bez przepełnienia przy 960 px');

    const herdrInitiallyHidden = await js("document.getElementById('herdrSessionsPanel').hidden");
    if (herdrInitiallyHidden) await js("document.getElementById('herdrSessionsPanel').hidden = false");
    const herdrBounds = await js(`(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect();
      const ws = rect('workspacesPanel'); const herdr = rect('herdrSessionsPanel');
      return { hidden: document.getElementById('herdrSessionsPanel').hidden,
        display: getComputedStyle(document.getElementById('herdrSessionsPanel')).display,
        sideBySide: ws.width > 0 && herdr.width > 0 && Math.abs(ws.left - herdr.left) < 2 && herdr.top >= ws.bottom - 1,
        terminal: document.querySelector('.terminal-panel').getBoundingClientRect().toJSON() };
    })()`);
    await shot('browser-960-herdr');
    assert.equal(herdrBounds.hidden, false);
    assert.notEqual(herdrBounds.display, 'none', `otwarty Herdr pozostaje widoczny: ${JSON.stringify(herdrBounds)}`);
    assert.equal(herdrBounds.sideBySide, true, `Herdr układa się pod Obszarami: ${JSON.stringify(herdrBounds)}`);
    if (herdrInitiallyHidden) await js("document.getElementById('herdrSessionsPanel').hidden = true");

    window.setSize(oldWidth, oldHeight);
    await wait(`window.innerWidth >= ${Math.min(oldWidth, 1000)}`, 'przywrócony rozmiar okna');
    const sidePanelsAfter = await js(`(() => ({
      workspaces: document.getElementById('workspacesPanel').getBoundingClientRect().width,
      telemetry: getComputedStyle(document.getElementById('telemetryPanel')).display,
      herdrHidden: document.getElementById('herdrSessionsPanel').hidden
    }))()`);
    assert.equal(sidePanelsAfter.telemetry, sidePanelsBefore.telemetry, 'telemetria wraca do poprzedniego widoku');
    assert.equal(sidePanelsAfter.herdrHidden, sidePanelsBefore.herdrHidden, 'ustawienie widoczności Herdr pozostaje bez zmian');
    assert(Math.abs(sidePanelsAfter.workspaces - sidePanelsBefore.workspaces) <= 1,
      `Obszary wracają do poprzedniej szerokości: ${JSON.stringify({ sidePanelsBefore, sidePanelsAfter })}`);
    await js(`document.querySelector('#workspaceTabs .workspace-tab[data-kind="chat"]').click()`);
    await wait('!' + el('Chat') + '.hidden', 'powrót do czatu po teście dzielnika');

    await js("document.getElementById('settingsToggle').click()");
    await wait("!document.getElementById('settingsDialog').hidden", 'modal');
    assert.equal(await js("document.getElementById('providerSection').hidden"), !multi);
    if (multi) {
      await wait("document.querySelectorAll('#providerList .provider-row').length > 0", 'lista dostawców w Ustawieniach');
      assert.equal(await js("document.querySelector('#providerList .provider-row [role=switch]') !== null"), true);
    }
    await waitBrowserVisibility(false);
    await js("document.getElementById('settingsClose').click()");
    await wait("document.getElementById('settingsDialog').hidden", 'zamknięcie modalu');
    await waitBrowserVisibility(true);

    const tab = await js(`(async () => {
      const api = window.workspaceToolsApi;
      const providers = await api.listProviders('default', true);
      const model = providers.find(p => p.id === 'codex' && p.enabled).defaultModel;
      const session = window.tabsApi.activeSessionId;
      return api.openChat('default', session, { chatId: 'second', providerId: 'codex', model });
    })()`);
    assert.equal(tab.chatId, 'second');
    assert.equal(tab.providerId, 'codex');
    assert.equal(tab.model, 'fixture-model');
    const capture = await js("window.workspaceToolsApi.capture('default', window.tabsApi.activeSessionId, 'second')");
    assert.equal(capture.chatId, 'second');
    assert(capture.attachment.preview.startsWith('data:image/png;base64,'));
    assert.equal(chat().attachment, null);
    await js("window.workspaceToolsApi.closeChat('default', 'second')");
    assert(!ownerFor(window).entries.get('default').chats.has('second'));
    const switches = await js(`(async () => {
      const api = window.workspaceToolsApi;
      const disabled = await api.enableProvider('default', 'codex', false);
      const reported = (await api.listProviders('default')).find(provider => provider.id === 'codex');
      const enabled = await api.enableProvider('default', 'codex', true);
      return [disabled.enabled, reported.enabled, enabled.enabled];
    })()`);
    assert.deepEqual(switches, [false, false, true]);

    await click('Capture');
    await wait('!' + el('Attachment') + '.hidden', 'podgląd zrzutu');
    assert.equal(chat().turn, null);
    const preview = nativeImage.createFromDataURL(chat().attachment.preview);
    const { width, height } = preview.getSize();
    const bitmap = preview.toBitmap();
    const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    assert.deepEqual([...bitmap.subarray(offset, offset + 4)], [110, 67, 44, 255]);
    await click('AttachmentRemove');
    await wait(el('Attachment') + '.hidden', 'usunięcie podglądu');
    assert.equal(chat().attachment, null);
    await click('Capture');
    await wait('!' + el('Attachment') + '.hidden', 'ponowny podgląd zrzutu');

    assert.match(await js(el('AttachmentUrl') + '.querySelector(".chat-source .chat-link").textContent'), /^127\.0\.0\.1:\d+\/one$/);
    assert.equal(await js(el('AttachmentUrl') + '.querySelector(".chat-source-copy") !== null'), true);
    const displayed = await js(el('AttachmentImage') + '.src');
    await paste('SYNTETYCZNY ZRZUT');
    await click('ChatSend');
    assert(chat().turn?.tempDirectory);
    const tempDirectory = chat().turn.tempDirectory;
    assert.deepEqual(fs.readFileSync(path.join(tempDirectory, 'browser.png')), Buffer.from(displayed.split(',')[1], 'base64'));
    await wait(el('Transcript') + ".textContent.includes('Zweryfikowano PNG')", 'obraz w turn/start');
    assert(!fs.existsSync(tempDirectory));
    assert.equal(await js(el('Transcript') + '.querySelectorAll("img").length'), 1);

    await paste('SYNTETYCZNE ANULOWANIE');
    await click('ChatSend');
    await wait('!' + el('ChatCancel') + '.hidden', 'tura do anulowania');
    await click('ChatCancel');
    await wait(el('ChatStatus') + ".textContent.includes('Odpowiedź zatrzymana')", 'turn/interrupt');

    const otherId = await js(`(async () => {
      const id = window.tabsApi.library.add('Drugi fixture', false).id;
      await window.tabsApi.changeWorkspace(id);
      return id;
    })()`);
    await wait(el('Chat') + '.hidden && ' + el('Browser') + '.hidden', 'izolacja workspace');
    assert.equal(browser().visible, false);
    assert(!ownerFor(window).entries.get(otherId).chats.size);
    await js("window.tabsApi.changeWorkspace('default', true)");
    await wait('!' + el('Chat') + '.hidden && !' + el('Browser') + '.hidden', 'powrót do workspace');
    assert.equal(await js(el('Transcript') + '.querySelectorAll("img").length'), 1);
    assert.equal(chat().threadId, '019c0000-0000-7000-8000-000000000001');
    assert.equal(browser().contents, page);
    assert(!ownerFor(window).entries.has(otherId));

    const concurrent = await js(`Promise.all(['race-a', 'race-b'].map(chatId =>
      window.workspaceToolsApi.resumeConversation('default', window.tabsApi.activeSessionId, chatId,
        'codex', '019c0000-0000-7000-8000-000000000002').then(() => chatId, () => null)))`);
    const owners = concurrent.filter(Boolean);
    assert.equal(owners.length, 1, 'tylko jeden czat może przejąć ten sam wątek');
    await js(`window.workspaceToolsApi.closeChat('default', ${JSON.stringify(owners[0])})`);
    await clickVisible('ChatResume');
    await wait(el('ConversationDialog') + '.open && ' + el('ConversationSelect') + '.options.length === 1',
      'lista nieaktywnej rozmowy CLI');
    await pick('ConversationProvider', 'agy');
    await wait(el('ConversationProvider') + ".value === 'agy' && " + el('ConversationSelect') + '.options.length === 1',
      'lista sesji Antigravity');
    assert.match(await js(el('ConversationSelect') + '.options[0].textContent'), /Rozmowa AGY z CLI/);
    await pick('ConversationProvider', 'codex');
    await wait(el('ConversationSelect') + '.options.length === 1', 'powrót do listy Codex');
    assert.match(await js(el('ConversationSelect') + '.options[0].textContent'), /Syntetyczna rozmowa CLI/);
    await js(`(() => { ${el('ConversationSelect')}.selectedIndex = 0;
      ${el('ConversationSelect')}.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await wait('!' + el('ConversationOpen') + '.disabled', 'jawny wybór rozmowy do wznowienia');
    await clickVisible('ConversationOpen');
    await wait(el('Transcript') + ".textContent.includes('Odpowiedź z lokalnego Codex CLI')", 'wznowiona historia Codex CLI')
      .catch(async error => {
        console.error('Conversation resume diagnostic:', await js(`({ status: ${el('ChatStatus')}.textContent,
          transcript: ${el('Transcript')}.textContent, button: ${el('ConversationOpen')}.textContent,
          selected: ${el('ConversationSelect')}.value, dialog: ${el('ConversationDialog')}.open })`));
        throw error;
      });
    assert.equal(chat().threadId, '019c0000-0000-7000-8000-000000000002');
    const terminalsBeforeHandoff = await js('window.tabsApi.sessions.size');
    await clickVisible('ChatTerminal');
    await wait(`window.tabsApi.sessions.size === ${terminalsBeforeHandoff + 1} && ${el('Chat')}.hidden`,
      'nowy terminal dla tej samej rozmowy');
    assert.equal(chat().state, 'suspended');
    await js(`window.workspaceToolsApi.openChat('default', window.tabsApi.activeSessionId, {
      chatId: ${JSON.stringify(chat().chatId)}, providerId: 'codex' }).then(() => false, () => true)`)
      .then(rejected => assert(rejected, 'aktywny terminal blokuje równoległe połączenie z czatu'));
    await js("window.terminalApi.write(window.tabsApi.activeSessionId, 'fixture-complete\\r')");
    await wait(`!${el('Chat')}.hidden && ${el('Transcript')}.textContent.includes('Odpowiedź z lokalnego Codex CLI')`,
      'powrót po markerze zakończenia CLI');
    assert.equal(chat().threadId, '019c0000-0000-7000-8000-000000000002');
    assert.equal(await js(el('Transcript') + '.textContent.includes("Wiadomość z lokalnego Codex CLI")'), true);

    const herdrTerminalsBefore = await js('window.tabsApi.sessions.size');
    await clickVisible('ChatTerminal');
    await wait(`window.tabsApi.sessions.size === ${herdrTerminalsBefore + 1} && ${el('Chat')}.hidden`,
      'przekazanie rozmowy do workera Herdr');
    await js("window.terminalApi.write(window.tabsApi.activeSessionId, 'fixture-complete\\r')");
    await wait(el('ChatConnect') + ".textContent === 'Sprawdź i wznów' && !" + el('ChatConnect') + '.hidden',
      'utrzymanie zawieszonego czatu przy aktywnym workerze Herdr');
    assert.equal(chat().state, 'suspended');
    await clickVisible('ChatConnect');
    await wait(`!${el('Chat')}.hidden && ${el('Transcript')}.textContent.includes('Odpowiedź z lokalnego Codex CLI')`,
      'wznowienie rozmowy po zakończeniu workera Herdr');
    const readyDeadline = Date.now() + 5_000;
    while (chat().state !== 'ready' && Date.now() < readyDeadline) await delay(50);
    assert.equal(chat().state, 'ready', 'wznowiona rozmowa Herdr powinna być gotowa');
    assert.equal(chat().threadId, '019c0000-0000-7000-8000-000000000002');

    await js("window.themeApi.set({ style:'signal', mode:'dark' })");
    await wait("document.documentElement.dataset.themeStyle === 'signal' && document.documentElement.dataset.themeMode === 'dark'", 'Signal Dark');
    await shot('signal-dark');
    await click('Add');
    await wait('!' + el('AddMenu') + '.hidden', 'menu Signal dark');
    await shot('menu-signal-dark');
    await click('Add');
    await js("window.themeApi.set({ style:'signal', mode:'light' })");
    await wait("document.documentElement.dataset.themeStyle === 'signal' && document.documentElement.dataset.themeMode === 'light'", 'Signal Light');
    await shot('signal-light');
    await click('Add');
    await wait('!' + el('AddMenu') + '.hidden', 'menu Signal light');
    await shot('menu-signal-light');
    await click('Add');
    const markdown = await js(`(() => {
      const node = chatFormat.renderMarkdown(document, '**ok** <img src=x onerror=alert(1)> [x](javascript:alert(1)) https://example.com/a?utm_source=t&id=2', {});
      const link = node.querySelector('a');
      return { images: node.querySelectorAll('img, script').length, strong: node.querySelectorAll('strong').length,
        href: link.href, label: link.textContent, links: node.querySelectorAll('a').length, text: node.textContent };
    })()`);
    assert.deepEqual(markdown, { images: 0, strong: 1, href: 'https://example.com/a?id=2', label: 'example.com/a', links: 1,
      text: markdown.text });
    assert(markdown.text.includes('<img src=x'));
    await choose('Chat');
    await paste('Szkic pustego czatu');
    await waitBrowserVisibility(true);
    if (!window.isVisible() || window.isMinimized()) {
      window.restore();
      window.show();
    }
    await click('Capture');
    await wait('!' + el('Attachment') + '.hidden && !' + el('Provider') + '.disabled', 'otwarty pusty czat ze zrzutem');
    const original = chat();
    const emptySlot = [...entry().chats.values()].find(slot => slot.chat !== original);
    const empty = emptySlot.chat;
    const pendingImage = empty.attachment;
    assert.equal(empty.rows.size, 0);
    assert.equal(empty.providerId, 'codex');

    await pick('Provider', 'agy');
    assert.equal(emptySlot.chat.providerId, 'agy');
    assert.equal(emptySlot.chat.chatId, empty.chatId);
    assert.equal(emptySlot.chat.cwd, empty.cwd);
    assert.equal(emptySlot.chat.attachment, pendingImage);
    assert.equal(empty.disposed, true);
    assert.equal(await js(el('Prompt') + '.value'), 'Szkic pustego czatu');
    assert.equal(await js(el('AttachmentImage') + '.src'), pendingImage.preview);

    await pick('Model', 'agy-pro');
    assert.equal(emptySlot.chat.model, 'agy-pro');
    assert.equal(emptySlot.chat.attachment, pendingImage);
    await click('ChatSend');
    await wait(el('Transcript') + ".textContent.includes('Antigravity: agy-pro')", 'odpowiedź modelu AGY po zmianie');
    const agy = emptySlot.chat;
    const history = agy.snapshot().rows;
    assert.equal(await js(el('Transcript') + '.querySelectorAll("img").length'), 1);

    await paste('Szkic istniejącego czatu');
    await pick('Model', 'agy-failure');
    await wait(el('ChatStatus') + ".textContent.includes('CLI odrzucił żądanie')", 'informacja o nieudanym przełączeniu');
    assert.equal(emptySlot.chat, agy);
    assert.equal(await js(el('Model') + '.value'), 'agy-pro');
    assert.equal(await js(el('Prompt') + '.value'), 'Szkic istniejącego czatu');

    await pick('Provider', 'codex');
    await pick('Model', 'fixture-model');
    const codex = emptySlot.chat;
    assert.equal(codex.providerId, 'codex');
    assert.equal(codex.model, 'fixture-model');
    assert.deepEqual(codex.snapshot().rows.map(row => [row.label, row.text]),
      history.map(row => [row.label, row.text]));
    assert.equal(await js(el('Prompt') + '.value'), 'Szkic istniejącego czatu');
    await click('ChatSend');
    await wait(el('Transcript') + ".textContent.includes('Codex: fixture-model / Szkic istniejącego czatu')", 'odpowiedź Codex po zmianie dostawcy');
    assert.deepEqual(codex.snapshot().rows.slice(0, history.length).map(row => [row.label, row.text]),
      history.map(row => [row.label, row.text]));
    assert.equal(await js(el('Transcript') + '.querySelectorAll("img").length'), 1);
    assert.equal(chat(), original, 'przełączenie dotyczy tylko wybranej karty');
    await js(`document.querySelectorAll('#workspaceTabs .workspace-tab[data-kind="chat"]')[1].parentElement.querySelector('.workspace-tab-close').click()`);

    const destroyed = once(page, 'destroyed');
    await click('BrowserClose');
    await destroyed;
    assert.equal(page.isDestroyed(), true);
    assert.equal(await js(el('Prompt') + ' === document.activeElement'), true);
    assert.deepEqual(await tabs('browser'), []);
    await clickVisible('ChatTerminal');
    await wait(el('Chat') + '.hidden', 'drugie przekazanie do terminala');
    const recoveryTerminal = await js(`(() => {
      const session = window.tabsApi.activeSession();
      return { sessionId: session.id, tabId: session.tabId };
    })()`);
    const away = await js(`(async () => {
      const id = window.tabsApi.library.add('Workspace podczas rozmowy CLI', false).id;
      await window.tabsApi.changeWorkspace(id);
      return id;
    })()`);
    assert(away && away !== 'default');
    await wait(el('Chat') + '.hidden', 'koniec procesu CLI nie przejmuje obcego workspace');
    await js("window.tabsApi.changeWorkspace('default', true)");
    await wait(`window.tabsApi.activeSessionId === ${JSON.stringify(recoveryTerminal.sessionId)}`,
      'powrót do PTY przekazującego rozmowę');
    await js(`window.tabsApi.tabs.get(${JSON.stringify(recoveryTerminal.tabId)}).closeButton.click()`);
    await wait(`window.tabsApi.getSession(${JSON.stringify(recoveryTerminal.sessionId)}) === null`,
      'zamknięcie testowego PTY bez markera');
    await js("document.querySelector('#workspaceTabs [data-kind=chat]').click()");
    await wait(el('Transcript') + ".textContent.includes('Odpowiedź z lokalnego Codex CLI') && !" +
      el('ChatTerminal') + '.hidden', 'odzyskanie rozmowy po zamknięciu PTY bez markera');
    assert.equal(chat().state, 'ready');
    assert.equal(chat().threadId, '019c0000-0000-7000-8000-000000000002');

    await clickVisible('ChatResume');
    await wait(el('ConversationSelect') + '.options.length === 1', 'ponowne otwarcie historii');
    await pick('ConversationProvider', 'agy');
    await wait(el('ConversationSelect') + ".options[0]?.textContent.includes('Rozmowa AGY z CLI')", 'lista projektu AGY');
    await pick('ConversationSelect', '019c0000-0000-7000-8000-000000000003');
    await clickVisible('ConversationOpen');
    await wait(el('Transcript') + ".textContent.includes('Odpowiedź z terminala AGY')", 'historia wznowionego AGY');
    await clickVisible('ChatTerminal');
    await wait(el('Chat') + '.hidden', 'terminal AGY');
    await js("window.terminalApi.write(window.tabsApi.activeSessionId, 'fixture-complete\\r')");
    await wait('!' + el('Chat') + '.hidden && ' + el('Transcript') +
      ".textContent.includes('Pytanie z terminala AGY')", 'powrót z terminala do historii AGY');
    assert.equal(chat().sessionId, '019c0000-0000-7000-8000-000000000003');
    await js(`document.querySelector('#workspaceTabs .workspace-tab-close').click()`);
    await wait(el('Chat') + '.hidden', 'zamknięcie karty czatu');
    assert.deepEqual(await tabs(), []);
    console.log(`Workspace tools: PASS (Codex stdio, approval/deny, cancel, fixture browser, focus, exact PNG and cleanup, workspace isolation, Signal Light, provider/model switching, draft and transcript; packaged=${app.isPackaged})`);
  } finally {
    server.closeAllConnections();
    server.close();
    credentialFixture?.server.closeAllConnections();
    credentialFixture?.server.close();
    credentialFixture?.secondServer.closeAllConnections();
    credentialFixture?.secondServer.close();
    credentialSession?.setCertificateVerifyProc(null);
    openBotProtocol?.unhandle('https');
    if (credentialFixture) fs.rmSync(credentialFixture.directory, { recursive: true, force: true });
  }
}

function runWorkspaceToolsTest(window, ownerFor, cwd) {
  const watchdog = setTimeout(() => {
    console.error('Workspace tools test timed out.');
    app.exit(1);
  }, 90_000);
  window.webContents.once('did-finish-load', () => {
    run(window, ownerFor, cwd).catch(error => {
      console.error(error);
      process.exitCode = 1;
    }).finally(() => {
      clearTimeout(watchdog);
      app.quit();
    });
  });
}

module.exports = {
  launchFakeCodex, launchFakeAgent, fixtureProviders, setupWorkspaceToolsTest,
  runWorkspaceToolsTest, createTestBrowserCredentials, createTestConfigStore, createHerdrWorkerStatus
};
