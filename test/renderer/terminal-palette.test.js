'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadPaletteHelpers() {
  const rendererPath = path.join(__dirname, '..', '..', 'src', 'renderer', 'renderer.js');
  const source = fs.readFileSync(rendererPath, 'utf8');
  const noop = () => {};
  const fakeElement = () => ({
    hidden: true,
    dataset: {},
    style: {},
    textContent: '',
    value: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    contains: () => false,
    focus: noop,
    click: noop,
    querySelector: () => fakeElement(),
    querySelectorAll: () => []
  });
  const doc = {
    body: fakeElement(),
    documentElement: fakeElement(),
    activeElement: null,
    fonts: { ready: Promise.resolve() },
    getElementById: () => fakeElement(),
    querySelector: () => fakeElement(),
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop
  };
  const legacySettings = new Map([['edex-ui-bk.keyboard', 'true']]);
  const win = {
    location: { search: '' },
    actionsApi: { register: noop, handleKeydown: noop },
    tabsApi: {
      sessions: new Map(),
      tabs: new Map(),
      activeSession: () => null,
      onDisposeSession: noop,
      restoreWorkspace: async () => true,
      saveNow: noop,
      beginShutdown: noop
    },
    terminalApi: { onData: noop, onMetadata: noop, onExit: noop },
    appApi: { getVersion: async () => '0.4.1' },
    themeApi: { onChange: noop, appearance: () => ({}) },
    filesApi: { onChanged: noop },
    localStorage: {
      getItem: key => legacySettings.get(key) || null,
      setItem: noop,
      removeItem: key => legacySettings.delete(key)
    },
    matchMedia: () => ({ matches: true }),
    addEventListener: noop,
    dispatchEvent: noop
  };
  const context = vm.createContext({
    window: win,
    document: doc,
    URL,
    URLSearchParams,
    ResizeObserver: class { observe() {} disconnect() {} },
    Event: class {},
    console,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    applyPlatformShortcutGlyphs: noop,
    initializeProcessSort: noop,
    initializeProcessView: noop,
    initializeTerminalSearch: noop,
    initializePasteWarning: noop,
    initializeTTYContextMenu: noop,
    initializeFileBrowser: noop,
    initializeMonitoring: noop,
    registerFileBrowserActions: noop,
    handleFileBrowserKeydown: noop,
    openTerminalSearch: noop,
    focusPaneInDirection: noop,
    toggleActivePaneZoom: noop,
    splitActivePane: noop,
    closeActivePane: noop,
    toggleDotfiles: noop,
    createPanelResizer: () => ({ apply: noop }),
    paneLabel: () => '',
    getTerminalSearchSessionId: () => null,
    getPasteWarningSessionId: () => null,
    hidePasteWarning: noop,
    parseOsc7Cwd: () => null,
    shouldPersistTerminalCwd: () => false,
    parseOsc52Clipboard: () => null,
    updateClock: noop,
  });
  vm.runInContext(source, context, { filename: 'renderer.js' });
  return {
    withAlpha: context.withAlpha,
    themedTerminalPalette: context.themedTerminalPalette,
    terminalTheme: vm.runInContext('terminalTheme', context),
    legacySettings,
    rendererWindow: win
  };
}

const { withAlpha, themedTerminalPalette, terminalTheme, legacySettings } = loadPaletteHelpers();

test('startup discards the legacy saved on-screen keyboard setting', () => {
  assert.equal(legacySettings.has('edex-ui-bk.keyboard'), false);
  const markup = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.doesNotMatch(markup, /onscreenKeyboard|keyboardToggle|keyboardState/);
});

