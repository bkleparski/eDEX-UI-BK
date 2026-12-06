'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTabsStore, allocateFreeSessionNumber } = require('../../src/renderer/tabs.js');
const {
  WORKSPACE_SESSION_VERSION,
  WORKSPACE_SESSION_STORAGE_KEY,
  serializeWorkspaceSession,
  parseWorkspaceSession
} = require('../../src/renderer/workspace-session.js');

function createFakeElement(tagName = 'div') {
  const classes = new Set();
  const attributes = new Map();
  const listeners = new Map();
  const element = {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    title: '',
    tabIndex: 0,
    hidden: false,
    textContent: '',
    dataset: {},
    parentElement: null,
    children: [],
    get firstElementChild() { return this.children[0]; },
    get lastElementChild() { return this.children.at(-1); },
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains: (name) => classes.has(name)
    },
    setAttribute: (key, value) => attributes.set(key, String(value)),
    getAttribute: (key) => attributes.get(key) ?? null,
    addEventListener: (type, handler) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    dispatch: (type, event = {}) => {
      for (const handler of listeners.get(type) || []) handler(event);
    },
    append: (...nodes) => {
      for (const node of nodes) {
        node.parentElement = element;
        element.children.push(node);
      }
    },
    remove: () => {
      if (!element.parentElement) return;
      element.parentElement.children = element.parentElement.children.filter((c) => c !== element);
      element.parentElement = null;
    },
    querySelectorAll: (selector) => {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (selector === '.terminal-instance' && child.classList.contains('terminal-instance')) {
            results.push(child);
          }
          walk(child);
        }
      };
      walk(element);
      return results;
    }
  };
  Object.defineProperty(element, 'className', {
    get: () => [...classes].join(' '),
    set: (value) => {
      classes.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
    }
  });
  return element;
}

function createFixture({ testMode = null } = {}) {
  const elementsById = new Map([
    ['ttyTabs', createFakeElement('div')],
    ['terminalSessions', createFakeElement('div')],
    ['shellStatus', createFakeElement('div')],
    ['shellStatusText', createFakeElement('span')]
  ]);
  const doc = {
    body: createFakeElement('body'),
    createElement: (tag) => createFakeElement(tag),
    getElementById: (id) => elementsById.get(id) || null
  };
  const storageMap = new Map();
  const storage = {
    getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value))
  };
  const calls = {
    setActive: [],
    closedSessions: [],
    focusTerminal: 0,
    fitActiveTerminal: 0,
    respawn: 0,
    disposed: [],
    renderedFileBrowser: []
  };
  const store = createTabsStore({
    testMode,
    doc,
    createWorkspaceLibrary: require('../../src/renderer/workspace-session').createWorkspaceLibrary,
    storage,
    terminalApi: { setActive: (id) => calls.setActive.push(id) },
    serializeWorkspaceSession,
    parseWorkspaceSession,
    workspaceSessionVersion: WORKSPACE_SESSION_VERSION,
    workspaceSessionStorageKey: WORKSPACE_SESSION_STORAGE_KEY,
    getTtyContextSessionId: () => null,
    hideTTYContextMenu: () => {},
    getTtyRenameSessionId: () => null,
    hideTTYRename: () => {},
    getTerminalSearchSessionId: () => null,
    closeTerminalSearch: () => {},
    getZoomedSessionId: () => null,
    exitPaneZoom: () => {},
    removePaneContainer: (container) => container.remove(),
    renderTabLabel: () => {},
    showTTYContextMenu: () => {},
    closeTTYSession: (id) => calls.closedSessions.push(id),
    getFileBrowserMode: () => 'live',
    resumeLiveFileBrowser: () => {},
    refreshFileBrowser: () => {},
    renderFileBrowser: (data) => calls.renderedFileBrowser.push(data),
    focusTerminal: () => { calls.focusTerminal += 1; },
    fitActiveTerminal: () => { calls.fitActiveTerminal += 1; },
    createTerminalSession: async () => { calls.respawn += 1; return null; }
  });

  function makeSession(tab, { id, cwd = null, manualName = null, direction = 'row', online = true } = {}) {
    const container = createFakeElement('div');
    container.className = 'terminal-instance';
    container.dataset.sessionId = id;
    const previous = tab.view.lastElementChild;
    if (previous) {
      const split = createFakeElement('div');
      split.className = 'terminal-split';
      split.dataset.direction = direction;
      previous.remove();
      split.append(previous, createFakeElement(), container);
      tab.view.append(split);
    } else {
      tab.view.append(container);
    }
    const session = {
      id,
      tabId: tab.id,
      container,
      tab: tab.button,
      online,
      failed: false,
      lastCwd: cwd,
      manualName,
      completedCommandBadge: false,
      terminal: {
        disposed: false,
        dispose() { this.disposed = true; }
      }
    };
    store.addSession(session);
    return session;
  }

  return { store, doc, storageMap, calls, makeSession };
}

