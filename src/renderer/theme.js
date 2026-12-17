'use strict';

/* exported
  DEFAULT_THEME, FONT_SIZES, HUD_ACCENTS, NERD_FALLBACK, SCROLLBACK_SIZES, TERMINAL_COLORS,
  TERMINAL_FONTS, THEME_STORAGE_KEY, accentById, applyHudTokens, applyTheme, currentTheme,
  listeners, normalizeTheme, readStoredTheme, saveTheme, terminalAppearance, terminalColorById,
  terminalFontById
*/

// Appearance is deliberately data-driven. The same JSON shape is accepted in
// config.json and userData/themes/*.json; this module only maps validated values
// to CSS custom properties and xterm options. No remote fonts or stylesheets.
const THEME_STORAGE_KEY = 'edex-ui-bk.theme.v1';
const isDesktop = window.location?.protocol === 'file:';

const HUD_ACCENTS = [
  { id: 'cyan', label: 'CYAN', swatch: '#00e5ff', tokens: {
    '--cyan': '#00e5ff', '--cyan-bright': '#8ff8ff', '--cyan-dim': '#087f9c',
    '--cyan-rgb': '0 229 255', '--cyan-bright-rgb': '143 248 255', '--cyan-dim-rgb': '8 127 156'
  } },
  { id: 'ice', label: 'ICE / STAL', swatch: '#8fc7e0', tokens: {
    '--cyan': '#8fc7e0', '--cyan-bright': '#d6ecf5', '--cyan-dim': '#4a7d94',
    '--cyan-rgb': '143 199 224', '--cyan-bright-rgb': '214 236 245', '--cyan-dim-rgb': '74 125 148'
  } },
  { id: 'mint', label: 'MINT / FOSFOR', swatch: '#46e5a0', tokens: {
    '--cyan': '#46e5a0', '--cyan-bright': '#9fe8c4', '--cyan-dim': '#1c7f5a',
    '--cyan-rgb': '70 229 160', '--cyan-bright-rgb': '159 232 196', '--cyan-dim-rgb': '28 127 90'
  } },
  { id: 'amber', label: 'AMBER / BURSZTYN', swatch: '#ff9f1c', tokens: {
    '--cyan': '#ffb03c', '--cyan-bright': '#ffd79a', '--cyan-dim': '#a86a10',
    '--cyan-rgb': '255 176 60', '--cyan-bright-rgb': '255 215 154', '--cyan-dim-rgb': '168 106 16'
  } },
  { id: 'violet', label: 'VIOLET / GRID', swatch: '#d580ff', tokens: {
    '--cyan': '#d580ff', '--cyan-bright': '#eab8ff', '--cyan-dim': '#7a3f9c',
    '--cyan-rgb': '213 128 255', '--cyan-bright-rgb': '234 184 255', '--cyan-dim-rgb': '122 63 156'
  } }
];

const TERMINAL_COLORS = [
  { id: 'cyan', label: 'CYJAN', foreground: '#00e5ff', cursor: '#8ff8ff' },
  { id: 'steel', label: 'STALOWY BŁĘKIT', foreground: '#a8c4d4', cursor: '#7fd6e8' },
  { id: 'ice', label: 'LODOWA BIEL', foreground: '#cfe9f0', cursor: '#8ff8ff' },
  { id: 'mint', label: 'MIĘTA', foreground: '#9fe8c4', cursor: '#6fe0a8' },
  { id: 'amber', label: 'BURSZTYN', foreground: '#f0c674', cursor: '#ffd79a' }
];

