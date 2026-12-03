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
