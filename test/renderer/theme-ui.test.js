'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class Element {
  constructor(tagName = 'div') {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this.listeners = {};
    this.value = '';
    this.checked = false;
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
  }
  add(option) { this.children.push(option); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute() {}
  get firstElementChild() { return this.children[0]; }
  dispatch(type) { this.listeners[type]?.({ target: this }); }
}

function loadUi(theme, apiOverrides = {}) {
  const elements = new Map();
  // Atrapy przycisków galerii trybów (.mode-gallery button) — theme-ui wiąże
  // je na starcie i odświeża ich stan w render().
  const modeButtons = [new Element('button'), new Element('button')];
  modeButtons[0].dataset.mode = 'dark';
  modeButtons[1].dataset.mode = 'light';
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement: tag => new Element(tag),
    querySelectorAll(selector) {
      return selector === '.mode-gallery button' ? modeButtons : [];
    }
  };
  const changes = [];
  const api = {
    accents: [], terminalColors: [], presets: [],
    terminalFonts: [{ id: 'geist', label: 'Geist Mono', family: 'Geist Mono', note: 'test' }],
    fontSizes: [12], scrollbackSizes: [1_000],
    get: () => theme,
    appearance: () => ({ fontFamily: 'Geist Mono', fontSize: 12 }),
    accentColor: accent => accent.swatch,
    set: patch => changes.push(patch),
    applyPreset: id => changes.push({ preset: id }),
    reset: () => changes.push({ reset: true }),
    onChange() {}, onCatalogChange() {},
    ...apiOverrides
  };
  const context = {
    window: { themeApi: api }, document, Option: class extends Element {
      constructor(label, value) { super('option'); this.textContent = label; this.value = value; }
    },
    themedTerminalPalette: () => ({ background: '#111', foreground: '#fff', cursor: '#fff' })
  };
  const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/theme-ui.js'), 'utf8');
  vm.runInNewContext(source, context);
  return { elements, changes, api, modeButtons };
}

function completeTheme() {
  return {
    style: 'signal', mode: 'dark', accent: 'cyan', terminalColor: 'cyan',
    uiFont: 'mona', proseFont: 'mona', displayFont: 'mona', codeFont: 'geist', terminalFont: 'geist',
    terminalFontSize: 12, terminalScrollback: 1_000, clipboardWrite: true,
    uiFontSize: 13, uiFontWeight: 500, panelRadius: 14, controlRadius: 9, controlHeight: 32,
    panelOpacity: 88, borderOpacity: 62, glowStrength: 0, density: 'comfortable',
    shellPadding: 10, workspaceGap: 10, labelSpacing: 0, titleSpacing: 0, labelCase: 'original',
    grid: false, brackets: false, vignette: false, scanlines: false
  };
}

test('theme UI binds ranges, font roles, selects and effect toggles to real JSON keys', () => {
  const { elements, changes } = loadUi(completeTheme());
  elements.get('themePanelRadius').value = '18';
  elements.get('themePanelRadius').dispatch('input');
  elements.get('themeUiFontWeight').value = '600';
  elements.get('themeUiFontWeight').dispatch('change');
  elements.get('themeUiFont').value = 'chakra';
  elements.get('themeUiFont').dispatch('change');
  elements.get('themeGrid').checked = true;
  elements.get('themeGrid').dispatch('change');
  assert.deepEqual(JSON.parse(JSON.stringify(changes)), [
    { panelRadius: 18 }, { uiFontWeight: 600 }, { uiFont: 'chakra' }, { grid: true }
  ]);
  assert.equal(elements.get('themePanelRadiusValue').textContent, '14 px');
});

test('theme UI renders custom JSON presets and applies the selected one', () => {
  const { elements, changes } = loadUi(completeTheme(), {
    presets: [{ id: 'CUSTOM:soft', name: 'Soft' }]
  });
  assert.equal(elements.get('themePresetRow').hidden, false);
  elements.get('themePreset').value = 'CUSTOM:soft';
  elements.get('themePreset').dispatch('change');
  assert.deepEqual(changes, [{ preset: 'CUSTOM:soft' }]);
});
