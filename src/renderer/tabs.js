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
  const changeListeners = new Set();
  if (typeof deps.onDisposeSession === 'function') disposeListeners.add(deps.onDisposeSession);
  function notifyChange() {
    for (const listener of changeListeners) {
      try { listener(); } catch (error) { console.error('Tabs change listener failed:', error); }
    }
  }
  const paneLayout = () => deps.paneLayout
    || (typeof window !== 'undefined' ? window.paneLayoutApi : null);
  const getHerdrWorkerLabel = (session) => {
    const fn = deps.herdrWorkerLabel
      || (typeof window !== 'undefined' ? window.herdrWorkerLabel : null);
    return typeof fn === 'function' ? fn(session) : null;
  };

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
    detachPaneContainer: (container) => {
      const layout = paneLayout();
      if (layout?.detach) return layout.detach(container);
      throw new Error('Brak obsługi układu paneli.');
    },
    attachPaneContainer: (target, container, direction) => {
      const layout = paneLayout();
      if (layout?.attach) return layout.attach(target, container, direction);
      throw new Error('Brak obsługi układu paneli.');
    },
    renderTabLabel: (tabId) => (deps.renderTabLabel || renderTabLabel)(tabId),
    showTTYContextMenu: (sessionId, x, y) => (deps.showTTYContextMenu || showTTYContextMenu)(sessionId, x, y, 'tab'),
    closeTTYSession: (sessionId) => (deps.closeTTYSession || closeTTYSession)(sessionId),
    closeTTYTab: (tabId) => (deps.closeTTYTab || confirmCloseTTYTab)(tabId),
    getFileBrowserMode: () => (deps.getFileBrowserMode || getFileBrowserMode)(),
    resumeLiveFileBrowser: (opts) => (deps.resumeLiveFileBrowser || resumeLiveFileBrowser)(opts),
    refreshFileBrowser: () => (deps.refreshFileBrowser || refreshFileBrowser)(),
    renderFileBrowser: (data) => (deps.renderFileBrowser || renderFileBrowser)(data),
    focusTerminal: () => (deps.focusTerminal || focusTerminal)(),
    fitActiveTerminal: () => (deps.fitActiveTerminal || fitActiveTerminal)(),
    createTerminalSession: (opts) => (deps.createTerminalSession || createTerminalSession)(opts),
    // Zwolnienie kontekstu WebGL przy odkładaniu obszaru: xterm w ukrytej karcie
    // nie rysuje, a przeglądarka ma ograniczoną liczbę żywych kontekstów.
    releaseWebgl: (session) => {
      if (!session.webglAddon) return;
      const release = deps.releaseWebgl
        || (typeof globalThis.releaseWebglAddon === 'function' ? (s) => globalThis.releaseWebglAddon(s) : null);
      if (release) release(session);
    }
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

  // Obszary odwiedzone w tej sesji trzymają żywe PTY poza aktywnym zestawem.
  // Przełączenie nie zabija procesów: chowa karty i zamienia zawartość
  // rejestrów, które pozostają tymi samymi obiektami Map dla konsumentów.
  const stashedWorkspaces = new Map();
  const MAX_LIVE_SESSIONS = 99; // tyle samo, co MAX_TERMINALS_PER_WINDOW w main.js
  function stashedSession(id) {
    for (const [workspaceId, stash] of stashedWorkspaces) {
      const session = stash.sessions.get(id);
      if (session) return { workspaceId, stash, session };
    }
    return null;
  }
  function getSession(id) { return sessionMap.get(id) || stashedSession(id)?.session || null; }
  function allSessions() {
    const sessions = [...sessionMap.values()];
    for (const stash of stashedWorkspaces.values()) sessions.push(...stash.sessions.values());
    return sessions;
  }
  function occupiedSessions() {
    const occupied = new Map(sessionMap);
    for (const stash of stashedWorkspaces.values()) {
      for (const [id, session] of stash.sessions) occupied.set(id, session);
    }
    return occupied;
  }
  function persist() {
    if (typeof window !== 'undefined') window.workbenchUi?.syncWorkspace();
    if (testMode && !['panes', 'workspaces'].includes(testMode)) return;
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
    return { panes, activePaneIndex, ...(tab.manualName && { manualName: tab.manualName }) };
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

  // Odkłada aktywny obszar: PTY dalej pracują, dane z nich trafiają do
  // xtermów w ukrytych kartach (renderer używa getSession zamiast sessions.get).
  function stashWorkspace(id) {
    if (stashedWorkspaces.has(id)) return;
    const sessions = new Map(sessionMap);
    const tabs = new Map(tabMap);
    for (const session of sessions.values()) ui.releaseWebgl(session);
    for (const tab of tabs.values()) {
      tab.view.hidden = true;
      tab.group.hidden = true;
    }
    stashedWorkspaces.set(id, { sessions, tabs, activeSessionId, activeTabId });
    sessionMap.clear();
    tabMap.clear();
    activeSessionId = null;
    activeTabId = null;
  }

  function unstashWorkspace(id) {
    const stash = stashedWorkspaces.get(id);
    if (!stash) return false;
    stashedWorkspaces.delete(id);
    if (!stash.sessions.size) return false;
    for (const [sessionId, session] of stash.sessions) sessionMap.set(sessionId, session);
    for (const [tabId, tab] of stash.tabs) {
      tabMap.set(tabId, tab);
      tab.group.hidden = false;
    }
    const target = stash.sessions.has(stash.activeSessionId)
      ? stash.activeSessionId : stash.sessions.keys().next().value;
    switchTerminalSession(target);
    ui.fitActiveTerminal();
    return true;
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
      tab.group.hidden = false;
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
    notifyChange();
  }

  // Wyjście PTY obszaru w tle nie może dotknąć aktywnego obszaru (brak
  // respawnu, brak przełączania fokusu, brak zapisu obcego układu).
  function handleStashedExit({ workspaceId, stash, session }) {
    for (const listener of disposeListeners) listener(session);
    session.terminal.dispose();
    ui.removePaneContainer(session.container);
    stash.sessions.delete(session.id);
    const tab = stash.tabs.get(session.tabId);
    if (tab) {
      const remaining = [...tab.view.querySelectorAll('.terminal-instance')];
      if (!remaining.length) {
        tab.group.remove();
        tab.view.remove();
        stash.tabs.delete(tab.id);
        if (stash.activeTabId === tab.id) stash.activeTabId = null;
      } else if (tab.activePaneId === session.id) {
        const fallback = remaining[0].dataset.sessionId;
        if (stash.sessions.has(fallback)) tab.activePaneId = fallback;
      }
    }
    if (stash.activeSessionId === session.id) {
      stash.activeSessionId = stash.sessions.keys().next().value ?? null;
      stash.activeTabId = stash.sessions.get(stash.activeSessionId)?.tabId ?? null;
    }
    if (!stash.sessions.size) stashedWorkspaces.delete(workspaceId);
    notifyChange();
  }

  // `stopAfterRemoval` (opcjonalne) działa po usunięciu sesji; true przerywa
  // dalszą obsługę - renderer.js używa go do wyniku smoke testu.
  function handleTerminalExit(sessionId, { stopAfterRemoval } = {}) {
    const stashed = stashedSession(sessionId);
    if (stashed) { handleStashedExit(stashed); return; }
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
        notifyChange();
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
      // Zamykanie karty idzie przez potwierdzenie (pracujący agent) i kończy
      // aplikację, gdy to ostatni terminal — patrz confirmCloseTTYTab.
      ui.closeTTYTab(tabId);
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
    notifyChange();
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
    notifyChange();
  }

  // Przenosi żywy panel do innej karty bez dotykania PTY, xterm ani scrollbacku.
  // Kierunek jest ustalony (panel doklejany obok aktywnego panelu celu).
  function moveSessionToTab(sessionId, targetTabId) {
    const session = sessionMap.get(sessionId);
    const sourceTab = session && tabMap.get(session.tabId);
    const targetTab = tabMap.get(targetTabId);
    if (!session || !sourceTab || !targetTab || sourceTab === targetTab) return false;
    const candidates = tabSessions(targetTabId);
    const anchor = sessionMap.get(targetTab.activePaneId) || candidates[0];
    if (!anchor || anchor.id === sessionId || paneLayout()?.canSplit?.(anchor.container, 'row') === false) return false;
    const wasActive = activeSessionId === sessionId;
    if (ui.getZoomedSessionId()) ui.exitPaneZoom();
    // One DOM operation pair: the container is detached, the source split is
    // collapsed, then the same container is attached in the target tab.
    ui.detachPaneContainer(session.container);
    ui.attachPaneContainer(anchor.container, session.container, 'row');
    session.tabId = targetTabId;
    const remaining = tabSessions(sourceTab.id);
    if (!remaining.length) removeTerminalTab(sourceTab.id);
    else if (!sessionMap.has(sourceTab.activePaneId) || sourceTab.activePaneId === sessionId) {
      sourceTab.activePaneId = remaining[0].id;
      ui.renderTabLabel(sourceTab.id);
    }
    targetTab.activePaneId = sessionId;
    if (wasActive) switchTerminalSession(sessionId);
    else {
      ui.renderTabLabel(targetTabId);
      saveWorkspaceSessionNow();
    }
    // Visible panes changed: recompute WebGL (max 8) and xterm geometry.
    // fitActiveTerminal coalesces with the frame already scheduled by focusTerminal.
    ui.fitActiveTerminal();
    notifyChange();
    return true;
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
        if (!firstSessionInTab) {
          firstSessionInTab = created;
          const tab = tabMap.get(created.tabId);
          if (tab) {
            tab.manualName = savedTab.manualName || null;
            ui.renderTabLabel(tab.id);
          }
        }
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
    MAX_LIVE_SESSIONS,
    sessions: sessionMap,
    tabs: tabMap,
    get activeSessionId() {
      return activeSessionId;
    },
    get activeTabId() {
      return activeTabId;
    },
    activeSession: () => sessionMap.get(activeSessionId),
    getSession,
    allSessions,
    workspaceSessions(id) {
      const sessions = id === library.state.activeId ? sessionMap : stashedWorkspaces.get(id)?.sessions;
      return sessions ? [...sessions.values()] : [];
    },
    workspaceSessionName(id, session) {
      if (!session) return null;
      const active = id === library.state.activeId;
      const stash = stashedWorkspaces.get(id);
      const tab = (active ? tabMap : stash?.tabs)?.get(session.tabId);
      if (tab?.manualName) {
        const sessions = active ? sessionMap : stash.sessions;
        const split = [...sessions.values()].some(other => other !== session && other.tabId === session.tabId);
        if (!split) return tab.manualName;
      }
      const autoProcess = session.foregroundBusy && session.autoContext && session.autoContext !== '~'
        ? session.autoContext
        : null;
      return getHerdrWorkerLabel(session)
        || session.manualName
        || session.processAgent
        || session.titleAgent
        || autoProcess
        || null;
    },
    workspaceTerminalCount(id) {
      return id === library.state.activeId ? sessionMap.size : stashedWorkspaces.get(id)?.sessions.size || 0;
    },
    get liveSessionCount() { return allSessions().length; },
    tabSessions,
    visibleSessions,
    allocateSessionNumber() {
      // Identyfikatory PTY są globalne w obrębie okna także dla obszarów
      // odłożonych — inaczej dwa obszary dostałyby to samo tty-01 w main.
      const { number, nextStart } = allocateFreeSessionNumber(occupiedSessions(), nextSessionNumber);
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
    onChange(listener) {
      if (typeof listener !== 'function') return () => {};
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    moveSessionToTab,
    switchSession: switchTerminalSession,
    switchTab: switchTerminalTab,
    handleExit: handleTerminalExit,
    updateShellStatus,
    saveNow: saveWorkspaceSessionNow,
    scheduleSave: scheduleWorkspaceSessionSave,
    library, persist,
    get switching() { return switching; },
    async changeWorkspace(id, removeOld = false) {
      if (switching || !library.state.workspaces.some(w => w.id === id) || library.state.activeId === id) return false;
      saveWorkspaceSessionNow();
      switching = true;
      const previous = library.state.activeId;
      try {
        if (removeOld) {
          // Usuwany obszar traci swoje PTY — potwierdzenie procesów jest w guarded().
          if (sessionMap.size) {
            const exits = new Promise(resolve => { drained = resolve; });
            for (const session of [...sessionMap.values()]) ui.closeTTYSession(session.id);
            await exits;
          }
        } else {
          stashWorkspace(previous);
        }
        library.select(id);
        if (removeOld) library.remove(previous);
        persist();
        if (unstashWorkspace(id)) return true;
        // Pierwsze wejście do obszaru: odtwórz zapisany układ nowymi PTY.
        return await restoreWorkspaceSession(library.active().session);
      } finally {
        drained = null;
        switching = false;
        saveWorkspaceSessionNow();
      }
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
  // Przełączanie zostawia procesy uruchomione. Potwierdzenie jest potrzebne
  // tylko tam, gdzie PTY faktycznie giną: usunięcie obszaru.
  const guarded = async () => {
    const sessions = [...tabs.sessions.values()];
    return !sessions.some(s => s.foregroundBusy)
      || await ask('Zamknąć sesje z uruchomionym procesem?');
  };
  function refresh() {
    for (const id of dynamicIds) registry.unregister(id);
    dynamicIds = [];
    if (library.state.workspaces.length < 2) return;
    for (const w of library.state.workspaces) {
      const id = 'workspace.switch.' + w.id;
      dynamicIds.push(id);
      register(id, 'przełącz na ' + w.name, async () => {
        await tabs.changeWorkspace(w.id);
      }, () => library.active().id !== w.id);
    }
    // Panel „Obszary robocze” odświeża listę także po komendach z palety.
    if (typeof window.dispatchEvent === 'function' && typeof window.CustomEvent === 'function') {
      window.dispatchEvent(new window.CustomEvent('workspaces:changed'));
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
    if (!name) return;
    const item = library.add(name, false);
    if (item && !await tabs.changeWorkspace(item.id)) library.remove(item.id);
  }, hasRoom);
  register('workspace.rename', 'zmień nazwę', async () => library.rename(await ask('Nazwa workspace', library.active().name)));
  register('workspace.delete', 'usuń', async () => {
    if (!await ask('Usunąć workspace „' + library.active().name + '”?') || !await guarded()) return;
    await tabs.changeWorkspace(library.state.workspaces.find(w => w.id !== library.active().id).id, true);
  }, () => library.state.workspaces.length > 1);
  // Most dla panelu „Obszary robocze” (src/renderer/workspaces-ui.js):
  // przełączanie bez potwierdzenia (procesy zostają), guarded() pozostaje
  // dla usuwania obszaru, refresh() odświeża chip i komendy palety.
  window.workspaceLibraryApi = Object.freeze({
    refresh,
    async manage(id, action) {
      const item = library.state.workspaces.find(w => w.id === id);
      if (!item || busy || tabs.switching) return;
      busy = true;
      try {
        if (action === 'rename') {
          const name = await ask('Zmień nazwę obszaru roboczego', item.name);
          if (name) library.rename(name, id);
        } else if (library.state.workspaces.length > 1) {
          if (!await ask('Usunąć obszar „' + item.name + '” z listy i zamknąć jego terminale? Folder pozostanie na dysku.')) return;
          const previous = library.state.activeId;
          if (id !== previous && !tabs.workspaceTerminalCount(id)) library.remove(id);
          else {
            if (id !== previous && !await tabs.changeWorkspace(id)) return;
            if (await guarded()) {
              const next = id === previous ? library.state.workspaces.find(w => w.id !== id).id : previous;
              await tabs.changeWorkspace(next, true);
            } else if (id !== previous) await tabs.changeWorkspace(previous);
          }
        }
      } finally { tabs.persist(); refresh(); busy = false; }
    },
    guarded,
    hasRoom,
    async switchTo(id) {
      return tabs.changeWorkspace(id);
    }
  });
  refresh();
}
