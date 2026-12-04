'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { segments, cleanError, summary } = require('../../src/renderer/project-search');

test('segments split a line into plain and highlighted parts', () => {
  assert.deepEqual(segments('a foo b foo', [[2, 5], [8, 11]]), [['a ', false], ['foo', true], [' b ', false], ['foo', true]]);
  assert.deepEqual(segments('<b>x</b>', [[3, 4]]), [['<b>', false], ['x', true], ['</b>', false]]);
  assert.deepEqual(segments('abc', [[1, 99], [0, 2]]), [['ab', true], ['c', true]]);
  assert.deepEqual(segments('', []), [['', false]]);
  assert.deepEqual(segments('abc', [[5, 9]]), [['abc', false]]);
});

test('error and summary texts', () => {
  assert.equal(cleanError(new Error("Error invoking remote method 'search:project': Error: Invalid terminal session ID.")), 'Invalid terminal session ID.');
  assert.equal(summary({ total: 3, fileCount: 2, engine: 'rg', truncated: false }), 'Trafienia: 3 · pliki: 2 · rg');
  assert.match(summary({ total: 500, fileCount: 9, engine: 'rg', truncated: true, reason: 'limit' }), /obcięto/);
  assert.match(summary({ total: 5, fileCount: 1, engine: 'git grep', truncated: true, reason: 'timeout' }), /5 s/);
});
