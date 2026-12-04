'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { selectBackgroundSessions, mapWithConcurrency } = require('../src/main/metadata-scheduler');

test('tło: pomija aktywną sesję i limituje batch', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `tty-${i}`);
  const picked = selectBackgroundSessions(ids, 'tty-0', new Map(), 10_000);
  assert.equal(picked.length, 4);
  assert.ok(!picked.includes('tty-0'));
});

test('tło: round-robin - najstarsze odpytanie pierwsze, świeże pomijane', () => {
  const last = new Map([['a', 9_000], ['b', 1_000], ['c', 2_000], ['d', 500], ['e', 8_000]]);
  const picked = selectBackgroundSessions(['a', 'b', 'c', 'd', 'e', 'f'], 'x', last, 10_000, { batchSize: 3 });
  assert.deepEqual(picked, ['f', 'd', 'b']);
  assert.deepEqual(selectBackgroundSessions(['a', 'e'], 'x', last, 10_000), []);
});

test('tło: każda sesja odświeżona w ograniczonym czasie (24 sesje)', () => {
  const ids = Array.from({ length: 24 }, (_, i) => `tty-${i}`);
  const last = new Map();
  let maxGap = 0;
  for (let now = 0; now <= 20_000; now += 500) {
    for (const id of selectBackgroundSessions(ids, 'tty-0', last, now)) {
      maxGap = Math.max(maxGap, now - (last.get(id) ?? 0));
      last.set(id, now);
    }
  }
  assert.ok(maxGap <= 5_000, `maxGap=${maxGap}`);
  assert.equal(last.size, 23);
});

test('mapWithConcurrency: limit współbieżności i zachowanie kolejności', async () => {
  let running = 0;
  let peak = 0;
  const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    return n * 2;
  });
  assert.equal(peak, 4);
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14, 16, 18]);
  assert.deepEqual(await mapWithConcurrency([], 4, async (x) => x), []);
});
