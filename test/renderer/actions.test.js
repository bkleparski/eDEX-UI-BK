'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createActionRegistry, normalizeKeys, parseKeys, RESERVED_KEYS } = require('../../src/renderer/actions.js');

// Platforma "darwin": modyfikator główny = ⌘ (metaKey), drugi = ⌃ (ctrlKey).
const darwin = {
  primaryModifier: (event) => event.metaKey === true,
  secondaryModifier: (event) => event.ctrlKey === true
};

function makeEvent(code, modifiers = {}) {
  const event = {
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
    prevented: false,
    stopped: false
  };
  event.preventDefault = () => { event.prevented = true; };
  event.stopPropagation = () => { event.stopped = true; };
  return event;
}

function makeRegistry(options = darwin) {
  return createActionRegistry(options);
}

test('normalizeKeys: kanoniczna kolejność modyfikatorów i walidacja', () => {
  assert.equal(normalizeKeys('Shift+Mod+KeyL'), 'Mod+Shift+KeyL');
  assert.equal(normalizeKeys('Shift+Alt+Mod+ArrowUp'), 'Mod+Alt+Shift+ArrowUp');
  assert.equal(normalizeKeys('Escape'), 'Escape');
  for (const invalid of ['', 'Mod+', '+KeyA', 'Mod+Mod+KeyA', 'Hyper+KeyA', 'Mod+Shift', null, 42]) {
    assert.throws(() => normalizeKeys(invalid), TypeError, `powinno odrzucić ${JSON.stringify(invalid)}`);
  }
});

test('register: wymaga id, tytułu i run; id musi być unikalne', () => {
  const registry = makeRegistry();
  assert.throws(() => registry.register({ title: 'x', run() {} }), /id/);
  assert.throws(() => registry.register({ id: 'a', run() {} }), /tytułu/);
  assert.throws(() => registry.register({ id: 'a', title: 'A' }), /run/);
  assert.throws(() => registry.register({ id: 'a', title: 'A', run() {}, when: true }), /when/);
  assert.throws(() => registry.register({ id: 'a', title: 'A', run() {}, defaultKeys: 'Mod+KeyA' }), /tablicą/);

  registry.register({ id: 'a', title: 'A', defaultKeys: ['Mod+KeyA'], run() {} });
  assert.throws(
    () => registry.register({ id: 'a', title: 'Inna', defaultKeys: ['Mod+KeyB'], run() {} }),
    /już zarejestrowana/
  );
  // Nieudana rejestracja nie zostawia śladu.
  assert.deepEqual(registry.list().map((item) => item.id), ['a']);
});

test('list: zwraca kopie z kanonicznymi klawiszami, kontekstem i stanem enabled', () => {
  const registry = makeRegistry();
  let enabled = false;
  registry.register({ id: 'plain', title: 'Zwykła', defaultKeys: ['Shift+Mod+KeyL'], run() {} });
  registry.register({ id: 'ctx', title: 'Kontekstowa', defaultKeys: ['Mod+KeyF'], when: () => enabled, run() {} });
  registry.register({ id: 'palette-only', title: 'Bez skrótu', run() {} });

  const items = registry.list();
  assert.deepEqual(items.map((item) => item.id), ['plain', 'ctx', 'palette-only']);
  assert.deepEqual(items[0].defaultKeys, ['Mod+Shift+KeyL']);
  assert.equal(items[0].contextual, false);
  assert.equal(items[0].enabled, true);
  assert.equal(items[1].contextual, true);
  assert.equal(items[1].enabled, false);
  assert.deepEqual(items[2].defaultKeys, []);

  enabled = true;
  assert.equal(registry.list()[1].enabled, true);
  items[0].defaultKeys.push('Mod+KeyZ');
  assert.deepEqual(registry.list()[0].defaultKeys, ['Mod+Shift+KeyL'], 'mutacja wyniku nie psuje rejestru');
});

test('run(id): wykonuje akcję, respektuje when, nieznane id zwraca false', () => {
  const registry = makeRegistry();
  let calls = 0;
  let allowed = true;
  registry.register({ id: 'go', title: 'Go', when: () => allowed, run: () => { calls += 1; } });

  assert.equal(registry.run('go'), true);
  assert.equal(calls, 1);
  allowed = false;
  assert.equal(registry.run('go'), false);
  assert.equal(calls, 1);
  assert.equal(registry.run('nie-ma'), false);
});

