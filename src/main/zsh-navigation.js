'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

function createZshNavigation(shell, resourcesRoot) {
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
  return {
    env: {
      ZDOTDIR: bootstrap,
      ...(process.env.ZDOTDIR !== undefined ? { EB_FILES_ZDOTDIR: process.env.ZDOTDIR } : {}),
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

module.exports = { createZshNavigation };
