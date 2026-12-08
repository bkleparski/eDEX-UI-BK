'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

function createZshNavigation(shell, resourcesRoot, agentEnvironment = null, agentPermissions = null) {
  if (path.basename(shell) !== 'zsh') return null;
  const bootstrap = path.join(resourcesRoot, 'shell-integration', 'zsh');
  if (!fs.existsSync(path.join(bootstrap, '.zshenv'))) return null;
  let directory;
  try {
    // Keep the address below the Unix socket path limit even with a long TMPDIR.
    directory = fs.mkdtempSync('/tmp/eb-files-');
  } catch {
    return null;
  }
  const socketPath = path.join(directory, 'prompt');
  const modeFile = path.join(directory, 'agent-environment');
  const permissionsFile = path.join(directory, 'agent-permissions');
  const herdrMetadataFile = path.join(directory, 'herdr-worker.json');
  function setAgentEnvironment(mode) {
    if (!agentEnvironment) return;
    fs.writeFileSync(modeFile + '.new', mode === 'herdr' ? 'herdr' : 'direct', { mode: 0o600 });
    fs.renameSync(modeFile + '.new', modeFile);
  }
  function setAgentPermissions(mode) {
    if (!agentPermissions) return;
    fs.writeFileSync(permissionsFile + '.new', mode === 'yolo' ? 'yolo' : 'default', { mode: 0o600 });
    fs.renameSync(permissionsFile + '.new', permissionsFile);
  }
  setAgentEnvironment(agentEnvironment);
  setAgentPermissions(agentPermissions);
  return {
    setAgentEnvironment,
    setAgentPermissions,
    herdrMetadataFile,
    env: {
      ZDOTDIR: bootstrap,
      ...(process.env.ZDOTDIR !== undefined ? { EB_FILES_ZDOTDIR: process.env.ZDOTDIR } : {}),
      ...(agentEnvironment && {
        EB_AGENT_MODE_FILE: modeFile,
        EB_AGENT_LAUNCHER: path.join(resourcesRoot, 'bin', 'eb-herdr'),
        EB_HERDR_METADATA_FILE: herdrMetadataFile
      }),
      ...(agentPermissions && { EB_AGENT_PERMISSIONS_FILE: permissionsFile }),
      EB_FILES_SOCKET: socketPath
    },
    changeDirectory(destination) {
      // Only a live top-level line editor listens. Never retry a busy shell:
      // a later prompt may belong to a different user action.
      return new Promise(resolve => {
        const socket = net.createConnection(socketPath);
        let changed = false;
        socket.on('data', data => { changed = data.toString() === '1'; });
        socket.setTimeout(750, () => socket.destroy());
        socket.on('error', () => socket.destroy());
        socket.once('close', () => resolve(changed));
        socket.once('connect', () => socket.end(destination + '\0'));
      });
    },
    close() {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

// Applies a settings change to every open terminal's navigation. Each terminal
// is updated on its own: one failing write must not leave the rest on the
// previous mode while the UI already shows the new one. Returns how many
// terminals still need to be reopened.
function applyAgentNavigationUpdate(navigations, { environment, permissions } = {}) {
  let stale = 0;
  for (const navigation of navigations) {
    if (!navigation) continue;
    try {
      if (environment !== undefined) navigation.setAgentEnvironment(environment);
      if (permissions !== undefined) navigation.setAgentPermissions(permissions);
    } catch {
      stale += 1;
    }
  }
  return stale;
}

module.exports = { createZshNavigation, applyAgentNavigationUpdate };