const NERD_FALLBACK = '"Monaspace Neon NF", "Geist Mono", "SF Mono", Menlo, monospace';
const TERMINAL_FONTS = [
  { id: 'geist', label: 'GEIST MONO', family: `"Geist Mono", ${NERD_FALLBACK}`, note: 'Precyzyjny, spokojny krój interfejsu i kodu' },
  { id: 'neon', label: 'MONASPACE NEON', family: NERD_FALLBACK, note: 'Neo-grotesk, pełne wsparcie Nerd Font' },
  { id: 'argon', label: 'MONASPACE ARGON', family: `"Monaspace Argon", ${NERD_FALLBACK}`, note: 'Humanistyczny, łatwiejszy w dłuższym czytaniu' },
  { id: 'xenon', label: 'MONASPACE XENON', family: `"Monaspace Xenon", ${NERD_FALLBACK}`, note: 'Szeryfowy slab, klimat lat 80.' },
  { id: 'krypton', label: 'MONASPACE KRYPTON', family: `"Monaspace Krypton", ${NERD_FALLBACK}`, note: 'Mechaniczny, kreślarski' },
  { id: 'jetbrains', label: 'JETBRAINS MONO', family: `"JetBrains Mono", ${NERD_FALLBACK}`, note: 'Czytelny, techniczny, z ligaturami' },
  { id: 'fira', label: 'FIRA CODE', family: `"Fira Code", ${NERD_FALLBACK}`, note: 'Węższy i zaokrąglony, z ligaturami' },
  { id: 'plex', label: 'IBM PLEX MONO', family: `"IBM Plex Mono", ${NERD_FALLBACK}`, note: 'Elegancki, lekko humanistyczny' }
];
const FONT_BY_ID = Object.fromEntries(TERMINAL_FONTS.map(font => [font.id, font.family]));
const UI_FONTS = Object.freeze({
  mona: '"Mona Sans", "Chakra Petch", sans-serif',
  chakra: '"Chakra Petch", "Mona Sans", sans-serif',
  orbitron: '"Orbitron", "Chakra Petch", sans-serif'
});
const PROSE_FONTS = Object.freeze({
  mona: UI_FONTS.mona,
  chakra: UI_FONTS.chakra
});
const FONT_SIZES = [11, 12, 13, 14, 15, 16];
const SCROLLBACK_SIZES = [1_000, 10_000, 50_000, 100_000];

// Switching a preset resets design decisions, not personal colours or terminal
// history. Every value can subsequently be changed independently in SETTINGS.
const STYLE_PRESETS = Object.freeze({
  signal: Object.freeze({
    style: 'signal', mode: 'dark', uiFont: 'mona', proseFont: 'mona', displayFont: 'mona',
    codeFont: 'geist', terminalFont: 'geist', uiFontSize: 13, uiFontWeight: 500,
    panelRadius: 14, controlRadius: 9, controlHeight: 32, panelOpacity: 88,
    borderOpacity: 62, glowStrength: 0, labelSpacing: 0, titleSpacing: 0,
    shellPadding: 10, workspaceGap: 10, density: 'comfortable', labelCase: 'original',
    grid: false, brackets: false, vignette: false, scanlines: false
  }),
  next: Object.freeze({
    style: 'next', mode: 'dark', uiFont: 'mona', proseFont: 'mona', displayFont: 'mona',
    codeFont: 'geist', terminalFont: 'geist', uiFontSize: 13, uiFontWeight: 500,
    panelRadius: 12, controlRadius: 7, controlHeight: 28, panelOpacity: 100,
    borderOpacity: 74, glowStrength: 0, labelSpacing: 0, titleSpacing: 0,
    shellPadding: 8, workspaceGap: 8, density: 'compact', labelCase: 'original',
    grid: false, brackets: false, vignette: false, scanlines: false
  })
});

const DEFAULT_THEME = Object.freeze({
  ...STYLE_PRESETS.next,
  accent: 'cyan', terminalColor: 'cyan', terminalFontSize: 12,
  terminalScrollback: 10_000, clipboardWrite: true
});

const CUSTOM_THEME_ID_PREFIX = 'CUSTOM:';
const customAccents = [];
const customTerminalColors = [];
const customPresets = [];
const catalogListeners = new Set();
const listeners = new Set();
let configSaveTimer = null;
let changeVersion = 0;

