'use strict';

// Zarządzanie tabami i sesjami terminala: window.tabsApi (wzorzec jak themeApi).
//
// Sesja = jeden pane z PTY; tab trzyma drzewo paneów, więc kilka sesji bywa
// widocznych naraz. Ten moduł jest właścicielem rejestrów (sessions, tabs),
// wskaźników aktywnej sesji/taba, numeracji, zapisu i odtwarzania układu
// workspace oraz przełączania i zamykania. Tworzenie samego xterm (Terminal,
// addony, OSC) zostaje w renderer.js: createTerminalSession dopisuje sesję
// przez tabsApi.addSession.
//
// Zależności wołane w czasie wykonania jako globale innych skryptów (żadna nie
// jest potrzebna przy ładowaniu, więc kolejność ładowania nie ma znaczenia
// poza tym, że tabs.js musi być przed renderer.js):
//   terminal-panes.js - getTtyContextSessionId, hideTTYContextMenu, getTtyRenameSessionId,
//                       hideTTYRename, getTerminalSearchSessionId, closeTerminalSearch,
//                       getZoomedSessionId, exitPaneZoom, removePaneContainer,
//                       renderTabLabel, renderTerminalTabLabel, showTTYContextMenu, closeTTYSession
//   file-browser.js   - getFileBrowserMode, resumeLiveFileBrowser, refreshFileBrowser, renderFileBrowser
//   renderer.js       - focusTerminal, fitActiveTerminal, createTerminalSession
//   workspace-session.js - parseWorkspaceSession, serializeWorkspaceSession, WORKSPACE_SESSION_*

// Recykling wolnych numerów sesji w zakresie 1..99 (regex /^tty-[0-9]{2}$/ w main.js).
function allocateFreeSessionNumber(occupiedSessions, startFrom = 1, maxNumber = 99) {
  const start = ((Math.max(1, startFrom) - 1) % maxNumber) + 1;
  for (let offset = 0; offset < maxNumber; offset += 1) {
    const candidate = ((start - 1 + offset) % maxNumber) + 1;
    const candidateId = `tty-${String(candidate).padStart(2, '0')}`;
    if (!occupiedSessions.has(candidateId)) {
      return { number: candidate, nextStart: (candidate % maxNumber) + 1 };
    }
  }
  return { number: null, nextStart: start };
}

