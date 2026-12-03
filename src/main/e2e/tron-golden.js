'use strict';

// Golden snapshot getComputedStyle motywu Tron/GRID - wykonywalna definicja
// "Tron 1:1" przed refaktorem motywów. Dwa tryby (zmienna EDEX_VISUAL_TEST):
//   update-golden - zapisuje test/fixtures/tron-computed-style.golden.json
//   compare       - porównuje z golden; dowolna różnica = kod wyjścia 1
//
// PNG golden celowo pominięty: zrzut zawiera zegar z sekundami, sparkline'y
// i listę procesów z żywej telemetrii, nazwę hosta, prompt i cwd powłoki oraz
// migający kursor - piksele różnią się między uruchomieniami i maszynami
// niezależnie od CSS. Computed style jest deterministyczny i łapie dokładnie
// to, co ma pilnować: kolory, glow, ramki, narożniki i fonty HUD.
//
// Świadomie poza listą: elementy przełączane przez dane na żywo
// (.is-warning pamięci/dysku/baterii, stan sieci, wiersze procesów i plików,
// status asystenta zależny od dostępności providerów).

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { waitForRendererCondition } = require('./visual-test');

const GOLDEN_VERSION = 1;
const GOLDEN_RELATIVE_PATH = path.join('test', 'fixtures', 'tron-computed-style.golden.json');

const TRON_PROPERTIES = Object.freeze([
  'color',
  'background-color',
  // Narożniki .hud-frame to 8 warstw gradientu (background-image) o grubości
  // i długości z background-size, położone przez background-position, plus
  // filter (drop-shadow). Bez tych czterech właściwości zmiana
  // --bracket-width / --bracket-size przeszłaby niezauważona (sprawdzone
  // testem mutacyjnym).
  'background-image',
  'background-size',
  'background-position',
  'filter',
  'border-color',
  'border-width',
  'border-style',
  'border-radius',
  'box-shadow',
  'text-shadow',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'text-transform',
  'content',
  'display',
  'opacity',
  // Sparkline'y telemetrii to SVG - ich kolor siedzi w stroke, nie w color.
  'stroke'
]);

const TRON_SELECTORS = Object.freeze([
  // Szkielet
  ':root',
  'body',
  // Górny HUD
  '.top-hud',
  '.top-hud .brand-lockup .hud-title',
  '#hudHostname',
  '#sshToggle',
  '#assistantToggle',
  '#shellStatus',
  '#shellStatusText',
  // Lewy panel: telemetria
  '#telemetryPanel',
  '#telemetryPanel::after',
  '#timeSectionTitle',
  '#hudClock',
  '#systemPanelTitle',
  '.system-section .section-heading',
  '#cpuMetricTitle',
  '#cpuValue',
  '#cpuSparkline',
  '#memoryMeter',
  '#diskSectionTitle',
  '.process-sort-btn.is-active',
  '.process-sort-btn:not(.is-active)',
  // Środek: tab bar i terminal
  '.terminal-panel',
  '.terminal-heading',
  '#terminalPanelTitle',
  '#ttyTabs',
  '.tty-tab.is-active',
  '.tty-tab.is-active .tty-index',
  '#terminalShellLabel',
  '.terminal-surface',
  '.terminal-instance.is-active-pane',
  '.terminal-instance.is-active-pane .xterm-viewport',
  // Prawy panel: FILES (domyślnie ukryty - computed style i tak jest liczony)
  '#filesPanel',
  '#filesSectionTitle',
  '#fileBrowserMode',
  '#fileViewSwitch .view-mode-btn.is-on',
  '#fileBrowserCwd',
  '#fileStatusBar',
  // Prawy panel: asystent AI
  '#assistantPanel',
  '#assistantPanelTitle',
  '#hudProvider',
  '#assistantPrompt',
  '#assistantSubmit',
  // Dolny HUD
  '.bottom-hud',
  '.input-route',
  '.shortcut-legend kbd',
  '#systemGroupToggle',
  '#scanlinesToggle',
  // Nakładki i warstwy ekranowe (pominięte: .terminal-splitter, .tty-pane-chip,
  // .tty-tab:not(.is-active) — na czystym starcie z 1 kartą i 1 panelem brak ich w DOM)
  '.vignette',
  '.scanlines',
  '#settingsDialog .settings-panel',
  '#sshDialog',
  '#onscreenKeyboard .kb-key',
  '#ttyContextMenu',
  '#terminalSearchBar'
]);

// Stan "gotowy do próbki": boot zakończony, PTY online, aktywny tab i pane.
const READY_EXPRESSION = `(() => document.body.classList.contains('boot-complete')
  && document.getElementById('shellStatus')?.dataset.state === 'online'
  && Boolean(document.querySelector('.tty-tab.is-active'))
  && Boolean(document.querySelector('.terminal-instance.is-active-pane .xterm-viewport')))()`;

