'use strict';

(() => {
  const win = globalThis.window;
  const doc = globalThis.document;
  if (!win || !doc) return;
  const POLL_INTERVAL_VISIBLE_MS = 3000;
  const POLL_INTERVAL_HIDDEN_MS = 10000;
  const VALID_WORKER_NAME_RE = /^worker-(?:[0-9a-z]|_[a-z]){1,12}$/;
  const VALID_PANE_TARGET_RE = /^w[0-9A-Za-z]{1,12}:p[0-9A-Za-z]{1,12}$/;
  const STORAGE_KEY_OPEN = 'ebartnet.herdr-sessions.open.v1';

  const panel = doc.getElementById('herdrSessionsPanel');
  const toggleButton = doc.getElementById('herdrSessionsToggle');
  const headerCount = doc.getElementById('herdrSessionsHeaderCount');
  const refreshButton = doc.getElementById('herdrSessionsRefresh');
  const closeButton = doc.getElementById('herdrSessionsClose');
  const listElement = doc.getElementById('herdrSessionsList');
  const errorElement = doc.getElementById('herdrSessionsError');
  const statusElement = doc.getElementById('herdrSessionsStatus');

  if (!panel || !listElement) return;
  if (!win.herdrSessions) {
    if (toggleButton) toggleButton.hidden = true;
    return;
  }
  if (toggleButton) toggleButton.hidden = false;

  let isOpen = false;
  let inFlight = false;
  let pollTimer = null;
  let requestSeq = 0;
  let lastSessions = [];
  let lastError = null;
  let attachingWorker = null;

  function isValidWorkerName(name) {
    return typeof name === 'string' && VALID_WORKER_NAME_RE.test(name);
  }

  function isValidPaneTarget(paneId) {
    return typeof paneId === 'string' && VALID_PANE_TARGET_RE.test(paneId);
  }

  function attachTargetFor(entry) {
    if (isValidWorkerName(entry?.name)) return entry.name;
    if (isValidPaneTarget(entry?.paneId)) return entry.paneId;
    return null;
  }

  function displayIdFor(entry) {
    if (typeof entry?.name === 'string' && entry.name.trim()) return entry.name.trim();
    if (typeof entry?.paneId === 'string' && entry.paneId.trim()) return entry.paneId.trim();
    return '—';
  }

  function normalizeStatus(status) {
    if (typeof status !== 'string') return 'unknown';
    const trimmed = status.trim().toLowerCase();
    return trimmed || 'unknown';
  }

  function formatStatusLabel(status) {
    const normalized = normalizeStatus(status);
    const labels = {
      running: 'RUNNING',
      active: 'ACTIVE',
      busy: 'BUSY',
      working: 'WORKING',
      idle: 'IDLE',
      waiting: 'WAITING',
      detached: 'DETACHED',
      exited: 'EXITED',
      stopped: 'STOPPED',
      error: 'ERROR',
      unknown: 'UNKNOWN'
    };
    return labels[normalized] || normalized.toUpperCase();
  }

  function formatCwd(cwd) {
    if (typeof cwd !== 'string' || !cwd.trim()) return '—';
    const clean = cwd.trim();
    const parts = clean.split('/').filter(Boolean);
    if (parts.length <= 3) return clean;
    return `…/${parts.slice(-2).join('/')}`;
  }

  function findOpenPane(entry) {
    const api = win.tabsApi;
    const sessions = typeof api?.allSessions === 'function' ? api.allSessions()
      : (api?.sessions && typeof api.sessions.values === 'function' ? [...api.sessions.values()] : null);
    if (!sessions || !entry?.paneId || !entry?.workspaceId) return null;
    for (const session of sessions) {
      if (session?.herdrPaneId === entry.paneId && session?.herdrWorkspaceId === entry.workspaceId) {
        return session;
      }
    }
    return null;
  }

  function workerBadgeText(entry, openPane) {
    const source = openPane || {
      herdrWorkspaceId: entry.workspaceId,
      herdrPaneId: entry.paneId,
      herdrAgentName: entry.agent
    };
    const fullLabel = typeof win.herdrWorkerLabel === 'function'
      ? win.herdrWorkerLabel(source)
      : null;
    if (typeof fullLabel === 'string' && fullLabel.trim()) {
      const code = fullLabel.split('·')[0]?.trim();
      if (code) return code;
    }
    return null;
  }

  function setError(message) {
    lastError = message || null;
    if (!errorElement) return;
    if (lastError) {
      errorElement.textContent = lastError;
      errorElement.hidden = false;
    } else {
      errorElement.textContent = '';
      errorElement.hidden = true;
    }
  }

  function setStatus(message) {
    if (!statusElement) return;
    statusElement.textContent = message || '';
  }

  function updateCounts(count, hasError) {
    if (headerCount) {
      headerCount.textContent = hasError ? 'BŁĄD' : `${count}`;
    }
    if (toggleButton) {
      toggleButton.classList.toggle('is-error', Boolean(hasError));
      toggleButton.setAttribute(
        'aria-label',
        hasError ? 'Sesje Herdr — błąd odczytu' : `Sesje Herdr (${count})`
      );
    }
  }

  async function activateOrAttach(entry) {
    const label = displayIdFor(entry);
    const openPane = findOpenPane(entry);
    if (openPane) {
      win.tabsApi?.switchSession?.(openPane.id);
      openPane.terminal?.focus?.();
      setStatus(`Przeniesiono do ${label}`);
      render();
      return;
    }

    const target = attachTargetFor(entry);
    if (!target) {
      setError(`Nieprawidłowy cel podłączenia: ${label}`);
      return;
    }

    if (attachingWorker) return;
    if (typeof win.createTerminalSession !== 'function' || typeof win.terminalApi?.write !== 'function') {
      setError('Brak interfejsu terminala do podłączenia workera.');
      return;
    }

    attachingWorker = target;
    setError(null);
    setStatus(`Podłączanie ${target}…`);
    render();

    try {
      const terminal = await win.createTerminalSession({
        initialCwd: typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd.trim() : undefined,
        activate: true
      });
      if (!terminal?.online) {
        throw new Error('Nie udało się uruchomić nowego terminala.');
      }
      terminal.used = true;
      win.terminalApi.write(terminal.id, `eb-herdr attach ${target}\r`);
      const deadline = Date.now() + 10000;
      while (!findOpenPane(entry) && Date.now() < deadline) {
        await new Promise(resolve => win.setTimeout(resolve, 200));
      }
      setStatus(findOpenPane(entry) ? `Podłączono ${target}` : `Sprawdź stan połączenia w nowym terminalu (${target}).`);
      win.setTimeout(() => { refreshSessions(); }, 800);
    } catch (error) {
      setError(`Nie udało się podłączyć ${target}: ${error?.message || String(error)}`);
      setStatus('');
    } finally {
      attachingWorker = null;
      render();
    }
  }

  function render() {
    listElement.textContent = '';

    if (lastError && lastSessions.length === 0) {
      const item = doc.createElement('li');
      item.className = 'herdr-session-empty hud-label';
      item.textContent = 'SERWER HERDR NIEDOSTĘPNY';
      listElement.appendChild(item);
      return;
    }

    if (lastSessions.length === 0) {
      const item = doc.createElement('li');
      item.className = 'herdr-session-empty hud-label';
      item.textContent = 'BRAK AKTYWNYCH WORKERÓW';
      listElement.appendChild(item);
      return;
    }

    const activeSessionId = win.tabsApi?.activeSessionId || null;

    for (const entry of lastSessions) {
      const openPane = findOpenPane(entry);
      const isActivePane = Boolean(openPane && openPane.id === activeSessionId);
      const wCode = workerBadgeText(entry, openPane);
      const statusNorm = normalizeStatus(entry.status);
      const target = attachTargetFor(entry);
      const displayId = displayIdFor(entry);
      const isAttaching = Boolean(target && attachingWorker === target);

      const li = doc.createElement('li');
      li.className = 'herdr-session-item';

      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'herdr-session-row';
      if (openPane) button.classList.add('is-attached');
      if (isActivePane) button.classList.add('is-active');
      if (isAttaching) button.classList.add('is-attaching');
      button.dataset.status = statusNorm;
      button.disabled = Boolean(attachingWorker);

      const tooltipParts = [
        displayId,
        entry.agent ? `agent: ${entry.agent}` : null,
        entry.cwd ? `katalog: ${entry.cwd}` : null,
        entry.workspaceId ? `workspace: ${entry.workspaceId}` : null,
        entry.paneId ? `panel: ${entry.paneId}` : null,
        openPane ? 'Kliknij, aby przejść do otwartego terminala' : 'Kliknij, aby podłączyć w nowym terminalu'
      ].filter(Boolean);
      button.title = tooltipParts.join('\n');

      const topLine = doc.createElement('div');
      topLine.className = 'herdr-session-top';

      const identity = doc.createElement('div');
      identity.className = 'herdr-session-identity';

      if (wCode) {
        const wBadge = doc.createElement('span');
        wBadge.className = 'herdr-session-wcode hud-label';
        wBadge.textContent = wCode;
        identity.appendChild(wBadge);
      }

      const agentEl = doc.createElement('span');
      agentEl.className = 'herdr-session-agent';
      agentEl.textContent = entry.agent || 'Agent';
      identity.appendChild(agentEl);

      const statusBadge = doc.createElement('span');
      statusBadge.className = 'herdr-session-state hud-label';
      statusBadge.dataset.status = statusNorm;
      statusBadge.textContent = isAttaching ? 'ŁĄCZENIE…' : formatStatusLabel(entry.status);

      topLine.appendChild(identity);
      topLine.appendChild(statusBadge);

      const metaLine = doc.createElement('div');
      metaLine.className = 'herdr-session-meta hud-label';

      const workerEl = doc.createElement('span');
      workerEl.className = 'herdr-session-worker';
      workerEl.textContent = displayId;

      const linkState = doc.createElement('span');
      linkState.className = 'herdr-session-link';
      linkState.textContent = isActivePane ? 'AKTYWNY' : (openPane ? 'OTWARTY' : 'ODŁĄCZONY');

      metaLine.appendChild(workerEl);
      metaLine.appendChild(linkState);

      const cwdLine = doc.createElement('div');
      cwdLine.className = 'herdr-session-cwd';
      cwdLine.textContent = formatCwd(entry.cwd);

      button.appendChild(topLine);
      button.appendChild(metaLine);
      button.appendChild(cwdLine);

      button.addEventListener('click', () => {
        activateOrAttach(entry);
      });

      li.appendChild(button);
      listElement.appendChild(li);
    }
  }

  async function refreshSessions() {
    if (inFlight) return;
    if (typeof win.herdrSessions?.list !== 'function') {
      lastSessions = [];
      setError('BŁĄD ODCZYTU HERDR: brak mostka window.herdrSessions.list()');
      updateCounts(0, true);
      render();
      return;
    }

    inFlight = true;
    const seq = ++requestSeq;
    if (refreshButton) refreshButton.disabled = true;

    try {
      const result = await win.herdrSessions.list();
      if (seq !== requestSeq) return;
      if (!Array.isArray(result)) {
        throw new Error('Nieprawidłowy format odpowiedzi Herdr.');
      }
      lastSessions = result.filter(item => item && typeof item === 'object');
      setError(null);
      updateCounts(lastSessions.length, false);
      render();
    } catch (error) {
      if (seq !== requestSeq) return;
      lastSessions = [];
      const detail = error?.message ? `: ${error.message}` : '';
      setError(`BŁĄD ODCZYTU HERDR${detail}`);
      updateCounts(0, true);
      render();
    } finally {
      inFlight = false;
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  function schedulePolling() {
    if (pollTimer) {
      win.clearInterval(pollTimer);
      pollTimer = null;
    }
    const interval = isOpen ? POLL_INTERVAL_VISIBLE_MS : POLL_INTERVAL_HIDDEN_MS;
    pollTimer = win.setInterval(() => {
      if (!doc.hidden) refreshSessions();
    }, interval);
  }

  function setPanelOpen(nextOpen, persist = true) {
    isOpen = Boolean(nextOpen);
    panel.hidden = !isOpen;
    if (toggleButton) {
      toggleButton.classList.toggle('is-on', isOpen);
      toggleButton.setAttribute('aria-expanded', String(isOpen));
      toggleButton.setAttribute('aria-pressed', String(isOpen));
    }
    if (persist) {
      try {
        win.localStorage?.setItem(STORAGE_KEY_OPEN, isOpen ? '1' : '0');
      } catch {
        // Ignore storage errors.
      }
    }
    schedulePolling();
    if (isOpen) {
      refreshSessions();
    }
  }

  const hint = doc.getElementById('herdrShortcutHint');
  if (hint) hint.hidden = false;
  let transition = Promise.resolve();
  function requestPanelState(target) {
    transition = transition.then(async () => {
      const open = target ?? !isOpen;
      const updated = await win.settingsApi.update({ agentEnvironment: open ? 'herdr' : 'direct' });
      const selector = doc.getElementById('agentEnvironment');
      if (selector) selector.value = updated.agentEnvironment;
      setPanelOpen(open);
    }).catch(() => {
      const message = 'Nie udało się zmienić środowiska agentów.';
      setError(message);
      if (toggleButton) toggleButton.title = message;
    });
  }

  toggleButton?.addEventListener('click', () => requestPanelState());
  closeButton?.addEventListener('click', () => requestPanelState(false));
  if (refreshButton) {
    refreshButton.addEventListener('click', () => refreshSessions());
  }

  win.addEventListener('focus', () => {
    refreshSessions();
  });

  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden) refreshSessions();
  });

  let savedOpen;
  try {
    savedOpen = win.localStorage?.getItem(STORAGE_KEY_OPEN) === '1';
  } catch {
    savedOpen = false;
  }

  setPanelOpen(savedOpen, false);
  refreshSessions();
})();
