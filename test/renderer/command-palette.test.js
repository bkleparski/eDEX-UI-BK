'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rank, handleKey } = require('../../src/renderer/command-palette');

test('prefiks, początek słowa, podciąg i brak dopasowania', () => {
  assert.deepEqual(['Terminal', 'Nowy terminal', 'Test rejestru', 'Pliki'].map(title => rank(title, 'TeR')), [0, 1, 2, Infinity]);
});

test('strzałki zawijają wybór, Enter wykonuje, Escape zamyka', () => {
  let index = 0;
  let executed;
  let closed = false;
  const press = key => handleKey(key, 3, index, i => { index = i; }, i => { executed = i; }, () => { closed = true; });
  press('ArrowUp');
  press('Enter');
  assert.equal(executed, 2);
  press('ArrowDown');
  assert.equal(index, 0);
  press('Escape');
  assert.ok(closed);
});