// Tokeny z bloku :root w theme-tokens.css - fundament refaktoru motywów, więc
// pilnowane wprost (nie tylko przez ich skutki w selektorach). Nazwy czytane z
// pliku w trybie update-golden; w compare nazwy pochodzą z golden, więc
// dodanie NOWEGO tokenu nie łamie testu, a zmiana lub usunięcie istniejącego
// - tak.
function readRootTokenNames() {
  const css = fs.readFileSync(path.join(app.getAppPath(), 'src', 'renderer', 'theme-tokens.css'), 'utf8');
  const block = css.match(/:root\s*\{([\s\S]*?)\n\}/);
  if (!block) throw new Error('theme-tokens.css: nie znaleziono bloku :root');
  return [...block[1].matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]);
}

function collectScript(selectors, properties, tokenNames, includeInlineTokens) {
  return `(async () => {
    const selectors = ${JSON.stringify(selectors)};
    const properties = ${JSON.stringify(properties)};
    const tokenNames = ${JSON.stringify(tokenNames)};
    const includeInlineTokens = ${JSON.stringify(includeInlineTokens)};
    // Animacje HUD są skończone (boot, toast; fill: forwards) - finish() daje
    // stan ustalony. Nieskończona (gdyby się pojawiła) zostaje anulowana, żeby
    // próbka nie zależała od chwili jej pobrania.
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        animation.cancel();
      }
    }
    await new Promise((resolve) => {
      const fallback = setTimeout(resolve, 250);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(fallback);
        resolve();
      }));
    });
    const styles = {};
    for (const selector of selectors) {
      const [base, pseudo] = selector.split('::');
      const element = document.querySelector(base);
      if (!element) {
        styles[selector] = null;
        continue;
      }
      const computed = getComputedStyle(element, pseudo ? '::' + pseudo : null);
      const entry = {};
      for (const property of properties) entry[property] = computed.getPropertyValue(property);
      styles[selector] = entry;
    }
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    // Tokeny ustawiane inline przez theme.js (akcent HUD) też są częścią Trona.
    const names = new Set(tokenNames);
    if (includeInlineTokens) {
      for (const name of root.style) if (name.startsWith('--')) names.add(name);
    }
    const tokens = {};
    for (const name of [...names].sort()) tokens[name] = rootStyle.getPropertyValue(name).trim();
    const terminalOptions = window.tabsApi?.activeSession?.()?.terminal?.options;
    const xterm = terminalOptions ? {
      theme: terminalOptions.theme ? { ...terminalOptions.theme } : null,
      fontFamily: terminalOptions.fontFamily,
      fontSize: terminalOptions.fontSize,
      lineHeight: terminalOptions.lineHeight,
      letterSpacing: terminalOptions.letterSpacing
    } : null;
    return { viewport: { width: window.innerWidth, height: window.innerHeight }, styles, tokens, xterm };
  })()`;
}

// Czysta funkcja (testy jednostkowe: test/tron-golden.test.js). Zwraca listę
// czytelnych różnic; pusta lista = zgodność 1:1.
function diffComputedStyles(expected, actual) {
  const differences = [];
  const selectors = new Set([...Object.keys(expected || {}), ...Object.keys(actual || {})]);
  for (const selector of selectors) {
    const want = expected?.[selector];
    const got = actual?.[selector];
    if (want === undefined) {
      differences.push(`${selector}: brak w golden (nowy selektor - odśwież golden świadomie)`);
      continue;
    }
    if (got === undefined) {
      differences.push(`${selector}: jest w golden, ale nie ma go już w liście testu`);
      continue;
    }
    if (want === null || got === null) {
      if (want !== got) differences.push(`${selector}: element ${got === null ? 'zniknął z DOM' : 'pojawił się w DOM'}`);
      continue;
    }
    const properties = new Set([...Object.keys(want), ...Object.keys(got)]);
    for (const property of properties) {
      if (want[property] !== got[property]) {
        differences.push(`${selector} { ${property} }\n    golden: ${want[property]}\n    teraz:  ${got[property]}`);
      }
    }
  }
  return differences;
}

// Płaska mapa nazwa -> wartość (tokeny :root). Brak tokenu w próbce = zmiana.
function diffTokens(expected, actual) {
  const differences = [];
  for (const [name, want] of Object.entries(expected || {})) {
    const got = actual?.[name];
    if (got !== want) differences.push(`token ${name}\n    golden: ${want}\n    teraz:  ${got === undefined ? '(brak)' : got}`);
  }
  return differences;
}

// Snapshot opcji xterm.js aktywnej sesji (theme + typografia canvas).
function diffXtermOptions(expected, actual) {
  const differences = [];
  if (!expected && !actual) return differences;
  if (!expected || !actual) {
    differences.push(`xterm: ${!expected ? 'brak w golden' : 'brak w próbce'}`);
    return differences;
  }
  for (const key of ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing']) {
    if (expected[key] !== actual[key]) {
      differences.push(`xterm.${key}\n    golden: ${JSON.stringify(expected[key])}\n    teraz:  ${JSON.stringify(actual[key])}`);
    }
  }
  const wantTheme = expected.theme || {};
  const gotTheme = actual.theme || {};
  const themeKeys = new Set([...Object.keys(wantTheme), ...Object.keys(gotTheme)]);
  for (const key of [...themeKeys].sort()) {
    if (wantTheme[key] !== gotTheme[key]) {
      differences.push(`xterm.theme.${key}\n    golden: ${JSON.stringify(wantTheme[key])}\n    teraz:  ${JSON.stringify(gotTheme[key])}`);
    }
  }
  return differences;
}