test('handleKeydown: dopasowuje ⌘+klawisz, robi preventDefault i stopPropagation, zwraca true', () => {
  const registry = makeRegistry();
  const calls = [];
  registry.register({ id: 'scan', title: 'Scanlines', defaultKeys: ['Mod+Shift+KeyL'], run: () => calls.push('scan') });

  const event = makeEvent('KeyL', { metaKey: true, shiftKey: true });
  assert.equal(registry.handleKeydown(event), true);
  assert.deepEqual(calls, ['scan']);
  assert.equal(event.prevented, true);
  assert.equal(event.stopped, true);
});

test('handleKeydown: ścisłe modyfikatory - dodatkowy lub brakujący nie pasuje', () => {
  const registry = makeRegistry();
  const calls = [];
  registry.register({ id: 'clear', title: 'Clear', defaultKeys: ['Mod+KeyK'], run: () => calls.push('clear') });
  registry.register({ id: 'keys', title: 'Keys', defaultKeys: ['Mod+Shift+KeyK'], run: () => calls.push('keys') });

  assert.equal(registry.handleKeydown(makeEvent('KeyK')), false, 'bez ⌘');
  assert.equal(registry.handleKeydown(makeEvent('KeyK', { metaKey: true, altKey: true })), false, '⌥⌘K');
  assert.equal(registry.handleKeydown(makeEvent('KeyK', { metaKey: true, ctrlKey: true })), false, '⌃⌘K');
  assert.equal(registry.handleKeydown(makeEvent('KeyK', { ctrlKey: true })), false, '⌃K na macOS');
  assert.deepEqual(calls, []);

  // ⌘K czyści scrollback i nie uruchamia innej akcji z modyfikatorem Shift.
  assert.equal(registry.handleKeydown(makeEvent('KeyK', { metaKey: true })), true);
  assert.equal(registry.handleKeydown(makeEvent('KeyK', { metaKey: true, shiftKey: true })), true);
  assert.deepEqual(calls, ['clear', 'keys']);
});

test('handleKeydown: niedopasowane zdarzenie nie jest blokowane', () => {
  const registry = makeRegistry();
  registry.register({ id: 'a', title: 'A', defaultKeys: ['Mod+KeyA'], run() {} });
  const event = makeEvent('KeyB', { metaKey: true });
  assert.equal(registry.handleKeydown(event), false);
  assert.equal(event.prevented, false);
  assert.equal(event.stopped, false);
});

test('handleKeydown: when=false przepuszcza zdarzenie bez preventDefault', () => {
  const registry = makeRegistry();
  let typing = true;
  let calls = 0;
  registry.register({ id: 'search', title: 'Search', defaultKeys: ['Mod+KeyF'], when: () => !typing, run: () => { calls += 1; } });

  const blocked = makeEvent('KeyF', { metaKey: true });
  assert.equal(registry.handleKeydown(blocked), false);
  assert.equal(blocked.prevented, false);
  assert.equal(calls, 0);

  typing = false;
  assert.equal(registry.handleKeydown(makeEvent('KeyF', { metaKey: true })), true);
  assert.equal(calls, 1);
});

test('handleKeydown: stopPropagation=false robi tylko preventDefault', () => {
  const registry = makeRegistry();
  registry.register({ id: 'copy', title: 'Copy', defaultKeys: ['Mod+KeyC'], stopPropagation: false, run() {} });
  const event = makeEvent('KeyC', { metaKey: true });
  assert.equal(registry.handleKeydown(event), true);
  assert.equal(event.prevented, true);
  assert.equal(event.stopped, false);
});

test('handleKeydown: Enter pasuje też z klawiatury numerycznej', () => {
  const registry = makeRegistry();
  let calls = 0;
  registry.register({ id: 'zoom', title: 'Zoom', defaultKeys: ['Mod+Shift+Enter'], run: () => { calls += 1; } });
  assert.equal(registry.handleKeydown(makeEvent('Enter', { metaKey: true, shiftKey: true })), true);
  assert.equal(registry.handleKeydown(makeEvent('NumpadEnter', { metaKey: true, shiftKey: true })), true);
  assert.equal(calls, 2);
});