test('clicked web links route by desktop capability and Option while rejecting other protocols', async () => {
  const { rendererWindow: win } = loadPaletteHelpers();
  const calls = [];
  win.workbenchUi = { openBrowser: uri => calls.push(['workspace', uri]) };
  win.terminalApi.openLink = async uri => calls.push(['external', uri]);
  const url = 'https://example.test/fixture';

  for (const [platform, nativeDialogs, defaultDestination, altDestination] of [
    ['darwin', true, 'external', 'workspace'],
    ['darwin', false, 'workspace', 'external'],
    ['linux', true, 'workspace', 'external']
  ]) {
    win.edexCapabilities = { platform, nativeDialogs };
    await win.openWorkspaceWebLink({ altKey: false }, url);
    await win.openWorkspaceWebLink({ altKey: true }, url);
    assert.deepEqual(calls.splice(0), [[defaultDestination, url], [altDestination, url]]);
  }
  for (const uri of ['file:///tmp/fixture', 'javascript:void(0)', 'invalid-url']) {
    await win.openWorkspaceWebLink({ altKey: true }, uri);
    await win.openWorkspaceWebLink({ altKey: false }, uri);
  }
  assert.deepEqual(calls, []);
});

test('withAlpha obsługuje #rrggbb oraz rgb(r, g, b) i odrzuca błędne formaty', () => {
  assert.equal(withAlpha('#00e5ff', 0.25), '#00e5ff40');
  assert.equal(withAlpha('rgb(255, 176, 0)', 0.25), 'rgba(255, 176, 0, 0.25)');
  assert.equal(withAlpha(' rgb(0,229,255) ', 0.5), 'rgba(0, 229, 255, 0.5)');
  assert.equal(withAlpha('rgb(300, 0, 0)', 0.25), null);
  assert.equal(withAlpha('#0ef', 0.25), null);
  assert.equal(withAlpha('cyan', 0.25), null);
  assert.equal(withAlpha('#00e5ff', 1.5), null);
  assert.equal(withAlpha(null, 0.25), null);
});

test('themedTerminalPalette zachowuje 1:1 domyślny Tron hex i naprawia rgb(...) z fallbackiem', () => {
  const defaultPalette = themedTerminalPalette({});
  assert.equal(defaultPalette.selectionBackground, '#00e5ff40');

  const rgbPalette = themedTerminalPalette({ foreground: 'rgb(255, 176, 0)', cursor: 'rgb(255, 220, 120)' });
  assert.equal(rgbPalette.foreground, 'rgb(255, 176, 0)');
  assert.equal(rgbPalette.selectionBackground, 'rgba(255, 176, 0, 0.25)');

  const fallbackPalette = themedTerminalPalette({ foreground: 'invalid-color' });
  assert.equal(fallbackPalette.selectionBackground, terminalTheme.selectionBackground);
});

test('Signal normalizuje zapis, dobiera font i paletę obu trybów', () => {
  const window = { localStorage: { getItem: () => null, setItem() {} } };
  const root = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const document = { documentElement: root, body: { dataset: {} } };
  const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/theme.js'), 'utf8');
  vm.runInNewContext(source, { window, document });
  const api = window.themeApi;
  assert.equal(api.get().style, 'next');
  api.set({ style: 'invalid', mode: 'light' });
  assert.equal(api.get().style, 'next');
  assert.equal(api.get().mode, 'light');
  for (const [mode, background] of [['invalid', '#111114'], ['light', '#ffffff']]) {
    api.set({ style: 'signal', mode });
    assert.equal(root.dataset.themeMode, mode === 'invalid' ? 'dark' : 'light');
    assert.equal(root.dataset.fxGlow, 'false');
    assert.match(api.appearance().fontFamily, /Geist Mono/);
    const palette = themedTerminalPalette(api.appearance());
    assert.equal(palette.background, background);
    assert.notEqual(palette.blue, terminalTheme.blue);
  }
  api.reset();
  assert.equal(api.get().style, 'next');
  assert.equal(root.dataset.fxGlow, 'false');
  assert.equal(root.dataset.themeMode, 'dark');
});

function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(channel => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground, background) {
  const ink = luminance(foreground);
  const surface = luminance(background);
  return (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05);
}

