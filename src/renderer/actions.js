'use strict';

// Centralny rejestr akcji i dispatcher skrótów klawiszowych: window.actionsApi.
//
// Rejestr trzyma TYLKO skróty z modyfikatorem platformowym (⌘ na macOS,
// Ctrl poza nim). Definicje akcji leżą przy kodzie, który je wykonuje:
//   renderer.js       - globalne (⌘1-3, ⌘T, ⌘D, ⇧⌘D, ⇧⌘W, ⇧⌘↵, ⌥⌘strzałki, ⌘F, ⌘K,
//                       ⇧⌘L, ⇧⌘S, ⇧⌘.) - registerShortcutActions()
//   file-browser.js   - panel FILES (⌘F, ⇧⌘N, ⌘A, ⌘C, ⌥⌘C, ⌘V, ⌘↑) - registerFileBrowserActions()
//   ssh-launcher.js   - ⇧⌘H
//   project-search.js - ⇧⌘F (panel "Szukaj w projekcie")
// Poza rejestrem zostają klawisze KONTEKSTOWE widgetów, bo to nie komendy do
// palety, tylko obsługa fokusu: Escape zamykający popovery/dialogi/pola,
// Enter/Backspace/Delete/Escape na zaznaczeniu FILES, Enter/strzałki w
// launcherze SSH, strzałki separatora paneli, skip bootu i odblokowanie audio.
//
// Pierwszeństwo: pierwsza pasująca i aktywna (when) akcja w kolejności
// rejestracji wygrywa i kończy obsługę zdarzenia. Ten sam skrót mogą mieć
// dwie akcje tylko wtedy, gdy obie mają `when` (kontekst je rozstrzyga);
// inaczej register() rzuca błąd konfliktu.
//
// Skrót ⇧⌘P jest ZAREZERWOWANY dla akcji palette.toggle.

