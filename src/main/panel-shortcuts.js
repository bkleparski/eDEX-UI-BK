'use strict';

const { createActionRegistry, PANEL_ACTION_IDS } = require('../renderer/actions');

function createPanelShortcuts(bindings, run, platform = process.platform) {
  const mac = platform === 'darwin';
  const actions = createActionRegistry({
    primaryModifier: event => mac ? event.metaKey : event.ctrlKey,
    secondaryModifier: event => mac ? event.ctrlKey : event.metaKey
  });
  for (const id of PANEL_ACTION_IDS) {
    const defaultKeys = bindings?.[id];
    if (!Array.isArray(defaultKeys)) throw new TypeError('Nieprawidłowa konfiguracja skrótów paneli.');
    actions.register({ id, title: id, defaultKeys, run: () => run(id), repeat: false, stopPropagation: false });
  }
  return (event, input) => input.type === 'keyDown' && actions.handleKeydown({
    code: input.code,
    metaKey: input.meta === true,
    ctrlKey: input.control === true,
    altKey: input.alt === true,
    shiftKey: input.shift === true,
    repeat: input.isAutoRepeat,
    isComposing: input.isComposing,
    preventDefault: () => event.preventDefault()
  });
}

module.exports = { createPanelShortcuts };