function goldenPath() {
  return path.join(app.getAppPath(), GOLDEN_RELATIVE_PATH);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function takeStableSnapshot(webContents, { tokenNames, includeInlineTokens }) {
  const script = collectScript(TRON_SELECTORS, TRON_PROPERTIES, tokenNames, includeInlineTokens);
  const first = await webContents.executeJavaScript(script);
  await delay(1_000);
  const second = await webContents.executeJavaScript(script);
  const drift = [
    ...diffComputedStyles(first.styles, second.styles),
    ...diffTokens(first.tokens, second.tokens),
    ...diffXtermOptions(first.xterm, second.xterm)
  ];
  if (drift.length > 0) {
    throw new Error(`Snapshot niestabilny - dwie próbki co 1 s różnią się:\n  ${drift.join('\n  ')}`);
  }
  return second;
}

async function runTronGolden(window, mode) {
  const ready = await waitForRendererCondition(window.webContents, READY_EXPRESSION, { timeoutMs: 30_000 });
  if (!ready) throw new Error('HUD nie osiągnął stanu gotowości (boot-complete + LINK ONLINE) w 30 s');
  // Asynchroniczne dociągnięcia po starcie (ustawienia asystenta, katalog
  // motywów, pierwsza próbka telemetrii) - niech zdążą się rozstrzygnąć.
  await delay(1_500);
  const file = goldenPath();
  const updating = mode === 'update-golden';
  let golden = null;
  if (!updating) {
    try {
      golden = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`Nie można wczytać golden ${file}: ${error.message}. Wygeneruj: npm run test:tron-golden:update`, { cause: error });
    }
  }
  const snapshot = await takeStableSnapshot(window.webContents, updating
    ? { tokenNames: readRootTokenNames(), includeInlineTokens: true }
    : { tokenNames: Object.keys(golden.tokens || {}), includeInlineTokens: false });

  if (updating) {
    const missing = Object.entries(snapshot.styles).filter(([, value]) => value === null).map(([selector]) => selector);
    if (missing.length > 0) throw new Error(`Selektory bez elementu w DOM: ${missing.join(', ')}`);
    if (!snapshot.xterm) throw new Error('Brak opcji xterm aktywnej sesji');
    const payload = {
      version: GOLDEN_VERSION,
      description: 'Golden getComputedStyle motywu Tron/GRID. Odświeżanie: docs/tron-golden.md.',
      viewport: snapshot.viewport,
      properties: [...TRON_PROPERTIES],
      styles: snapshot.styles,
      tokens: snapshot.tokens,
      xterm: snapshot.xterm
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`Tron golden zapisany: ${file} (${TRON_SELECTORS.length} selektorów x ${TRON_PROPERTIES.length} właściwości, ${Object.keys(snapshot.tokens).length} tokenów, xterm OK)`);
    return;
  }

  const differences = [];
  if (golden.version !== GOLDEN_VERSION) differences.push(`wersja golden ${golden.version}, oczekiwana ${GOLDEN_VERSION}`);
  if (JSON.stringify(golden.properties) !== JSON.stringify(TRON_PROPERTIES)) {
    differences.push('lista właściwości w teście różni się od golden');
  }
  if (golden.viewport?.width !== snapshot.viewport.width || golden.viewport?.height !== snapshot.viewport.height) {
    differences.push(`viewport ${snapshot.viewport.width}x${snapshot.viewport.height}, golden ${golden.viewport?.width}x${golden.viewport?.height} (EDEX_VISUAL_WIDTH/HEIGHT?)`);
  }
  differences.push(
    ...diffComputedStyles(golden.styles, snapshot.styles),
    ...diffTokens(golden.tokens, snapshot.tokens),
    ...diffXtermOptions(golden.xterm, snapshot.xterm)
  );
  if (differences.length > 0) {
    throw new Error(`Tron golden: ${differences.length} różnic(e)\n  ${differences.join('\n  ')}`);
  }
  console.log(`Tron golden: PASS (${TRON_SELECTORS.length} selektorów x ${TRON_PROPERTIES.length} właściwości, ${Object.keys(golden.tokens).length} tokenów, xterm OK - zgodne 1:1)`);
}

function runTronGoldenTest(window, { mode }) {
  window.webContents.once('did-finish-load', () => {
    runTronGolden(window, mode)
      .then(() => {
        process.exitCode = 0;
      })
      .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      })
      .finally(() => app.quit());
  });
}

module.exports = { TRON_PROPERTIES, TRON_SELECTORS, diffComputedStyles, diffTokens, diffXtermOptions, runTronGoldenTest };
