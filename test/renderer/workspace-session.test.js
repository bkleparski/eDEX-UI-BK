'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {
  WORKSPACE_SESSION_VERSION,
  sanitizeWorkspaceSession,
  serializeWorkspaceSession,
  parseWorkspaceSession
} = require('../../src/renderer/workspace-session');

test('workspace-session round-trips tabs, split panes, cwds, names and active indices', () => {
  const raw = serializeWorkspaceSession({
    version: WORKSPACE_SESSION_VERSION,
    activeTabIndex: 1,
    tabs: [
      {
        activePaneIndex: 1,
        panes: [
          { cwd: '/Users/bartek/Projekty', manualName: 'main' },
          { cwd: '/Users/bartek/Projekty/4-web', manualName: '  s11  ' }
        ]
      },
      {
        activePaneIndex: 0,
        panes: [{ cwd: '/tmp', manualName: null }]
      }
    ]
  });

  const parsed = parseWorkspaceSession(raw);
  assert.deepEqual(parsed, {
    version: 1,
    activeTabIndex: 1,
    tabs: [
      {
        activePaneIndex: 1,
        panes: [
          { cwd: '/Users/bartek/Projekty', manualName: 'main', direction: 'row' },
          { cwd: '/Users/bartek/Projekty/4-web', manualName: 's11', direction: 'row' }
        ]
      },
      {
        activePaneIndex: 0,
        panes: [{ cwd: '/tmp', manualName: null, direction: 'row' }]
      }
    ]
  });
});

test('workspace-session enforces max pane budget, clamps indices and rejects unsafe or corrupt payloads', () => {
  assert.equal(parseWorkspaceSession('not json'), null);
  assert.equal(parseWorkspaceSession(JSON.stringify({ version: 99, tabs: [] })), null);
  assert.equal(parseWorkspaceSession(JSON.stringify({ version: 1, tabs: [] })), null);

  const clamped = sanitizeWorkspaceSession({
    version: 1,
    activeTabIndex: 99,
    tabs: [
      {
        activePaneIndex: -5,
        panes: [
          { cwd: '/bad\x00path', manualName: 'ok\x1bname' },
          { cwd: '/valid/one', manualName: 'a'.repeat(40) },
          { cwd: '/valid/two', manualName: 'two' }
        ]
      },
      {
        activePaneIndex: 0,
        panes: [{ cwd: '/overflow', manualName: 'cut' }]
      }
    ]
  }, 3);

  assert.equal(clamped.activeTabIndex, 0);
  assert.equal(clamped.tabs.length, 1);
  assert.equal(clamped.tabs[0].panes.length, 3);
  assert.equal(clamped.tabs[0].panes[0].cwd, null);
  assert.equal(clamped.tabs[0].panes[0].manualName, null);
  assert.equal(clamped.tabs[0].panes[1].manualName.length, 24);
});

test('all classic renderer scripts in index.html parse cleanly in a single shared global scope', () => {
  const rendererDir = path.join(__dirname, '..', '..', 'src', 'renderer');
  const html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((src) => !src.includes('node_modules'));

  const ctx = vm.createContext({
    window: {},
    document: {},
    console,
    URL,
    TextDecoder,
    TextEncoder,
    atob,
    btoa,
    Map,
    Set
  });

  for (const file of ['platform-utils.js', 'osc7-cwd.js', 'osc52-clipboard.js', 'workspace-session.js']) {
    vm.runInContext(fs.readFileSync(path.join(rendererDir, file), 'utf8'), ctx, { filename: file });
  }
  assert.equal(typeof ctx.parseWorkspaceSession, 'function');

  const combinedSource = scripts
    .map((file) => fs.readFileSync(path.join(rendererDir, file), 'utf8'))
    .join('\n;\n');
  assert.doesNotThrow(() => new vm.Script(combinedSource, { filename: 'combined-renderer.js' }));
});

test('24 pane na obszar i 99 żywych PTY w oknie przy wielu obszarach', () => {
  for (const [file, name] of [
    ['renderer/tabs.js', 'MAX_SESSIONS'],
    ['renderer/workspace-session.js', 'WORKSPACE_SESSION_MAX_PANES']
  ]) {
    const source = fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');
    assert.match(source, new RegExp(`const ${name} = 24;`), file);
  }
  for (const [file, name] of [
    ['main.js', 'MAX_TERMINALS_PER_WINDOW'],
    ['server/index.js', 'MAX_TERMINALS_PER_CONNECTION']
  ]) {
    const source = fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');
    assert.match(source, new RegExp(`const ${name} = 99;`), file);
  }
  const tabs = fs.readFileSync(path.join(__dirname, '../../src/renderer/tabs.js'), 'utf8');
  assert.match(tabs, /const MAX_LIVE_SESSIONS = 99;/);
});

