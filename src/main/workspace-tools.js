'use strict';

const fs = require('node:fs/promises');
const { app, BrowserWindow, ipcMain } = require('electron');
const { CodexChat } = require('./codex-chat');
const { WorkspaceBrowser } = require('./workspace-browser');

function registerWorkspaceTools({ requireTrustedSender, activeProjectCwd, launch }) {
  const owners = new Map();

  function disposeEntry(entry) {
    entry.chat?.dispose();
    entry.browser?.dispose();
    entry.disposed = true;
  }

  function handle(channel, action) {
    ipcMain.handle('workspace-tools:' + channel, (event, payload = {}) => {
      requireTrustedSender(event);
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || event.senderFrame !== event.sender.mainFrame) throw Error('Brak dostępu do narzędzi workspace.');
      const sender = event.sender;
      const senderId = sender.id;
      let owner = owners.get(senderId);
      if (!owner) {
        owner = { entries: new Map(), active: null };
        owners.set(senderId, owner);
        const cleanup = () => {
          if (owners.get(senderId) === owner) owners.delete(senderId);
          for (const entry of owner.entries.values()) disposeEntry(entry);
          owner.entries.clear();
        };
        window.once('closed', cleanup);
        sender.once('render-process-gone', cleanup);
        sender.on('did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
          if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) cleanup();
        });
      }
      const workspace = payload.workspace;
      if (typeof workspace !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(workspace)) {
        throw Error('Nieprawidłowy identyfikator workspace.');
      }
      if (!owner.entries.has(workspace) && owner.entries.size >= 12) throw Error('Limit obszarów roboczych.');
      const entry = owner.entries.get(workspace) || {};
      owner.entries.set(workspace, entry);
      const send = (type, value) => {
        if (!sender.isDestroyed() && !entry.disposed) sender.send('workspace-tools:event', { workspace, type, value });
      };
      return action({ window, event, owner, entry, workspace, send, payload });
    });
  }

  handle('select', ({ owner, workspace, payload }) => {
    if (owner.active !== workspace) {
      owner.entries.get(owner.active)?.browser?.layout(null);
      owner.active = workspace;
    }
    if (Array.isArray(payload.ids) && payload.ids.length <= 12 && payload.ids.includes(workspace)) {
      for (const [id, entry] of owner.entries) {
        if (payload.ids.includes(id)) continue;
        disposeEntry(entry);
        owner.entries.delete(id);
      }
    }
  });

  async function ensureChat({ entry, payload, event, send }) {
    if (!entry.chat) {
      entry.opening ||= (async () => {
        const cwd = await activeProjectCwd(event, payload.sessionId);
        if (!cwd || !(await fs.stat(cwd)).isDirectory()) throw Error('Brak dostępnego lokalnego katalogu projektu.');
        const root = await fs.realpath(cwd);
        if (entry.disposed) throw Error('Workspace został zamknięty.');
        entry.chat = new CodexChat({
          cwd: root, publish: value => send('chat', value), tempRoot: app.getPath('temp'), version: app.getVersion(), launch
        });
      })().finally(() => { delete entry.opening; });
      await entry.opening;
    }
    return entry.chat;
  }

  handle('chat-open', async context => {
    const { owner, workspace } = context;
    if (workspace !== owner.active) throw Error('Workspace został przełączony.');
    const chat = await ensureChat(context);
    if (workspace !== owner.active) throw Error('Workspace został przełączony.');
    // Return the status immediately. Negotiation errors arrive through chat state.
    chat.connect().catch(() => {});
    return chat.snapshot();
  });

  for (const [name, action] of [
    ['submit', (chat, data) => chat.submit(data.text, data.attachmentId)],
    ['cancel', chat => chat.cancel()],
    ['decide', (chat, data) => chat.decide(data.key, data.allow)],
    ['remove', (chat, data) => chat.removeAttachment(data.id)]
  ]) {
    handle('chat-' + name, ({ entry, owner, workspace, payload }) => {
      if (owner.active !== workspace || !entry.chat) throw Error('Brak aktywnego czatu.');
      return action(entry.chat, payload);
    });
  }

  handle('browser-open', ({ window, owner, workspace, entry, send }) => {
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    if (!entry.browser) {
      entry.browser = new WorkspaceBrowser(window, value => send('browser', value), () => send('address-focus'));
    }
    entry.browser.update();
  });

  handle('browser-layout', ({ owner, workspace, entry, payload }) => {
    if (owner.active === workspace) entry.browser?.layout(payload.bounds);
  });

  handle('browser-action', ({ owner, workspace, entry, payload }) => {
    if (owner.active === workspace) entry.browser?.navigate(payload.action, payload.url);
  });

  handle('browser-close', ({ entry }) => {
    entry.browser?.dispose();
    entry.browser = null;
  });

  handle('capture', async context => {
    const { owner, workspace, entry } = context;
    if (owner.active !== workspace || !entry.browser) throw Error('Otwórz widoczną stronę.');
    if (entry.captureInProgress) throw Error('Przechwytywanie jest już w toku.');
    const browser = entry.browser;
    entry.captureInProgress = true;
    try {
      const attachment = await browser.capture();
      const chat = await ensureChat(context);
      if (owner.active !== workspace || entry.browser !== browser || entry.disposed) throw Error('Widok strony został zamknięty.');
      chat.attach(attachment);
      chat.connect().catch(() => {});
      return chat.snapshot(true);
    } finally { entry.captureInProgress = false; }
  });

  app.on('before-quit', () => {
    for (const owner of owners.values()) {
      for (const entry of owner.entries.values()) disposeEntry(entry);
      owner.entries.clear();
    }
  });

  return window => owners.get(window.webContents.id);
}

module.exports = { registerWorkspaceTools };