test('allocateFreeSessionNumber wydaje kolejne numery 1..99 i recyklinguje wolne zamiast 100', () => {
  const occupied = new Map();
  let next = 1;
  for (let i = 1; i <= 99; i += 1) {
    const result = allocateFreeSessionNumber(occupied, next);
    assert.equal(result.number, i);
    next = result.nextStart;
  }
  assert.equal(next, 1);
  occupied.set('tty-01', {});
  occupied.set('tty-02', {});
  const recycled = allocateFreeSessionNumber(occupied, next);
  assert.equal(recycled.number, 3);
  assert.equal(recycled.nextStart, 4);
  assert.match(`tty-${String(recycled.number).padStart(2, '0')}`, /^tty-[0-9]{2}$/);
});

test('allocateFreeSessionNumber zwraca null gdy wszystkie 99 numerów są zajęte', () => {
  const occupied = new Map();
  for (let i = 1; i <= 99; i += 1) {
    occupied.set(`tty-${String(i).padStart(2, '0')}`, {});
  }
  const result = allocateFreeSessionNumber(occupied, 1);
  assert.equal(result.number, null);
});

test('createTabsStore: dodawanie sesji, przełączanie i handleExit przełącza fokus na sąsiedni panel lub kartę', () => {
  const { store, calls, makeSession } = createFixture();
  const tab1 = store.createTab();
  const s1 = makeSession(tab1, { id: 'tty-01', cwd: '/tmp/a' });
  const s2 = makeSession(tab1, { id: 'tty-02', cwd: '/tmp/b' });
  const tab2 = store.createTab();
  const s3 = makeSession(tab2, { id: 'tty-03', cwd: '/tmp/c' });

  store.switchSession('tty-01');
  assert.equal(store.activeSessionId, 'tty-01');
  assert.equal(store.activeTabId, tab1.id);
  assert.equal(store.visibleSessions().length, 2);

  // Wyjście aktywnego panelu w podzielonej karcie przełącza na pozostały panel tej samej karty.
  store.handleExit('tty-01');
  assert.equal(s1.terminal.disposed, true);
  assert.equal(store.sessions.has('tty-01'), false);
  assert.equal(store.activeSessionId, 'tty-02');
  assert.equal(store.activeTabId, tab1.id);

  // Wyjście ostatniego panelu karty usuwa kartę i przełącza na sąsiednią kartę.
  store.handleExit('tty-02');
  assert.equal(s2.terminal.disposed, true);
  assert.equal(store.tabs.has(tab1.id), false);
  assert.equal(store.activeSessionId, 'tty-03');
  assert.equal(store.activeTabId, tab2.id);

  // Wyjście ostatniej sesji czyści stan i uruchamia respawn.
  store.handleExit('tty-03');
  assert.equal(s3.terminal.disposed, true);
  assert.equal(store.activeSessionId, null);
  assert.equal(store.activeTabId, null);
  assert.equal(calls.respawn, 1);
});

