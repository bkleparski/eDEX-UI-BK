'use strict';

const { WebContentsView, session } = require('electron');

const { bindVisibleBrowser, forgetBrowser } = require('./browser-grants');
const { webUrl, addressBarUrl } = require('./browser-address');

const browserViews = new WeakMap();
const canUseFullscreen = (contents, permission) => permission === 'fullscreen' && browserViews.get(contents)?.visible === true;

const configuredSessions = new WeakSet();
function browserSession(profileId) {
  if (typeof profileId !== 'string' || !/^[a-f0-9]{32}$/.test(profileId)) throw Error('Nieprawidłowy profil przeglądarki.');
  const profile = session.fromPartition('persist:edex-browser-' + profileId);
  if (!configuredSessions.has(profile)) {
    profile.setPermissionRequestHandler((contents, permission, callback) => callback(canUseFullscreen(contents, permission)));
    profile.setPermissionCheckHandler(canUseFullscreen);
    profile.setDevicePermissionHandler(() => false);
    profile.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    profile.on('will-download', event => event.preventDefault());
    profile.webRequest.onBeforeRequest((details, callback) => {
      const navigation = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      callback({ cancel: navigation && !webUrl(details.url) });
    });
    configuredSessions.add(profile);
  }
  return profile;
}

class BrowserPage {
  constructor(window, publish, exitFocus, profileId, openTab, handlePanelShortcut) {
    this.window = window;
    this.publish = publish;
    this.visible = false;
    this.error = '';
    this.profileId = profileId;
    this.session = browserSession(profileId);

    this.view = new WebContentsView({
      webPreferences: {
        session: this.session, disableHtmlFullscreenWindowResize: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, webviewTag: false,
        navigateOnDragDrop: false, devTools: false
      }
    });
    this.contents = this.view.webContents;
    browserViews.set(this.contents, this);
    this.onWindowResize = () => {
      if (this.fullscreen) this.fillWindow();
    };
    this.onWindowEnter = () => {
      if (this.fullscreen) this.fillWindow();
      else if (this.restoreWindow) window.setFullScreen(false);
    };
    this.onWindowLeave = () => {
      this.restoreWindow = false;
      this.endFullscreen();
    };
    window.on('resize', this.onWindowResize);
    window.on('enter-full-screen', this.onWindowEnter);
    window.on('leave-full-screen', this.onWindowLeave);
    this.contents.on('enter-html-full-screen', () => this.startFullscreen());
    this.contents.on('leave-html-full-screen', () => this.endFullscreen());
    this.view.setVisible(false);
    this.window.contentView.addChildView(this.view);
    this.contents.setWindowOpenHandler(({ url, postBody }) => {
      if (this.visible && webUrl(url) && !postBody) openTab(url);
      return { action: 'deny' };
    });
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
    for (const name of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated']) {
      this.contents.on(name, () => this.update());
    }
    this.contents.on('did-start-navigation', (details, url, sameDocument, mainFrame) => {
      if ((details.isMainFrame ?? mainFrame) && !(details.isSameDocument ?? sameDocument)) {
        this.endFullscreen();
        forgetBrowser(this.window.webContents.id, this);
        this.update();
      }
    });
    this.contents.on('did-fail-load', (_event, code, _description, _target, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.error = 'Nie udało się otworzyć strony (' + code + ').';
      this.update();
    });
    this.contents.on('render-process-gone', () => {
      this.endFullscreen();
      this.error = 'Proces strony zakończył działanie. Odśwież stronę lub wpisz adres.';
      this.update();
    });

    this.contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (this.visible && handlePanelShortcut?.(event, input)) {
        if (!input.isAutoRepeat && !input.isComposing) this.endFullscreen();
        return;
      }
      if (input.key === 'Escape' && this.fullscreen) {
        event.preventDefault();
        this.endFullscreen();
        return;
      }
      if (process.platform === 'darwin' && input.code === 'KeyF' && input.meta
        && !input.shift && !input.alt && !input.control) {
        event.preventDefault();
        this.window.webContents.focus();
        this.window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['meta'] });
        return;
      }
      const address = input.key.toLowerCase() === 'l' && (process.platform === 'darwin' ? input.meta : input.control);
      if (input.key !== 'F6' && !address) return;
      event.preventDefault();
      this.endFullscreen();
      this.window.webContents.focus();
      exitFocus();
    });
  }

  fillWindow() {
    const { width, height } = this.window.getContentBounds();
    this.view.setBounds({ x: 0, y: 0, width, height });
  }

  startFullscreen() {
    if (!this.visible || this.fullscreen || this.window.isDestroyed()) return;
    this.fullscreen = true;
    this.restoreWindow = !this.window.isFullScreen();
    if (this.restoreWindow) this.window.setFullScreen(true);
    this.fillWindow();
    this.contents.focus();
  }

  endFullscreen() {
    if (!this.fullscreen) return;
    this.fullscreen = false;
    if (this.window.isDestroyed() || this.contents.isDestroyed()) return;
    this.contents.executeJavaScriptInIsolatedWorld(1003, [{
      code: 'document.fullscreenElement && document.exitFullscreen().catch(() => {})'
    }]).catch(() => {});
    if (this.restoreWindow) this.window.setFullScreen(false);
    this.layout(this.requestedBounds);
  }

  update() {
    if (this.contents.isDestroyed()) return;
    this.publish({
      cliShared: bindVisibleBrowser(this.window.webContents.id, this),
      profileId: this.profileId,
      url: webUrl(this.contents.getURL()) || '', error: this.error,
      loading: this.contents.isLoadingMainFrame(),
      back: this.contents.navigationHistory.canGoBack(),
      forward: this.contents.navigationHistory.canGoForward()
    });
  }

  layout(requested) {
    if (this.contents.isDestroyed()) return;
    this.requestedBounds = requested;
    if (this.fullscreen) {
      if (requested) return this.fillWindow();
      this.endFullscreen();
    }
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
    if (this.visible !== wasVisible) this.update();
    if (!this.visible && wasVisible && this.contents.isFocused()) this.window.webContents.focus();
  }

  navigate(action, value) {
    const navigation = this.contents.navigationHistory;
    this.error = '';
    if (action === 'go') {
      const target = addressBarUrl(value);
      if (!target) throw Error('Wpisz adres HTTP lub HTTPS bez danych logowania.');
      this.contents.loadURL(target).catch(() => this.update());
    } else if (action === 'back' && navigation.canGoBack()) navigation.goBack();
    else if (action === 'forward' && navigation.canGoForward()) navigation.goForward();
    else if (action === 'reload' && webUrl(this.contents.getURL())) this.contents.reload();
    else if (action === 'fullscreen') this.startFullscreen();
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
    this.endFullscreen();
    this.window.removeListener('resize', this.onWindowResize);
    this.window.removeListener('enter-full-screen', this.onWindowEnter);
    this.window.removeListener('leave-full-screen', this.onWindowLeave);
    browserViews.delete(this.contents);
    forgetBrowser(this.window.webContents.id, this);
    this.visible = false;
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(this.view);
    if (!this.contents.isDestroyed()) this.contents.close({ waitForBeforeUnload: false });
    this.session.flushStorageData();
    this.session.cookies.flushStore().catch(() => {});
  }
}

