'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { fullVersion } = require('../src/main/app-version');

test('HUD version uses the full macOS build number', () => {
  assert.equal(fullVersion({ version: '0.4.21', build: { mac: { bundleVersion: '0.4.21.16' } } }), '0.4.21.16');
  assert.equal(fullVersion({ version: '0.4.21', build: { mac: { bundleVersion: '0.4.22.1' } } }), '0.4.21');
  assert.equal(fullVersion({ version: '0.4.21' }), '0.4.21');
  assert.equal(fullVersion({}), '');
  assert.equal(fullVersion(require('../package.json')), require('../package.json').build.mac.bundleVersion);
});
