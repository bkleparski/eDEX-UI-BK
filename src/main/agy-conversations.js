'use strict';

const fs = require('node:fs/promises');
const { CodexTransport } = require('./codex-transport');
const { launchCli } = require('./local-agent-process');

const AGY_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateAgyConversationId(id) {
  if (typeof id !== 'string' || !AGY_CONVERSATION_ID.test(id)) {
    throw Error('Nieprawidłowy identyfikator rozmowy Antigravity.');
  }
  return id;
}

function agyResumeCommand(id) {
  return { executable: 'agy', args: ['--conversation', validateAgyConversationId(id)] };
}

async function listAgyConversations(cwd, launch = launchCli) {
  let projectRoot;
  try { projectRoot = await fs.realpath(cwd); } catch { return []; }

  let transport;
  try {
    transport = new CodexTransport(launch('agy', [
      'acp', '--stdio', '--sandbox', '--disable-telemetry', '--include-default-customizations=false'
    ], projectRoot), () => {}, () => {}, {
      label: 'Antigravity CLI',
      envelope: (id, method, params) => ({ jsonrpc: '2.0', id, method, params })
    });
    const initialized = await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (initialized?.protocolVersion !== 1) throw Error('Antigravity nie potwierdził protokołu ACP.');

    const result = await transport.request('session/list', { cwd: projectRoot });
    const sessions = Array.isArray(result?.sessions) ? result.sessions : [];
    const matching = [];
    for (const session of sessions) {
      if (!session || typeof session.cwd !== 'string' || typeof session.sessionId !== 'string') continue;
      let sessionRoot;
      try { sessionRoot = await fs.realpath(session.cwd); } catch { continue; }
      if (sessionRoot !== projectRoot) continue;
      try { validateAgyConversationId(session.sessionId); } catch { continue; }
      const updatedAt = typeof session.updatedAt === 'string' ? Date.parse(session.updatedAt) : NaN;
      matching.push({
        id: session.sessionId,
        name: typeof session.title === 'string' ? session.title.slice(0, 100) : '',
        preview: '',
        cwd: projectRoot,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : null,
        source: 'agy'
      });
    }
    return matching.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
  } finally { transport?.close(); }
}

module.exports = { agyResumeCommand, listAgyConversations, validateAgyConversationId };
