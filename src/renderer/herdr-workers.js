'use strict';

const HERDR_WORKER_STORAGE_KEY = 'ebartnet.herdr-workers.v1';
const HERDR_WORKER_LIMIT = 2_000;

function createHerdrWorkerRegistry(storage = globalThis.localStorage) {
  let records = [];
  try {
    const saved = JSON.parse(storage?.getItem(HERDR_WORKER_STORAGE_KEY) || 'null');
    if (saved?.version === 1 && Array.isArray(saved.workers)) {
      records = saved.workers.filter(item => item && typeof item.key === 'string'
        && item.key.length <= 1_024 && typeof item.scope === 'string'
        && item.scope.length <= 600 && Number.isInteger(item.number) && item.number > 0)
        .slice(0, HERDR_WORKER_LIMIT);
    }
  } catch {
    records = [];
  }

  return {
    numberFor({ machineId = 'local', workspaceId, paneId, numberScopeId = workspaceId }) {
      if ([machineId, workspaceId, paneId, numberScopeId].some(value =>
        typeof value !== 'string' || value.length === 0 || value.length > 256
        // eslint-disable-next-line no-control-regex -- rejecting control characters in opaque Herdr IDs
        || /[\x00-\x1f\x7f]/.test(value))) return null;
      const scope = JSON.stringify([machineId, numberScopeId]);
      const key = JSON.stringify([machineId, workspaceId, paneId]);
      const existing = records.find(item => item.key === key);
      if (existing) return existing.number;
      if (records.length >= HERDR_WORKER_LIMIT) records.shift();
      const number = records.filter(item => item.scope === scope)
        .reduce((maximum, item) => Math.max(maximum, item.number), 0) + 1;
      records.push({ key, scope, number });
      try {
        storage?.setItem(HERDR_WORKER_STORAGE_KEY, JSON.stringify({ version: 1, workers: records }));
      } catch {
        // The current in-memory session still receives a stable label.
      }
      return number;
    }
  };
}

const herdrWorkerRegistry = createHerdrWorkerRegistry();

function herdrWorkerLabel(session) {
  if (!session?.herdrPaneId || !session?.herdrWorkspaceId) return null;
  const number = herdrWorkerRegistry.numberFor({
    machineId: session.herdrMachineId || 'local',
    workspaceId: session.herdrWorkspaceId,
    paneId: session.herdrPaneId,
    numberScopeId: window.tabsApi?.library?.active?.().id || session.herdrWorkspaceId
  });
  if (!number) return null;
  const agent = session.herdrAgentName || session.processAgent || session.titleAgent || 'Agent';
  return `W${String(number).padStart(2, '0')} · ${agent}`;
}

if (typeof window !== 'undefined') window.herdrWorkerLabel = herdrWorkerLabel;
if (typeof module !== 'undefined') module.exports = { createHerdrWorkerRegistry, HERDR_WORKER_STORAGE_KEY };
