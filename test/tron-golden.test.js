'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { TRON_PROPERTIES, TRON_SELECTORS, diffComputedStyles, diffTokens, diffXtermOptions } = require('../src/main/e2e/tron-golden');

const sample = () => ({
  body: { color: 'rgb(0, 229, 255)', opacity: '1' },
  '.panel': { color: 'rgb(8, 127, 156)', opacity: '1' },
  '#hidden': null
});

test('diffComputedStyles: identyczne mapy nie dają różnic', () => {
  assert.deepEqual(diffComputedStyles(sample(), sample()), []);
});

test('diffComputedStyles: zmieniona właściwość wskazuje selektor, właściwość i obie wartości', () => {
  const actual = sample();
  actual['.panel'].color = 'rgb(9, 127, 156)';
  const differences = diffComputedStyles(sample(), actual);
  assert.equal(differences.length, 1);
  assert.match(differences[0], /\.panel \{ color \}/);
  assert.match(differences[0], /rgb\(8, 127, 156\)/);
  assert.match(differences[0], /rgb\(9, 127, 156\)/);
});

test('diffComputedStyles: zniknięcie, pojawienie się i nowy selektor to różnice', () => {
  const vanished = sample();
  vanished.body = null;
  assert.match(diffComputedStyles(sample(), vanished)[0], /zniknął z DOM/);

  const appeared = sample();
  appeared['#hidden'] = { color: 'red', opacity: '1' };
  assert.match(diffComputedStyles(sample(), appeared)[0], /pojawił się w DOM/);

  const extra = { ...sample(), '.new': { color: 'red' } };
  assert.match(diffComputedStyles(sample(), extra)[0], /brak w golden/);
  assert.match(diffComputedStyles(extra, sample())[0], /nie ma go już w liście testu/);
});

test('diffComputedStyles: dodatkowa lub brakująca właściwość też jest różnicą', () => {
  const actual = sample();
  delete actual.body.opacity;
  assert.equal(diffComputedStyles(sample(), actual).length, 1);
});

test('diffTokens: zmiana i brak tokenu to różnice, nowy token w próbce nie', () => {
  const golden = { '--cyan': '#00e5ff', '--cyan-dim': '#087f9c' };
  assert.deepEqual(diffTokens(golden, { ...golden, '--nowy': '1' }), []);
  assert.equal(diffTokens(golden, { ...golden, '--cyan': '#00e5fe' }).length, 1);
  assert.match(diffTokens(golden, { '--cyan': '#00e5ff' })[0], /\(brak\)/);
});

test('diffXtermOptions: identyczne opcje bez różnic, zmiana fontu lub koloru motywu jest raportowana', () => {
  const base = {
    fontFamily: '"Monaspace Neon NF", monospace',
    fontSize: 12,
    lineHeight: 1.16,
    letterSpacing: 0.2,
    theme: { foreground: '#00e5ff', selectionBackground: '#00e5ff40' }
  };
  assert.deepEqual(diffXtermOptions(base, { ...base, theme: { ...base.theme } }), []);
  const changed = { ...base, fontSize: 13, theme: { ...base.theme, selectionBackground: '#00e5ff30' } };
  const diffs = diffXtermOptions(base, changed);
  assert.equal(diffs.length, 2);
  assert.match(diffs[0], /xterm\.fontSize/);
  assert.match(diffs[1], /xterm\.theme\.selectionBackground/);
});

test('lista selektorów i właściwości: bez duplikatów, wymagane właściwości obecne', () => {
  assert.equal(new Set(TRON_SELECTORS).size, TRON_SELECTORS.length);
  assert.equal(new Set(TRON_PROPERTIES).size, TRON_PROPERTIES.length);
  for (const property of ['color', 'background-color', 'border-color', 'border-radius', 'box-shadow', 'text-shadow', 'font-family', 'font-size', 'text-transform', 'content', 'display', 'opacity']) {
    assert.ok(TRON_PROPERTIES.includes(property), `brak właściwości ${property}`);
  }
  assert.ok(TRON_SELECTORS.length >= 44);
});
