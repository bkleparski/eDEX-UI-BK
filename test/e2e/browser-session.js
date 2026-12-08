'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createWorkspaceLibrary } = require('../../src/renderer/workspace-session');

async function checkStage(root, stage) {
  const { app, BrowserWindow, safeStorage } = require('electron');
  const { BrowserCredentials } = require('../../src/main/browser-credentials');
  const { WorkspaceBrowser } = require('../../src/main/workspace-browser');
  app.setPath('userData', root);
  app.commandLine.appendSwitch('use-mock-keychain');
  await app.whenReady();
  const window = new BrowserWindow({ show: false });
  const file = path.join(root, 'fixture-library.json');
  const library = createWorkspaceLibrary(stage === 'check' ? fs.readFileSync(file, 'utf8') : null);
  if (stage === 'seed') {
    library.add('Other', true);
    fs.writeFileSync(file, JSON.stringify(library.state));
  }
  const origin = 'https://fixture.invalid';
  const vault = new BrowserCredentials(root, { storage: safeStorage });
  for (const workspace of library.state.workspaces) {
    const tabsFile = path.join(root, workspace.browserProfile + '.json');
    const saved = stage === 'check' ? JSON.parse(fs.readFileSync(tabsFile)) : null;
    let latest;
    const browser = new WorkspaceBrowser(window, state => { latest = state; }, () => {}, workspace.browserProfile, saved);
    browser.update();
    if (saved) {
      assert.deepEqual(latest.tabs, [origin + '/', origin + '/second']);
      assert.equal(latest.active, 1);
    }
    browser.session.protocol.handle('https', () => new Response('<title>Fixture</title>', {
      headers: { 'Content-Type': 'text/html' }
    }));
    await browser.contents.loadURL(origin);
    if (stage === 'seed' && workspace.id === 'default') {
      await browser.session.cookies.set({ url: origin, name: 'remembered', value: 'demo',
        httpOnly: true, secure: true, expirationDate: Date.now() / 1000 + 300 });
      await browser.contents.executeJavaScript("localStorage.setItem('test','demo')");
      vault.put(workspace.browserProfile, origin, 'fixture-user', 'fixture-password');
    }
    const expected = workspace.id === 'default' ? 'demo' : null;
    assert.equal((await browser.session.cookies.get({ url: origin, name: 'remembered' }))[0]?.value ?? null, expected);
    assert.equal(await browser.contents.executeJavaScript("localStorage.getItem('test')"), expected);
    assert.deepEqual(vault.get(workspace.browserProfile, origin), expected ? { username: 'fixture-user' } : null);
    if (stage === 'seed') {
      browser.layout({ x: 0, y: 0, width: 200, height: 100 });
      const first = browser.contents;
      await first.executeJavaScript("window.open('/second'); void 0");
      for (let i = 0; i < 100 && latest.url !== origin + '/second'; i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(latest.url, origin + '/second');
      assert.equal(first.getURL(), origin + '/');
      fs.writeFileSync(tabsFile, JSON.stringify(latest));
    }
    browser.dispose();
  }
  app.quit();
}

if (process.versions.electron) {
  checkStage(process.argv[2], process.argv[3]).catch(error => {
    console.error(error);
    require('electron').app.exit(1);
  });
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-browser-session-'));
  try {
    for (const stage of ['seed', 'check']) {
      const child = spawnSync(require('electron'), [__filename, root, stage], { stdio: 'inherit', timeout: 30000 });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, stage);
    }
    console.log('PASS: cookies, local storage and encrypted credentials survive Electron restarts in the original workspace.');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
