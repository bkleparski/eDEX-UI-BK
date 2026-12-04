'use strict';

/* exported
  applyTerminalAppearance, audioContext, bootActive, bootTimer,
  SMOKE_CLIPBOARD_BASE64, clearFileDropTarget, clipboardToastTimer, clipboardWriteCount, createTerminalSession,
  dropTestMarker, dropTestMime,
  dropTestOutput, droppedFilePaths, ensureAudioContext, fileDragDepth, finishBoot,
  fitActiveTerminal, fitSession, focusTerminal, handleBootClick, handleBootInput,
  handleCommandCompleted, handleOsc52Clipboard, hasFileDrag, initializeAudio, initializeBoot,
  initializeControls, initializeFileDrop, initializeTerminal, insertDroppedPaths,
  internalFilePathMime, isSmokeTest, isTypingInForeignInput, isVisualTest, loadWebglAddon,
  paneResizeObserver,
  panelDropTestMarker, playCommandCompleteSound, playInputSound, readSetting,
  recordSystemVisibilityState, removeBootListeners, runSmokeClipboardCheck,
  setFileDropTarget, setSystemGroupVisible, showClipboardToast, smokeCompleted, smokeMarker, smokeOutput,
  soundEnabled, storageKeys,
  terminalFitFrame, terminalFocusRequested, terminalTheme,
  testMode, themedTerminalPalette, toggleScanlines, toggleSound, toggleSystemGroup,
  updateScanlines, updateSound, updateTerminalMetadata,
  withAlpha, writeSetting
*/

const storageKeys = Object.freeze({
  skipBoot: 'edex-ui-bk.skipBoot',
  scanlines: 'edex-ui-bk.scanlines',
  sound: 'edex-ui-bk.sound',
  keyboard: 'edex-ui-bk.keyboard'
});

// How long the OSC 52 clipboard toast stays up in the terminal heading.
const CLIPBOARD_TOAST_MS = 2_600;

const terminalTheme = Object.freeze({
  background: '#02080a',
  foreground: '#00e5ff',
  cursor: '#8ff8ff',
  cursorAccent: '#02080a',
  selectionBackground: 'rgba(0, 229, 255, 0.25)',
  black: '#02080a',
  red: '#ff5f56',
  green: '#00e5a0',
  yellow: '#ff9f1c',
  blue: '#00b8d9',
  magenta: '#d580ff',
  cyan: '#00e5ff',
  white: '#d8f9ff',
  brightBlack: '#087f9c',
  brightRed: '#ff8a80',
  brightGreen: '#8ff8ff',
  brightYellow: '#ffc46b',
  brightBlue: '#8ff8ff',
  brightMagenta: '#eab8ff',
  brightCyan: '#8ff8ff',
  brightWhite: '#ffffff'
});

const testMode = new URLSearchParams(window.location.search).get('test');
const isSmokeTest = testMode === 'smoke';
const isVisualTest = testMode === 'visual';
const smokeMarker = '__EDEX_PTY_ARM64_OK__';
const dropTestMarker = "__EDEX_DROP_OK__</tmp/eDEX drag one.txt></tmp/O'Brien [v2].log>";
const panelDropTestMarker = "__EDEX_PANEL_DROP_OK__</private/tmp/edex-ui-bk-phase13-browser/O'Brien phase 11.txt>";
const dropTestMime = 'application/x-edex-ui-bk-test-paths';
const internalFilePathMime = 'application/x-edex-ui-bk-file-path';

let bootTimer;
let bootActive = false;
let smokeOutput = '';
let smokeCompleted = false;
let audioContext = null;
let soundEnabled = false;
let fileDragDepth = 0;
let dropTestOutput = '';

