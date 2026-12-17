'use strict';

const HOME = 'https://openbot.run/app';

function allowed(url) {
  try {
    const target = new URL(url);
    return target.origin === 'https://openbot.run' && !target.username && !target.password;
  } catch { return false; }
}

// Owned by the host window, never by a project or a terminal browser grant.
function layoutOpenBot(owner, window, bounds, reload = false) {
  if (!bounds) {
    owner.openBot?.setVisible(false);
    return;
  }
  const { x, y, width, height } = bounds;
  const size = window.getContentBounds();
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 ||
      width < 1 || height < 1 || x + width > size.width || y + height > size.height) {
    owner.openBot?.setVisible(false);
    return;
  }
  if (!owner.openBot) {
    const { WebContentsView, session } = require('electron');
    const storage = session.fromPartition('persist:desktop-next-openbot');
    storage.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    storage.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: {
      session: storage, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, navigateOnDragDrop: false, devTools: false
    } });
    const page = view.webContents;
    page.on('before-input-event', (event, input) => {
      if (owner.openBot === view && view.getVisible()) owner.handlePanelShortcut?.(event, input);
    });
    page.on('focus', () => {
      if (owner.openBot === view && !window.isDestroyed()) window.webContents.send('openbot-focus');
    });
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const event of ['will-navigate', 'will-redirect']) {
      page.on(event, (e, url) => {
        if (e.isMainFrame !== false && !allowed(e.url || url)) e.preventDefault();
      });
    }
    const error = () => {
      if (owner.openBot === view && !window.isDestroyed()) {
        window.webContents.send('openbot-load-error');
      }
    };
    page.on('render-process-gone', error);
    view.startOpenBot = () => page.loadURL(HOME).catch(error);
    owner.openBot = view;
    window.contentView.addChildView(view);
    reload = true;
  }
  owner.openBot.setBounds({ x, y, width, height });
  owner.openBot.setVisible(true);
  if (reload) owner.openBot.startOpenBot();
}

function disposeOpenBot(owner, window) {
  const view = owner.openBot;
  if (!view) return;
  owner.openBot = null;
  if (!window.isDestroyed()) window.contentView.removeChildView(view);
  if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
}

module.exports = { layoutOpenBot, disposeOpenBot, allowed };