(() => {
  // Format skrótu: 'Mod+Alt+Shift+<KeyboardEvent.code>', np. 'Mod+Shift+KeyL'.
  // Mod = modyfikator platformowy (⌘ / Ctrl). Dopasowanie jest ścisłe: wszystkie
  // modyfikatory muszą zgadzać się co do jednego, a modyfikator "drugi"
  // (Ctrl na macOS, Meta poza nim) nie może być wciśnięty.
  const MODIFIER_ORDER = ['Mod', 'Alt', 'Shift'];
  const CODE_ALIASES = Object.freeze({ Enter: ['Enter', 'NumpadEnter'] });
  const CANONICAL_CODES = Object.freeze({ NumpadEnter: 'Enter' });
  const PANEL_ACTION_IDS = Object.freeze(['workspace.open-browser', 'workspace.toggle-openbot']);
  const RESERVED_KEYS = Object.freeze(['Mod+Shift+KeyP']);

  function parseKeys(spec) {
    if (typeof spec !== 'string' || spec.trim() === '') {
      throw new TypeError(`Nieprawidłowy skrót: ${JSON.stringify(spec)}`);
    }
    const parts = spec.split('+').map((part) => part.trim());
    const rawCode = parts.pop();
    const code = Object.hasOwn(CANONICAL_CODES, rawCode) ? CANONICAL_CODES[rawCode] : rawCode;
    const modifiers = new Set(parts);
    const unknown = [...modifiers].filter((part) => !MODIFIER_ORDER.includes(part));
    if (!code || MODIFIER_ORDER.includes(code) || unknown.length > 0 || modifiers.size !== parts.length) {
      throw new TypeError(`Nieprawidłowy skrót: ${JSON.stringify(spec)}`);
    }
    return { mod: modifiers.has('Mod'), alt: modifiers.has('Alt'), shift: modifiers.has('Shift'), code };
  }

  function normalizeKeys(spec) {
    const parsed = parseKeys(spec);
    const parts = [];
    if (parsed.mod) parts.push('Mod');
    if (parsed.alt) parts.push('Alt');
    if (parsed.shift) parts.push('Shift');
    parts.push(parsed.code);
    return parts.join('+');
  }

  function createActionRegistry({ primaryModifier, secondaryModifier, reservedKeys = RESERVED_KEYS } = {}) {
    if (typeof primaryModifier !== 'function' || typeof secondaryModifier !== 'function') {
      throw new TypeError('createActionRegistry wymaga funkcji primaryModifier i secondaryModifier');
    }
    const reserved = new Set(reservedKeys.map(normalizeKeys));
    const actions = [];
    const byId = new Map();
    const bindingListeners = new Set();

    function notifyBindings(id) {
      for (const listener of bindingListeners) listener(id);
    }

    function onBindingsChange(listener) {
      bindingListeners.add(listener);
      return () => bindingListeners.delete(listener);
    }

    function matchesEvent(event, spec) {
      const codes = Object.hasOwn(CODE_ALIASES, spec.code) ? CODE_ALIASES[spec.code] : [spec.code];
      return codes.includes(event.code)
        && primaryModifier(event) === spec.mod
        && !secondaryModifier(event)
        && (event.altKey === true) === spec.alt
        && (event.shiftKey === true) === spec.shift;
    }

    function reportError(action, error) {
      console.error(`Akcja "${action.id}" nie powiodła się:`, error);
    }

    function isEnabled(action) {
      if (!action.when) return true;
      try {
        return Boolean(action.when());
      } catch (error) {
        reportError(action, error);
        return false;
      }
    }

    function execute(action) {
      try {
        const result = action.run();
        if (result && typeof result.catch === 'function') result.catch((error) => reportError(action, error));
      } catch (error) {
        reportError(action, error);
      }
    }

    function validateKeys(id, candidates, when) {
      if (!Array.isArray(candidates)) throw new TypeError(`Akcja "${id}": skróty muszą być tablicą`);
      const panel = PANEL_ACTION_IDS.includes(id);
      if (panel && (candidates.length > 8 || candidates.some(key => typeof key !== 'string' || key.length > 80))) {
        throw new TypeError('Nieprawidłowa konfiguracja skrótów paneli.');
      }
      const keys = [...new Set(candidates.map(normalizeKeys))];
      for (const key of keys) {
        if (panel && !parseKeys(key).mod) {
          throw new Error(`Skrót panelu musi używać modyfikatora platformowego: ${key}`);
        }
        if (reserved.has(key) && !(id === 'palette.toggle' && key === 'Mod+Shift+KeyP')) throw new Error(`Skrót ${key} jest zarezerwowany (akcja "${id}")`);
        for (const other of actions) {
          if (other.id === id || !other.keys.includes(key)) continue;
          if (other.when && when) continue;
          throw new Error(`Konflikt skrótu ${key}: "${other.id}" i "${id}" (współdzielenie wymaga when w obu akcjach)`);
        }
      }
      return keys;
    }

    function setKeys(id, candidates) {
      const action = byId.get(id);
      if (!action) throw new Error(`Nieznana akcja "${id}"`);
      action.keys = validateKeys(id, candidates, action.when);
      action.specs = action.keys.map(parseKeys);
      notifyBindings(id);
    }

    function register({ id, title, defaultKeys = [], run, when, stopPropagation = true, repeat = true } = {}) {
      if (typeof id !== 'string' || id.trim() === '') throw new TypeError('Akcja wymaga niepustego id');
      if (typeof title !== 'string' || title.trim() === '') throw new TypeError(`Akcja "${id}" wymaga tytułu`);
      if (typeof run !== 'function') throw new TypeError(`Akcja "${id}" wymaga funkcji run`);
      if (when !== undefined && typeof when !== 'function') throw new TypeError(`Akcja "${id}": when musi być funkcją`);
      if (!Array.isArray(defaultKeys)) throw new TypeError(`Akcja "${id}": defaultKeys musi być tablicą`);
      if (byId.has(id)) throw new Error(`Akcja "${id}" jest już zarejestrowana`);

      const keys = validateKeys(id, defaultKeys, when);
      const action = { id, title, keys, specs: keys.map(parseKeys), run, when, stopPropagation, repeat };
      actions.push(action);
      byId.set(id, action);
      notifyBindings(id);
    }

    function getKeys(id) {
      return [...(byId.get(id)?.keys || [])];
    }

    function list() {
      return actions.map((action) => ({
        id: action.id,
        title: action.title,
        defaultKeys: [...action.keys],
        contextual: Boolean(action.when),
        enabled: isEnabled(action)
      }));
    }

    function run(id) {
      const action = byId.get(id);
      if (!action || !isEnabled(action)) return false;
      execute(action);
      return true;
    }

    // Skróty współdzielone przez kilka akcji (dozwolone tylko kontekstowo).
    function conflicts() {
      const byKey = new Map();
      for (const action of actions) {
        for (const key of action.keys) {
          if (!byKey.has(key)) byKey.set(key, []);
          byKey.get(key).push(action.id);
        }
      }
      return [...byKey].filter(([, ids]) => ids.length > 1).map(([keys, ids]) => ({ keys, ids }));
    }

    function handleKeydown(event) {
      for (const action of actions) {
        if (!action.specs.some((spec) => matchesEvent(event, spec))) continue;
        if (!isEnabled(action)) continue;
        event.preventDefault();
        if (action.stopPropagation) event.stopPropagation();
        if (action.repeat || (!event.repeat && !event.isComposing)) execute(action);
        return true;
      }
      return false;
    }

    function unregister(id) {
      const action = byId.get(id);
      if (!action) return;
      actions.splice(actions.indexOf(action), 1);
      byId.delete(id);
      notifyBindings(id);
    }
    return Object.freeze({ register, unregister, list, run, handleKeydown, conflicts, setKeys, getKeys, onBindingsChange });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createActionRegistry, normalizeKeys, parseKeys, RESERVED_KEYS, PANEL_ACTION_IDS };
  }
  // primaryModifier / secondaryPlatformModifier pochodzą z platform-utils.js,
  // ładowanego jako pierwszy skrypt (index.html).
  if (typeof window !== 'undefined') {
    window.actionsApi = createActionRegistry({
      primaryModifier,
      secondaryModifier: secondaryPlatformModifier
    });
  }
})();
