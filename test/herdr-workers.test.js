'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHerdrWorkerRegistry } = require('../src/renderer/herdr-workers');

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value)
  };
}

test('Herdr worker labels keep stable numbers across pane order and registry reload', () => {
  const storage = memoryStorage();
  const registry = createHerdrWorkerRegistry(storage);
  const first = { machineId: 'coding', workspaceId: 'project', paneId: 'pane-a' };
  const second = { machineId: 'coding', workspaceId: 'project', paneId: 'pane-b' };
  assert.equal(registry.numberFor(first), 1);
  assert.equal(registry.numberFor(second), 2);
  assert.equal(createHerdrWorkerRegistry(storage).numberFor(second), 2);
  assert.equal(createHerdrWorkerRegistry(storage).numberFor(first), 1);
});

test('Herdr worker numbering spans Herdr workspaces inside one UI workspace', () => {
  const registry = createHerdrWorkerRegistry(memoryStorage());
  assert.equal(registry.numberFor({ machineId: 'coding', workspaceId: 'herdr-one', paneId: 'same', numberScopeId: 'ui-one' }), 1);
  assert.equal(registry.numberFor({ machineId: 'coding', workspaceId: 'herdr-two', paneId: 'same', numberScopeId: 'ui-one' }), 2);
  assert.equal(registry.numberFor({ machineId: 'coding', workspaceId: 'herdr-one', paneId: 'other', numberScopeId: 'ui-two' }), 1);
  assert.equal(registry.numberFor({ machineId: 'fedora', workspaceId: 'herdr-one', paneId: 'same', numberScopeId: 'ui-one' }), 1);
  assert.equal(registry.numberFor({ machineId: 'coding', workspaceId: 'herdr-one', paneId: 'second', numberScopeId: 'ui-one' }), 3);
});