test('platforma nie-darwin: modyfikator główny to Ctrl, drugi to Meta', () => {
  const registry = makeRegistry({
    primaryModifier: (event) => event.ctrlKey === true,
    secondaryModifier: (event) => event.metaKey === true
  });
  let calls = 0;
  registry.register({ id: 'tab', title: 'Tab', defaultKeys: ['Mod+KeyT'], run: () => { calls += 1; } });
  assert.equal(registry.handleKeydown(makeEvent('KeyT', { metaKey: true })), false);
  assert.equal(registry.handleKeydown(makeEvent('KeyT', { ctrlKey: true, metaKey: true })), false);
  assert.equal(registry.handleKeydown(makeEvent('KeyT', { ctrlKey: true })), true);
  assert.equal(calls, 1);
});

test('handleKeydown: pierwsza pasująca akcja wygrywa, wspólny skrót wymaga when po obu stronach', () => {
  const registry = makeRegistry();
  const calls = [];
  let panelFocused = false;
  registry.register({ id: 'files.filter', title: 'FILES', defaultKeys: ['Mod+KeyF'], when: () => panelFocused, run: () => calls.push('files') });
  registry.register({ id: 'terminal.search', title: 'Terminal', defaultKeys: ['Mod+KeyF'], when: () => true, run: () => calls.push('terminal') });

  registry.handleKeydown(makeEvent('KeyF', { metaKey: true }));
  panelFocused = true;
  registry.handleKeydown(makeEvent('KeyF', { metaKey: true }));
  assert.deepEqual(calls, ['terminal', 'files'], 'FILES ma pierwszeństwo tylko, gdy jego kontekst jest aktywny');

  assert.deepEqual(registry.conflicts(), [{ keys: 'Mod+KeyF', ids: ['files.filter', 'terminal.search'] }]);
});

test('register: wykrywa konflikt skrótu między akcjami bez kontekstu', () => {
  const registry = makeRegistry();
  registry.register({ id: 'one', title: 'One', defaultKeys: ['Mod+KeyD'], run() {} });

  assert.throws(
    () => registry.register({ id: 'two', title: 'Two', defaultKeys: ['Mod+KeyD'], run() {} }),
    /Konflikt skrótu Mod\+KeyD: "one" i "two"/
  );
  // Ten sam skrót zapisany inaczej (kolejność modyfikatorów) to nadal konflikt.
  registry.register({ id: 'three', title: 'Three', defaultKeys: ['Shift+Mod+KeyD'], run() {} });
  assert.throws(
    () => registry.register({ id: 'four', title: 'Four', defaultKeys: ['Mod+Shift+KeyD'], run() {} }),
    /Konflikt skrótu Mod\+Shift\+KeyD/
  );
  // Konflikt z jedną tylko akcją kontekstową też jest błędem.
  registry.register({ id: 'ctx', title: 'Ctx', defaultKeys: ['Mod+KeyG'], when: () => true, run() {} });
  assert.throws(
    () => registry.register({ id: 'plain', title: 'Plain', defaultKeys: ['Mod+KeyG'], run() {} }),
    /Konflikt skrótu/
  );
  assert.deepEqual(registry.conflicts(), []);
  assert.deepEqual(registry.list().map((item) => item.id), ['one', 'three', 'ctx']);
});

test('⇧⌘P jest zarezerwowany na paletę komend i nie jest przechwytywany', () => {
  assert.deepEqual([...RESERVED_KEYS], ['Mod+Shift+KeyP']);
  const registry = makeRegistry();
  assert.throws(
    () => registry.register({ id: 'palette', title: 'Paleta', defaultKeys: ['Mod+Shift+KeyP'], run() {} }),
    /zarezerwowany/
  );
  assert.throws(
    () => registry.register({ id: 'palette2', title: 'Paleta', defaultKeys: ['Shift+Mod+KeyP'], run() {} }),
    /zarezerwowany/
  );
  const event = makeEvent('KeyP', { metaKey: true, shiftKey: true });
  assert.equal(registry.handleKeydown(event), false);
  assert.equal(event.prevented, false);
});

