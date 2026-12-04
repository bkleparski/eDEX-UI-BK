'use strict';

/* exported
  WORKSPACE_SESSION_STORAGE_KEY,
  WORKSPACE_SESSION_VERSION,
  sanitizeWorkspaceSession,
  serializeWorkspaceSession,
  parseWorkspaceSession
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
const WORKSPACE_SESSION_CONTROL_CHARS = /[\x00-\x1f\x7f]/;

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
        direction: rawPane.direction === 'column' ? 'column' : 'row'
      });
      totalPanes += 1;
    }
    if (panes.length === 0) continue;
    const rawActivePane = Number.isInteger(rawTab.activePaneIndex) ? rawTab.activePaneIndex : 0;
    tabs.push({
      panes,
      activePaneIndex: Math.min(Math.max(rawActivePane, 0), panes.length - 1)
    });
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    WORKSPACE_SESSION_STORAGE_KEY,
    WORKSPACE_SESSION_VERSION,
    sanitizeWorkspaceSession,
    serializeWorkspaceSession,
    parseWorkspaceSession
  };
}
