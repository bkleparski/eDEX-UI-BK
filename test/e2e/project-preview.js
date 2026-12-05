'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { MAX_PREVIEW_BYTES } = require('../../src/main/project-file-preview');

const repo = path.join(__dirname, '../..');
const chrome = process.env.EDEX_TEST_CHROME || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');

async function waitFor(check, label) {
  const deadline = Date.now() + 15_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error('Timed out: ' + label);
}

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function attach(child, profile, page) {
  const target = await waitFor(async () => {
    if (child.exitCode !== null) throw new Error('Browser exited with code ' + child.exitCode);
    try {
      const [port] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
      const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      return tabs.find(tab => page(tab.url));
    } catch {
      return null;
    }
  }, 'browser debugger');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data);
    pending.get(reply.id)?.(reply);
  });
  async function send(method, params = {}) {
    const id = ++sequence;
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('CDP timeout: ' + method));
      }, 20_000);
      pending.set(id, value => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(value);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
    if (reply.error) throw new Error(reply.error.message);
    return reply.result;
  }
  return {
    close: () => ws.close(),
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    async key(key, code, windowsVirtualKeyCode) {
      const params = { key, code, windowsVirtualKeyCode };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r' } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
    },
    type: text => send('Input.insertText', { text })
  };
}

async function exercise(browser, project, other, mode) {
  const { evaluate, key, type } = browser;
  const quote = JSON.stringify;
  const row = "document.querySelector('.search-panel__match')";
  const preview = "document.querySelector('.file-preview')";
  const notice = "document.querySelector('.file-preview__status')";
  const input = "document.querySelector('.search-panel__input')";
  const wait = (expression, label) => waitFor(() => evaluate(expression), label);
  const target = 'żółć previewneedle';
  const file = path.join(project, 'notes.txt');
  await fs.writeFile(file, 'filler\n'.repeat(159) + target + '\n');

  await wait("document.body?.classList.contains('boot-complete') && window.tabsApi?.activeSession()?.online", 'initial terminal');
  if (mode === 'web') {
    assert.equal(await evaluate("typeof window.workspaceToolsApi"), 'undefined');
    assert(await evaluate("['Add', 'Chat', 'Browser'].every(id => document.getElementById('workspace' + id).hidden)"));
  }
  const sessionId = await evaluate(`createTerminalSession({ initialCwd: ${quote(project)} }).then(session => session.id)`);
  await wait("document.activeElement === window.tabsApi.activeSession()?.terminal.textarea", 'terminal focus after creation');
  await evaluate(`window.terminalApi.reportCwd(${quote(sessionId)}, ${quote(other)}); window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.cspViolations.push(event.violatedDirective));
    window.actionsApi.run('search.project')`);
  await wait(`document.activeElement === ${input}`, 'search focus');
  const search = async () => {
    await evaluate(`${input}.value = 'previewneedle'; ${input}.dispatchEvent(new Event('input'))`);
    await wait(`Boolean(${row})`, 'search hit from the real PTY cwd');
    assert.match(await evaluate("document.querySelector('.search-panel__root').textContent"), /project$/);
  };
  await search();
  assert.equal(await evaluate("typeof window.filePreviewEditor"), 'undefined', 'lazy editor load');
  await key('ArrowDown', 'ArrowDown', 40);
  assert.equal(await evaluate(`${row}.getAttribute('aria-selected')`), 'true');
  await key('Enter', 'Enter', 13);
  await wait("document.querySelector('.cm-activeLine')?.textContent === " + quote(target), 'CodeMirror at line 160');
  await wait(`(() => {
    const hit = document.querySelector('.cm-activeLine');
    const line = hit.getBoundingClientRect();
    const scroller = document.querySelector('.cm-scroller').getBoundingClientRect();
    const terminal = document.getElementById('terminalSessions').getBoundingClientRect();
    const panel = ${preview}.getBoundingClientRect();
    return line.top >= scroller.top && line.bottom <= scroller.bottom && terminal.width > 0 && terminal.right <= panel.left;
  })()`, 'matched line visible beside the terminal');
  assert.equal(await evaluate("document.querySelector('.cm-activeLineGutter')?.textContent"), '160');
  assert.equal(await evaluate("document.activeElement.getAttribute('aria-readonly')"), 'true');
  assert.equal(await evaluate("document.activeElement.isContentEditable"), false);
  await type('must not change the file');
  assert.equal(await evaluate("document.querySelector('.cm-activeLine').textContent"), target);
  assert.equal(await fs.readFile(file, 'utf8'), 'filler\n'.repeat(159) + target + '\n');

  // Activate the reachable copy button with the keyboard.
  await evaluate(`${preview}.querySelector('button').focus()`);
  await key('Enter', 'Enter', 13);
  await wait(`${notice}.textContent === 'Skopiowano notes.txt:160'`, 'copy feedback');
  if (process.platform === 'darwin') assert.equal(execFileSync('pbpaste', { encoding: 'utf8' }), file + ':160');
  await key('Escape', 'Escape', 27);
  assert.equal(await evaluate(`!${preview} && document.activeElement === ${input}`), true);

  await evaluate(`${row}.click()`);
  await wait("document.querySelector('.cm-activeLineGutter')?.textContent === '160'", 'click opens the matched line');
  await evaluate(`${preview}.querySelectorAll('button')[1].click()`);
  assert.equal(await evaluate(`document.activeElement === ${input}`), true);

  await fs.writeFile(file, 'shorter file');
  await evaluate(`${row}.click()`);
  await wait(`${notice}?.textContent.includes('Linia 160 już nie istnieje')`, 'line removed since search');
  assert.equal(await evaluate("document.querySelector('.cm-activeLineGutter')?.textContent"), '1');
  await key('Escape', 'Escape', 27);

  for (const [label, change, message] of [
    ['binary', () => fs.writeFile(file, Buffer.from([0x61, 0x00])), 'UTF-8'],
    ['size', () => fs.truncate(file, MAX_PREVIEW_BYTES + 1), '1 MiB'],
    ['stale path', () => fs.unlink(file), 'nieaktualny']
  ]) {
    // Replace the file after searching so both engines expose the same result.
    await fs.writeFile(file, target);
    await search();
    await change();
    await evaluate(`${row}.click()`);
    await wait(`${notice}?.textContent.includes(${quote(message)})`, label);
    assert.equal(await evaluate("Boolean(document.querySelector('.cm-editor'))"), false);
    await evaluate(`${preview}.querySelectorAll('button')[1].click()`);
    assert.equal(await evaluate(`document.activeElement === ${input}`), true);
  }

  await fs.writeFile(file, target);
  await search();
  await key('Enter', 'Enter', 13);
  await wait("Boolean(document.querySelector('.cm-editor'))", 'open preview before switching tabs');
  const otherSessionId = await evaluate(`createTerminalSession({ initialCwd: ${quote(other)} }).then(session => session.id)`);
  assert.equal(await evaluate(`!${preview} && !document.querySelector('.search-panel')`), true);
  const scope = await evaluate(`window.searchApi.project(${quote(otherSessionId)}, 'previewneedle')`);
  assert.equal(scope.status, 'ok');
  assert.equal(scope.root, other);
  assert.equal(scope.total, 0);
  assert.match(await evaluate(`window.searchApi.project(${quote(sessionId)}, 'previewneedle')
    .then(() => '', error => error.message)`), /Brak aktywnej sesji/);
  await evaluate("window.actionsApi.run('search.project')");
  await key('Escape', 'Escape', 27);
  assert.equal(await evaluate("document.activeElement === window.tabsApi.activeSession().terminal.textarea"), true);
  assert.deepEqual(await evaluate('window.cspViolations'), []);
}

