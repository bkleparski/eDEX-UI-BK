'use strict';

/* exported
  DEFAULT_THEME, FONT_SIZES, HUD_ACCENTS, NERD_FALLBACK, SCROLLBACK_SIZES, TERMINAL_COLORS,
  TERMINAL_FONTS, THEME_STORAGE_KEY, accentById, applyHudTokens, applyTheme, currentTheme,
  listeners, normalizeTheme, readStoredTheme, saveTheme, terminalAppearance, terminalColorById,
  terminalFontById
*/

// Custom themes (see themes/example-theme.json in userData) load over IPC,
// which is async — everything below that touches them is written so a
// preset id from localStorage survives the gap between "renderer boots" and
// "the custom theme list actually arrives" instead of getting silently
// downgraded to cyan and then persisted that way on the next save.

// Appearance layer for EBARTNET-UI.
//
// The whole HUD is painted from a handful of CSS custom properties declared in
// theme-tokens.css, and every translucent surface is composed from RGB triplets
// (`rgb(var(--cyan-rgb) / .35)`). Overriding those five variables on the root
// element therefore repaints the entire interface, so an accent is just a set of
// values — no per-component theming is needed.
//
// The terminal is deliberately separate: xterm.js renders to a canvas, so its
// colours and font are applied through terminal options rather than CSS.

const THEME_STORAGE_KEY = 'edex-ui-bk.theme.v1';

const HUD_ACCENTS = [
  {
    id: 'cyan',
    label: 'CYAN / TRON',
    swatch: '#00e5ff',
    tokens: {
      '--cyan': '#00e5ff',
      '--cyan-bright': '#8ff8ff',
      '--cyan-dim': '#087f9c',
      '--cyan-rgb': '0 229 255',
      '--cyan-bright-rgb': '143 248 255',
      '--cyan-dim-rgb': '8 127 156'
    }
  },
  {
    id: 'ice',
    label: 'ICE / STAL',
    swatch: '#8fc7e0',
    tokens: {
      '--cyan': '#8fc7e0',
      '--cyan-bright': '#d6ecf5',
      '--cyan-dim': '#4a7d94',
      '--cyan-rgb': '143 199 224',
      '--cyan-bright-rgb': '214 236 245',
      '--cyan-dim-rgb': '74 125 148'
    }
  },
  {
    id: 'mint',
    label: 'MINT / FOSFOR',
    swatch: '#46e5a0',
    tokens: {
      '--cyan': '#46e5a0',
      '--cyan-bright': '#9fe8c4',
      '--cyan-dim': '#1c7f5a',
      '--cyan-rgb': '70 229 160',
      '--cyan-bright-rgb': '159 232 196',
      '--cyan-dim-rgb': '28 127 90'
    }
  },
  {
    id: 'amber',
    label: 'AMBER / BURSZTYN',
    swatch: '#ff9f1c',
    tokens: {
      '--cyan': '#ffb03c',
      '--cyan-bright': '#ffd79a',
      '--cyan-dim': '#a86a10',
      '--cyan-rgb': '255 176 60',
      '--cyan-bright-rgb': '255 215 154',
      '--cyan-dim-rgb': '168 106 16'
    }
  },
  {
    id: 'violet',
    label: 'VIOLET / GRID',
    swatch: '#d580ff',
    tokens: {
      '--cyan': '#d580ff',
      '--cyan-bright': '#eab8ff',
      '--cyan-dim': '#7a3f9c',
      '--cyan-rgb': '213 128 255',
      '--cyan-bright-rgb': '234 184 255',
      '--cyan-dim-rgb': '122 63 156'
    }
  }
];

const TERMINAL_COLORS = [
  { id: 'cyan', label: 'CYJAN', foreground: '#00e5ff', cursor: '#8ff8ff' },
  { id: 'steel', label: 'STALOWY BŁĘKIT', foreground: '#a8c4d4', cursor: '#7fd6e8' },
  { id: 'ice', label: 'LODOWA BIEL', foreground: '#cfe9f0', cursor: '#8ff8ff' },
  { id: 'mint', label: 'MIĘTA', foreground: '#9fe8c4', cursor: '#6fe0a8' },
  { id: 'amber', label: 'BURSZTYN', foreground: '#f0c674', cursor: '#ffd79a' }
];

