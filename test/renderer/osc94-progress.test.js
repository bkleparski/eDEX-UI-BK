'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseOsc94, pickTabProgress, progressBadgeLabel } = require('../../src/renderer/osc94-progress.js');

test('parseOsc94 reads every ConEmu state with its percent', () => {
  assert.deepEqual(parseOsc94('4;1;50'), { state: 'normal', percent: 50 });
  assert.deepEqual(parseOsc94('4;0'), { state: 'none', percent: null });
  assert.deepEqual(parseOsc94('4;2'), { state: 'error', percent: null });
  assert.deepEqual(parseOsc94('4;3'), { state: 'indeterminate', percent: null });
  assert.deepEqual(parseOsc94('4;4;75'), { state: 'paused', percent: 75 });
  assert.deepEqual(parseOsc94('4;1'), { state: 'normal', percent: null });
  assert.deepEqual(parseOsc94('4;1;0'), { state: 'normal', percent: 0 });
  assert.deepEqual(parseOsc94('4;1;100'), { state: 'normal', percent: 100 });
});

test('parseOsc94 clamps out-of-range percents like terminals do', () => {
  assert.deepEqual(parseOsc94('4;1;101'), { state: 'normal', percent: 100 });
  assert.deepEqual(parseOsc94('4;4;999'), { state: 'paused', percent: 100 });
});

test('parseOsc94 rejects notifications and malformed payloads instead of guessing', () => {
  for (const value of ['', '4', '4;', '4;5', '4;1;5x', '4;1;50.5', '4;-1;50', '4;1;50;60',
    'notify;Codex;Approval required', 'finished', '4;1;' + '9'.repeat(20), null, undefined, 50]) {
    assert.equal(parseOsc94(value), null, `payload: ${String(value)}`);
  }
});

test('pickTabProgress prefers the focused pane, then the freshest background report', () => {
  const entries = [
    { sessionId: 'a', progress: { state: 'normal', percent: 10 }, updatedAt: 100 },
    { sessionId: 'b', progress: { state: 'normal', percent: 90 }, updatedAt: 200 },
    { sessionId: 'c', progress: null, updatedAt: 300 }
  ];
  assert.equal(pickTabProgress(entries, 'a').sessionId, 'a');
  assert.equal(pickTabProgress(entries, 'c').sessionId, 'b');
  assert.equal(pickTabProgress(entries, 'missing').sessionId, 'b');
  assert.equal(pickTabProgress([{ sessionId: 'a', progress: null }], 'a'), null);
  assert.equal(pickTabProgress([], 'a'), null);
});

test('progressBadgeLabel renders only numeric percents', () => {
  assert.equal(progressBadgeLabel({ state: 'normal', percent: 42 }), '42%');
  assert.equal(progressBadgeLabel({ state: 'paused', percent: 0 }), '0%');
  assert.equal(progressBadgeLabel({ state: 'indeterminate', percent: null }), null);
  assert.equal(progressBadgeLabel(null), null);
});