test('workspace v1 preserves the first 24 panes across tabs', () => {
  const tabs = Array.from({ length: 5 }, (_, tab) => ({
    panes: Array.from({ length: 5 }, (_, pane) => ({ manualName: String(tab * 5 + pane) }))
  }));
  const saved = sanitizeWorkspaceSession({ version: 1, tabs });
  assert.deepEqual(saved.tabs.flatMap(tab => tab.panes.map(pane => pane.manualName)),
    Array.from({ length: 24 }, (_, i) => String(i)));
});

test('Biblioteka migruje v1, ogranicza kolekcję i odrzuca uszkodzone wpisy', () => {
  const { createWorkspaceLibrary } = require('../../src/renderer/workspace-session');
  const legacy = JSON.stringify({ version: 1, tabs: [{ panes: Array(30).fill({ cwd: '/tmp' }) }] });
  const lib = createWorkspaceLibrary('{', legacy);
  assert.equal(lib.active().name, 'Domyślny');
  assert.equal(lib.active().session.tabs[0].panes.length, 24);
  const copied = lib.add('x'.repeat(30), true);
  assert.notEqual(copied.browserProfile, lib.active().browserProfile);
  const reopened = createWorkspaceLibrary(JSON.stringify(lib.state));
  assert.equal(reopened.active().browserProfile, lib.active().browserProfile);
  assert.equal(copied.name.length, 24);
  assert.deepEqual(copied.session, lib.active().session);
  lib.select(copied.id);
  lib.rename('Drugi');
  assert.equal(lib.active().name, 'Drugi');
  assert.equal(lib.add('z\x07', false), null);
  lib.remove(copied.id);
  const replacement = lib.add('Nowy profil', false);
  assert.equal(replacement.id, copied.id);
  assert.notEqual(replacement.browserProfile, copied.browserProfile);
  assert.equal(lib.active().id, 'default');
  for (let i = 0; i < 20; i++) lib.add('Karta ' + i, false);
  assert.equal(lib.state.workspaces.length, 12);
  lib.state.workspaces.unshift({});
  assert.equal(createWorkspaceLibrary(JSON.stringify(lib.state)).state.workspaces.length, 12);
});

test('Biblioteka zapamiętuje katalog obszaru i startuje w nim pierwszy terminal', () => {
  const { createWorkspaceLibrary } = require('../../src/renderer/workspace-session');
  const root = '/Users/bartek/Projekty/4-app';
  const lib = createWorkspaceLibrary(null, null);
  assert.equal(lib.active().root, null);
  assert.equal(lib.active().session.tabs[0].panes[0].cwd, null);

  const item = lib.add('4-app', false, { root, source: 'local' });
  assert.equal(item.root, root);
  assert.equal(item.source, 'local');
  assert.equal(item.session.tabs[0].panes[0].cwd, root);
  assert.equal(lib.findByRoot(root), item);

  const cloned = lib.add('Kopia', true);
  assert.equal(cloned.root, null, 'kopia dziedziczy katalog aktywnego obszaru');
  lib.select(item.id);
  const clonedWithRoot = lib.add('Kopia 2', true);
  assert.equal(clonedWithRoot.root, root);

  lib.setRoot('/Users/bartek/Projekty/5-inne', 'new');
  const reopened = createWorkspaceLibrary(JSON.stringify(lib.state));
  const saved = reopened.state.workspaces.find(workspace => workspace.id === item.id);
  assert.equal(saved.root, '/Users/bartek/Projekty/5-inne');
  assert.equal(saved.source, 'new');
  assert.equal(saved.session.tabs[0].panes[0].cwd, root, 'istniejący układ nie jest nadpisywany');
});

test('Biblioteka odrzuca uszkodzony katalog i nieznane źródło obszaru', () => {
  const { createWorkspaceLibrary } = require('../../src/renderer/workspace-session');
  const lib = createWorkspaceLibrary(null, null);
  const item = lib.add('Projekt', false, { root: '/tmp/a\x00b', source: 'inne' });
  assert.equal(item.root, null);
  assert.equal(item.source, 'default');
  assert.equal(lib.findByRoot('/tmp/a\x00b'), null);
});