// Every stack keeps the Nerd Font as a fallback so prompt glyphs never turn into
// replacement boxes when a face without them is selected.
const NERD_FALLBACK = '"Monaspace Neon NF", "SF Mono", Menlo, monospace';

const TERMINAL_FONTS = [
  { id: 'neon', label: 'MONASPACE NEON', family: NERD_FALLBACK, note: 'Neo-grotesk, krój domyślny' },
  { id: 'argon', label: 'MONASPACE ARGON', family: `"Monaspace Argon", ${NERD_FALLBACK}`, note: 'Humanistyczny, łatwiejszy w czytaniu' },
  { id: 'xenon', label: 'MONASPACE XENON', family: `"Monaspace Xenon", ${NERD_FALLBACK}`, note: 'Szeryfowy slab, klimat lat 80.' },
  { id: 'krypton', label: 'MONASPACE KRYPTON', family: `"Monaspace Krypton", ${NERD_FALLBACK}`, note: 'Mechaniczny, kreślarski' },
  { id: 'jetbrains', label: 'JETBRAINS MONO', family: `"JetBrains Mono", ${NERD_FALLBACK}`, note: 'Najczęściej polecany do terminala' },
  { id: 'fira', label: 'FIRA CODE', family: `"Fira Code", ${NERD_FALLBACK}`, note: 'Klasyk, węższy i zaokrąglony' },
  { id: 'plex', label: 'IBM PLEX MONO', family: `"IBM Plex Mono", ${NERD_FALLBACK}`, note: 'Elegancki, lekko humanistyczny' }
];

const FONT_SIZES = [11, 12, 13, 14, 15, 16];

// Not visual, but every other terminal knob already lives here too (see
// terminalColor/terminalFont) — one persisted-preferences blob beats a second
// tiny store for just this.
const SCROLLBACK_SIZES = [1_000, 10_000, 50_000, 100_000];

const DEFAULT_THEME = Object.freeze({
  style: 'tron',
  mode: 'dark',
  accent: 'cyan',
  terminalColor: 'cyan',
  terminalFont: 'neon',
  terminalFontSize: 12,
  terminalScrollback: 10_000,
  // OSC 52: let programs inside the terminal (including ones on the far side
  // of an ssh hop) write to the local clipboard. On by default — that's the
  // whole reason the handler exists — but a kill switch is worth having,
  // since the sender can be a host you don't control. See osc52-clipboard.js.
  clipboardWrite: true
});

// Populated asynchronously by loadCustomThemes() below. accentById/
// terminalColorById search these alongside the built-ins on every call —
// the arrays are tiny, so re-concatenating is cheaper than the bookkeeping
// a separately-maintained merged array would need.
const CUSTOM_THEME_ID_PREFIX = 'CUSTOM:';
const customAccents = [];
const customTerminalColors = [];
const catalogListeners = new Set();

function accentById(id) {
  return [...HUD_ACCENTS, ...customAccents].find((item) => item.id === id) || HUD_ACCENTS[0];
}

function terminalColorById(id) {
  return [...TERMINAL_COLORS, ...customTerminalColors].find((item) => item.id === id) || TERMINAL_COLORS[0];
}

function terminalFontById(id) {
  return TERMINAL_FONTS.find((item) => item.id === id) || TERMINAL_FONTS[0];
}

// A custom id that hasn't loaded yet (still mid-IPC-round-trip at boot, or
// its file was deleted) isn't "invalid" the way a garbage string is — it's
// pending or orphaned. Either way the id itself is preserved rather than
// collapsed to the default, so accentById's built-in fallback only affects
// what gets *rendered* right now, never what's *stored*. See loadCustomThemes.
function isPlausibleId(id, catalog) {
  if (typeof id !== 'string') return false;
  if (catalog.some((item) => item.id === id)) return true;
  return id.startsWith(CUSTOM_THEME_ID_PREFIX) && id.length <= 64;
}

