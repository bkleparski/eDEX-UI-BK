'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, nativeImage } = require('electron');
const { waitForRendererCondition } = require('./visual-test');

function launchFakeCodex(cwd) {
  const code = fs.readFileSync(path.join(__dirname, 'fake-codex-server.js'), 'utf8');
  return spawn(process.execPath, ['-e', code], {
    cwd, stdio: ['pipe', 'pipe', 'inherit'], env: { ELECTRON_RUN_AS_NODE: '1' }
  });
}

function fakeAgent(provider, model) {
  const lines = require('node:readline').createInterface({ input: process.stdin });
  const reply = message => process.stdout.write(JSON.stringify(message) + '\n');
  lines.on('line', line => {
    const { id, method, params, type, request_id: requestId, message } = JSON.parse(line);
    if (provider === 'agy') {
      let result = {};
      if (method === 'initialize') {
        result = { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } };
      } else if (method === 'session/new') {
        result = { sessionId: 'fixture-agy', models: { currentModelId: 'agy-default' } };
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
    } else if (type === 'control_request') {
      reply({ type: 'control_response', response: {
        subtype: 'success', request_id: requestId, response: { models: [{ value: model, resolvedModel: 'claude-resolved' }] }
      } });
    } else if (type === 'user') {
      reply({ type: 'result', subtype: 'success', result: 'Claude: ' + model + ' / ' + message.content[0].text });
    }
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
    { id: 'claude', name: 'Claude Code', installed: true, version: '1.0.0', status: 'ready',
      models: [{ id: 'default', name: 'Default' }, { id: 'sonnet', name: 'Sonnet' }], defaultModel: 'default' },
    { id: 'agy', name: 'Antigravity', installed: true, version: '1.0.0', status: 'ready',
      models: [{ id: 'agy-fast', name: 'Fast' }, { id: 'agy-pro', name: 'Pro' }, { id: 'agy-failure', name: 'Failure' }],
      defaultModel: null }
  ];
  const find = id => available.find(provider => provider.id === id);
  return { list: async () => available, inspect: async id => find(id), localStatus: find };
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

async function run(window, ownerFor, cwd) {
  const { server, requests, root } = await startFixture();
  const hud = window.webContents;
  const js = code => hud.executeJavaScript(code);
  const el = id => `document.getElementById('workspace${id}')`;
  const click = id => js(el(id) + '.click()');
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
    await js(`window.terminalApi.write(window.tabsApi.activeSessionId, ${JSON.stringify('cd ' + cwd + '\n')})`);
    await wait(`window.tabsApi.activeSession()?.lastCwd === ${JSON.stringify(cwd)}`, 'katalog terminala');
    const multi = await js("typeof window.workspaceToolsApi.listProviders === 'function'");
    await choose('Chat');
    await wait(el('Prompt') + ' === document.activeElement', 'fokus pola czatu');
    assert.equal(await js(`${el('Add')}.previousElementSibling === ${el('Tabs')} && ${el('Tabs')}.lastElementChild.querySelector('.workspace-tab') !== null`), true, '+ tuż za ostatnią kartą');
    assert.deepEqual(await tabs('chat'), ['Nowy czat']);
    if (multi) {
      await wait(`!${el('Provider')}.hidden && ${el('Provider')}.options.length > 0`, 'lista dostawców w pickerze');
      assert.equal(chat(), undefined, 'rozmowa nie może powstać przed pierwszym wysłaniem');
      assert.equal(await js(`${el('Provider')}.value`), 'codex');
      const detected = await js("window.workspaceToolsApi.listProviders('default')");
      assert(detected.filter(provider => ['agy', 'claude'].includes(provider.id)).every(provider => !provider.enabled));
      await pick('Provider', 'claude');
      await pick('Model', 'sonnet');
      assert.equal(await js(el('Model') + '.value'), 'sonnet');
      assert.equal(chat(), undefined);
      await pick('Provider', 'codex');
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
    assert(await js(`${el('Provider')}.disabled && ${el('Model')}.disabled`));
    const approvedChat = chat();
    const pendingApproval = [...approvedChat.approvals.values()][0];
    await assert.rejects(js(`window.workspaceToolsApi.switchChat('default', {
      chatId: ${JSON.stringify(approvedChat.chatId)}, providerId: 'claude', model: 'sonnet'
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

    await choose('Browser');
    await wait(el('Address') + ' === document.activeElement', 'fokus adresu');
    assert.equal(await js(el('Address') + '.type'), 'text');
    await shot('browser-blank');
    assert.equal(await js(`${el('Add')}.previousElementSibling === ${el('Tabs')} && ${el('Tabs')}.lastElementChild.querySelector('[data-kind="browser"]') !== null`), true, '+ za kartą przeglądarki');
    assert.equal(await js(`!${el('Chat')}.hidden && !${el('Browser')}.hidden`), true, 'przeglądarka obok czatu');
    await address(root + '/one');
    await wait('!' + el('Capture') + '.disabled', 'strona gotowa');
    const page = browser().contents;
    await shot('browser-page');
    assert.notEqual(page.session, hud.session);
    assert.equal(await page.executeJavaScript('[typeof require, typeof process, typeof workspaceToolsApi, typeof terminalApi].join()'), 'undefined,undefined,undefined,undefined');
    assert.equal(await page.executeJavaScript("navigator.permissions.query({name:'geolocation'}).then(p => p.state)"), 'denied');
    assert.equal(await page.executeJavaScript("window.open('/two') === null"), true);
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
    assert(await waitForRendererCondition(page, 'document.hasFocus()', { timeoutMs: 3000 }) && page.isFocused(), 'Strona powinna dostać fokus po kliknięciu');
    page.sendInputEvent({ type: 'keyDown', keyCode: 'F6' });
    await wait(el('Address') + ' === document.activeElement', 'F6 wraca do adresu');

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
    window.setSize(960, 720);
    await wait('window.innerWidth <= 960', 'okno 960 px');
    await delay(300);
    const narrow = await dividerState();
    assert(narrow.now <= narrow.max && narrow.now >= narrow.min);
    assert(narrow.surface - narrow.now - 10 >= 270, `lewy panel zachowuje min. szerokość: ${JSON.stringify(narrow)}`);
    assert.equal(narrow.stored, storedBefore, 'przycięcie nie nadpisuje preferencji');
    const toolbarFits = await js(`(() => { const bar = document.getElementById('workspaceAddressForm'); const centers = [...bar.children].filter(c => c.offsetParent !== null).map(c => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; }); return { rows: Math.max(...centers) - Math.min(...centers) < 4 ? 1 : 2, overflow: bar.scrollWidth > bar.clientWidth }; })()`);
    assert.deepEqual(toolbarFits, { rows: 1, overflow: false }, 'toolbar w jednym rzędzie bez przepełnienia przy 960 px');
    await shot('browser-960');
    window.setSize(oldWidth, oldHeight);
    await wait(`window.innerWidth >= ${Math.min(oldWidth, 1000)}`, 'przywrócony rozmiar okna');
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
    assert.equal(chat().threadId, 'synthetic-thread');
    assert.equal(browser().contents, page);
    assert(!ownerFor(window).entries.has(otherId));

    await js("window.themeApi.set({ style:'signal', mode:'dark' })");
    await wait("document.documentElement.dataset.themeStyle === 'signal' && document.documentElement.dataset.themeMode === 'dark'", 'Signal Dark');
    await shot('signal-dark');
    await js("window.themeApi.set({ style:'signal', mode:'light' })");
    await wait("document.documentElement.dataset.themeStyle === 'signal' && document.documentElement.dataset.themeMode === 'light'", 'Signal Light');
    await shot('signal-light');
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

    await pick('Provider', 'claude');
    await pick('Model', 'sonnet');
    const claude = emptySlot.chat;
    assert.equal(claude.providerId, 'claude');
    assert.equal(claude.requestedModel, 'sonnet');
    assert.equal(claude.model, 'claude-resolved');
    assert.equal(await js(el('Model') + '.value'), 'sonnet');
    assert.deepEqual(claude.snapshot().rows, history);
    assert.equal(await js(el('Prompt') + '.value'), 'Szkic istniejącego czatu');
    await click('ChatSend');
    await wait(el('Transcript') + ".textContent.includes('Claude: sonnet / Szkic istniejącego czatu')", 'odpowiedź Claude z nowego modelu');
    assert.deepEqual(claude.snapshot().rows.slice(0, history.length), history);
    assert.equal(await js(el('Transcript') + '.querySelectorAll("img").length'), 1);
    assert.equal(chat(), original, 'przełączenie dotyczy tylko wybranej karty');
    await js(`document.querySelectorAll('#workspaceTabs .workspace-tab[data-kind="chat"]')[1].parentElement.querySelector('.workspace-tab-close').click()`);

    const destroyed = once(page, 'destroyed');
    await click('BrowserClose');
    await destroyed;
    assert.equal(page.isDestroyed(), true);
    assert.equal(await js(el('Prompt') + ' === document.activeElement'), true);
    assert.deepEqual(await tabs('browser'), []);
    await js(`document.querySelector('#workspaceTabs .workspace-tab-close').click()`);
    await wait(el('Chat') + '.hidden', 'zamknięcie karty czatu');
    assert.deepEqual(await tabs(), []);
    console.log(`Workspace tools: PASS (Codex stdio, approval/deny, cancel, fixture browser, focus, exact PNG and cleanup, workspace isolation, Signal Light, provider/model switching, draft and transcript; packaged=${app.isPackaged})`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function runWorkspaceToolsTest(window, ownerFor, cwd) {
  const watchdog = setTimeout(() => {
    console.error('Workspace tools test timed out.');
    app.exit(1);
  }, 50_000);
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

module.exports = { launchFakeCodex, launchFakeAgent, fixtureProviders, setupWorkspaceToolsTest, runWorkspaceToolsTest };
