'use strict';

const { randomUUID } = require('node:crypto');
const { WebContentsView, session } = require('electron');

function webUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

class WorkspaceBrowser {
  constructor(window, publish, exitFocus) {
    this.window = window;
    this.publish = publish;
    this.visible = false;
    this.error = '';
    this.session = session.fromPartition('edex-browser-' + randomUUID());
    this.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    this.session.setPermissionCheckHandler(() => false);
    this.session.setDevicePermissionHandler(() => false);
    this.session.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    this.session.on('will-download', event => event.preventDefault());
    this.session.webRequest.onBeforeRequest((details, callback) => {
      const navigation = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      callback({ cancel: navigation && !webUrl(details.url) });
    });

    this.view = new WebContentsView({
      webPreferences: {
        session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, webviewTag: false,
        navigateOnDragDrop: false, devTools: false
      }
    });
    this.contents = this.view.webContents;
    this.view.setVisible(false);
    this.window.contentView.addChildView(this.view);
    this.contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.contents.on('will-attach-webview', event => event.preventDefault());
    this.contents.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault();
      callback('');
    });
    const preventUnsafeNavigation = (event, legacyUrl) => {
      if (!webUrl(event.url || legacyUrl)) event.preventDefault();
    };
    this.contents.on('will-frame-navigate', preventUnsafeNavigation);
    this.contents.on('will-redirect', preventUnsafeNavigation);
    for (const name of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading']) {
      this.contents.on(name, () => this.update());
    }
    this.contents.on('did-fail-load', (_event, code, _description, _target, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.error = 'Nie udało się otworzyć strony (' + code + ').';
      this.update();
    });
    this.contents.on('render-process-gone', () => {
      this.error = 'Proces strony zakończył działanie. Odśwież stronę lub wpisz adres.';
      this.update();
    });

    this.contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const address = input.key.toLowerCase() === 'l' && (process.platform === 'darwin' ? input.meta : input.control);
      if (input.key !== 'F6' && !address) return;
      event.preventDefault();
      this.window.webContents.focus();
      exitFocus();
    });
  }

  update() {
    if (this.contents.isDestroyed()) return;
    this.publish({
      url: webUrl(this.contents.getURL()) || '', error: this.error,
      loading: this.contents.isLoadingMainFrame(),
      back: this.contents.navigationHistory.canGoBack(),
      forward: this.contents.navigationHistory.canGoForward()
    });
  }

  layout(requested) {
    if (this.contents.isDestroyed()) return;
    const wasVisible = this.visible;
    const host = this.window.getContentBounds();
    this.visible = false;
    if (requested && ['x', 'y', 'width', 'height'].every(key => Number.isInteger(requested[key]))) {
      const { x, y, width, height } = requested;
      if (x >= 0 && y >= 0 && x < host.width && y < host.height && width > 0 && height > 0) {
        this.view.setBounds({ x, y, width: Math.min(width, host.width - x), height: Math.min(height, host.height - y) });
        this.visible = true;
      }
    }
    this.view.setVisible(this.visible);
    if (!this.visible && wasVisible && this.contents.isFocused()) this.window.webContents.focus();
  }

  navigate(action, value) {
    const navigation = this.contents.navigationHistory;
    this.error = '';
    if (action === 'go') {
      const target = webUrl(value);
      if (!target) throw Error('Wpisz adres HTTP lub HTTPS bez danych logowania.');
      this.contents.loadURL(target).catch(() => this.update());
    } else if (action === 'back' && navigation.canGoBack()) navigation.goBack();
    else if (action === 'forward' && navigation.canGoForward()) navigation.goForward();
    else if (action === 'reload' && webUrl(this.contents.getURL())) this.contents.reload();
    else if (action === 'focus' && this.visible) this.contents.focus();
    this.update();
  }

  async capture() {
    const url = webUrl(this.contents.getURL());
    if (!this.visible || !this.window.isVisible() || this.window.isMinimized() || !url || this.contents.isLoadingMainFrame() || this.error) {
      throw Error('Poczekaj na załadowanie widocznej strony, a następnie spróbuj ponownie.');
    }
    const bounds = this.view.getBounds();
    const image = await this.contents.capturePage({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    const currentBounds = this.view.getBounds();
    if (this.contents.isDestroyed() || !this.visible || !this.window.isVisible() || this.window.isMinimized()
      || url !== webUrl(this.contents.getURL()) || this.contents.isLoadingMainFrame()
      || bounds.width !== currentBounds.width || bounds.height !== currentBounds.height || image.isEmpty()) {
      throw Error('Widok strony zmienił się w trakcie przechwytywania.');
    }
    const { width, height } = image.getSize();
    const scale = Math.min(1, 1280 / Math.max(width, height));
    const sized = scale === 1 ? image : image.resize({ width: Math.round(width * scale), height: Math.round(height * scale) });
    const png = sized.toPNG();
    return { png, url, preview: 'data:image/png;base64,' + png.toString('base64') };
  }

  dispose() {
    this.visible = false;
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(this.view);
    if (!this.contents.isDestroyed()) this.contents.close({ waitForBeforeUnload: false });
    this.session.webRequest.onBeforeRequest(null);
    this.session.clearStorageData().catch(() => {});
    this.session.clearCache().catch(() => {});
  }
}

module.exports = { WorkspaceBrowser };
