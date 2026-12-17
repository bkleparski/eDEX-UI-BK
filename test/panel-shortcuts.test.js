'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createPanelShortcuts } = require('../src/main/panel-shortcuts');
const { createActionRegistry, PANEL_ACTION_IDS } = require('../src/renderer/actions');

const defaults = {
  'workspace.open-browser': ['Mod+Shift+KeyB'],
  'workspace.toggle-openbot': ['Mod+Shift+KeyO']
};

function fixture(bindings, platform) {
  const actions = [];
  const handle = createPanelShortcuts(bindings, id => actions.push(id), platform);
  function press(code, input = {}) {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    const matched = handle(event, { type: 'keyDown', code, ...input });
    assert.equal(matched, prevented);
    return matched;
  }
  return { actions, press };
}

test('native panels route both shortcuts once and leave plain typing to the page', () => {
  const { press, actions } = fixture(defaults, 'darwin');
  const mod = { meta: true, shift: true };
  assert.equal(press('KeyB', mod), true);
  assert.equal(press('KeyB', { ...mod, isAutoRepeat: true }), true);
  assert.equal(press('KeyO', mod), true);
  assert.equal(press('KeyO', { ...mod, type: 'keyUp' }), false);
  for (const code of ['KeyB', 'KeyO', 'Equal']) assert.equal(press(code), false);
  assert.equal(press('KeyO', { ...mod, control: true }), false);
  assert.equal(press('KeyB', { ...mod, alt: true }), false);
  assert.deepEqual(actions, ['workspace.open-browser', 'workspace.toggle-openbot']);
});

test('native panels honor rebound, disabled and platform-specific shortcuts', () => {
  const { press, actions } = fixture({ 'workspace.open-browser': [], 'workspace.toggle-openbot': ['Mod+Alt+KeyY'] }, 'linux');
  assert.equal(press('KeyB', { control: true, shift: true }), false);
  assert.equal(press('KeyO', { control: true, shift: true }), false);
  assert.equal(press('KeyY', { meta: true, alt: true }), false);
  assert.equal(press('KeyY', { control: true, alt: true }), true);
  assert.deepEqual(actions, ['workspace.toggle-openbot']);
  assert.throws(() => createPanelShortcuts({ ...defaults, 'workspace.toggle-openbot': ['KeyO'] }, () => {}), /modyfikatora/);
});

test('invalid rebindings leave both dispatchers intact and later updates still reach native panels', () => {
  const renderer = createActionRegistry({
    primaryModifier: event => event.metaKey === true,
    secondaryModifier: event => event.ctrlKey === true
  });
  const [browser, openBot] = PANEL_ACTION_IDS;
  for (const id of PANEL_ACTION_IDS) {
    renderer.register({ id, title: id, defaultKeys: defaults[id], run() {} });
  }
  let native = fixture(defaults, 'darwin');
  let updates = 0;
  renderer.onBindingsChange(() => {
    const bindings = Object.fromEntries(PANEL_ACTION_IDS.map(id => [id, renderer.getKeys(id)]));
    native = fixture(bindings, 'darwin');
    updates++;
  });

  const ninthKey = Array.from({ length: 9 }, (_, i) => 'Mod+Digit' + i);
  for (const invalid of [ninthKey, ['Mod+' + 'X'.repeat(77)]]) {
    assert.throws(() => renderer.setKeys(browser, invalid), /konfiguracja/);
  }
  assert.equal(updates, 0);
  assert.deepEqual(renderer.getKeys(browser), defaults[browser]);
  assert.deepEqual(renderer.getKeys(openBot), defaults[openBot]);

  const mod = { meta: true, shift: true };
  assert.equal(native.press('KeyB', mod), true);
  assert.equal(native.press('KeyO', mod), true);
  renderer.setKeys(openBot, []);
  assert.equal(native.press('KeyO', mod), false);
  assert.equal(native.press('KeyB', mod), true);
  renderer.setKeys(browser, ['Mod+Shift+KeyY']);
  assert.equal(updates, 2);
  assert.equal(native.press('KeyB', mod), false);
  assert.equal(native.press('KeyY', mod), true);
});
