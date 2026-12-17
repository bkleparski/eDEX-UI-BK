'use strict';

// Pure validation/normalization for a parsed theme JSON file (see
// themes/example-theme.json for the format). Never throws — a malformed file
// should be skipped with a warning, not take down theme loading for every
// other file. Kept dependency-free (no fs, no Electron) so it can be unit
// tested directly against plain objects.

const MAX_NAME_LENGTH = 32;
// Letters (incl. accented, any script), digits, spaces and a few punctuation
// marks that show up in real preset names ("BURSZTYN", "RINZLER v2"). Length
// is enforced separately (after truncation, see validateThemeFile) rather
// than baked into the pattern — a `{1,32}` quantifier here would reject an
// overlong-but-otherwise-safe name outright instead of letting it truncate.
const SAFE_NAME_PATTERN = /^[\p{L}\p{N} .,'_-]+$/u;
const CUSTOM_THEME_ID_PREFIX = 'CUSTOM:';

const APPEARANCE_ENUMS = Object.freeze({
  style: ['signal', 'next'],
  mode: ['dark', 'light'],
  uiFont: ['mona', 'chakra', 'orbitron'],
  proseFont: ['mona', 'chakra'],
  displayFont: ['mona', 'chakra', 'orbitron'],
  codeFont: ['geist', 'neon', 'argon', 'xenon', 'krypton', 'jetbrains', 'fira', 'plex'],
  terminalFont: ['geist', 'neon', 'argon', 'xenon', 'krypton', 'jetbrains', 'fira', 'plex'],
  density: ['compact', 'comfortable', 'spacious'],
  labelCase: ['uppercase', 'original']
});
const APPEARANCE_RANGES = Object.freeze({
  terminalFontSize: [11, 16],
  uiFontSize: [11, 18],
  uiFontWeight: [400, 700],
  panelRadius: [0, 24],
  controlRadius: [0, 16],
  controlHeight: [26, 42],
  panelOpacity: [10, 100],
  borderOpacity: [0, 100],
  glowStrength: [0, 100],
  labelSpacing: [0, 20],
  titleSpacing: [0, 30],
  shellPadding: [0, 24],
  workspaceGap: [0, 24]
});
const APPEARANCE_FLAGS = Object.freeze(['grid', 'brackets', 'vignette', 'scanlines']);

// Shared by config.json and userData/themes/*.json. Unknown keys are dropped,
// numeric values are clamped and malformed optional fields simply fall back to
// the active preset in the renderer. This keeps hand-edited JSON useful without
// allowing arbitrary CSS or unexpected values into the UI.
function normalizeAppearance(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const [key, choices] of Object.entries(APPEARANCE_ENUMS)) {
    if (choices.includes(value[key])) result[key] = value[key];
  }
  for (const key of ['accent', 'terminalColor']) {
    if (typeof value[key] === 'string' && value[key].length > 0 && value[key].length <= 64) {
      result[key] = value[key];
    }
  }
  for (const [key, [minimum, maximum]] of Object.entries(APPEARANCE_RANGES)) {
    const numeric = Number(value[key]);
    if (value[key] !== '' && Number.isFinite(numeric)) {
      result[key] = Math.round(Math.min(maximum, Math.max(minimum, numeric)));
    }
  }
  for (const key of APPEARANCE_FLAGS) {
    if (typeof value[key] === 'boolean') result[key] = value[key];
  }
  if ([1_000, 10_000, 50_000, 100_000].includes(Number(value.terminalScrollback))) {
    result.terminalScrollback = Number(value.terminalScrollback);
  }
  if (typeof value.clipboardWrite === 'boolean') result.clipboardWrite = value.clipboardWrite;
  if (value.desktopNextIntroduced === true) result.desktopNextIntroduced = true;
  return result;
}

function isRgbTriplet(value) {
  return Array.isArray(value) && value.length === 3
    && value.every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255);
}

// Comma syntax, not the `rgb(r g b)` space syntax used for --cyan-rgb etc. —
// this is the color itself, not a triplet meant to be recombined with an
// alpha slash, and comma syntax is the safest bet for xterm.js's canvas
// fillStyle parsing on top of every browser's CSS parser.
function rgbColor(triplet) {
  return `rgb(${triplet[0]}, ${triplet[1]}, ${triplet[2]})`;
}

function rgbTriplet(triplet) {
  return `${triplet[0]} ${triplet[1]} ${triplet[2]}`;
}

// Returns { name, tokens, terminalColor } or null for anything malformed.
// `tokens` mirrors the shape HUD_ACCENTS entries already carry in theme.js
// (theme-tokens.css custom property name -> value), so the renderer can
// apply a custom theme the exact same way it applies a built-in one.
function validateThemeFile(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (typeof data.name !== 'string') return null;
  const name = data.name.trim().slice(0, MAX_NAME_LENGTH);
  if (!name || !SAFE_NAME_PATTERN.test(name)) return null;

  const accent = data.accent;
  if (!accent || typeof accent !== 'object' || Array.isArray(accent)) return null;
  if (!isRgbTriplet(accent.cyan) || !isRgbTriplet(accent.cyanBright) || !isRgbTriplet(accent.cyanDim)) return null;

  let terminalColor = null;
  if (data.terminalColor !== undefined) {
    const source = data.terminalColor;
    if (!source || typeof source !== 'object' || Array.isArray(source)
      || !isRgbTriplet(source.foreground) || !isRgbTriplet(source.cursor)) {
      return null;
    }
    terminalColor = { foreground: rgbColor(source.foreground), cursor: rgbColor(source.cursor) };
  }

  const result = {
    name,
    tokens: {
      '--cyan': rgbColor(accent.cyan),
      '--cyan-bright': rgbColor(accent.cyanBright),
      '--cyan-dim': rgbColor(accent.cyanDim),
      '--cyan-rgb': rgbTriplet(accent.cyan),
      '--cyan-bright-rgb': rgbTriplet(accent.cyanBright),
      '--cyan-dim-rgb': rgbTriplet(accent.cyanDim)
    },
    // No explicit terminalColor in the file — the accent itself reads fine
    // as a terminal palette, so fall back to it instead of forcing every
    // custom theme author to specify two colour pairs for one look.
    terminalColor: terminalColor || { foreground: rgbColor(accent.cyan), cursor: rgbColor(accent.cyanBright) }
  };
  if (data.appearance !== undefined) {
    const appearance = normalizeAppearance(data.appearance);
    if (!appearance) return null;
    delete appearance.desktopNextIntroduced;
    result.appearance = appearance;
  }
  return result;
}

module.exports = {
  CUSTOM_THEME_ID_PREFIX,
  MAX_NAME_LENGTH,
  SAFE_NAME_PATTERN,
  isRgbTriplet,
  normalizeAppearance,
  validateThemeFile
};