// Dodaje kanał alfa do koloru #rrggbb (zwraca #rrggbbaa, zachowując 1:1
// dotychczasowy format Trona) lub rgb(r, g, b) (zwraca rgba(r, g, b, a),
// wymagane dla własnych motywów z theme-file-validator.js).
function withAlpha(color, alpha) {
  if (typeof color !== 'string' || typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    return null;
  }
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    const hexAlpha = Math.round(alpha * 255).toString(16).padStart(2, '0');
    return `${trimmed}${hexAlpha}`;
  }
  const rgbMatch = trimmed.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/);
  if (rgbMatch) {
    const channels = rgbMatch.slice(1).map(Number);
    if (channels.every((channel) => channel >= 0 && channel <= 255)) {
      return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`;
    }
  }
  return null;
}

// xterm.js paints to a canvas, so the appearance chosen in SETTINGS reaches it
// through terminal options rather than CSS custom properties.
const signalAnsi = {
  light: {
    black: '#18181c', red: '#a92b36', green: '#236337', yellow: '#81570b',
    blue: '#344e99', magenta: '#763985', cyan: '#13616b', white: '#686874',
    brightBlack: '#555562', brightRed: '#ad3343', brightGreen: '#276a39', brightYellow: '#835b0f',
    brightBlue: '#3f56a0', brightMagenta: '#803d91', brightCyan: '#1b6874', brightWhite: '#4b4b55',
  },
  dark: {
    black: '#242429', red: '#ff8585', green: '#92c68a', yellow: '#e1bc76',
    blue: '#9db6ff', magenta: '#c8a6ef', cyan: '#80c6d1', white: '#d8d8df',
    brightBlack: '#9696a2', brightRed: '#ffaaaa', brightGreen: '#b1dea9', brightYellow: '#f3d598',
    brightBlue: '#bbcaff', brightMagenta: '#ddc3ff', brightCyan: '#a6e2eb', brightWhite: '#f7f7f9',
  }
};

function themedTerminalPalette(appearance = {}) {
  if (appearance.signalMode) {
    const light = appearance.signalMode === 'light';
    const background = light ? '#ffffff' : '#111114';
    return { ...signalAnsi[appearance.signalMode], foreground: appearance.foreground, cursor: appearance.cursor,
      background, cursorAccent: background, selectionBackground: light ? '#e6dbff' : '#3a1594' };
  }
  const foreground = appearance.foreground || terminalTheme.foreground;
  const cursor = appearance.cursor || terminalTheme.cursor;
  return {
    ...terminalTheme,
    foreground,
    cursor,
    cursorAccent: terminalTheme.background,
    selectionBackground: withAlpha(foreground, 0.25) || terminalTheme.selectionBackground
  };
}

function applyTerminalAppearance(appearance = window.themeApi?.appearance()) {
  if (!appearance) return;
  const palette = themedTerminalPalette(appearance);
  for (const session of window.tabsApi.sessions.values()) {
    session.terminal.options.theme = palette;
    session.terminal.options.fontFamily = appearance.fontFamily;
    session.terminal.options.fontSize = appearance.fontSize;
    // Signal: xterm koryguje kolory spoza palety ANSI (256/truecolor z promptu) do czytelnego kontrastu.
    // Tron zostaje bez zmian (golden).
    if (appearance.signalMode) session.terminal.options.minimumContrastRatio = 4.5;
    else if (session.terminal.options.minimumContrastRatio !== 1) session.terminal.options.minimumContrastRatio = 1;
    if (appearance.scrollback) session.terminal.options.scrollback = appearance.scrollback;
    // Cached glyph bitmaps are keyed by (char, colors), so a new accent or
    // font would otherwise keep painting from the stale atlas until enough
    // cache churn evicts it — clear it explicitly so the switch is instant.
    session.webglAddon?.clearTextureAtlas();
  }
  fitActiveTerminal();
}

function readSetting(key) {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeSetting(key, enabled) {
  try {
    window.localStorage.setItem(key, enabled ? '1' : '0');
  } catch {
    // The interface remains functional if storage is unavailable.
  }
}

function ensureAudioContext() {
  if (!audioContext) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    audioContext = new AudioContextClass();
  }
  if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
  return audioContext;
}

function playInputSound(data) {
  if (!soundEnabled || typeof data !== 'string' || data.length === 0) return;
  const context = ensureAudioContext();
  if (!context || context.state === 'closed') return;

  const enter = data === '\r' || data === '\n';
  const now = context.currentTime;
  const duration = enter ? 0.07 : 0.03 + Math.random() * 0.02;
  const baseFrequency = enter ? 1_200 : 2_100 * (0.95 + Math.random() * 0.1);
  const attack = enter ? 0.003 : 0.0025;
  const volume = enter ? 0.07 : 0.05 + Math.random() * 0.02;
  const main = context.createOscillator();
  const harmonic = context.createOscillator();
  const mainGain = context.createGain();
  const harmonicGain = context.createGain();

  main.type = enter ? 'sine' : 'triangle';
  harmonic.type = 'sine';
  main.frequency.setValueAtTime(baseFrequency, now);
  harmonic.frequency.setValueAtTime(baseFrequency * 2, now);
  mainGain.gain.setValueAtTime(0.0001, now);
  mainGain.gain.exponentialRampToValueAtTime(volume, now + attack);
  mainGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  harmonicGain.gain.setValueAtTime(0.0001, now);
  harmonicGain.gain.exponentialRampToValueAtTime(volume * 0.25, now + attack);
  harmonicGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  main.connect(mainGain).connect(context.destination);
  harmonic.connect(harmonicGain).connect(context.destination);
  main.start(now);
  harmonic.start(now);
  main.stop(now + duration + 0.01);
  harmonic.stop(now + duration + 0.01);
}

// A two-note rising chime — distinct from the keystroke clicks so it reads
// as "something finished", not more typing noise.
function playCommandCompleteSound() {
  if (!soundEnabled) return;
  const context = ensureAudioContext();
  if (!context || context.state === 'closed') return;
  const now = context.currentTime;
  [[880, 0], [1_320, 0.09]].forEach(([frequency, delay]) => {
    const start = now + delay;
    const duration = 0.16;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.09, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.01);
  });
}

function updateSound(enabled, activateAudio = true) {
  soundEnabled = enabled;
  document.body.dataset.soundToggleCount = String((Number(document.body.dataset.soundToggleCount) || 0) + 1);
  document.body.dataset.soundEnabled = String(enabled);
  document.getElementById('soundState').textContent = enabled ? 'ON' : 'OFF';
  const toggle = document.getElementById('soundToggle');
  toggle.setAttribute('aria-pressed', String(enabled));
  toggle.classList.toggle('is-on', enabled);
  writeSetting(storageKeys.sound, enabled);
  if (enabled && activateAudio) ensureAudioContext();
}

function toggleSound() {
  updateSound(!soundEnabled);
  focusTerminal();
}

function initializeAudio() {
  soundEnabled = readSetting(storageKeys.sound);
  const unlock = () => {
    if (soundEnabled) ensureAudioContext();
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  };
  document.addEventListener('pointerdown', unlock, { capture: true, once: true });
  document.addEventListener('keydown', unlock, { capture: true, once: true });
  window.addEventListener('beforeunload', () => {
    if (audioContext && audioContext.state !== 'closed') audioContext.close().catch(() => {});
  }, { once: true });
}

let terminalFitFrame = null;
let terminalFocusRequested = false;

// Every pane reflows on its own: one observer covers splits, splitter drags
// and window resizes without a separate code path for each.
const paneResizeObserver = new ResizeObserver(() => fitActiveTerminal());

function fitSession(session) {
  if (!session || !session.container.isConnected || session.container.offsetParent === null) return;
  try {
    session.fitAddon.fit();
  } catch (error) {
    console.warn('Terminal fit failed:', error);
  }
}

function fitActiveTerminal({ focus = false } = {}) {
  terminalFocusRequested = terminalFocusRequested || focus;
  if (terminalFitFrame !== null) return;
  terminalFitFrame = requestAnimationFrame(() => {
    terminalFitFrame = null;
    const shouldFocus = terminalFocusRequested;
    terminalFocusRequested = false;
    const visible = window.tabsApi.visibleSessions().filter(s => s.container.offsetParent !== null);
    const accelerated = new Set(visible.filter(s => !s.webglDisabled).slice(0, MAX_WEBGL_PANES));
    for (const session of window.tabsApi.sessions.values()) {
      if (session.webglAddon && !accelerated.has(session)) releaseWebglAddon(session);
    }
    for (const session of visible) {
      if (!session.webglAddon && accelerated.has(session)) loadWebglAddon(session);
      fitSession(session);
    }
    const session = window.tabsApi.activeSession();
    if (shouldFocus && session) session.terminal.focus();
    if (!document.getElementById('terminalSearchBar').hidden) positionTerminalSearchBar();
  });
}

function focusTerminal() {
  const session = window.tabsApi.activeSession();
  if (session) fitActiveTerminal({ focus: true });
}

// Text-entry surfaces outside the terminal (TTY rename, file rename, theme
// inputs) must keep plain typing — ⌘F there should not hijack focus into
// terminal search. The terminal's own hidden textarea is the one exception.
function isTypingInForeignInput() {
  const element = document.activeElement;
  if (!element || element.classList?.contains('xterm-helper-textarea')) return false;
  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable;
}

function hasFileDrag(dataTransfer) {
  const types = Array.from(dataTransfer?.types || []);
  return types.includes('Files') || types.includes(internalFilePathMime)
    || (document.body.classList.contains('file-browser-dragging') && types.includes('text/plain'))
    || (isVisualTest && types.includes(dropTestMime));
}

function droppedFilePaths(dataTransfer) {
  if (isVisualTest && Array.from(dataTransfer?.types || []).includes(dropTestMime)) {
    try {
      const testPaths = JSON.parse(dataTransfer.getData(dropTestMime));
      return Array.isArray(testPaths) ? testPaths.filter((item) => typeof item === 'string' && item.length > 0) : [];
    } catch {
      return [];
    }
  }

  const types = Array.from(dataTransfer?.types || []);
  if (types.includes(internalFilePathMime)
    || (document.body.classList.contains('file-browser-dragging') && types.includes('text/plain'))) {
    const payload = dataTransfer.getData(internalFilePathMime) || dataTransfer.getData('text/plain');
    // A multi-selection drag carries one path per line.
    return typeof payload === 'string'
      ? payload.split('\n').map((item) => item.trim()).filter(Boolean)
      : [];
  }

  return Array.from(dataTransfer?.files || []).flatMap((file) => {
    try {
      const filePath = window.filesApi.getPathForFile(file);
      return typeof filePath === 'string' && filePath.length > 0 ? [filePath] : [];
    } catch {
      return [];
    }
  });
}

function setFileDropTarget(active) {
  document.querySelector('.terminal-panel').classList.toggle('is-file-drop-target', active);
  if (active) document.body.dataset.dropTargetObserved = 'true';
}

function clearFileDropTarget() {
  fileDragDepth = 0;
  setFileDropTarget(false);
  document.body.dataset.dropIndicatorCleared = 'true';
  document.body.classList.remove('file-browser-dragging');
  document.querySelectorAll('.file-row.is-dragging').forEach((row) => row.classList.remove('is-dragging'));
}

function insertDroppedPaths(paths, source = 'external') {
  const session = window.tabsApi.activeSession();
  if (!session?.online || paths.length === 0) return false;
  const payload = `${paths.map(quoteShellPath).join(' ')} `;
  window.terminalApi.write(window.tabsApi.activeSessionId, payload);
  const datasetPrefix = source === 'browser' ? 'panelDrop' : 'drop';
  document.body.dataset[`${datasetPrefix}PathCount`] = String(paths.length);
  document.body.dataset[`${datasetPrefix}SessionId`] = window.tabsApi.activeSessionId;
  document.body.dataset[`${datasetPrefix}QuotedPayload`] = payload;
  session.terminal.focus();
  return true;
}

function initializeFileDrop() {
  const target = document.querySelector('.terminal-surface');
  document.body.dataset.dropPathApiSupported = String(window.filesApi.pathForDropSupported === true);

  target.addEventListener('dragenter', (event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    fileDragDepth += 1;
    setFileDropTarget(true);
  });

  target.addEventListener('dragover', (event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setFileDropTarget(true);
  });

  target.addEventListener('dragleave', () => {
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0) setFileDropTarget(false);
  });

  target.addEventListener('drop', (event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const transferTypes = Array.from(event.dataTransfer?.types || []);
    const fromFileBrowser = transferTypes.includes(internalFilePathMime)
      || (document.body.classList.contains('file-browser-dragging') && transferTypes.includes('text/plain'));
    const paths = droppedFilePaths(event.dataTransfer);
    clearFileDropTarget();
    insertDroppedPaths(paths, fromFileBrowser ? 'browser' : 'external');
  });

  document.addEventListener('dragend', clearFileDropTarget);
  window.addEventListener('blur', clearFileDropTarget);
}

function removeBootListeners() {
  document.removeEventListener('keydown', handleBootInput, true);
  document.getElementById('bootOverlay').removeEventListener('click', handleBootClick);
}

function finishBoot() {
  if (!bootActive) return;
  bootActive = false;
  clearTimeout(bootTimer);
  removeBootListeners();
  document.body.classList.remove('booting');
  document.body.classList.add('boot-complete');
  document.getElementById('bootOverlay').hidden = true;
  focusTerminal();
}

function handleBootInput(event) {
  if (!bootActive) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  finishBoot();
}

function handleBootClick(event) {
  if (event.target.closest('#skipBootAlways')) {
    writeSetting(storageKeys.skipBoot, true);
  }
  finishBoot();
}

function initializeBoot() {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (isSmokeTest || reduceMotion || readSetting(storageKeys.skipBoot)) {
    document.body.classList.remove('booting');
    document.body.classList.add('boot-complete');
    document.getElementById('bootOverlay').hidden = true;
    return;
  }

  bootActive = true;
  document.addEventListener('keydown', handleBootInput, true);
  document.getElementById('bootOverlay').addEventListener('click', handleBootClick);
  bootTimer = setTimeout(finishBoot, 1_450);
}

function updateScanlines(enabled) {
  document.body.dataset.scanlinesToggleCount = String((Number(document.body.dataset.scanlinesToggleCount) || 0) + 1);
  document.body.classList.toggle('scanlines-on', enabled);
  document.getElementById('scanlinesState').textContent = enabled ? 'ON' : 'OFF';
  const toggle = document.getElementById('scanlinesToggle');
  toggle.setAttribute('aria-pressed', String(enabled));
  toggle.classList.toggle('is-on', enabled);
  writeSetting(storageKeys.scanlines, enabled);
}

function toggleScanlines() {
  updateScanlines(!document.body.classList.contains('scanlines-on'));
  focusTerminal();
}

const keyClearTimers = new Map();

function setKeyVisualPressed(code, pressed) {
  const keyElement = document.querySelector(`#onscreenKeyboard [data-code="${code}"]`);
  if (keyElement) keyElement.classList.toggle('is-pressed', pressed);
}

function clearAllKeyVisuals() {
  for (const timer of keyClearTimers.values()) clearTimeout(timer);
  keyClearTimers.clear();
  document.querySelectorAll('#onscreenKeyboard .kb-key.is-pressed').forEach((keyElement) => {
    keyElement.classList.remove('is-pressed');
  });
}

// Purely visual — never reads event.key/preventDefault/stopPropagation, so it
// can't intercept or alter a single keystroke elsewhere in the app. macOS
// can drop the keyup for a key chorded with ⌘ (the app never sees it), so
// every lit key also gets a ~1s safety-net timer as a second way to clear.
function handleKeyboardVisualizerKeydown(event) {
  if (!document.body.classList.contains('keyboard-on') || !event.code) return;
  setKeyVisualPressed(event.code, true);
  clearTimeout(keyClearTimers.get(event.code));
  keyClearTimers.set(event.code, setTimeout(() => {
    setKeyVisualPressed(event.code, false);
    keyClearTimers.delete(event.code);
  }, 1_000));
}

function handleKeyboardVisualizerKeyup(event) {
  if (!event.code) return;
  clearTimeout(keyClearTimers.get(event.code));
  keyClearTimers.delete(event.code);
  setKeyVisualPressed(event.code, false);
}

function updateKeyboard(enabled) {
  document.body.dataset.keyboardToggleCount = String((Number(document.body.dataset.keyboardToggleCount) || 0) + 1);
  document.body.classList.toggle('keyboard-on', enabled);
  document.getElementById('onscreenKeyboard').hidden = !enabled;
  document.getElementById('onscreenKeyboard').setAttribute('aria-hidden', String(!enabled));
  document.getElementById('keyboardState').textContent = enabled ? 'ON' : 'OFF';
  const toggle = document.getElementById('keyboardToggle');
  toggle.setAttribute('aria-pressed', String(enabled));
  toggle.setAttribute('aria-expanded', String(enabled));
  toggle.classList.toggle('is-on', enabled);
  writeSetting(storageKeys.keyboard, enabled);
  if (!enabled) clearAllKeyVisuals();
  // The footer's grid row height changes (40px <-> auto), which reshapes the
  // terminal panel beneath it — refit explicitly rather than trust the pane
  // ResizeObserver to catch a grid-track change on the very next frame.
  fitActiveTerminal();
}

function toggleKeyboard() {
  updateKeyboard(!document.body.classList.contains('keyboard-on'));
  focusTerminal();
}

function recordSystemVisibilityState(visible) {
  document.body.dataset.dataVisibilityState = visible ? 'system-visible' : 'system-hidden';
  if (!isVisualTest) return;

  const visited = new Set((document.body.dataset.dataVisibilityStates || '').split(',').filter(Boolean));
  visited.add(document.body.dataset.dataVisibilityState);
  document.body.dataset.dataVisibilityStates = [...visited].join(',');

  requestAnimationFrame(() => requestAnimationFrame(() => {
    const samples = JSON.parse(document.body.dataset.dataVisibilityGeometry || '{}');
    samples[document.body.dataset.dataVisibilityState] = {
      panelVisible: getComputedStyle(document.getElementById('telemetryPanel')).display !== 'none',
      systemVisible: getComputedStyle(document.getElementById('systemGroup')).display !== 'none',
      terminalWidth: document.querySelector('.terminal-panel').getBoundingClientRect().width,
      terminalScreenWidth: document.querySelector('.terminal-tab-view:not([hidden]) .terminal-instance.is-active-pane .xterm-screen')?.getBoundingClientRect().width || 0,
      visibleProcessCount: [...document.querySelectorAll('#processList .process-row')]
        .filter((row) => row.getClientRects().length > 0).length
    };
    document.body.dataset.dataVisibilityGeometry = JSON.stringify(samples);
  }));
}

function setSystemGroupVisible(visible) {
  document.body.classList.toggle('system-group-hidden', !visible);
  document.body.classList.toggle('telemetry-panel-hidden', !visible);
  const button = document.getElementById('systemGroupToggle');
  const state = document.getElementById('systemGroupState');
  button.classList.toggle('is-on', visible);
  button.setAttribute('aria-pressed', String(visible));
  state.textContent = visible ? 'ON' : 'OFF';
  document.body.dataset.systemToggleCount = String((Number(document.body.dataset.systemToggleCount) || 0) + 1);
  recordSystemVisibilityState(visible);
  // Showing the telemetry column shrinks the space the side panels may occupy,
  // so let their resizers re-clamp a stored width that no longer fits.
  window.dispatchEvent(new Event('resize'));
  focusTerminal();
}

function toggleSystemGroup() {
  setSystemGroupVisible(document.body.classList.contains('system-group-hidden'));
}

function initializeControls() {
  updateScanlines(readSetting(storageKeys.scanlines));
  updateSound(soundEnabled, false);
  updateKeyboard(readSetting(storageKeys.keyboard));
  document.getElementById('scanlinesToggle').addEventListener('click', toggleScanlines);
  document.getElementById('soundToggle').addEventListener('click', toggleSound);
  document.getElementById('keyboardToggle').addEventListener('click', toggleKeyboard);
  document.getElementById('systemGroupToggle').addEventListener('click', toggleSystemGroup);
  document.addEventListener('keydown', handleKeyboardVisualizerKeydown, true);
  document.addEventListener('keyup', handleKeyboardVisualizerKeyup, true);
  window.addEventListener('blur', clearAllKeyVisuals);
  initializeProcessSort();
  initializeProcessView();
  initializeTerminalSearch();
  initializePasteWarning();
  recordSystemVisibilityState(!document.body.classList.contains('system-group-hidden'));
  updateClock();
  const clockTimer = setInterval(updateClock, 1_000);
  window.addEventListener('beforeunload', () => clearInterval(clockTimer), { once: true });

  document.addEventListener('keydown', handleFileBrowserKeydown, true);

  // Skróty FILES rejestrują się przed globalnymi: ten sam ⌘F należy do panelu
  // FILES, gdy fokus jest w nim, a w pozostałych przypadkach do wyszukiwania
  // w terminalu (pierwsza pasująca akcja w kolejności rejestracji wygrywa).
  registerFileBrowserActions();
  registerShortcutActions();
  document.addEventListener('keydown', (event) => {
    if (bootActive) return;
    window.actionsApi.handleKeydown(event);
  }, true);
}

// Globalne skróty ⌘ (⌃ poza macOS) - definicje do rejestru window.actionsApi
// (actions.js). Klawisze bez zmian względem poprzedniego, rozproszonego handlera.
function registerShortcutActions() {
  const { register } = window.actionsApi;
  // ⌘F/⌘K nie mogą kraść zwykłego pisania w polach tekstowych poza terminalem
  // (rename TTY/pliku, motywy); własna textarea xterm jest wyjątkiem.
  const notTypingInForeignInput = () => !isTypingInForeignInput();
  const focusPane = (direction) => () => {
    // Hidden panes report zero-size rects, which breaks the geometric
    // scoring - leave zoom before it runs, not after.
    if (getZoomedSessionId()) exitPaneZoom();
    focusPaneInDirection(direction);
  };
  const split = (direction) => () => {
    splitActivePane(direction).catch((error) => console.error('Pane split failed:', error));
  };

  // ⌥⌘strzałki chodzą po siatce paneów bieżącego taba.
  register({ id: 'pane.focus-left', title: 'Pane: fokus w lewo', defaultKeys: ['Mod+Alt+ArrowLeft'], run: focusPane('left') });
  register({ id: 'pane.focus-right', title: 'Pane: fokus w prawo', defaultKeys: ['Mod+Alt+ArrowRight'], run: focusPane('right') });
  register({ id: 'pane.focus-up', title: 'Pane: fokus w górę', defaultKeys: ['Mod+Alt+ArrowUp'], run: focusPane('up') });
  register({ id: 'pane.focus-down', title: 'Pane: fokus w dół', defaultKeys: ['Mod+Alt+ArrowDown'], run: focusPane('down') });
  // ⇧⌘⏎ - tymczasowy zoom panelu na cały tab, jak w iTerm2.
  register({ id: 'pane.zoom', title: 'Pane: zoom na cały tab', defaultKeys: ['Mod+Shift+Enter'], run: toggleActivePaneZoom });
  // ⌘F należy do FILES, gdy panel ma fokus (file-browser.js); wszędzie indziej
  // - a to zdecydowanie częstszy przypadek, bo terminal trzyma fokus DOM nawet
  // przy otwartym FILES - ⌘F otwiera wyszukiwanie w terminalu, jak w iTerm2.
  register({
    id: 'terminal.search',
    title: 'Terminal: szukaj',
    defaultKeys: ['Mod+KeyF'],
    when: notTypingInForeignInput,
    run: openTerminalSearch
  });
  // ⌘K czyści scrollback aktywnego panelu, jak w iTerm2.
  register({
    id: 'terminal.clear-scrollback',
    title: 'Terminal: wyczyść scrollback',
    defaultKeys: ['Mod+KeyK'],
    when: notTypingInForeignInput,
    run: () => window.tabsApi.activeSession()?.terminal.clear()
  });
  // ⌘D dzieli obok siebie, ⇧⌘D układa jeden pod drugim - jak w iTerm2.
  register({ id: 'pane.split-right', title: 'Pane: podziel obok siebie', defaultKeys: ['Mod+KeyD'], run: split('row') });
  register({ id: 'pane.split-down', title: 'Pane: podziel jeden pod drugim', defaultKeys: ['Mod+Shift+KeyD'], run: split('column') });
  register({ id: 'pane.close', title: 'Pane: zamknij', defaultKeys: ['Mod+Shift+KeyW'], run: closeActivePane });
  register({ id: 'view.toggle-scanlines', title: 'Widok: scanlines', defaultKeys: ['Mod+Shift+KeyL'], run: toggleScanlines });
  register({ id: 'view.toggle-sound', title: 'Widok: dźwięk', defaultKeys: ['Mod+Shift+KeyS'], run: toggleSound });
  register({ id: 'view.toggle-keyboard', title: 'Widok: klawiatura ekranowa', defaultKeys: ['Mod+Shift+KeyK'], run: toggleKeyboard });
  register({
    id: 'files.toggle-dotfiles',
    title: 'FILES: pliki ukryte',
    defaultKeys: ['Mod+Shift+Period'],
    when: () => !document.getElementById('filesPanel').hidden,
    run: toggleDotfiles
  });
  register({ id: 'view.toggle-system', title: 'Widok: panel SYSTEM', defaultKeys: ['Mod+Digit1'], run: toggleSystemGroup });
  register({
    id: 'view.toggle-files',
    title: 'Widok: panel FILES',
    defaultKeys: ['Mod+Digit2'],
    run: () => document.getElementById('filesGroupToggle').click()
  });
  register({
    id: 'view.toggle-assistant',
    title: 'Widok: panel AI',
    defaultKeys: ['Mod+Digit3'],
    run: () => document.getElementById('assistantToggle').click()
  });
  register({
    id: 'terminal.new-tab',
    title: 'Terminal: nowy tab',
    defaultKeys: ['Mod+KeyT'],
    run: () => {
      if (window.tabsApi.sessions.size > 0) createTerminalSession();
    }
  });
}

function updateTerminalMetadata(updates) {
  if (!Array.isArray(updates)) return;
  updates.forEach((metadata) => {
    const session = window.tabsApi.sessions.get(metadata?.sessionId);
    if (!session) return;
    const context = typeof metadata.label === 'string' && metadata.label ? metadata.label : '~';
    if (typeof metadata.idle === 'boolean') session.foregroundBusy = !metadata.idle;
    session.processAgent = metadata.agentName;
    if (metadata.shellIdle) session.titleAgent = null;
    session.autoContext = context;
    session.autoTitle = metadata.idle ? metadata.cwd || metadata.command || context : metadata.command || context;
    session.runningSsh = metadata.processName === 'ssh';
    if (shouldPersistTerminalCwd(session, metadata)) {
      session.lastCwd = persistableTerminalCwd(metadata);
      window.tabsApi.scheduleSave();
    }
    renderTerminalTabLabel(session);
    if (window.tabsApi.tabs.get(session.tabId)?.activePaneId === session.id) {
      session.tab.dataset.processName = metadata.processName || '';
    }
    if (metadata.processName === 'top') document.body.dataset.ttyTopObserved = 'true';
    if (metadata.completedCommand) handleCommandCompleted(session, metadata.completedCommand);
  });
}

// Only worth a badge if the user isn't already looking at it — main reports
// every foreground->idle transition regardless of focus, so the "was this
// active" call is made here, where tabsApi.activeSessionId is known.
function handleCommandCompleted(session, completedCommand) {
  if (session.id === window.tabsApi.activeSessionId) return;
  session.completedCommandBadge = true;
  renderTabLabel(session.tabId);
  document.body.dataset.commandCompletedCount = String((Number(document.body.dataset.commandCompletedCount) || 0) + 1);
  playCommandCompleteSound();
  console.info(`Background command finished in ${paneLabel(session)}: ${completedCommand.name} (${Math.round(completedCommand.durationMs / 1000)}s)`);
}

const MAX_WEBGL_PANES = 8;

function refreshRenderer(session) {
  fitSession(session);
  session.terminal.refresh(0, session.terminal.rows - 1);
}

function releaseWebglAddon(session) {
  // xterm detaches its canvas on dispose but leaves context reclamation to GC.
  const context = session.webglContext;
  session.webglAddon.dispose();
  session.webglAddon = null;
  session.webglContext = null;
  if (context && !context.isContextLost()) context.getExtension('WEBGL_lose_context')?.loseContext();
  refreshRenderer(session);
}

function loadWebglAddon(session) {
  const addon = new WebglAddon.WebglAddon();
  try {
    addon.onContextLoss(() => {
      if (session.webglAddon !== addon) return;
      session.webglDisabled = true;
      session.webglContextLost = true;
      releaseWebglAddon(session);
    });
    session.terminal.loadAddon(addon);
    session.webglAddon = addon;
    session.webglContext = [...session.container.querySelectorAll('.xterm-screen > canvas')]
      .map(canvas => canvas.getContext('webgl2')).find(Boolean);
  } catch (error) {
    addon.dispose();
    session.webglDisabled = true;
    console.warn('WebGL terminal renderer unavailable:', error);
  }
  refreshRenderer(session);
}

// A clipboard write from OSC 52 happens with no user gesture behind it and
// leaves no trace on screen — the whole point is that a yank two ssh hops
// away just silently works. Flashing the byte count in the terminal heading
// is the cheap version of "you can see when a remote host touched your
// clipboard", and it doubles as the only feedback when a write is refused.
let clipboardToastTimer = null;
// Bumped on every successful write — the smoke test polls it to tell "the
// escape round-tripped" apart from "nothing happened yet".
let clipboardWriteCount = 0;

function showClipboardToast(message, tone = 'ok') {
  const toast = document.getElementById('clipboardToast');
  if (!toast) return;
  toast.textContent = message;
  toast.dataset.tone = tone;
  toast.hidden = false;
  clearTimeout(clipboardToastTimer);
  clipboardToastTimer = setTimeout(() => {
    toast.hidden = true;
  }, CLIPBOARD_TOAST_MS);
}

async function handleOsc52Clipboard(data) {
  const parsed = parseOsc52Clipboard(data);
  if (!parsed) return;
  if (parsed.kind === 'read') {
    // Refused on purpose — see osc52-clipboard.js. Said out loud rather than
    // dropped, because from the remote program's side this looks like a hang.
    showClipboardToast('ODCZYT SCHOWKA ODRZUCONY', 'warn');
    return;
  }
  if (window.themeApi?.get().clipboardWrite === false) {
    showClipboardToast('SCHOWEK OSC 52 WYŁĄCZONY', 'warn');
    return;
  }

  const result = await window.clipboardApi?.write(parsed.text);
  if (result?.status === 'ok') {
    clipboardWriteCount += 1;
    showClipboardToast(`SCHOWEK ← ${result.bytes} B`);
  }
  else if (result?.status === 'blocked') showClipboardToast('SCHOWEK ZABLOKOWANY PRZEZ PRZEGLĄDARKĘ', 'warn');
  else showClipboardToast('ZAPIS DO SCHOWKA ODRZUCONY', 'warn');
}

// Second leg of the smoke test: have the shell emit a real OSC 52 sequence
// down the pty and wait for it to come back out the other end as a clipboard
// write. Everything in between — xterm's OSC parser, the handler above, the
// IPC hop — is exercised for real; main then checks whether the bytes landed
// on the actual system clipboard (see terminal:smoke-result).
const SMOKE_CLIPBOARD_BASE64 = 'RURFWF9PU0M1Ml9PSw=='; // "EDEX_OSC52_OK"
// Zrównany z budżetem smoke-test.js (15 s, 1 s zapasu na IPC z diagnostyką).
const SMOKE_CLIPBOARD_TIMEOUT_MS = 14_000;

function smokeDiagnostics(stage, reason) {
  return { stage, reason, smokeOutputTail: smokeOutput.slice(-400) };
}

function runSmokeClipboardCheck(sessionId) {
  const before = clipboardWriteCount;
  window.terminalApi.write(sessionId, `printf '\\033]7501;waiting\\a\\033]52;c;${SMOKE_CLIPBOARD_BASE64}\\a'\r`);
  const deadline = Date.now() + SMOKE_CLIPBOARD_TIMEOUT_MS;
  const poll = () => {
    if (clipboardWriteCount > before && document.querySelector('.tty-tab .agent-status[data-state="waiting"]')) {
      window.terminalApi.reportSmokeResult(true, smokeDiagnostics('osc52', 'ok'));
      return;
    }
    if (Date.now() > deadline) {
      window.terminalApi.reportSmokeResult(false, smokeDiagnostics('osc52', 'clipboard_timeout'));
      return;
    }
    setTimeout(poll, 100);
  };
  poll();
}

function initializeTerminalClipboard(container, terminal) {
  // Capture before xterm can alter the selection or send a mouse report to
  // vim/tmux. Without a selection, keep the application's normal mouse handling.
  for (const type of ['mousedown', 'mouseup']) {
    container.addEventListener(type, (event) => {
      if (event.button !== 2 || !terminal.hasSelection()) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }
  container.addEventListener('contextmenu', async (event) => {
    const text = terminal.getSelection();
    if (!text) return;
    event.preventDefault();
    event.stopPropagation();
    // Explicit user copying is independent of the remote OSC 52 preference.
    // Keep the selection, including whitespace and newlines, exactly as xterm
    // returns it. This path never pastes or writes anything to the shell.
    try {
      const result = await window.clipboardApi?.write(text);
      if (result?.status === 'ok') showClipboardToast(`SKOPIOWANO DO SCHOWKA ← ${result.bytes} B`);
      else if (result?.status === 'blocked') showClipboardToast('SCHOWEK ZABLOKOWANY PRZEZ PRZEGLĄDARKĘ', 'warn');
      else showClipboardToast('ZAPIS DO SCHOWKA ODRZUCONY', 'warn');
    } catch {
      showClipboardToast('NIE UDAŁO SIĘ SKOPIOWAĆ DO SCHOWKA', 'warn');
    }
  }, true);
}

async function createTerminalSession({
  tabId = null,
  splitFrom = null,
  direction = 'row',
  initialCwd = null,
  manualName = null,
  sshAlias = null,
  restoring = false,
  activate = true
} = {}) {
  if (window.tabsApi.switching && !restoring) return null;
  if (window.tabsApi.sessions.size >= window.tabsApi.MAX_SESSIONS) {
    window.tabsApi.activeSession()?.terminal.write(`\r\n[TTY LIMIT: ${window.tabsApi.MAX_SESSIONS}]\r\n`);
    return null;
  }

  const sessionNumber = window.tabsApi.allocateSessionNumber();
  if (sessionNumber === null) return null;
  const sessionId = `tty-${String(sessionNumber).padStart(2, '0')}`;
  const label = `TTY ${String(sessionNumber).padStart(2, '0')}`;
  const origin = splitFrom ? window.tabsApi.sessions.get(splitFrom) : null;
  const tab = origin ? window.tabsApi.tabs.get(origin.tabId) : (tabId && window.tabsApi.tabs.get(tabId)) || window.tabsApi.createTab();
  if (!tab) return null;

  const container = document.createElement('div');
  container.className = 'terminal-instance';
  container.id = `${sessionId}-panel`;
  container.dataset.sessionId = sessionId;
  container.style.flex = '1 1 0';
  container.setAttribute('role', 'group');
  container.setAttribute('aria-label', `${label}, terminal zsh`);
  if (origin) splitPaneContainer(origin.container, container, direction);
  else tab.view.append(container);

  const appearance = window.themeApi?.appearance() || {};
  const terminal = new Terminal({
    // SearchAddon's match highlighting uses registerDecoration, which xterm
    // gates behind this flag as a "proposed" (not yet stabilized) API.
    allowProposedApi: true,
    cursorBlink: true,
    convertEol: false,
    fontFamily: appearance.fontFamily || '"Monaspace Neon NF", "SF Mono", Menlo, monospace',
    fontSize: appearance.fontSize || 12,
    fontWeight: '400',
    letterSpacing: 0.2,
    lineHeight: 1.16,
    scrollback: appearance.scrollback || 10_000,
    theme: themedTerminalPalette(appearance)
  });

  // OSC 7 (ESC ]7;file://host/path BEL) is how a shell prompt hook reports
  // its cwd — the only source of truth on win32, where there's no /proc or
  // lsof to poll (see terminal-metadata.js). main.js/server's own state for
  // this session stops trusting its lookup-based cwd the moment one of
  // these arrives (see collectTerminalMetadata), so this always wins once
  // the resources/*.ps1 prompt wrapper is active.
  terminal.parser.registerOscHandler(7, (data) => {
    const cwd = parseOsc7Cwd(data);
    if (cwd) {
      // OSC 7 pochodzi z outputu terminala (może go wysłać dowolny plik lub zdalny host),
      // więc służy wyłącznie do aktualizacji etykiety/UI — nigdy do persystencji lastCwd.
      window.terminalApi.reportCwd(sessionId, cwd);
    }
    return true;
  });

  // OSC 52 (ESC ]52;c;<base64> BEL) — the clipboard path that survives being
  // nested inside ssh, because the escape travels back over the pty to
  // whichever emulator is actually drawing the screen. Terminal.app ignores
  // it entirely, which is what sent this feature request here in the first
  // place. Returning true claims the sequence either way, so a refused read
  // query never falls through to some other handler.
  terminal.parser.registerOscHandler(52, (data) => {
    handleOsc52Clipboard(data);
    return true;
  });

  const fitAddon = new FitAddon.FitAddon();
  terminal.loadAddon(fitAddon);
  const searchAddon = new SearchAddon.SearchAddon();
  terminal.loadAddon(searchAddon);
  // CSP locks connect-src down to 'none', so the renderer can't open anything
  // itself — hand the URL to main over the same validated (http/https-only,
  // trusted-sender) channel the assistant's source citations already use.
  terminal.loadAddon(new WebLinksAddon.WebLinksAddon((_event, uri) => {
    window.assistantApi.openSource(uri).catch((error) => console.warn('Failed to open link:', error));
  }));
  terminal.open(container);
  initializeTerminalClipboard(container, terminal);
  fitAddon.fit();
  const session = {
    id: sessionId,
    tabId: tab.id,
    terminal,
    fitAddon,
    searchAddon,
    webglAddon: null,
    container,
    tab: tab.button,
    autoContext: '~',
    autoTitle: '~',
    manualName: typeof manualName === 'string' && manualName.trim() ? manualName.trim().slice(0, 24) : null,
    sshAlias: typeof sshAlias === 'string' && sshAlias ? sshAlias : null,
    runningSsh: false,
    lastCwd: typeof initialCwd === 'string' && initialCwd.trim() ? initialCwd.trim() : null,
    closing: false,
    online: false,
    failed: false,
    completedCommandBadge: false
  };
  const trackAgent = window.agentStatusApi.createAgentTracker();
  const updateAgent = (channel, payload) => {
    const state = trackAgent(channel, payload);
    if ((session.agentState || null) !== state) {
      session.agentState = state;
      renderTabLabel(tab.id);
    }
  };
  terminal.onTitleChange((title) => {
    session.titleAgent = window.titleAgent(title);
    updateAgent('title', title);
    renderTabLabel(tab.id);
  });
  for (const channel of [9, 777, 7501]) {
    terminal.parser.registerOscHandler(channel, (payload) => {
      updateAgent(channel, payload);
      return true;
    });
  }
  window.tabsApi.addSession(session);
  searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
    if (getTerminalSearchSessionId() === sessionId) updateTerminalSearchCount(resultIndex, resultCount);
  });
  fitActiveTerminal();
  paneResizeObserver.observe(container);
  container.addEventListener('pointerdown', () => {
    if (window.tabsApi.activeSessionId !== sessionId) window.tabsApi.switchSession(sessionId);
  }, true);
  terminal.textarea?.addEventListener('focus', () => {
    if (window.tabsApi.activeSessionId !== sessionId) window.tabsApi.switchSession(sessionId);
  });
  renderTabLabel(tab.id);
  terminal.onData((data) => {
    playInputSound(data);
    window.terminalApi.write(sessionId, data);
  });
  terminal.onResize(({ cols, rows }) => window.terminalApi.resize(sessionId, cols, rows));
  if (activate) window.tabsApi.switchSession(sessionId);
  else if (!tab.activePaneId) tab.activePaneId = sessionId;

  try {
    const visibleFallback = !activate ? window.tabsApi.activeSession()?.terminal : null;
    const startOptions = {
      cols: !activate && visibleFallback ? visibleFallback.cols : terminal.cols,
      rows: !activate && visibleFallback ? visibleFallback.rows : terminal.rows
    };
    if (session.lastCwd) startOptions.cwd = session.lastCwd;
    const startResult = await window.terminalApi.start(sessionId, startOptions);
    if (window.tabsApi.sessions.get(sessionId) !== session) {
      // Sesja została zamknięta w trakcie startu PTY — zamknij proces w main i nie ożywiaj jej.
      window.terminalApi.close(sessionId);
      return null;
    }
    session.online = true;
    if (startResult?.shellName) {
      const shellLabel = document.getElementById('terminalShellLabel');
      if (shellLabel) shellLabel.textContent = `INTERACTIVE ${startResult.shellName}`;
    }
    if (activate) {
      window.terminalApi.setActive(sessionId);
      window.tabsApi.updateShellStatus();
      focusTerminal();
    }
    window.tabsApi.saveNow();
    if (isSmokeTest && sessionNumber === 1) {
      // Rozbijamy literał markera, żeby lokalne echo TTY nie dawało fałszywego trafienia przed wykonaniem polecenia.
      const markerPrefix = smokeMarker.slice(0, 11);
      const markerSuffix = smokeMarker.slice(11);
      window.terminalApi.write(sessionId, `command -v ai >/dev/null && command -v search >/dev/null && printf '%s%s\\n' '${markerPrefix}' '${markerSuffix}'\r`);
    } else if (isVisualTest) {
      window.terminalApi.write(sessionId, "clear; printf 'PTY LINK VERIFIED / ZSH READY\\n'\r");
    }
  } catch (error) {
    if (window.tabsApi.sessions.get(sessionId) !== session) return null;
    session.failed = true;
    terminal.write(`\r\n[ZSH START FAILED: ${error.message}]\r\n`);
    window.tabsApi.updateShellStatus();
    if (isSmokeTest && !smokeCompleted) {
      window.terminalApi.reportSmokeResult(false, smokeDiagnostics('pty_start', error?.message || 'start_failed'));
    }
  }
  return session;
}

async function initializeTerminal() {
  const appearance = window.themeApi?.appearance();
  if (appearance?.signalMode) await document.fonts.load(`${appearance.fontSize}px "Geist Mono"`);
  await document.fonts.ready;

  window.terminalApi.onData(({ sessionId, data }) => {
    const session = window.tabsApi.sessions.get(sessionId);
    if (!session || typeof data !== 'string') return;
    session.terminal.write(data);

    if (isVisualTest) {
      dropTestOutput = `${dropTestOutput}${data}`.slice(-2_048);
      if (dropTestOutput.includes(dropTestMarker)) document.body.dataset.dropShellVerified = 'true';
      if (dropTestOutput.includes(panelDropTestMarker)) document.body.dataset.panelDropShellVerified = 'true';
    }

    if (isSmokeTest && sessionId === 'tty-01' && !smokeCompleted) {
      smokeOutput += data;
      if (smokeOutput.includes(smokeMarker)) {
        smokeCompleted = true;
        runSmokeClipboardCheck(sessionId);
      }
    }
  });

  window.terminalApi.onMetadata(updateTerminalMetadata);

  window.tabsApi.onDisposeSession((session) => {
    if (session.webglAddon) releaseWebglAddon(session);
    paneResizeObserver.unobserve(session.container);
    if (getPasteWarningSessionId() === session.id) hidePasteWarning({ refocusTerminal: false });
  });

  // Wynik smoke testu: pierwsze wyjście PTY przed ukończeniem testu = porażka.
  window.terminalApi.onExit(({ sessionId }) => window.tabsApi.handleExit(sessionId, {
    stopAfterRemoval: () => {
      if (!isSmokeTest || smokeCompleted) return false;
      smokeCompleted = true;
      window.terminalApi.reportSmokeResult(false, smokeDiagnostics('pty_exit', 'exited_before_marker'));
      return true;
    }
  }));

  const resizeObserver = new ResizeObserver(() => fitActiveTerminal());
  resizeObserver.observe(document.querySelector('.terminal-surface'));
  window.addEventListener('beforeunload', () => {
    window.tabsApi.saveNow();
    window.tabsApi.beginShutdown();
    resizeObserver.disconnect();
    paneResizeObserver.disconnect();
  }, { once: true });

  const restored = await window.tabsApi.restoreWorkspace();

  if (!restored) await createTerminalSession();
}

async function initializeAppVersion() {
  try {
    const version = await window.appApi.getVersion();
    if (typeof version !== 'string' || !version.trim()) return;
    const label = document.getElementById('appVersion');
    label.textContent = `v${version}`;
    label.title = `EBARTNET-UI ${version}`;
    label.setAttribute('aria-label', `Wersja aplikacji: ${version}`);
    label.hidden = false;
  } catch (error) {
    console.warn('App version unavailable:', error);
  }
}

initializeAppVersion();
applyPlatformShortcutGlyphs();
initializeAudio();
initializeBoot();
initializeControls();
initializeTTYContextMenu();
initializeFileBrowser();
initializeFileDrop();
// Re-apply on every appearance change, and once fonts are ready so xterm
// measures the real glyph widths instead of the fallback face.
window.themeApi?.onChange((appearance) => {
  applyTerminalAppearance(appearance);
  if (appearance.signalMode) {
    document.fonts.load(`${appearance.fontSize}px "Geist Mono"`).then(() => applyTerminalAppearance()).catch(console.error);
  }
});
document.fonts?.ready?.then(() => applyTerminalAppearance()).catch(() => {});

// Hooks used only by the automated file-manager check (EDEX_FILES_TEST).
if (testMode === 'files') {
  window.__edexBrowse = (directoryPath) => browseDirectory(directoryPath);
  window.__edexTerminalOptions = () => {
    const session = window.tabsApi.activeSession();
    if (!session) return {};
    return {
      fontFamily: session.terminal.options.fontFamily,
      fontSize: session.terminal.options.fontSize,
      foreground: session.terminal.options.theme?.foreground
    };
  };
  window.__edexNewFolder = (name) => {
    const parent = currentDirectoryPath();
    if (!parent) return;
    runFileOperation('TWORZENIE FOLDERU…', () => window.filesApi.makeDirectory(parent, name));
  };
}
initializeMonitoring();
initializeTerminal().catch((error) => {
  document.getElementById('shellStatus').dataset.state = 'offline';
  document.getElementById('shellStatusText').textContent = 'LINK FAILED';
  console.error('Terminal initialization failed:', error);
  if (isSmokeTest && !smokeCompleted) {
    smokeCompleted = true;
    window.terminalApi.reportSmokeResult(false, smokeDiagnostics('init', error?.message || 'init_failed'));
  }
});