function createTabsStore(deps = {}) {
  const MAX_SESSIONS = 24;
  // Rejestry udostępnione jako żywe instancje Map dla istniejących konsumentów
  // w rendererze; konwencja: konsumenci tylko czytają, mutacje idą przez API.
  const sessionMap = new Map();
  const tabMap = new Map();
  const disposeListeners = new Set();
  if (typeof deps.onDisposeSession === 'function') disposeListeners.add(deps.onDisposeSession);

  const testMode = 'testMode' in deps
    ? deps.testMode
    : new URLSearchParams(window.location.search).get('test');
  const getDoc = () => deps.doc || document;
  const getStorage = () => ('storage' in deps ? deps.storage : window.localStorage);
  const getTerminalApi = () => deps.terminalApi || window.terminalApi;
  const serializeWorkspace = (payload) => (deps.serializeWorkspaceSession || serializeWorkspaceSession)(payload);

  const workspaceVersion = 'workspaceSessionVersion' in deps ? deps.workspaceSessionVersion : WORKSPACE_SESSION_VERSION;
  const workspaceStorageKey = 'workspaceSessionStorageKey' in deps ? deps.workspaceSessionStorageKey : WORKSPACE_SESSION_STORAGE_KEY;

  const ui = {
    getTtyContextSessionId: () => (deps.getTtyContextSessionId || getTtyContextSessionId)(),
    hideTTYContextMenu: () => (deps.hideTTYContextMenu || hideTTYContextMenu)(),
    getTtyRenameSessionId: () => (deps.getTtyRenameSessionId || getTtyRenameSessionId)(),
    hideTTYRename: () => (deps.hideTTYRename || hideTTYRename)(),
    getTerminalSearchSessionId: () => (deps.getTerminalSearchSessionId || getTerminalSearchSessionId)(),
    closeTerminalSearch: (opts) => (deps.closeTerminalSearch || closeTerminalSearch)(opts),
    getZoomedSessionId: () => (deps.getZoomedSessionId || getZoomedSessionId)(),
    exitPaneZoom: () => (deps.exitPaneZoom || exitPaneZoom)(),
    removePaneContainer: (container) => (deps.removePaneContainer || removePaneContainer)(container),
    renderTabLabel: (tabId) => (deps.renderTabLabel || renderTabLabel)(tabId),
    showTTYContextMenu: (sessionId, x, y) => (deps.showTTYContextMenu || showTTYContextMenu)(sessionId, x, y),
    closeTTYSession: (sessionId) => (deps.closeTTYSession || closeTTYSession)(sessionId),
    getFileBrowserMode: () => (deps.getFileBrowserMode || getFileBrowserMode)(),
    resumeLiveFileBrowser: (opts) => (deps.resumeLiveFileBrowser || resumeLiveFileBrowser)(opts),
    refreshFileBrowser: () => (deps.refreshFileBrowser || refreshFileBrowser)(),
    renderFileBrowser: (data) => (deps.renderFileBrowser || renderFileBrowser)(data),
    focusTerminal: () => (deps.focusTerminal || focusTerminal)(),
    fitActiveTerminal: () => (deps.fitActiveTerminal || fitActiveTerminal)(),
    createTerminalSession: (opts) => (deps.createTerminalSession || createTerminalSession)(opts)
  };

  let activeSessionId = null;
  let activeTabId = null;
  let nextSessionNumber = 1;
  let nextTabNumber = 1;
  let workspaceSessionSaveTimer = null;
  let shuttingDown = false;

  const libraryKey = 'edex-ui-bk.workspaceSession.v2';
  let raw, legacy;
  try {
    if (!testMode || testMode === 'panes') {
      raw = getStorage().getItem(libraryKey);
      legacy = getStorage().getItem(workspaceStorageKey);
    }
  } catch { /* storage unavailable */ }
  const library = (deps.createWorkspaceLibrary || createWorkspaceLibrary)(raw, legacy);
  let switching = false;
  let drained;
  function persist() {
    if (typeof window !== 'undefined') window.workbenchUi?.syncWorkspace();
    if (testMode && testMode !== 'panes') return;
    try { getStorage().setItem(libraryKey, JSON.stringify(library.state)); } catch { /* storage unavailable */ }
  }

  // Replay outer splits before the splits inside them. Repeatedly splitting
  // the first saved terminal cannot reconstruct two independent columns.
  function snapshotTab(tab) {
    const panes = [];
    let activePaneIndex = 0;
    function recordBranch(node, splitFromIndex, direction) {
      const splits = [];
      while (node?.classList.contains('terminal-split')) {
        splits.push(node);
        node = node.firstElementChild;
      }
      const session = sessionMap.get(node?.dataset.sessionId);
      if (!session) return;
      const index = panes.length;
      if (session.id === tab.activePaneId) activePaneIndex = index;
      panes.push({ cwd: session.lastCwd || null, manualName: session.manualName || null,
        direction, ...(splitFromIndex > 0 && { splitFromIndex }) });
      for (const split of splits) recordBranch(split.lastElementChild, index, split.dataset.direction);
    }
    recordBranch(tab.view.firstElementChild, 0, 'row');
    return { panes, activePaneIndex };
  }

  function saveWorkspaceSessionNow() {
    if (switching) return;
    clearTimeout(workspaceSessionSaveTimer);
    workspaceSessionSaveTimer = null;
    const tabOrder = [...tabMap.values()];
    if (tabOrder.length === 0) return;
    const tabs = [];
    let activeTabIndex = 0;
    for (const tab of tabOrder) {
      const snapshot = snapshotTab(tab);
      if (snapshot.panes.length === 0) continue;
      if (tab.id === activeTabId) activeTabIndex = tabs.length;
      tabs.push(snapshot);
    }
    const serialized = serializeWorkspace({
      version: workspaceVersion,
      activeTabIndex,
      tabs
    });
    if (!serialized) return;
    library.active().session = JSON.parse(serialized);
    persist();
  }

  function scheduleWorkspaceSessionSave() {
    if (testMode || shuttingDown) return;
    clearTimeout(workspaceSessionSaveTimer);
    workspaceSessionSaveTimer = setTimeout(saveWorkspaceSessionNow, 400);
  }

  function tabSessions(tabId) {
    const tab = tabMap.get(tabId);
    if (!tab) return [];
    return [...tab.view.querySelectorAll('.terminal-instance')]
      .map((container) => sessionMap.get(container.dataset.sessionId))
      .filter(Boolean);
  }

  function visibleSessions() {
    return tabSessions(activeTabId);
  }

  function updateShellStatus() {
    const session = sessionMap.get(activeSessionId);
    const doc = getDoc();
    const status = doc.getElementById('shellStatus');
    const label = doc.getElementById('shellStatusText');
    if (!status || !label) return;
    if (!session) {
      status.dataset.state = 'offline';
      label.textContent = 'LINK OFFLINE';
    } else if (session.online) {
      status.dataset.state = 'online';
      label.textContent = 'LINK ONLINE';
    } else {
      status.dataset.state = session.failed ? 'offline' : 'starting';
      label.textContent = session.failed ? 'LINK FAILED' : 'LINK STARTING';
    }
  }

  function switchTerminalSession(sessionId) {
    const nextSession = sessionMap.get(sessionId);
    if (!nextSession) return;
    const doc = getDoc();
    const sessionChanged = sessionId !== activeSessionId;
    const resumedFromBrowsing = sessionChanged && ui.getFileBrowserMode() === 'browsing';
    const currentSearchSessionId = ui.getTerminalSearchSessionId();
    if (sessionChanged && currentSearchSessionId && currentSearchSessionId !== sessionId) {
      ui.closeTerminalSearch({ refocusTerminal: false });
    }
    if (sessionChanged && ui.getZoomedSessionId()) ui.exitPaneZoom();
    nextSession.completedCommandBadge = false;
    activeSessionId = sessionId;
    activeTabId = nextSession.tabId;
    const activeTab = tabMap.get(activeTabId);
    if (activeTab) activeTab.activePaneId = sessionId;
    if (sessionChanged) ui.resumeLiveFileBrowser({ refresh: false });
    if (resumedFromBrowsing) doc.body.dataset.fileBrowserTabResumeObserved = 'true';
    for (const [tabId, tab] of tabMap) {
      const active = tabId === activeTabId;
      tab.view.hidden = !active;
      tab.button.classList.toggle('is-active', active);
      tab.button.setAttribute('aria-selected', String(active));
      tab.button.tabIndex = active ? 0 : -1;
      ui.renderTabLabel(tabId);
    }
    for (const session of sessionMap.values()) {
      session.container.classList.toggle('is-active-pane', session.id === sessionId);
    }
    doc.body.dataset.activePaneId = sessionId;
    getTerminalApi().setActive(sessionId);
    updateShellStatus();
    ui.refreshFileBrowser();
    ui.focusTerminal();
    saveWorkspaceSessionNow();
  }

  // `stopAfterRemoval` (opcjonalne) działa po usunięciu sesji; true przerywa
  // dalszą obsługę - renderer.js używa go do wyniku smoke testu.
  function handleTerminalExit(sessionId, { stopAfterRemoval } = {}) {
    const session = sessionMap.get(sessionId);
    if (!session) return;
    const doc = getDoc();
    const tabId = session.tabId;
    const tabOrder = [...tabMap.keys()];
    const tabIndex = tabOrder.indexOf(tabId);
    const paneOrder = tabSessions(tabId);
    const paneIndex = paneOrder.indexOf(session);
    const wasActive = sessionId === activeSessionId;

    if (ui.getTtyContextSessionId() === sessionId) ui.hideTTYContextMenu();
    if (ui.getTtyRenameSessionId() === sessionId) ui.hideTTYRename();
    if (ui.getTerminalSearchSessionId() === sessionId) ui.closeTerminalSearch({ refocusTerminal: false });
    if (ui.getZoomedSessionId() === sessionId) ui.exitPaneZoom();

    for (const listener of disposeListeners) listener(session);

    sessionMap.delete(sessionId);
    session.terminal.dispose();
    ui.removePaneContainer(session.container);
    doc.body.dataset.terminalExitCount = String((Number(doc.body.dataset.terminalExitCount) || 0) + 1);

    if (switching) {
      if (!tabSessions(tabId).length) removeTerminalTab(tabId);
      if (!sessionMap.size) {
        activeSessionId = null;
        drained?.();
      }
      return;
    }
    if (stopAfterRemoval?.() === true) return;
    if (shuttingDown) return;

    // A tab survives as long as one of its panes is left.
    const remainingPanes = tabSessions(tabId);
    if (remainingPanes.length > 0) {
      const fallback = remainingPanes[Math.min(paneIndex, remainingPanes.length - 1)];
      const tab = tabMap.get(tabId);
      if (tab && !sessionMap.has(tab.activePaneId)) tab.activePaneId = fallback.id;
      if (wasActive) switchTerminalSession(fallback.id);
      else {
        ui.renderTabLabel(tabId);
        ui.refreshFileBrowser();
      }
      ui.fitActiveTerminal();
      saveWorkspaceSessionNow();
      return;
    }

    removeTerminalTab(tabId);
    const remainingTabs = [...tabMap.keys()];
    if (remainingTabs.length > 0) {
      if (wasActive) switchTerminalTab(remainingTabs[Math.min(tabIndex, remainingTabs.length - 1)]);
      else ui.refreshFileBrowser();
      saveWorkspaceSessionNow();
      return;
    }

    activeSessionId = null;
    activeTabId = null;
    updateShellStatus();
    ui.renderFileBrowser(null);
    doc.body.dataset.terminalRespawnCount = String((Number(doc.body.dataset.terminalRespawnCount) || 0) + 1);
    Promise.resolve(ui.createTerminalSession()).catch((error) => console.error('Terminal respawn failed:', error));
  }

  function createTerminalTab() {
    const doc = getDoc();
    const tabNumber = nextTabNumber;
    nextTabNumber += 1;
    const tabId = `tab-${String(tabNumber).padStart(2, '0')}`;

    const button = doc.createElement('button');
    button.className = 'tty-tab hud-label';
    button.type = 'button';
    button.id = `${tabId}-tab`;
    button.dataset.tabId = tabId;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `${tabId}-view`);
    const index = doc.createElement('span');
    index.className = 'tty-index';
    index.textContent = String(tabNumber).padStart(2, '0');
    const context = doc.createElement('span');
    context.className = 'tty-context';
    context.textContent = '~';
    button.append(index, context);
    button.addEventListener('click', () => {
      doc.defaultView?.workbenchUi?.showTerminal();
      switchTerminalTab(tabId);
    });
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const tab = tabMap.get(tabId);
      if (tab?.activePaneId) ui.showTTYContextMenu(tab.activePaneId, event.clientX, event.clientY);
    });

    const closeButton = doc.createElement('button');
    closeButton.className = 'tty-tab-close';
    closeButton.type = 'button';
    closeButton.dataset.tabId = tabId;
    closeButton.setAttribute('aria-label', `Zamknij zakładkę ${String(tabNumber).padStart(2, '0')}`);
    closeButton.title = 'Zamknij zakładkę';
    closeButton.textContent = '×';
    closeButton.addEventListener('click', (event) => {
      event.stopPropagation?.();
      for (const session of tabSessions(tabId)) ui.closeTTYSession(session.id);
    });

    // Once a tab is split, every pane gets its own chip in the bar so it can be
    // focused, renamed and closed on its own.
    const group = doc.createElement('div');
    group.className = 'tty-tab-group';
    group.dataset.tabId = tabId;
    group.append(button, closeButton);
    doc.getElementById('ttyTabs').append(group);

    const view = doc.createElement('div');
    view.className = 'terminal-tab-view';
    view.id = `${tabId}-view`;
    view.dataset.tabId = tabId;
    view.setAttribute('role', 'tabpanel');
    view.setAttribute('aria-labelledby', `${tabId}-tab`);
    view.hidden = true;
    doc.getElementById('terminalSessions').append(view);

    const tab = { id: tabId, number: tabNumber, button, closeButton, group, view, activePaneId: null };
    tabMap.set(tabId, tab);
    return tab;
  }

  function switchTerminalTab(tabId) {
    const tab = tabMap.get(tabId);
    if (!tab) return;
    const paneId = sessionMap.has(tab.activePaneId)
      ? tab.activePaneId
      : tabSessions(tabId)[0]?.id;
    if (paneId) switchTerminalSession(paneId);
  }

  function removeTerminalTab(tabId) {
    const tab = tabMap.get(tabId);
    if (!tab) return;
    tab.group.remove();
    tab.view.remove();
    tabMap.delete(tabId);
    if (activeTabId === tabId) activeTabId = null;
  }

  // Odtwarza zapisany układ (taby, panele, cwd, nazwy). Zwraca true, gdy
  // utworzono co najmniej jedną sesję; false = wołający startuje pustą sesję.
  async function restoreWorkspaceSession(saved) {
    if (!saved && (testMode || (!raw && !legacy))) return false;
    saved ||= library.active().session;

    let targetActiveSessionId = null;
    for (let tabIdx = 0; tabIdx < saved.tabs.length; tabIdx += 1) {
      const savedTab = saved.tabs[tabIdx];
      const restored = [];
      let firstSessionInTab = null;
      let activeInThisTab = null;
      for (let paneIdx = 0; paneIdx < savedTab.panes.length; paneIdx += 1) {
        const pane = savedTab.panes[paneIdx];
        const created = await ui.createTerminalSession({
          splitFrom: restored[pane.splitFromIndex ?? 0]?.id ?? firstSessionInTab?.id ?? null,
          direction: pane.direction === 'column' ? 'column' : 'row',
          initialCwd: pane.cwd,
          manualName: pane.manualName,
          restoring: true,
          activate: false
        });
        if (!created) continue;
        restored[paneIdx] = created;
        if (!firstSessionInTab) firstSessionInTab = created;
        if (paneIdx === savedTab.activePaneIndex) activeInThisTab = created;
      }
      const chosenInTab = activeInThisTab || firstSessionInTab;
      if (chosenInTab) {
        const tabObj = tabMap.get(chosenInTab.tabId);
        if (tabObj) tabObj.activePaneId = chosenInTab.id;
        if (tabIdx === saved.activeTabIndex) targetActiveSessionId = chosenInTab.id;
      }
    }
    if (sessionMap.size === 0) return false;
    switchTerminalSession(targetActiveSessionId || sessionMap.keys().next().value);
    return true;
  }

  return Object.freeze({
    MAX_SESSIONS,
    sessions: sessionMap,
    tabs: tabMap,
    get activeSessionId() {
      return activeSessionId;
    },
    get activeTabId() {
      return activeTabId;
    },
    activeSession: () => sessionMap.get(activeSessionId),
    tabSessions,
    visibleSessions,
    allocateSessionNumber() {
      const { number, nextStart } = allocateFreeSessionNumber(sessionMap, nextSessionNumber);
      nextSessionNumber = nextStart;
      return number;
    },
    createTab: createTerminalTab,
    addSession(session) {
      sessionMap.set(session.id, session);
    },
    onDisposeSession(listener) {
      if (typeof listener !== 'function') return () => {};
      disposeListeners.add(listener);
      return () => disposeListeners.delete(listener);
    },
    switchSession: switchTerminalSession,
    switchTab: switchTerminalTab,
    handleExit: handleTerminalExit,
    updateShellStatus,
    saveNow: saveWorkspaceSessionNow,
    scheduleSave: scheduleWorkspaceSessionSave,
    library, persist,
    get switching() { return switching; },
    async changeWorkspace(id, removeOld = false) {
      if ([...sessionMap.values()].some(s => !s.online && !s.failed)) return false;
      if (switching || !library.state.workspaces.some(w => w.id === id) || library.state.activeId === id) return false;
      saveWorkspaceSessionNow();
      switching = true;
      const previous = library.state.activeId;
      try {
        if (sessionMap.size) {
          const exits = new Promise(resolve => { drained = resolve; });
          for (const session of [...sessionMap.values()]) ui.closeTTYSession(session.id);
          await exits;
        }
        library.select(id);
        if (removeOld) library.remove(previous);
        persist();
        return await restoreWorkspaceSession(library.active().session);
      } finally { drained = null; switching = false; }
    },
    async restoreWorkspace() {
      switching = true;
      try {
        const restored = await restoreWorkspaceSession();
        if (restored) persist();
        return restored;
      } finally { switching = false; }
    },
    // Po tym wywołaniu wyjście sesji nie otwiera nowych tabów ani nie zapisuje
    // układu (zamykanie okna).
    beginShutdown() {
      shuttingDown = true;
    }
  });
}