test('błąd w run/when nie wywraca dispatchera i jest zgłaszany', async () => {
  const registry = makeRegistry();
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  try {
    registry.register({ id: 'boom', title: 'Boom', defaultKeys: ['Mod+KeyB'], run() { throw new Error('bum'); } });
    registry.register({ id: 'async-boom', title: 'Async', defaultKeys: ['Mod+KeyJ'], run: () => Promise.reject(new Error('async bum')) });
    registry.register({ id: 'bad-when', title: 'When', defaultKeys: ['Mod+KeyW'], when() { throw new Error('when bum'); }, run() {} });

    assert.equal(registry.handleKeydown(makeEvent('KeyB', { metaKey: true })), true);
    assert.equal(registry.handleKeydown(makeEvent('KeyJ', { metaKey: true })), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(registry.handleKeydown(makeEvent('KeyW', { metaKey: true })), false);
    assert.equal(logged.length, 3);
  } finally {
    console.error = originalError;
  }
});

test('createActionRegistry wymaga funkcji modyfikatorów platformy', () => {
  assert.throws(() => createActionRegistry({}), TypeError);
  assert.throws(() => createActionRegistry({ primaryModifier: () => true }), TypeError);
});

test('parseKeys i normalizeKeys kanonizują NumpadEnter do Enter, dzięki czemu wykrywa konflikty', () => {
  assert.deepEqual(parseKeys('Mod+Shift+NumpadEnter'), { mod: true, alt: false, shift: true, code: 'Enter' });
  assert.equal(normalizeKeys('Mod+Shift+NumpadEnter'), 'Mod+Shift+Enter');

  const registry = createActionRegistry({
    primaryModifier: (event) => event.metaKey === true,
    secondaryModifier: (event) => event.ctrlKey === true
  });
  registry.register({ id: 'a', title: 'A', defaultKeys: ['Mod+Shift+Enter'], run: () => {} });
  assert.throws(
    () => registry.register({ id: 'b', title: 'B', defaultKeys: ['Mod+Shift+NumpadEnter'], run: () => {} }),
    /Konflikt skrótu Mod\+Shift\+Enter/
  );
});

// Inwentarz skrótów uruchamiany w realnej instancji createActionRegistry:
// weryfikuje rejestrację z file-browser.js, renderer.js i ssh-launcher.js przez
// registry.list() i registry.conflicts(), bez regexowania źródeł.
test('inwentarz skrótów w createActionRegistry = klawisze sprzed refaktoru, bez konfliktów i bez ⇧⌘P', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const rendererDir = path.join(__dirname, '..', '..', 'src', 'renderer');
  const registry = createActionRegistry({
    primaryModifier: (event) => event.metaKey === true,
    secondaryModifier: (event) => event.ctrlKey === true
  });

  const fakeElement = () => {
    const el = {
      hidden: true,
      dataset: {},
      style: {},
      textContent: '',
      value: '',
      classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
      addEventListener: () => {},
      removeEventListener: () => {},
      setAttribute: () => {},
      contains: () => false,
      focus: () => {},
      click: () => {},
      querySelector: () => fakeElement(),
      querySelectorAll: () => []
    };
    return el;
  };
  const doc = {
    body: fakeElement(),
    documentElement: fakeElement(),
    activeElement: null,
    fonts: { ready: Promise.resolve() },
    getElementById: () => fakeElement(),
    querySelector: () => fakeElement(),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const win = {
    location: { search: '' },
    actionsApi: registry,
    tabsApi: {
      sessions: new Map(),
      tabs: new Map(),
      activeSession: () => null,
      onDisposeSession: () => {},
      restoreWorkspace: async () => true,
      saveNow: () => {},
      beginShutdown: () => {}
    },
    terminalApi: { onData: () => {}, onMetadata: () => {}, onExit: () => {} },
    appApi: { getVersion: async () => '0.4.1' },
    themeApi: { onChange: () => {}, appearance: () => ({}) },
    sshApi: { listHosts: async () => [] },
    filesApi: { onChanged: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: true }),
    addEventListener: () => {},
    dispatchEvent: () => {}
  };
  const noop = () => {};
  const baseSandbox = {
    window: win,
    document: doc,
    URLSearchParams,
    ResizeObserver: class { observe() {} disconnect() {} },
    Event: class {},
    console,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    // Funkcje z innych skryptów renderera przekazywane przez referencję przy rejestracji.
    applyPlatformShortcutGlyphs: noop,
    initializeProcessSort: noop,
    initializeProcessView: noop,
    initializeTerminalSearch: noop,
    initializePasteWarning: noop,
    initializeTTYContextMenu: noop,
    initializeMonitoring: noop,
    openTerminalSearch: noop,
    focusPaneInDirection: noop,
    toggleActivePaneZoom: noop,
    splitActivePane: noop,
    closeActivePane: noop,
    createPanelResizer: () => ({ apply: noop }),
    paneLabel: () => '',
    getTerminalSearchSessionId: () => null,
    getPasteWarningSessionId: () => null,
    hidePasteWarning: noop,
    parseOsc7Cwd: () => null,
    shouldPersistTerminalCwd: () => false,
    parseOsc52Clipboard: () => null,
    updateClock: noop,
  };
  const context = vm.createContext(baseSandbox);

  vm.runInContext(fs.readFileSync(path.join(rendererDir, 'file-browser.js'), 'utf8'), context, { filename: 'file-browser.js' });
  vm.runInContext(fs.readFileSync(path.join(rendererDir, 'ssh-launcher.js'), 'utf8'), context, { filename: 'ssh-launcher.js' });
  vm.runInContext(fs.readFileSync(path.join(rendererDir, 'renderer.js'), 'utf8'), context, { filename: 'renderer.js' });

  const found = Object.fromEntries(registry.list().map((entry) => [entry.id, entry.defaultKeys]));
  assert.deepEqual(found, {
    'ssh.toggle-launcher': ['Mod+Shift+KeyH'],
    'files.filter': [],
    'files.new-folder': ['Mod+Shift+KeyN'],
    'files.select-all': ['Mod+KeyA'],
    'files.copy-path': ['Mod+Alt+KeyC'],
    'files.copy': ['Mod+KeyC'],
    'files.paste': ['Mod+KeyV'],
    'files.parent-directory': ['Mod+ArrowUp'],
    'pane.focus-left': ['Mod+Alt+ArrowLeft'],
    'pane.focus-right': ['Mod+Alt+ArrowRight'],
    'pane.focus-up': ['Mod+Alt+ArrowUp'],
    'pane.focus-down': ['Mod+Alt+ArrowDown'],
    'pane.zoom': ['Mod+Shift+Enter'],
    'terminal.search': [],
    'terminal.clear-scrollback': ['Mod+KeyK'],
    'pane.split-right': ['Mod+KeyD'],
    'pane.split-down': ['Mod+Shift+KeyD'],
    'pane.close': ['Mod+Shift+KeyW'],
    'terminal.close': ['Mod+KeyW'],
    'view.toggle-scanlines': ['Mod+Shift+KeyL'],
    'files.toggle-dotfiles': ['Mod+Shift+Period'],
    'view.toggle-system': ['Mod+Digit1'],
    'view.toggle-workspaces': ['Mod+Digit2'],
    'terminal.new-tab': ['Mod+KeyT']
  });

  for (const entry of registry.list()) {
    for (const key of entry.defaultKeys) {
      assert.ok(!RESERVED_KEYS.includes(key), `${entry.id} zajmuje zarezerwowany ${key}`);
    }
  }
  const shared = registry.conflicts().map(({ keys, ids }) => [keys, [...ids].sort()]);
  assert.deepEqual(shared, []);
});