function normalizeTheme(value) {
  const source = value && typeof value === 'object' ? value : {};
  const size = Number(source.terminalFontSize);
  const scrollback = Number(source.terminalScrollback);
  const accentCatalog = [...HUD_ACCENTS, ...customAccents];
  const terminalColorCatalog = [...TERMINAL_COLORS, ...customTerminalColors];
  return {
    style: source.style === 'signal' ? 'signal' : 'tron',
    mode: source.style === 'signal' && source.mode === 'light' ? 'light' : 'dark',
    accent: isPlausibleId(source.accent, accentCatalog) ? source.accent : DEFAULT_THEME.accent,
    terminalColor: isPlausibleId(source.terminalColor, terminalColorCatalog)
      ? source.terminalColor
      : DEFAULT_THEME.terminalColor,
    terminalFont: terminalFontById(source.terminalFont).id,
    terminalFontSize: FONT_SIZES.includes(size) ? size : DEFAULT_THEME.terminalFontSize,
    terminalScrollback: SCROLLBACK_SIZES.includes(scrollback) ? scrollback : DEFAULT_THEME.terminalScrollback,
    clipboardWrite: source.clipboardWrite !== false
  };
}

function readStoredTheme() {
  try {
    return normalizeTheme(JSON.parse(window.localStorage.getItem(THEME_STORAGE_KEY)));
  } catch {
    return { ...DEFAULT_THEME };
  }
}

function saveTheme(theme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
  } catch {
    // Appearance persistence is optional when storage is unavailable.
  }
}

let currentTheme = readStoredTheme();
const listeners = new Set();

const signalSurfaces = {
  dark: { background: '#111114', contrastSurface: '#1a1a1e', ink: '#111114' },
  light: { background: '#ffffff', contrastSurface: '#ededf1', ink: '#ffffff' }
};

