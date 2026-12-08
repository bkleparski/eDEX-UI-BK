'use strict';

/* exported
  WORKSPACE_SESSION_STORAGE_KEY,
  WORKSPACE_SESSION_VERSION,
  sanitizeWorkspaceSession,
  serializeWorkspaceSession,
  parseWorkspaceSession,
  createWorkspaceLibrary,
  WORKSPACE_LIBRARY_SOURCES
*/

// Pure, DOM-free persistence model for remembering open terminal tabs, split
// panes, manual tab names and working directories across restarts.
//
// All private constants are prefixed with WORKSPACE_SESSION_* to avoid lexical
// collisions in index.html's shared classic <script> scope.

const WORKSPACE_SESSION_STORAGE_KEY = 'edex-ui-bk.workspaceSession.v1';
const WORKSPACE_SESSION_VERSION = 1;
const WORKSPACE_SESSION_MAX_PANES = 24;
const WORKSPACE_SESSION_MAX_CWD_LENGTH = 4_096;
const WORKSPACE_SESSION_MAX_NAME_LENGTH = 24;
// eslint-disable-next-line no-control-regex -- rejecting control characters in persisted cwd/names
const WORKSPACE_SESSION_CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;
const WORKSPACE_LIBRARY_MAX_ROOT_LENGTH = 4_096;
// Skąd wziął się katalog obszaru: nazwa nowego projektu, wskazany folder,
// klon z URL lub z GitHub. 'default' = obszar bez przypisanego katalogu.
const WORKSPACE_LIBRARY_SOURCES = ['default', 'new', 'local', 'git', 'github'];

function workspaceSessionCleanCwd(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > WORKSPACE_SESSION_MAX_CWD_LENGTH) return null;
  if (WORKSPACE_SESSION_CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

function workspaceSessionCleanName(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/\s+/g, ' ').slice(0, WORKSPACE_SESSION_MAX_NAME_LENGTH).trimEnd();
  if (!cleaned || WORKSPACE_SESSION_CONTROL_CHARS.test(cleaned)) return null;
  return cleaned;
}