function accentById(id) {
  return [...HUD_ACCENTS, ...customAccents].find(item => item.id === id) || HUD_ACCENTS[0];
}
function terminalColorById(id) {
  return [...TERMINAL_COLORS, ...customTerminalColors].find(item => item.id === id) || TERMINAL_COLORS[0];
}
function terminalFontById(id) {
  return TERMINAL_FONTS.find(item => item.id === id) || TERMINAL_FONTS.find(item => item.id === 'neon');
}
function isPlausibleId(id, catalog) {
  if (typeof id !== 'string') return false;
  if (catalog.some(item => item.id === id)) return true;
  return id.startsWith(CUSTOM_THEME_ID_PREFIX) && id.length <= 64;
}
function bounded(value, minimum, maximum, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(Math.min(maximum, Math.max(minimum, numeric))) : fallback;
}
function choice(value, choices, fallback) {
  return choices.includes(value) ? value : fallback;
}

function normalizeTheme(value) {
  const source = value && typeof value === 'object' ? value : {};
  const style = choice(source.style, Object.keys(STYLE_PRESETS), DEFAULT_THEME.style);
  const preset = STYLE_PRESETS[style];
  const merged = source.style === 'tron' ? { ...source, ...preset } : { ...preset, ...source, style };
  const accentCatalog = [...HUD_ACCENTS, ...customAccents];
  const terminalColorCatalog = [...TERMINAL_COLORS, ...customTerminalColors];
  const fontIds = TERMINAL_FONTS.map(font => font.id);
  return {
    style,
    mode: merged.mode === 'light' ? 'light' : 'dark',
    accent: isPlausibleId(merged.accent, accentCatalog) ? merged.accent : DEFAULT_THEME.accent,
    terminalColor: isPlausibleId(merged.terminalColor, terminalColorCatalog)
      ? merged.terminalColor : DEFAULT_THEME.terminalColor,
    uiFont: choice(merged.uiFont, Object.keys(UI_FONTS), preset.uiFont),
    proseFont: choice(merged.proseFont, Object.keys(PROSE_FONTS), preset.proseFont),
    displayFont: choice(merged.displayFont, Object.keys(UI_FONTS), preset.displayFont),
    codeFont: choice(merged.codeFont, fontIds, preset.codeFont),
    terminalFont: choice(merged.terminalFont, fontIds, preset.terminalFont),
    terminalFontSize: FONT_SIZES.includes(Number(merged.terminalFontSize))
      ? Number(merged.terminalFontSize) : DEFAULT_THEME.terminalFontSize,
    terminalScrollback: SCROLLBACK_SIZES.includes(Number(merged.terminalScrollback))
      ? Number(merged.terminalScrollback) : DEFAULT_THEME.terminalScrollback,
    uiFontSize: bounded(merged.uiFontSize, 11, 18, preset.uiFontSize),
    uiFontWeight: bounded(merged.uiFontWeight, 400, 700, preset.uiFontWeight),
    panelRadius: bounded(merged.panelRadius, 0, 24, preset.panelRadius),
    controlRadius: bounded(merged.controlRadius, 0, 16, preset.controlRadius),
    controlHeight: bounded(merged.controlHeight, 26, 42, preset.controlHeight),
    panelOpacity: bounded(merged.panelOpacity, 10, 100, preset.panelOpacity),
    borderOpacity: bounded(merged.borderOpacity, 0, 100, preset.borderOpacity),
    glowStrength: bounded(merged.glowStrength, 0, 100, preset.glowStrength),
    labelSpacing: bounded(merged.labelSpacing, 0, 20, preset.labelSpacing),
    titleSpacing: bounded(merged.titleSpacing, 0, 30, preset.titleSpacing),
    shellPadding: bounded(merged.shellPadding, 0, 24, preset.shellPadding),
    workspaceGap: bounded(merged.workspaceGap, 0, 24, preset.workspaceGap),
    density: choice(merged.density, ['compact', 'comfortable', 'spacious'], preset.density),
    labelCase: choice(merged.labelCase, ['uppercase', 'original'], preset.labelCase),
    grid: typeof merged.grid === 'boolean' ? merged.grid : preset.grid,
    brackets: typeof merged.brackets === 'boolean' ? merged.brackets : preset.brackets,
    vignette: typeof merged.vignette === 'boolean' ? merged.vignette : preset.vignette,
    scanlines: typeof merged.scanlines === 'boolean' ? merged.scanlines : preset.scanlines,
    clipboardWrite: merged.clipboardWrite !== false
  };
}