test('createTabsStore: onDisposeSession woła zarejestrowany hook przy handleExit i pozwala się wypisać', () => {
  const { store, makeSession } = createFixture();
  const tab = store.createTab();
  const s1 = makeSession(tab, { id: 'tty-01' });
  const s2 = makeSession(tab, { id: 'tty-02' });
  store.switchSession('tty-01');

  const disposedIds = [];
  const unsubscribe = store.onDisposeSession((session) => disposedIds.push(session.id));
  store.handleExit(s1.id);
  assert.deepEqual(disposedIds, ['tty-01']);

  unsubscribe();
  store.handleExit(s2.id);
  assert.deepEqual(disposedIds, ['tty-01']);
});

test('createTabsStore: saveNow serializuje układ kart, kierunek splitu, cwd i manualName (i pomija w testMode)', () => {
  const { store, storageMap, makeSession } = createFixture();
  const tab1 = store.createTab();
  makeSession(tab1, { id: 'tty-01', cwd: '/Users/bartek/Projekty', manualName: 'MAIN' });
  makeSession(tab1, { id: 'tty-02', cwd: '/tmp', direction: 'column' });
  const tab2 = store.createTab();
  makeSession(tab2, { id: 'tty-03', cwd: '/var/log' });

  store.switchSession('tty-02');
  const raw = storageMap.get('edex-ui-bk.workspaceSession.v2');
  assert.ok(raw, 'saveNow powinno zapisać zserializowaną sesję');
  const parsed = parseWorkspaceSession(JSON.stringify(JSON.parse(raw).workspaces[0].session));
  assert.equal(parsed.activeTabIndex, 0);
  assert.equal(parsed.tabs.length, 2);
  assert.equal(parsed.tabs[0].activePaneIndex, 1);
  assert.deepEqual(parsed.tabs[0].panes, [
    { cwd: '/Users/bartek/Projekty', manualName: 'MAIN', direction: 'row' },
    { cwd: '/tmp', manualName: null, direction: 'column' }
  ]);
  assert.deepEqual(parsed.tabs[1].panes, [
    { cwd: '/var/log', manualName: null, direction: 'row' }
  ]);

  // W trybie testowym saveNow nie zapisuje niczego do storage.
  const testFixture = createFixture({ testMode: 'visual' });
  const tTab = testFixture.store.createTab();
  testFixture.makeSession(tTab, { id: 'tty-01', cwd: '/tmp' });
  testFixture.store.switchSession('tty-01');
  assert.equal(testFixture.storageMap.size, 0);
});

test('createTabsStore: createTab dodaje dostępny z klawiatury button.tty-tab-close zamykający sesję zakładki', () => {
  const { store, calls, makeSession } = createFixture();
  const tab1 = store.createTab();
  makeSession(tab1, { id: 'tty-01' });
  makeSession(tab1, { id: 'tty-02' });
  const tab2 = store.createTab();
  makeSession(tab2, { id: 'tty-03' });

  assert.equal(tab1.closeButton.tagName, 'BUTTON');
  assert.equal(tab1.closeButton.type, 'button');
  assert.equal(tab1.closeButton.classList.contains('tty-tab-close'), true);
  assert.equal(tab1.closeButton.tabIndex, 0);
  assert.match(tab1.closeButton.getAttribute('aria-label') || '', /Zamknij zakładkę 01/);
  assert.equal(tab1.group.children.includes(tab1.closeButton), true);

  store.switchSession('tty-02');
  let stopped = false;
  tab1.closeButton.dispatch('click', { stopPropagation: () => { stopped = true; } });
  assert.equal(stopped, true);
  assert.deepEqual(calls.closedSessions, ['tty-01', 'tty-02']);

  // Zakładka w tle bez ustawionego activePaneId zamyka swój pierwszy panel.
  tab2.closeButton.dispatch('click', { stopPropagation: () => {} });
  assert.deepEqual(calls.closedSessions, ['tty-01', 'tty-02', 'tty-03']);
});
