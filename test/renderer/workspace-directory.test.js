'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createWorkspaceLibrary } = require('../../src/renderer/workspace-session');

test('przypisanie katalogu wskazuje workspace po ID i zachowuje jego sesję', () => {
  const library = createWorkspaceLibrary(null, null);
  const target = library.add('Pusty obszar', false);
  const session = structuredClone(target.session);
  const root = '/Users/test/Projekty/przypisany';

  assert.equal(library.setRoot(root, 'local', target.id), target);
  assert.equal(target.id, 'ws-1');
  assert.equal(target.name, 'Pusty obszar');
  assert.equal(target.root, root);
  assert.equal(target.source, 'local');
  assert.deepEqual(target.session, session);

  const serialized = JSON.stringify(library.state);
  const reopened = createWorkspaceLibrary(serialized, null);
  const restored = reopened.state.workspaces.find(workspace => workspace.id === target.id);
  assert.equal(restored.name, 'Pusty obszar');
  assert.equal(restored.root, root);
  assert.equal(restored.source, 'local');
  assert.deepEqual(restored.session, session);
});

test('przypisanie do jawnego workspace może współdzielić katalog', () => {
  const library = createWorkspaceLibrary(null, null);
  const first = library.add('Pierwszy', false);
  const second = library.add('Drugi', false);
  const root = '/Users/test/Projekty/wspolny';

  assert.equal(library.setRoot(root, 'local', first.id), first);
  assert.equal(library.setRoot(root, 'local', second.id), second);
  assert.equal(first.root, root);
  assert.equal(second.root, root);
  assert.equal(library.active().id, 'default', 'setRoot nie przełącza aktywnego workspace');
});
