'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { allocateFreeSessionNumber } = require('../../src/renderer/tabs.js');

test('allocateFreeSessionNumber wydaje kolejne numery 1..99 i recyklinguje wolne zamiast 100', () => {
  const occupied = new Map();
  let next = 1;
  for (let i = 1; i <= 99; i += 1) {
    const result = allocateFreeSessionNumber(occupied, next);
    assert.equal(result.number, i);
    next = result.nextStart;
  }
  // Po 99 wraca na 1, nie wydaje 100 (main.js wymaga /^tty-[0-9]{2}$/).
  assert.equal(next, 1);
  occupied.set('tty-01', {});
  occupied.set('tty-02', {});
  const recycled = allocateFreeSessionNumber(occupied, next);
  assert.equal(recycled.number, 3);
  assert.equal(recycled.nextStart, 4);
  assert.match(`tty-${String(recycled.number).padStart(2, '0')}`, /^tty-[0-9]{2}$/);
});

test('allocateFreeSessionNumber zwraca null gdy wszystkie 99 numerów są zajęte', () => {
  const occupied = new Map();
  for (let i = 1; i <= 99; i += 1) {
    occupied.set(`tty-${String(i).padStart(2, '0')}`, {});
  }
  const result = allocateFreeSessionNumber(occupied, 1);
  assert.equal(result.number, null);
});
