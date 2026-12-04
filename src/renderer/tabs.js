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
// Limit 8 PTY (MAX_SESSIONS) bez zmian - to temat osobnej fali.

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
  const MAX_SESSIONS = 8;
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
  const parseWorkspace = (raw) => (deps.parseWorkspaceSession || parseWorkspaceSession)(raw);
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

  function saveWorkspaceSessionNow() {
    if (testMode) return;
    clearTimeout(workspaceSessionSaveTimer);
    workspaceSessionSaveTimer = null;
    const tabOrder = [...tabMap.values()];
    if (tabOrder.length === 0) return;
    const tabs = [];
    let activeTabIndex = 0;
    for (const tab of tabOrder) {
      const panes = tabSessions(tab.id);
      if (panes.length === 0) continue;
      if (tab.id === activeTabId) activeTabIndex = tabs.length;
      const activePaneIdx = Math.max(0, panes.findIndex((item) => item.id === tab.activePaneId));
      tabs.push({
        activePaneIndex: activePaneIdx,
        panes: panes.map((item) => ({
          cwd: item.lastCwd || null,
          manualName: item.manualName || null,
          direction: item.container.parentElement?.classList.contains('terminal-split')
            && item.container.parentElement.dataset.direction === 'column'
            ? 'column'
            : 'row'
        }))
      });
    }
    const serialized = serializeWorkspace({
      version: workspaceVersion,
      activeTabIndex,
      tabs
    });
    if (!serialized) return;
    try {
      getStorage().setItem(workspaceStorageKey, serialized);
    } catch {
      // Ignore storage quota / disabled storage errors.
    }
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
    button.addEventListener('click', () => switchTerminalTab(tabId));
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
  async function restoreWorkspaceSession() {
    if (testMode) return false;
    let saved = null;
    try {
      saved = parseWorkspace(getStorage().getItem(workspaceStorageKey));
    } catch {
      // Ignore unavailable storage and start with a single fresh pane.
    }
    if (!saved || saved.tabs.length === 0) return false;

    let targetActiveSessionId = null;
    for (let tabIdx = 0; tabIdx < saved.tabs.length; tabIdx += 1) {
      const savedTab = saved.tabs[tabIdx];
      let firstSessionInTab = null;
      let activeInThisTab = null;
      for (let paneIdx = 0; paneIdx < savedTab.panes.length; paneIdx += 1) {
        const pane = savedTab.panes[paneIdx];
        const created = await ui.createTerminalSession({
          splitFrom: firstSessionInTab ? firstSessionInTab.id : null,
          direction: pane.direction === 'column' ? 'column' : 'row',
          initialCwd: pane.cwd,
          manualName: pane.manualName,
          activate: false
        });
        if (!created) continue;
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
    restoreWorkspace: restoreWorkspaceSession,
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