function relativeLuminance(color) {
  const [red, green, blue] = color.slice(1).match(/../g).map((hex) => {
    const channel = Number.parseInt(hex, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// Built-in colors use hex and validated custom presets use rgb(). Move
// each toward black or white as needed for text on Signal's surfaces.
function signalColor(color, mode) {
  const reference = relativeLuminance(signalSurfaces[mode].contrastSurface) + 0.05;
  const channels = color.startsWith('#')
    ? color.slice(1).match(/../g).map(hex => Number.parseInt(hex, 16))
    : color.match(/\d+/g).map(Number);
  const target = mode === 'light' ? 0 : 255;
  for (let step = 0; step < 100; step++) {
    const result = '#' + channels.map(channel =>
      Math.round(channel + (target - channel) * step / 100).toString(16).padStart(2, '0')
    ).join('');
    const luminance = relativeLuminance(result) + 0.05;
    if (Math.max(luminance, reference) / Math.min(luminance, reference) >= 5.5) return result;
  }
  return mode === 'light' ? '#000000' : '#ffffff';
}

function applyHudTokens(theme) {
  const root = document.documentElement;
  const signal = theme.style === 'signal';
  root.dataset.themeStyle = theme.style;
  root.dataset.themeMode = theme.mode;
  for (const effect of ['Glow', 'Grid', 'Brackets', 'Crt']) root.dataset['fx' + effect] = String(!signal);
  const accent = accentById(theme.accent);
  for (const [token, value] of Object.entries(accent.tokens)) {
    if (signal) root.style.removeProperty(token);
    else root.style.setProperty(token, value);
  }
  if (signal) {
    root.style.setProperty('--s-accent', signalColor(accent.swatch, theme.mode));
    root.style.setProperty('--s-accent-ink', signalSurfaces[theme.mode].ink);
  } else {
    root.style.removeProperty('--s-accent');
    root.style.removeProperty('--s-accent-ink');
  }
  document.body.dataset.themeAccent = accent.id;
}

function terminalAppearance(theme = currentTheme) {
  const color = terminalColorById(theme.terminalColor);
  const font = terminalFontById(theme.terminalFont);
  const signal = theme.style === 'signal';
  return {
    ...(signal ? { signalMode: theme.mode, background: signalSurfaces[theme.mode].background } : {}),
    foreground: signal ? signalColor(color.foreground, theme.mode) : color.foreground,
    cursor: signal ? signalColor(color.cursor, theme.mode) : color.cursor,
    fontFamily: theme.style === 'signal' ? '"Geist Mono", "Monaspace Neon NF", monospace' : font.family,
    fontSize: theme.terminalFontSize,
    scrollback: theme.terminalScrollback
  };
}

function applyTheme(theme, { persist = true, notify = true } = {}) {
  const previous = currentTheme;
  currentTheme = normalizeTheme(theme);
  if (persist && (previous.mode !== currentTheme.mode || previous.style !== currentTheme.style)) {
    const windowTheme = currentTheme.style === 'signal' ? currentTheme.mode : 'tron';
    window.settingsApi?.update({ windowTheme }).catch(console.error);
  }
  applyHudTokens(currentTheme);
  document.body.dataset.themeTerminalFont = currentTheme.terminalFont;
  document.body.dataset.themeTerminalSize = String(currentTheme.terminalFontSize);
  if (persist) saveTheme(currentTheme);
  if (notify) {
    for (const listener of listeners) {
      try {
        listener(terminalAppearance(currentTheme), currentTheme);
      } catch (error) {
        console.error('Theme listener failed:', error);
      }
    }
  }
  return currentTheme;
}

function notifyCatalogChange() {
  for (const listener of catalogListeners) {
    try {
      listener();
    } catch (error) {
      console.error('Theme catalog listener failed:', error);
    }
  }
}

function registerCustomThemeFile(file) {
  const label = `${CUSTOM_THEME_ID_PREFIX} ${file.name}`;
  customAccents.push({ id: file.id, label, swatch: file.tokens['--cyan'], tokens: file.tokens });
  customTerminalColors.push({
    id: file.id, label, foreground: file.terminalColor.foreground, cursor: file.terminalColor.cursor
  });
}

// Fire-and-forget from the bottom of this file: the boot paint above never
// waits on this, so there's no flash-of-blocking-UI while userData/themes
// is read. If the currently-applied theme referenced a custom preset that
// just became available (or came back after being missing), repaint with
// its real colour instead of the cyan it booted with.
async function loadCustomThemes() {
  let files;
  try {
    files = await window.themesApi?.listCustom();
  } catch (error) {
    console.error('Could not load custom themes:', error);
    return;
  }
  if (!Array.isArray(files) || files.length === 0) return;
  for (const file of files) registerCustomThemeFile(file);
  notifyCatalogChange();
  if (customAccents.some((item) => item.id === currentTheme.accent)
    || customTerminalColors.some((item) => item.id === currentTheme.terminalColor)) {
    applyTheme(currentTheme, { persist: false, notify: true });
  }
}

window.themeApi = Object.freeze({
  get accents() { return [...HUD_ACCENTS, ...customAccents]; },
  get terminalColors() { return [...TERMINAL_COLORS, ...customTerminalColors]; },
  terminalFonts: TERMINAL_FONTS,
  fontSizes: FONT_SIZES,
  scrollbackSizes: SCROLLBACK_SIZES,
  defaults: DEFAULT_THEME,
  get: () => ({ ...currentTheme }),
  appearance: (theme) => terminalAppearance(theme),
  accentColor: (accent, theme = currentTheme) => theme.style === 'signal'
    ? signalColor(accent.swatch, theme.mode) : accent.swatch,
  set: (patch) => applyTheme({ ...currentTheme, ...patch }),
  reset: () => applyTheme({ ...DEFAULT_THEME }),
  onChange: (listener) => {
    if (typeof listener === 'function') listeners.add(listener);
    return () => listeners.delete(listener);
  },
  // Fires when the *roster* of available accents/terminal colours changes
  // (custom themes finished loading) — separate from onChange, which fires
  // when the *selected* theme's values change. SETTINGS listens to rebuild
  // its swatch grids; nothing else needs to care.
  onCatalogChange: (listener) => {
    if (typeof listener === 'function') catalogListeners.add(listener);
    return () => catalogListeners.delete(listener);
  }
});

// Paint the HUD before the first frame so the interface never flashes the
// default cyan when another accent is stored.
applyTheme(currentTheme, { persist: false, notify: false });
loadCustomThemes();