class WorkspaceBrowser {
  constructor(window, publish, exitFocus, profileId, saved, onPageFocus, handlePanelShortcut) {
    this.profileId = profileId;
    this.pages = [];
    this.makePage = url => {
      const page = new BrowserPage(window, state => {
        const title = page.contents.getTitle().trim().slice(0, 256);
        const changed = title !== page.title || (state.url && state.url !== page.address);
        page.title = title;
        if (state.url) page.address = state.url;
        if (changed && this.page && this.page !== page && this.pages.includes(page)) this.page.update();
        if (this.page === page) publish({ ...state, active: this.pages.indexOf(page),
          titles: this.pages.map(item => item.title || ''), tabs: this.pages.map(item => item.address || '') });
      }, exitFocus, profileId, target => { if (this.pages.length < 64) this.add(target); }, handlePanelShortcut);
      page.contents.on('focus', () => { if (this.page === page) onPageFocus?.(); });
      page.address = webUrl(url) || '';
      this.pages.push(page);
      if (page.address) page.navigate('go', page.address);
      return page;
    };
    const urls = Array.isArray(saved?.tabs) && saved.tabs.length ? saved.tabs.slice(0, 64) : [''];
    urls.forEach(this.makePage);
    this.page = this.pages[saved?.active] || this.pages[0];
  }

  get session() { return this.page.session; }
  get view() { return this.page.view; }
  get fullscreen() { return this.page.fullscreen; }
  get contents() { return this.page.contents; }
  get visible() { return this.page.visible; }
  update() { this.page.update(); }
  capture() { return this.page.capture(); }
  layout(bounds) { this.bounds = bounds; this.page.layout(bounds); }
  select(page) {
    if (!page) return;
    this.page.layout(null);
    this.page = page;
    page.layout(this.bounds);
    page.update();
  }
  add(url) {
    if (this.pages.length >= 64) throw Error('Osiągnięto limit 64 kart.');
    this.select(this.makePage(url));
  }
  navigate(action, value) {
    if (action === 'tab-new') return this.add(value);
    if (action === 'tab-select') return this.select(this.pages[Number(value)]);
    if (action === 'tab-close') {
      const index = value == null ? this.pages.indexOf(this.page) : Number(value);
      const old = this.pages[index];
      if (!old || !Number.isInteger(index)) return;
      this.pages.splice(index, 1);
      if (old !== this.page) this.update();
      else this.select(this.pages[Math.min(index, this.pages.length - 1)] || this.makePage(''));
      old.dispose();
      return;
    }
    this.page.navigate(action, value);
  }
  dispose() {
    this.page = null;
    this.pages.forEach(page => page.dispose());
  }
}

module.exports = { WorkspaceBrowser };
