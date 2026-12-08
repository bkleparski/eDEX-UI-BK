'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { applyAgentNavigationUpdate } = require('../src/main/zsh-navigation');

function navigation(environment, permissions, { failOn = null } = {}) {
  const calls = [];
  return {
    calls,
    setAgentEnvironment(value) {
      if (failOn === 'environment') throw new Error('rename failed');
      calls.push(['environment', value]);
    },
    setAgentPermissions(value) {
      if (failOn === 'permissions') throw new Error('rename failed');
      calls.push(['permissions', value]);
    },
    environment,
    permissions
  };
}

test('settings change reaches every open terminal and reports the ones that failed', () => {
  const first = navigation();
  const broken = navigation(null, null, { failOn: 'permissions' });
  const last = navigation();
  const stale = applyAgentNavigationUpdate([first, undefined, broken, last], { environment: 'direct', permissions: 'yolo' });
  assert.equal(stale, 1);
  assert.deepEqual(first.calls, [['environment', 'direct'], ['permissions', 'yolo']]);
  assert.deepEqual(broken.calls, [['environment', 'direct']]);
  assert.deepEqual(last.calls, [['environment', 'direct'], ['permissions', 'yolo']]);
});

test('only the changed setting is written', () => {
  const target = navigation();
  assert.equal(applyAgentNavigationUpdate([target], { permissions: 'yolo' }), 0);
  assert.deepEqual(target.calls, [['permissions', 'yolo']]);
  assert.equal(applyAgentNavigationUpdate([target], {}), 0);
  assert.deepEqual(target.calls, [['permissions', 'yolo']]);
});