test('panel bindings can be changed or disabled and ignore repeated or composing events', () => {
  const registry = makeRegistry();
  let calls = 0;
  let changes = 0;
  const id = 'workspace.open-browser';
  registry.register({ id, title: 'Browser', defaultKeys: ['Mod+Shift+KeyB'], repeat: false, run: () => calls++ });
  registry.onBindingsChange(() => changes++);
  const mod = { metaKey: true, shiftKey: true };
  for (const flags of [mod, { ...mod, repeat: true }, { ...mod, isComposing: true }]) {
    const event = makeEvent('KeyB', flags);
    assert.equal(registry.handleKeydown(event), true);
    assert.equal(event.prevented, true);
  }
  assert.equal(calls, 1);
  assert.throws(() => registry.setKeys(id, ['KeyB']), /modyfikatora/);
  registry.setKeys(id, ['Shift+Mod+KeyY']);
  assert.equal(changes, 1);
  assert.equal(registry.handleKeydown(makeEvent('KeyB', mod)), false);
  assert.equal(registry.handleKeydown(makeEvent('KeyY', mod)), true);
  registry.setKeys(id, []);
  assert.equal(changes, 2);
  assert.equal(registry.handleKeydown(makeEvent('KeyY', mod)), false);
  assert.equal(calls, 2);
});
