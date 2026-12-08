'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { browserSplit: split } = require('../../src/renderer/browser-split.js');

test('bounds keep both panes at their minimum width', () => {
  assert.deepEqual(split.bounds(900), { min: 280, max: 900 - 10 - 280 });
  // W wąskim oknie przeglądarka oddaje miejsce terminalowi.
  assert.deepEqual(split.bounds(400), { min: 110, max: 110 });
  assert.deepEqual(split.bounds(0), { min: 0, max: 0 });
});

test('clamp restricts to bounds and tolerates garbage', () => {
  assert.equal(split.clamp(100, 1000), 280);
  assert.equal(split.clamp(5000, 1000), 710);
  assert.equal(split.clamp(400.4, 1000), 400);
  assert.equal(split.clamp(NaN, 1000), 280);
  assert.equal(split.clamp(undefined, 1000), 280);
});

test('stored preference re-clamps when the surface shrinks and recovers when it grows', () => {
  assert.equal(split.clamp(600, 1400), 600);
  assert.equal(split.clamp(650, 900), 610);
  assert.equal(split.clamp(600, 800), 510);
  assert.equal(split.clamp(600, 1400), 600);
});

test('compact browser minimum stays below the terminal limit when space is constrained', () => {
  assert.deepEqual(split.bounds(900, 360), { min: 360, max: 610 });
  assert.equal(split.clamp(280, 900, 360), 360);
  assert.deepEqual(split.bounds(580, 360), { min: 290, max: 290 });
});

test('default width splits the free space evenly', () => {
  assert.equal(split.defaultWidth(1010), 500);
  assert.equal(split.defaultWidth(300), 10);
});

test('keyboard: Left widens, Right narrows, Shift is a larger step, Home/End jump', () => {
  assert.equal(split.keyboardWidth(400, 'ArrowLeft', false, 1000), 416);
  assert.equal(split.keyboardWidth(400, 'ArrowRight', false, 1000), 384);
  assert.equal(split.keyboardWidth(400, 'ArrowLeft', true, 1000), 448);
  assert.equal(split.keyboardWidth(700, 'ArrowLeft', false, 1000), 710);
  assert.equal(split.keyboardWidth(290, 'ArrowRight', false, 1000), 280);
  assert.equal(split.keyboardWidth(400, 'Home', false, 1000), 280);
  assert.equal(split.keyboardWidth(400, 'End', false, 1000), 710);
  assert.equal(split.keyboardWidth(400, 'Enter', false, 1000), null);
});