// Katalog na dysku przypisany do obszaru. Main waliduje ścieżkę przed
// zapisem; tu odrzucamy tylko dane uszkodzone w localStorage.
function workspaceLibraryRoot(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > WORKSPACE_LIBRARY_MAX_ROOT_LENGTH
    || WORKSPACE_SESSION_CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

function workspaceLibrarySource(value) {
  return WORKSPACE_LIBRARY_SOURCES.includes(value) ? value : 'default';
}

function sanitizeWorkspaceSession(raw, maxPanes = WORKSPACE_SESSION_MAX_PANES) {
  if (!raw || typeof raw !== 'object' || raw.version !== WORKSPACE_SESSION_VERSION || !Array.isArray(raw.tabs)) {
    return null;
  }
  const budget = Number.isInteger(maxPanes) && maxPanes >= 1 ? maxPanes : WORKSPACE_SESSION_MAX_PANES;
  const tabs = [];
  let totalPanes = 0;

  for (const rawTab of raw.tabs) {
    if (!rawTab || typeof rawTab !== 'object' || !Array.isArray(rawTab.panes)) continue;
    const panes = [];
    for (const rawPane of rawTab.panes) {
      if (totalPanes >= budget) break;
      if (!rawPane || typeof rawPane !== 'object') continue;
      panes.push({
        cwd: workspaceSessionCleanCwd(rawPane.cwd),
        manualName: workspaceSessionCleanName(rawPane.manualName),
        direction: rawPane.direction === 'column' ? 'column' : 'row',
        ...(Number.isInteger(rawPane.splitFromIndex) && rawPane.splitFromIndex > 0
          && rawPane.splitFromIndex < panes.length && { splitFromIndex: rawPane.splitFromIndex })
      });
      totalPanes += 1;
    }
    if (panes.length === 0) continue;
    const hasTabManualName = Object.hasOwn(rawTab, 'manualName');
    const manualName = hasTabManualName ? workspaceSessionCleanName(rawTab.manualName) : null;
    const rawActivePane = Number.isInteger(rawTab.activePaneIndex) ? rawTab.activePaneIndex : 0;
    const tab = {
      panes,
      activePaneIndex: Math.min(Math.max(rawActivePane, 0), panes.length - 1)
    };
    if (hasTabManualName || manualName) tab.manualName = manualName;
    tabs.push(tab);
    if (totalPanes >= budget) break;
  }

  if (tabs.length === 0) return null;
  const rawActiveTab = Number.isInteger(raw.activeTabIndex) ? raw.activeTabIndex : 0;
  return {
    version: WORKSPACE_SESSION_VERSION,
    activeTabIndex: Math.min(Math.max(rawActiveTab, 0), tabs.length - 1),
    tabs
  };
}

function serializeWorkspaceSession(snapshot) {
  const sanitized = sanitizeWorkspaceSession(snapshot);
  return sanitized ? JSON.stringify(sanitized) : null;
}

function parseWorkspaceSession(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  try {
    return sanitizeWorkspaceSession(JSON.parse(rawJson));
  } catch {
    return null;
  }
}

function createWorkspaceLibrary(raw, legacy, now = Date.now) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { /* use legacy snapshot */ }
  const workspaces = [];
  function browserProfile(id) {
    if (typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && !workspaces.some(w => w.browserProfile === id)) return id;
    return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  // Nowy obszar z przypisanym katalogiem startuje pierwszy terminal w tym
  // katalogu (createTerminalSession -> terminal:start -> cwd PTY).
  const empty = (root = null) => sanitizeWorkspaceSession({
    version: 1, tabs: [{ panes: [root ? { cwd: root } : {}] }]
  });
  if (parsed?.version === 2 && Array.isArray(parsed.workspaces)) {
    for (const entry of parsed.workspaces) {
      const name = workspaceSessionCleanName(entry?.name);
      const session = sanitizeWorkspaceSession(entry?.session);
      if (!name || !session || typeof entry.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(entry.id)
        || workspaces.some(w => w.id === entry.id)) continue;
      workspaces.push({ id: entry.id, name, browserProfile: browserProfile(entry.browserProfile),
        createdAt: Number.isSafeInteger(entry.createdAt) ? entry.createdAt : now(), session,
        root: workspaceLibraryRoot(entry.root), source: workspaceLibrarySource(entry.source) });
      if (workspaces.length === 12) break;
    }
  }
  if (!workspaces.length) workspaces.push({ id: 'default', name: 'Domyślny', browserProfile: browserProfile(),
    createdAt: now(), session: parseWorkspaceSession(legacy) || empty(), root: null, source: 'default' });
  const state = { version: 2, activeId: workspaces.find(w => w.id === parsed?.activeId)?.id || workspaces[0].id, workspaces };
  const active = () => workspaces.find(w => w.id === state.activeId);
  return {
    state, active,
    add(value, copy, meta = {}) {
      const name = workspaceSessionCleanName(value);
      if (!name || workspaces.length >= 12) return null;
      let n = 1;
      while (workspaces.some(w => w.id === 'ws-' + n)) n++;
      const root = workspaceLibraryRoot(copy ? active().root : meta?.root);
      const source = workspaceLibrarySource(copy ? active().source : meta?.source);
      const item = { id: 'ws-' + n, name, browserProfile: browserProfile(), createdAt: now(),
        session: copy ? sanitizeWorkspaceSession(active().session) : empty(root), root, source };
      workspaces.push(item);
      return item;
    },
    findByRoot(value) {
      const root = workspaceLibraryRoot(value);
      return root ? workspaces.find(w => w.root === root) || null : null;
    },
    setRoot(value, source, id = state.activeId) {
      const root = workspaceLibraryRoot(value);
      if (!root) return null;
      const item = workspaces.find(workspace => workspace.id === id);
      if (!item) return null;
      item.root = root;
      item.source = workspaceLibrarySource(source);
      return item;
    },
    rename(value, id = state.activeId) {
      const name = workspaceSessionCleanName(value);
      const item = workspaces.find(w => w.id === id);
      if (name && item) item.name = name;
    },
    select(id) {
      if (workspaces.some(w => w.id === id)) state.activeId = id;
    },
    remove(id) {
      const index = workspaces.findIndex(w => w.id === id);
      if (index >= 0 && workspaces.length > 1) {
        workspaces.splice(index, 1);
        if (state.activeId === id) state.activeId = workspaces[0].id;
      }
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    WORKSPACE_SESSION_STORAGE_KEY,
    WORKSPACE_SESSION_VERSION,
    WORKSPACE_LIBRARY_SOURCES,
    sanitizeWorkspaceSession,
    serializeWorkspaceSession,
    parseWorkspaceSession, createWorkspaceLibrary
  };
}
