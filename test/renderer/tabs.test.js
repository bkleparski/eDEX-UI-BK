'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTabsStore, allocateFreeSessionNumber } = require('../../src/renderer/tabs.js');
const { createWorkspacesUi } = require('../../src/renderer/workspaces-ui.js');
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
    replaceWith: (node) => {
      const parent = element.parentElement;
      if (!parent) return;
      const index = parent.children.indexOf(element);
      if (index < 0) return;
      parent.children[index] = node;
      node.parentElement = parent;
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
  // Testy przełączania obszarów nadpisują fabrykę sesji, żeby odtworzenie
  // zapisanego układu tworzyło fałszywe PTY w aktywnym obszarze.
  const hooks = {
    createTerminalSession: async () => { calls.respawn += 1; return null; },
    herdrWorkerLabel: () => null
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
    paneLayout: {
      detach(container) {
        const parent = container.parentElement;
        container.remove();
        if (!parent || !parent.classList.contains('terminal-split')) return;
        parent.children = parent.children.filter((child) => !child.classList.contains('terminal-splitter'));
        const survivor = parent.firstElementChild;
        if (!survivor) { parent.remove(); return; }
        parent.replaceWith(survivor);
      },
      attach(target, container) {
        const parent = target.parentElement;
        if (!parent) return;
        const split = createFakeElement('div');
        split.className = 'terminal-split';
        split.dataset.direction = 'row';
        const splitter = createFakeElement('div');
        splitter.className = 'terminal-splitter';
        target.remove();
        split.append(target, splitter, container);
        parent.append(split);
      }
    },
    renderTabLabel: () => {},
    showTTYContextMenu: () => {},
    closeTTYSession: (id) => calls.closedSessions.push(id),
    // Potwierdzenie i zamykanie aplikacji zostają w terminal-panes.js; fixture
    // odwzorowuje sam efekt: zamknięcie wszystkich sesji karty.
    closeTTYTab: (tabId) => {
      for (const session of store.tabSessions(tabId)) calls.closedSessions.push(session.id);
    },
    getFileBrowserMode: () => 'live',
    resumeLiveFileBrowser: () => {},
    refreshFileBrowser: () => {},
    renderFileBrowser: (data) => calls.renderedFileBrowser.push(data),
    focusTerminal: () => { calls.focusTerminal += 1; },
    fitActiveTerminal: () => { calls.fitActiveTerminal += 1; },
    createTerminalSession: (opts) => hooks.createTerminalSession(opts),
    herdrWorkerLabel: (session) => hooks.herdrWorkerLabel(session),
    releaseWebgl: () => {}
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
      const splitter = createFakeElement('div');
      splitter.className = 'terminal-splitter';
      previous.remove();
      split.append(previous, splitter, container);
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

  return { store, doc, storageMap, calls, makeSession, hooks };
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

test('createTabsStore: zapisuje workspace library w izolowanym trybie workspaces', () => {
  const { store, storageMap } = createFixture({ testMode: 'workspaces' });
  const item = store.library.add('Przypisany', false);

  store.persist();

  const saved = JSON.parse(storageMap.get('edex-ui-bk.workspaceSession.v2'));
  assert.equal(saved.activeId, 'default');
  assert.equal(saved.workspaces.find(workspace => workspace.id === item.id).name, 'Przypisany');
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

test('createTabsStore: przeniesienie aktywnego panelu zachowuje PTY i układ obu kart', () => {
  const { store, storageMap, calls, makeSession } = createFixture();
  const tab1 = store.createTab();
  const tab2 = store.createTab();
  const first = makeSession(tab1, { id: 'tty-01', cwd: '/a' });
  const moved = makeSession(tab1, { id: 'tty-02', cwd: '/b' });
  const target = makeSession(tab2, { id: 'tty-03', cwd: '/c' });
  store.switchSession('tty-02');

  assert.equal(store.moveSessionToTab('tty-02', 'tab-02'), true);
  assert.equal(moved.tabId, 'tab-02');
  assert.equal(store.sessions.get('tty-02'), moved);
  assert.equal(moved.terminal.disposed, false);
  assert.equal(target.terminal.disposed, false);
  assert.deepEqual(calls.closedSessions, []);
  assert.deepEqual(store.tabSessions('tab-01').map(s => s.id), ['tty-01']);
  assert.deepEqual(store.tabSessions('tab-02').map(s => s.id), ['tty-03', 'tty-02']);
  assert.equal(store.tabs.get('tab-01').activePaneId, 'tty-01');
  assert.equal(store.tabs.get('tab-02').activePaneId, 'tty-02');
  assert.equal(store.activeSessionId, 'tty-02');
  assert.equal(store.activeTabId, 'tab-02');
  assert.ok(calls.fitActiveTerminal > 0);
  assert.equal(first.container.dataset.sessionId, 'tty-01');

  // Zapisany układ odtwarza dwa panele w karcie docelowej.
  const raw = storageMap.get('edex-ui-bk.workspaceSession.v2');
  const parsed = parseWorkspaceSession(JSON.stringify(JSON.parse(raw).workspaces[0].session));
  assert.equal(parsed.tabs.length, 2);
  assert.equal(parsed.tabs[1].panes.length, 2);
  assert.equal(parsed.tabs[1].activePaneIndex, 1);
  assert.deepEqual(parsed.tabs[1].panes.map(p => p.cwd), ['/c', '/b']);
});

test('createTabsStore: przeniesienie ostatniego panelu usuwa pustą kartę bez zamknięcia PTY', () => {
  const { store, calls, makeSession } = createFixture();
  const tab1 = store.createTab();
  const tab2 = store.createTab();
  const moved = makeSession(tab1, { id: 'tty-01' });
  makeSession(tab2, { id: 'tty-02' });
  store.switchSession('tty-02');

  assert.equal(store.moveSessionToTab('tty-01', 'tab-02'), true);
  assert.equal(store.tabs.has('tab-01'), false);
  assert.equal(store.sessions.get('tty-01'), moved);
  assert.equal(moved.terminal.disposed, false);
  assert.equal(store.activeSessionId, 'tty-02');
  assert.deepEqual(calls.closedSessions, []);
  assert.deepEqual(store.tabSessions('tab-02').map(s => s.id), ['tty-02', 'tty-01']);
});

test('createTabsStore: przeniesienie odrzuca nieprawidłowe cele bez zmiany układu', () => {
  const { store, calls, makeSession } = createFixture();
  const tab1 = store.createTab();
  const tab2 = store.createTab();
  makeSession(tab1, { id: 'tty-01' });
  makeSession(tab2, { id: 'tty-02' });
  store.switchSession('tty-01');
  const before = calls.fitActiveTerminal;

  assert.equal(store.moveSessionToTab('tty-01', 'tab-01'), false);
  assert.equal(store.moveSessionToTab('tty-01', 'tab-99'), false);
  assert.equal(store.moveSessionToTab('tty-99', 'tab-02'), false);
  assert.equal(store.activeSessionId, 'tty-01');
  assert.equal(calls.fitActiveTerminal, before);
  assert.deepEqual(store.tabSessions('tab-01').map(s => s.id), ['tty-01']);
  assert.deepEqual(store.tabSessions('tab-02').map(s => s.id), ['tty-02']);
});

test('createTabsStore: przełączenie obszaru zostawia procesy i PTY obu obszarów przy życiu', async () => {
  const fixture = createFixture();
  const { store, calls, makeSession, hooks } = fixture;
  const root = '/Users/bartek/Projekty/demo/sample';
  hooks.createTerminalSession = async (opts) => {
    const number = store.allocateSessionNumber();
    const tab = store.createTab();
    return makeSession(tab, { id: `tty-${String(number).padStart(2, '0')}`, cwd: opts?.initialCwd });
  };

  const tabA = store.createTab();
  const s1 = makeSession(tabA, { id: 'tty-01', cwd: '/tmp/a' });
  const s2 = makeSession(tabA, { id: 'tty-02', cwd: '/tmp/b' });
  s1.foregroundBusy = true; // uruchomiony proces nie może blokować przełączenia
  store.switchSession('tty-02');
  const sample = store.library.add('sample', false, { root });

  assert.equal(await store.changeWorkspace(sample.id), true);
  assert.deepEqual(calls.closedSessions, [], 'żaden PTY nie został zamknięty');
  assert.equal(store.library.state.activeId, sample.id);
  assert.equal(store.sessions.size, 1);
  assert.equal(store.liveSessionCount, 3);
  const sampleSession = store.activeSession();
  assert.equal(sampleSession.id, 'tty-03', 'numery sesji są unikalne w całym oknie');
  assert.equal(sampleSession.lastCwd, root);
  assert.equal(store.getSession('tty-01'), s1);
  assert.equal(store.getSession('tty-02'), s2);
  assert.equal(tabA.view.hidden, true);
  assert.equal(tabA.group.hidden, true);
  assert.equal(s1.terminal.disposed, false);

  assert.equal(await store.changeWorkspace('default'), true);
  assert.deepEqual(calls.closedSessions, []);
  assert.equal(store.sessions.get('tty-01'), s1, 'wracają te same obiekty xterm/PTY');
  assert.equal(store.sessions.get('tty-02'), s2);
  assert.equal(store.activeSessionId, 'tty-02');
  assert.equal(store.sessions.size, 2);
  assert.equal(store.getSession('tty-03'), sampleSession);
  assert.equal(tabA.group.hidden, false);
  assert.equal(tabA.view.hidden, false);
  assert.equal(store.liveSessionCount, 3);

  // Snapshot każdego obszaru opisuje tylko jego własne karty.
  const snapshots = Object.fromEntries(store.library.state.workspaces
    .map(w => [w.id, parseWorkspaceSession(JSON.stringify(w.session))]));
  assert.equal(snapshots.default.tabs.length, 1);
  assert.equal(snapshots.default.tabs[0].panes.length, 2);
  assert.equal(snapshots[sample.id].tabs[0].panes[0].cwd, root);

  // Wyjście PTY w tle nie respawnuje terminala w aktywnym obszarze.
  const before = calls.respawn;
  store.handleExit('tty-03');
  assert.equal(sampleSession.terminal.disposed, true);
  assert.equal(store.getSession('tty-03'), null);
  assert.equal(store.activeSessionId, 'tty-02');
  assert.equal(store.liveSessionCount, 2);
  assert.equal(calls.respawn, before);
});

test('createTabsStore: usunięcie obszaru zamyka tylko jego własne PTY', async () => {
  const { store, calls, makeSession, hooks } = createFixture();
  hooks.createTerminalSession = async () => {
    const number = store.allocateSessionNumber();
    return makeSession(store.createTab(), { id: `tty-${String(number).padStart(2, '0')}` });
  };
  const tabA = store.createTab();
  const s1 = makeSession(tabA, { id: 'tty-01' });
  store.switchSession('tty-01');
  const other = store.library.add('inny', false);
  assert.equal(await store.changeWorkspace(other.id), true);
  assert.equal(store.sessions.size, 1);

  // removeOld: symulujemy wyjścia PTY tak jak main przez onExit.
  const closing = store.changeWorkspace('default', true);
  for (const id of [...store.sessions.keys()]) store.handleExit(id);
  assert.equal(await closing, true);
  assert.deepEqual(calls.closedSessions, ['tty-02']);
  assert.equal(store.library.state.workspaces.some(w => w.id === other.id), false);
  assert.equal(store.sessions.get('tty-01'), s1);
  assert.equal(store.getSession('tty-02'), null);
});

test('lista terminali pokazuje nazwę karty pojedynczej i nazwy paneli po podziale', () => {
  const { store, makeSession } = createFixture();
  const tab = store.createTab();
  const session = makeSession(tab, { id: 'tty-01', manualName: 'panel' });
  tab.manualName = 'akt-windows';
  assert.equal(store.workspaceSessionName(store.library.state.activeId, session), 'akt-windows');
  makeSession(tab, { id: 'tty-02' });
  assert.equal(store.workspaceSessionName(store.library.state.activeId, session), 'panel');
});

test('workspaceSessionName odzwierciedla agenta, proces na pierwszym planie i Herdr jak górny pasek, a bezczynny shell zostawia domyślny', async () => {
  const { store, makeSession, hooks } = createFixture();
  hooks.createTerminalSession = async () => {
    const number = store.allocateSessionNumber();
    return makeSession(store.createTab(), { id: `tty-${String(number).padStart(2, '0')}` });
  };
  const activeId = store.library.state.activeId;
  const tab = store.createTab();
  const session = makeSession(tab, { id: 'tty-01' });

  // Bezczynny shell z CWD nie nadpisuje domyślnego „Terminal N”.
  session.foregroundBusy = false;
  session.autoContext = 'demo/example';
  assert.equal(store.workspaceSessionName(activeId, session), null);

  // Zwykły proces na pierwszym planie (np. ssh, vim).
  session.foregroundBusy = true;
  session.autoContext = 'ssh';
  assert.equal(store.workspaceSessionName(activeId, session), 'ssh');

  // Agent z tytułu OSC wygrywa z nazwą procesu, a processAgent z titleAgent.
  session.titleAgent = 'Claude';
  assert.equal(store.workspaceSessionName(activeId, session), 'Claude');
  session.processAgent = 'Agy';
  assert.equal(store.workspaceSessionName(activeId, session), 'Agy');

  // Ręczna nazwa panelu i etykieta Herdr zachowują kolejność z paneLabel().
  session.manualName = 'moje-tty';
  assert.equal(store.workspaceSessionName(activeId, session), 'moje-tty');
  hooks.herdrWorkerLabel = (s) => (s.id === 'tty-01' ? 'W02 · Codex' : null);
  assert.equal(store.workspaceSessionName(activeId, session), 'W02 · Codex');

  // Ręczna nazwa pojedynczej karty wygrywa nawet z Herdr (jak w renderTabLabel).
  tab.manualName = 'gl-karta';
  assert.equal(store.workspaceSessionName(activeId, session), 'gl-karta');

  // Po odłożeniu obszaru w tle nazwa nadal działa dla jego sesji.
  store.switchSession('tty-01');
  const other = store.library.add('drugi', false);
  assert.equal(await store.changeWorkspace(other.id), true);
  assert.equal(store.workspaceSessionName(activeId, session), 'gl-karta');
  tab.manualName = null;
  hooks.herdrWorkerLabel = () => null;
  session.manualName = null;
  assert.equal(store.workspaceSessionName(activeId, session), 'Agy');
});

test('workspacesUi.syncTerminalLabel aktualizuje nazwę terminala na liście bocznej bez przebudowy DOM', async () => {
  const { store, makeSession, hooks } = createFixture();
  hooks.createTerminalSession = async () => {
    const number = store.allocateSessionNumber();
    return makeSession(store.createTab(), { id: `tty-${String(number).padStart(2, '0')}` });
  };
  const ids = [
    'workspacesPanel', 'workspacesToggle', 'workspacesAdd', 'workspacesClose',
    'workspacesAddMenu', 'workspacesList', 'workspacesError', 'workspacesStatus',
    'workspacesDialog', 'workspacesForm', 'workspacesDialogTitle', 'workspacesValueLabel',
    'workspacesValueInput', 'workspacesLocationBlock', 'workspacesLocation',
    'workspacesLocationChange', 'workspacesLocationInput', 'workspacesDialogError',
    'workspacesDialogClose', 'workspacesDialogCancel', 'workspacesDialogSubmit'
  ];
  const byId = new Map(ids.map((id) => [id, createFakeElement('div')]));
  byId.get('workspacesAddMenu').hidden = true;
  byId.get('workspacesList').textContent = '';
  // Minimalny mock: textContent = '' czyści children w liście jak w przeglądarce.
  const listEl = byId.get('workspacesList');
  let listText = '';
  Object.defineProperty(listEl, 'textContent', {
    get: () => listText,
    set: (value) => {
      listText = String(value);
      if (!listText) listEl.children = [];
    }
  });
  const doc = {
    body: createFakeElement('body'),
    createElement: (tag) => createFakeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    addEventListener: () => {}
  };
  const win = { addEventListener: () => {} };

  const tab1 = store.createTab();
  const s1 = makeSession(tab1, { id: 'tty-01' });
  const tab2 = store.createTab();
  const s2 = makeSession(tab2, { id: 'tty-02' });
  store.switchSession('tty-02');

  const ui = createWorkspacesUi({
    window: win,
    document: doc,
    tabsApi: store,
    projectsApi: {
      defaultLocation: async () => ({ location: '/tmp' }),
      inspect: async () => ({})
    },
    libraryApi: { refresh: () => {}, manage: async () => {}, switchTo: (id) => store.changeWorkspace(id) },
    nativeDialogs: false
  });
  const findTerminalButton = (sessionId) => {
    const stack = [...listEl.children];
    while (stack.length) {
      const node = stack.shift();
      if (node.dataset?.sessionId === sessionId) return node;
      if (node.children?.length) stack.push(...node.children);
    }
    return null;
  };

  const btn1 = findTerminalButton('tty-01');
  const btn2 = findTerminalButton('tty-02');
  assert.equal(btn1.textContent, 'Terminal 1');
  assert.equal(btn2.textContent, 'Terminal 2');

  s1.processAgent = 'Agy';
  s2.processAgent = 'Claude';
  ui.syncTerminalLabel(s1);
  ui.syncTerminalLabel(s2);

  // Ten sam węzeł DOM, zaktualizowana etykieta i tooltip.
  assert.equal(findTerminalButton('tty-01'), btn1);
  assert.equal(btn1.textContent, 'Agy');
  assert.equal(btn1.title, 'Agy');
  assert.equal(btn2.textContent, 'Claude');
  assert.equal(btn2.title, 'Claude');

  // Powrót do bezczynnego shella przywraca numerację.
  s2.processAgent = null;
  s2.foregroundBusy = false;
  s2.autoContext = 'demo/example';
  ui.syncTerminalLabel(s2);
  assert.equal(btn2.textContent, 'Terminal 2');
});