if (typeof window !== 'undefined') {
  window.tabsApi = createTabsStore();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createTabsStore, allocateFreeSessionNumber };
}

if (typeof window !== 'undefined') {
  const tabs = window.tabsApi;
  const { library } = tabs;
  const registry = window.actionsApi;
  const dialog = document.getElementById('workspaceDialog');
  let busy = false;
  let dynamicIds = [];

  function ask(question, initial) {
    const input = document.getElementById('workspaceName');
    document.getElementById('workspaceQuestion').textContent = question;
    input.hidden = initial === undefined;
    input.required = !input.hidden;
    input.value = initial || '';
    dialog.returnValue = 'cancel';
    dialog.showModal();
    if (input.hidden) dialog.querySelector('[value="cancel"]').focus();
    else { input.focus(); input.select(); }
    return new Promise(resolve => dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok' ? (input.hidden || input.value.trim()) : false);
    }, { once: true }));
  }

  const register = (id, title, action, enabled = () => true) => registry.register({
    id, title: 'Workspace: ' + title, when: () => !busy && !tabs.switching && enabled(),
    async run() {
      busy = true;
      try { await action(); } finally { tabs.persist(); refresh(); busy = false; }
    }
  });
  const guarded = async () => {
    const sessions = [...tabs.sessions.values()];
    if (sessions.some(s => !s.online && !s.failed)) return false;
    return !sessions.some(s => s.foregroundBusy)
      || await ask('Zamknąć sesje z uruchomionym procesem?');
  };
  function refresh() {
    for (const id of dynamicIds) registry.unregister(id);
    dynamicIds = [];
    let chip = document.getElementById('workspaceChip');
    if (library.state.workspaces.length < 2) { chip?.remove(); return; }
    if (!chip) {
      chip = document.createElement('span');
      chip.id = 'workspaceChip';
      chip.className = 'hud-label';
      document.getElementById('ttyTabs').before(chip);
    }
    chip.textContent = library.active().name;
    for (const w of library.state.workspaces) {
      const id = 'workspace.switch.' + w.id;
      dynamicIds.push(id);
      register(id, 'przełącz na ' + w.name, async () => {
        if (await guarded()) await tabs.changeWorkspace(w.id);
      }, () => library.active().id !== w.id);
    }
  }
  const hasRoom = () => library.state.workspaces.length < 12;
  register('workspace.save', 'zapisz bieżący jako…', async () => {
    const name = await ask('Nazwa kopii workspace', '');
    if (!name) return;
    tabs.saveNow();
    const item = library.add(name, true);
    if (item) library.select(item.id);
  }, hasRoom);
  register('workspace.new', 'nowy pusty', async () => {
    const name = await ask('Nazwa nowego workspace', '');
    if (!name || !await guarded()) return;
    const item = library.add(name, false);
    if (item && !await tabs.changeWorkspace(item.id)) library.remove(item.id);
  }, hasRoom);
  register('workspace.rename', 'zmień nazwę', async () => library.rename(await ask('Nazwa workspace', library.active().name)));
  register('workspace.delete', 'usuń', async () => {
    if (!await ask('Usunąć workspace „' + library.active().name + '”?') || !await guarded()) return;
    await tabs.changeWorkspace(library.state.workspaces.find(w => w.id !== library.active().id).id, true);
  }, () => library.state.workspaces.length > 1);
  refresh();
}
