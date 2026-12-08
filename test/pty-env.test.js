'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizePtyEnv } = require('../src/main/pty-env');

test('PTY inherits user variables and drops npm launch metadata', () => {
  const keep = { PATH: '/bin', CUSTOM: '1' };
  const env = { ...keep, NO_COLOR: '1', NODE: '/bin/node', npm_node_execpath: '/bin/node', NPM_CONFIG_PREFIX: '/tmp',
    npm_package_name: 'app', npm_lifecycle_event: 'start', npm_command: 'start', npm_execpath: 'npm', INIT_CWD: '/' };
  assert.deepEqual(sanitizePtyEnv(env), keep);
  assert.deepEqual(sanitizePtyEnv({ ...env, NODE: 'custom' }), { ...keep, NODE: 'custom' });
  assert.equal(env.NODE, '/bin/node');
});
