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

test('Desktop Next uses the same numeric build in source and packaged metadata', () => {
  const { version, build } = require('../package.json');
  assert.equal(build.extraMetadata.bundleVersion, build.mac.bundleVersion);
  assert.equal(fullVersion({ version, ...build.extraMetadata }), build.mac.bundleVersion);
  assert.equal(fullVersion({ version: '0.5.0-dev', bundleVersion: '0.5.0.2' }), '0.5.0.2');
  for (const bundleVersion of ['0.5.1.2', '0.5.0-dev.2', '0.5.0.2x', '0.5.0.1.2', 2]) {
    assert.equal(fullVersion({ version: '0.5.0-dev', bundleVersion }), '0.5.0-dev');
  }
  assert.equal(fullVersion({ version: '0.5.0-beta', bundleVersion: '0.5.0.2' }), '0.5.0-beta');
});