function readStoredTheme() {
  try { return normalizeTheme(JSON.parse(window.localStorage.getItem(THEME_STORAGE_KEY))); }
  catch { return { ...DEFAULT_THEME }; }
}
function saveTheme(theme) {
  try { window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme)); }
  catch { /* Appearance persistence is optional when storage is unavailable. */ }
}

let currentTheme = readStoredTheme();
const signalSurfaces = {
  dark: { background: '#111114', contrastSurface: '#1a1a1e', ink: '#111114' },
  light: { background: '#ffffff', contrastSurface: '#ededf1', ink: '#ffffff' }
};
function relativeLuminance(color) {
  const [red, green, blue] = color.slice(1).match(/../g).map(hex => {
    const channel = Number.parseInt(hex, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
function signalColor(color, mode) {
  const reference = relativeLuminance(signalSurfaces[mode].contrastSurface) + 0.05;
  const channels = color.startsWith('#')
    ? color.slice(1).match(/../g).map(hex => Number.parseInt(hex, 16))
    : color.match(/\d+/g).map(Number);
  const target = mode === 'light' ? 0 : 255;
  for (let step = 0; step < 100; step++) {
    const result = '#' + channels.map(channel =>
      Math.round(channel + (target - channel) * step / 100).toString(16).padStart(2, '0')).join('');
    const luminance = relativeLuminance(result) + 0.05;
    if (Math.max(luminance, reference) / Math.min(luminance, reference) >= 5.5) return result;
  }
  return mode === 'light' ? '#000000' : '#ffffff';
}

function applyHudTokens(theme) {
  const root = document.documentElement;
  root.dataset.themeStyle = 'signal';
  if (theme.style === 'next') root.dataset.desktopNext = '';
  else delete root.dataset.desktopNext;
  root.dataset.themeMode = theme.mode;
  root.dataset.labelCase = theme.labelCase;
  for (const effect of ['Glow', 'Grid', 'Brackets', 'Vignette', 'Scanlines']) {
    root.dataset['fx' + effect] = String(theme[effect.toLowerCase()] ?? (effect === 'Glow' && theme.glowStrength > 0));
  }
  root.dataset.fxGlow = String(theme.glowStrength > 0);
  root.dataset.fxCrt = String(theme.scanlines);

  const accent = accentById(theme.accent);
  root.style.setProperty('--s-accent', signalColor(accent.swatch, theme.mode));
  root.style.setProperty('--s-accent-ink', signalSurfaces[theme.mode].ink);

  const tokens = {
    '--font-ui': UI_FONTS[theme.uiFont],
    '--font-prose': PROSE_FONTS[theme.proseFont],
    '--font-display': UI_FONTS[theme.displayFont],
    '--font-mono': FONT_BY_ID[theme.codeFont],
    '--font-terminal': terminalFontById(theme.terminalFont).family,
    '--ui-font-size': `${theme.uiFontSize}px`,
    '--ui-font-weight': String(theme.uiFontWeight),
    '--radius-panel': `${theme.panelRadius}px`,
    '--radius-control': `${theme.controlRadius}px`,
    '--radius-sm': `${Math.min(4, theme.controlRadius)}px`,
    '--control-height': `${theme.controlHeight}px`,
    '--panel-opacity': String(theme.panelOpacity / 100),
    '--border-opacity': String(theme.borderOpacity / 100),
    '--glow-strength': String(theme.glowStrength / 100),
    '--label-tracking': `${theme.labelSpacing / 100}em`,
    '--hud-title-spacing': `${theme.titleSpacing / 100}em`,
    '--shell-padding': `${theme.shellPadding}px`,
    '--workspace-gap': `${theme.workspaceGap}px`,
    '--density': String({ compact: 0.85, comfortable: 1, spacious: 1.16 }[theme.density]),
    '--surface-panel': 'color-mix(in srgb, var(--panel-color) calc(var(--panel-opacity) * 100%), transparent)',
    '--border-panel': 'color-mix(in srgb, var(--border-color) calc(var(--border-opacity) * 100%), transparent)',
    '--border-control': 'color-mix(in srgb, var(--border-color) calc(var(--border-opacity) * 100%), transparent)',
    '--border-subtle': 'color-mix(in srgb, var(--border-color) calc(var(--border-opacity) * 65%), transparent)',
    '--panel-border': '1px solid var(--border-panel)'
  };
  for (const [token, value] of Object.entries(tokens)) root.style.setProperty(token, value);

  document.body.dataset.themeAccent = accent.id;
  document.body.classList?.toggle('scanlines-on', theme.scanlines);
  const scanlinesToggle = document.getElementById?.('scanlinesToggle');
  if (scanlinesToggle) {
    scanlinesToggle.setAttribute('aria-pressed', String(theme.scanlines));
    scanlinesToggle.classList.toggle('is-on', theme.scanlines);
  }
  const scanlinesState = document.getElementById?.('scanlinesState');
  if (scanlinesState) scanlinesState.textContent = theme.scanlines ? 'ON' : 'OFF';
}

function terminalAppearance(theme = currentTheme) {
  const color = terminalColorById(theme.terminalColor);
  const font = terminalFontById(theme.terminalFont);
  return {
    signalMode: theme.mode, background: signalSurfaces[theme.mode].background,
    foreground: signalColor(color.foreground, theme.mode),
    cursor: signalColor(color.cursor, theme.mode),
    fontFamily: font.family,
    fontSize: theme.terminalFontSize,
    scrollback: theme.terminalScrollback
  };
}

function saveConfig(theme) {
  return window.settingsApi.update({
    appearance: { ...theme, ...(isDesktop ? { desktopNextIntroduced: true } : {}) },
    windowTheme: theme.mode
  });
}

function queueConfigSave(theme) {
  if (!window.settingsApi?.update) return;
  const save = () => saveConfig(theme).catch(console.error);
  if (typeof window.setTimeout !== 'function') return;
  window.clearTimeout(configSaveTimer);
  configSaveTimer = window.setTimeout(save, 180);
}

function applyTheme(theme, { persist = true, notify = true } = {}) {
  if (persist) changeVersion += 1;
  currentTheme = normalizeTheme(theme);
  applyHudTokens(currentTheme);
  document.body.dataset.themeTerminalFont = currentTheme.terminalFont;
  document.body.dataset.themeTerminalSize = String(currentTheme.terminalFontSize);
  if (persist) {
    saveTheme(currentTheme);
    queueConfigSave(currentTheme);
  }
  if (notify) {
    for (const listener of listeners) {
      try { listener(terminalAppearance(currentTheme), currentTheme); }
      catch (error) { console.error('Theme listener failed:', error); }
    }
  }
  return currentTheme;
}

function setTheme(patch) {
  let next = { ...currentTheme, ...patch };
  if (Object.hasOwn(STYLE_PRESETS, patch.style) && patch.style !== currentTheme.style) {
    next = {
      ...next,
      ...STYLE_PRESETS[patch.style],
      accent: currentTheme.accent,
      terminalColor: currentTheme.terminalColor,
      terminalScrollback: currentTheme.terminalScrollback,
      clipboardWrite: currentTheme.clipboardWrite
    };
  }
  return applyTheme(next);
}

function applyPreset(id) {
  const preset = customPresets.find(item => item.id === id);
  if (!preset) return currentTheme;
  const style = preset.appearance?.style;
  const changesToOrFromNext = style && style !== currentTheme.style
    && (style === 'next' || currentTheme.style === 'next');
  return applyTheme({
    ...currentTheme,
    ...(changesToOrFromNext ? STYLE_PRESETS[style] : {}),
    ...(preset.appearance || {}),
    accent: id,
    terminalColor: id
  });
}

function notifyCatalogChange() {
  for (const listener of catalogListeners) {
    try { listener(); } catch (error) { console.error('Theme catalog listener failed:', error); }
  }
}
function registerCustomThemeFile(file) {
  const label = `${CUSTOM_THEME_ID_PREFIX} ${file.name}`;
  customAccents.push({ id: file.id, label, swatch: file.tokens['--cyan'], tokens: file.tokens });
  customTerminalColors.push({
    id: file.id, label, foreground: file.terminalColor.foreground, cursor: file.terminalColor.cursor
  });
  customPresets.push({ id: file.id, name: file.name, appearance: file.appearance || null });
}
async function loadCustomThemes() {
  let files;
  try { files = await window.themesApi?.listCustom(); }
  catch (error) { console.error('Could not load custom themes:', error); return; }
  if (!Array.isArray(files) || files.length === 0) return;
  for (const file of files) registerCustomThemeFile(file);
  notifyCatalogChange();
  if (customAccents.some(item => item.id === currentTheme.accent)
    || customTerminalColors.some(item => item.id === currentTheme.terminalColor)) {
    applyTheme(currentTheme, { persist: false, notify: true });
  }
}
async function loadPersistedAppearance() {
  if (!window.settingsApi?.get) return;
  const version = changeVersion;
  try {
    const settings = await window.settingsApi.get();
    if (!settings || version !== changeVersion) return;
    const saved = { ...currentTheme, ...settings.appearance };
    if (isDesktop && settings.appearance?.desktopNextIntroduced !== true && window.settingsApi.update) {
      // Write the marker and chosen style together in config.json.
      const migrated = saved.style === 'next' ? saved : { ...saved, ...STYLE_PRESETS.next, mode: saved.mode };
      const theme = applyTheme(migrated, { persist: false });
      saveTheme(theme);
      await saveConfig(theme);
    } else if (settings.appearance) {
      saveTheme(applyTheme(saved, { persist: false }));
    }
  } catch (error) { console.error('Could not load appearance settings:', error); }
}

window.themeApi = Object.freeze({
  get accents() { return [...HUD_ACCENTS, ...customAccents]; },
  get terminalColors() { return [...TERMINAL_COLORS, ...customTerminalColors]; },
  get presets() { return customPresets.map(({ id, name }) => ({ id, name })); },
  terminalFonts: TERMINAL_FONTS,
  fontSizes: FONT_SIZES,
  scrollbackSizes: SCROLLBACK_SIZES,
  defaults: DEFAULT_THEME,
  get: () => ({ ...currentTheme }),
  appearance: theme => terminalAppearance(theme),
  accentColor: (accent, theme = currentTheme) => signalColor(accent.swatch, theme.mode),
  set: setTheme,
  applyPreset,
  reset: () => applyTheme({ ...DEFAULT_THEME }),
  onChange: listener => {
    if (typeof listener === 'function') listeners.add(listener);
    return () => listeners.delete(listener);
  },
  onCatalogChange: listener => {
    if (typeof listener === 'function') catalogListeners.add(listener);
    return () => catalogListeners.delete(listener);
  }
});

applyTheme(currentTheme, { persist: false, notify: false });
loadCustomThemes();
loadPersistedAppearance();