test('Signal light zapewnia kontrast WCAG 4.5:1 dla wszystkich 16 kolorów ANSI', () => {
  const palette = themedTerminalPalette({ signalMode: 'light' });
  for (const name of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
    for (const key of [name, 'bright' + name[0].toUpperCase() + name.slice(1)]) {
      const ratio = contrast(palette[key], palette.background);
      assert.ok(ratio >= 4.5, `${key}: ${ratio.toFixed(2)}:1`);
    }
  }
});


test('Signal adapts built-in and custom swatches to each surface and restores their saved IDs', async () => {
  const { validateThemeFile } = require('../../src/main/theme-file-validator');
  const custom = validateThemeFile({
    name: 'Custom',
    accent: { cyan: [255, 255, 255], cyanBright: [255, 255, 255], cyanDim: [32, 32, 32] },
    terminalColor: { foreground: [0, 0, 0], cursor: [252, 240, 0] }
  });
  const id = 'CUSTOM:test';
  let saved = JSON.stringify({ style: 'signal', mode: 'light', accent: id, terminalColor: id });
  const window = {
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    themesApi: { listCustom: async () => [{ id, ...custom }] }
  };
  const tokens = new Map();
  const root = { dataset: {}, style: {
    setProperty: (key, value) => tokens.set(key, value),
    removeProperty: key => tokens.delete(key)
  } };
  const document = { documentElement: root, body: { dataset: {} } };
  const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/theme.js'), 'utf8');
  vm.runInNewContext(source, { window, document });
  const api = window.themeApi;
  await new Promise(resolve => api.onCatalogChange(resolve));
  assert.equal(api.get().accent, id);
  assert.equal(api.get().terminalColor, id);
  assert.match(tokens.get('--s-accent'), /^#[0-9a-f]{6}$/);

  for (const mode of ['dark', 'light']) {
    api.set({ mode });
    for (const accent of api.accents) {
      api.set({ accent: accent.id });
      const effectiveAccent = tokens.get('--s-accent');
      const surface = mode === 'dark' ? '#1a1a1e' : '#ededf1';
      assert.equal(effectiveAccent, api.accentColor(accent));
      assert.ok(contrast(effectiveAccent, surface) >= 4.5, accent.id);
      assert.ok(contrast(tokens.get('--s-accent-ink'), effectiveAccent) >= 4.5, accent.id);
    }
    for (const color of api.terminalColors) {
      api.set({ terminalColor: color.id });
      const { foreground, background, cursor } = api.appearance();
      assert.ok(contrast(foreground, background) >= 4.5, color.id);
      assert.ok(contrast(cursor, background) >= 4.5, color.id);
    }
  }

  vm.runInNewContext(source, { window, document });
  assert.equal(window.themeApi.get().accent, id);
  assert.equal(window.themeApi.get().terminalColor, id);
  await new Promise(resolve => window.themeApi.onCatalogChange(resolve));
  window.themeApi.set({ style: 'tron' });
  assert.equal(window.themeApi.get().style, 'next');
  assert.equal(window.themeApi.get().accent, id);
  assert.equal(window.themeApi.get().terminalColor, id);
  assert.equal(root.dataset.desktopNext, '');
  assert.equal(tokens.get('--s-accent'), window.themeApi.accentColor(window.themeApi.accents.find(a => a.id === id)));

  window.themeApi.set({ style: 'signal' });
  assert.equal(window.themeApi.get().panelRadius, 14);
  assert.equal(window.themeApi.get().controlRadius, 9);
  assert.equal(window.themeApi.get().labelSpacing, 0);
  assert.equal(tokens.get('--radius-panel'), '14px');
  assert.equal(tokens.get('--control-height'), '32px');
  assert.match(tokens.get('--font-ui'), /Mona Sans/);
  assert.match(window.themeApi.appearance().fontFamily, /Geist Mono/);
  assert.equal(root.dataset.fxGrid, 'false');
});
