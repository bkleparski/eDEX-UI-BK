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
    localStorage: { getItem: () => null, setItem: noop },
    matchMedia: () => ({ matches: true }),
    addEventListener: noop,
    dispatchEvent: noop
  };
  const context = vm.createContext({
    window: win,
    document: doc,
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
    clearAllKeyVisuals: noop,
    handleKeyboardVisualizerKeydown: noop,
    handleKeyboardVisualizerKeyup: noop
  });
  vm.runInContext(source, context, { filename: 'renderer.js' });
  return {
    withAlpha: context.withAlpha,
    themedTerminalPalette: context.themedTerminalPalette,
    terminalTheme: vm.runInContext('terminalTheme', context)
  };
}

const { withAlpha, themedTerminalPalette, terminalTheme } = loadPaletteHelpers();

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
  assert.equal(api.get().style, 'tron');
  api.set({ style: 'invalid', mode: 'light' });
  assert.equal(api.get().mode, 'dark');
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
  assert.equal(root.dataset.fxGlow, 'true');
  assert.equal(root.dataset.themeMode, 'dark');
});

test('Signal light zapewnia kontrast WCAG 4.5:1 dla wszystkich 16 kolorów ANSI', () => {
  function luminance(hex) {
    const [r, g, b] = hex.slice(1).match(/../g).map(channel => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const palette = themedTerminalPalette({ signalMode: 'light' });
  const background = luminance(palette.background);
  for (const name of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
    for (const key of [name, 'bright' + name[0].toUpperCase() + name.slice(1)]) {
      const ink = luminance(palette[key]);
      const ratio = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
      assert.ok(ratio >= 4.5, `${key}: ${ratio.toFixed(2)}:1`);
    }
  }
});
