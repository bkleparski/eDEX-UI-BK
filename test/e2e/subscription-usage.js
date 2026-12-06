'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { waitForRendererCondition } = require('../../src/main/e2e/visual-test');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-subscriptions-'));
const live = process.env.EDEX_USAGE_LIVE === '1';
const usage = require('../../src/main/subscription-usage');

app.setPath('userData', directory);
app.commandLine.appendSwitch('use-mock-keychain');

if (!live) {
  const resetsAt = Date.now() + 60 * 60_000;
  usage.readOpenCodeUsage = async () => [{ name: 'OpenCode Go', weekly: { remaining: 78, resetsAt }, monthly: { remaining: 95, resetsAt } }];
  usage.readCodexUsage = async () => [{ name: 'Codex', weekly: { remaining: 96, resetsAt } }];
  usage.readAgyUsage = async () => [
    { name: 'Gemini Models', gemini: true, weekly: { remaining: 0, resetsAt }, fiveHour: { disabled: true } },
    { name: 'Claude and GPT models', weekly: { remaining: 21, resetsAt }, fiveHour: { remaining: 61, resetsAt } }
  ];
}

const hudReady = new Promise(resolve => app.once('browser-window-created', (_event, window) => resolve(window)));
require('../../src/main');

async function run() {
  const server = http.createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Quota fixture</title><p>Test przeglądarki</p>');
  });
  const window = await hudReady;
  const hud = window.webContents;
  const js = code => hud.executeJavaScript(code);
  const el = id => `document.getElementById('${id}')`;
  const badge = provider => `document.querySelector('[data-usage-provider="${provider}"]')`;
  const popover = el('subscriptionUsage');
  const agyContent = el('subscriptionLimits');
  const wait = async (condition, label) => {
    assert(await waitForRendererCondition(hud, condition, { timeoutMs: 35_000 }), label);
  };
  async function waitForView(view, visible) {
    const deadline = Date.now() + 5_000;
    while (view.getVisible() !== visible && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(view.getVisible(), visible, 'Widoczność natywnego widoku HTTP');
  }

  try {
    await wait("document.body.classList.contains('boot-complete')", 'Start HUD-u');
    await wait(`${badge('codex')}.textContent.includes('%') && ${badge('agy')}.textContent.includes('%')`, 'Oba limity przez IPC');
    if (!live) {
      assert.equal(await js(`${badge('codex')}.querySelector('span').textContent`), '96%');
      assert.equal(await js(`${badge('agy')}.querySelector('span').textContent`), '0%');
    }
    assert.match(await js(`${badge('agy')}.getAttribute('aria-label')`), /Antigravity · Gemini · Pozostały limit tygodniowy/);

    await wait(`${badge('opencode')}.textContent.includes('%')`, 'Tygodniowy limit OpenCode Go');
    if (!live) assert.equal(await js(`${badge('opencode')}.querySelector('span').textContent`), '78%');
    await js(`${badge('opencode')}.click()`);
    assert.match(await js(`${agyContent}.textContent`), /Pozostało w miesiącu[0-9]+%/);
    await js(`${el('subscriptionClose')}.click()`);

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const fixtureUrl = 'http://127.0.0.1:' + server.address().port;
    await js(`
      ${el('workspaceAdd')}.click();
      ${el('workspaceAddBrowser')}.click();
      ${el('workspaceAddress')}.value = ${JSON.stringify(fixtureUrl)};
      ${el('workspaceAddressForm')}.requestSubmit();
    `);
    await wait("Boolean(document.querySelector('#workspaceCapture:enabled'))", 'Gotowa strona testowa');
    const browserView = window.contentView.children.find(view => view.webContents?.getURL().startsWith(fixtureUrl));
    assert(browserView, 'Włączony natywny widok HTTP');
    await waitForView(browserView, true);

    await js(`${badge('agy')}.focus(); ${badge('agy')}.click()`);
    assert(await js(`${popover}.open && document.activeElement === ${el('subscriptionClose')}`));
    await wait(`${agyContent}.querySelectorAll('progress').length >= 2`, 'Paski limitów Antigravity');
    assert.match(await js(`${agyContent}.textContent`), /Gemini · wskaźnik HUD.*Claude i GPT/);
    if (!live) assert.match(await js(`${agyContent}.textContent`), /Nieaktywny/);
    await waitForView(browserView, false);

    await js(`${el('hudHostname')}.textContent = 'TEST-' + 'LONG-HOSTNAME-'.repeat(10)`);
    for (const [width, height] of [[1440, 900], [960, 640]]) {
      window.setContentSize(width, height);
      await wait(`innerWidth === ${width} && innerHeight === ${height}`, 'Zmiana rozmiaru okna');
      for (const [style, mode] of [['tron', 'dark'], ['signal', 'dark'], ['signal', 'light']]) {
        const layout = await js(`(() => {
          window.themeApi.set({ style: '${style}', mode: '${mode}' });
          const [codex, agy] = document.querySelectorAll('.subscription-badge');
          const boxes = Array.from(document.querySelectorAll(
            '.brand-lockup > :last-child, .session-telemetry, .top-status-zone > button, .subscription-badge'),
            el => el.getBoundingClientRect());
          const bounds = ${popover}.getBoundingClientRect();
          const fits = codex.getBoundingClientRect().top === agy.getBoundingClientRect().top
            && boxes.every((box, i) => box.width > 0 && box.right <= innerWidth && (!i || box.left >= boxes[i - 1].right))
            && bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
          return { fits, boxes: boxes.map(box => [box.left, box.right]), dialog: bounds.toJSON() };
        })()`);
        assert(layout.fits, `HUD i popower w granicach ${width}×${height}, ${style}/${mode} · ${JSON.stringify(layout)}`);
      }
    }

    await js(`${badge('codex')}.click()`);
    assert.match(await js(`${agyContent}.textContent`), /Pozostało w tygodniu.*Odnowienie:.*Pozostało w oknie 5 h/);
    hud.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    hud.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait(`!${popover}.open && document.activeElement === ${badge('codex')}`, 'Escape i oddanie fokusu');
    await waitForView(browserView, true);
    console.log(`Limity subskrypcji E2E OK (${live ? 'lokalne CLI' : 'dane testowe'})`);
  } finally {
    server.close();
  }
}

const timeout = setTimeout(() => app.exit(1), 90_000);
run().then(() => app.exit(0)).catch(error => {
  console.error(error.message);
  app.exit(1);
}).finally(() => clearTimeout(timeout));

app.on('quit', () => fs.rmSync(directory, { recursive: true, force: true }));