async function run(mode) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'edex-preview-e2e-')));
  const profile = path.join(temp, 'profile');
  const project = path.join(temp, 'project');
  const other = path.join(temp, 'other');
  const children = [];
  let browser;
  function launch(command, args, options = {}) {
    const child = spawn(command, args, { stdio: 'ignore', cwd: repo, ...options });
    child.on('error', error => console.error(error.message));
    children.push(child);
    return child;
  }
  try {
    await Promise.all([profile, project, other].map(dir => fs.mkdir(dir)));
    const flags = [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run'];
    if (mode === 'web') {
      const port = await freePort();
      const token = randomBytes(32).toString('hex');
      const url = `http://127.0.0.1:${port}`;
      launch(process.execPath, ['src/server/index.js'], {
        env: { ...process.env, EDEX_WEB_BIND: '127.0.0.1', EDEX_WEB_PORT: String(port), EDEX_WEB_TOKEN: token,
          EDEX_WEB_DATA: path.join(temp, 'server'), EDEX_WEB_ORIGINS: url }
      });
      const request = (pathname, authorized = true) => fetch(url + pathname, {
        headers: authorized ? { Cookie: 'edex_web_token=' + token } : {}
      });
      const index = await waitFor(async () => (await request('/').catch(() => null)) || null, 'web server');
      assert.equal(index.status, 200);
      const html = await index.text();
      assert.match(html, /script-src 'self'; style-src 'self' 'unsafe-inline';/);
      assert.match(html, /connect-src 'self' ws:;/);
      assert.equal((await request('/editor.bundle.js', false)).status, 401);
      const bundle = await request('/editor.bundle.js');
      assert.equal(bundle.status, 200);
      assert.match(bundle.headers.get('content-type'), /javascript/);
      assert.deepEqual(Buffer.from(await bundle.arrayBuffer()), await fs.readFile(path.join(repo, 'src/renderer/editor.bundle.js')));
      browser = await attach(launch(chrome, [...flags, '--disable-sync', url + '/?token=' + token]), profile, page => page.startsWith(url));
    } else {
      browser = await attach(launch(require('electron'), [...flags, '.']), profile, page => page.startsWith('file:'));
    }
    await exercise(browser, project, other, mode);
    console.log(`Project preview (${mode}): PASS`);
  } finally {
    browser?.close();
    await Promise.all(children.map(child => {
      if (child.exitCode !== null || !child.pid) return;
      return new Promise(resolve => {
        const timeout = setTimeout(() => child.kill('SIGKILL'), 3_000);
        child.once('close', () => { clearTimeout(timeout); resolve(); });
        child.kill();
      });
    }));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}

const mode = process.argv[2];
if (!['electron', 'web'].includes(mode)) throw new Error('Use electron or web as the mode.');
run(mode).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
