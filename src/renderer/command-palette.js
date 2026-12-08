'use strict';

(() => {
  const id = 'palette.toggle';
  function rank(title, query) {
    const value = title.toLocaleLowerCase();
    const needle = query.trim().toLocaleLowerCase();
    if (value.startsWith(needle)) return 0;
    if (value.split(/[^\p{L}\p{N}]+/u).some(word => word.startsWith(needle))) return 1;
    let pos = -1;
    for (const char of needle) {
      pos = value.indexOf(char, pos + 1);
      if (pos === -1) return Infinity;
    }
    return 2;
  }

  function handleKey(key, count, index, select, execute, close) {
    if (key === 'Escape') close();
    else if (key === 'Enter') { if (count) execute(index); }
    else if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (count) select((index + (key === 'ArrowDown' ? 1 : count - 1)) % count);
    } else return key === 'Tab';
    return true;
  }

  function formatShortcut(keys, isMac) {
    const labels = {
      Mod: isMac ? '⌘' : 'Ctrl', Ctrl: isMac ? '⌃' : 'Ctrl',
      Alt: isMac ? '⌥' : 'Alt', Shift: isMac ? '⇧' : 'Shift',
      ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
      Enter: '↵', Period: '.', Comma: ',', Backspace: '⌫'
    };
    return keys.split('+').map(key => Object.hasOwn(labels, key) ? labels[key]
      : key.replace(/^Key([A-Z])$|^Digit([0-9])$/, '$1$2')).join(isMac ? '' : '+');
  }

  function open() {
    const previous = document.activeElement;
    const actions = window.actionsApi.list().filter(action => action.enabled && action.id !== id);
    function element(tag, className, parent) {
      const node = document.createElement(tag);
      node.className = className;
      parent.append(node);
      return node;
    }
    const overlay = element('div', 'command-palette-backdrop', document.body);
    const dialog = element('div', 'command-palette', overlay);
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Paleta komend');
    const filter = element('input', 'command-palette__filter', dialog);
    filter.placeholder = 'Szukaj komendy…';
    filter.setAttribute('aria-label', 'Szukaj komendy');
    filter.setAttribute('role', 'combobox');
    filter.setAttribute('aria-expanded', 'true');
    const list = element('div', 'command-palette__list', dialog);
    list.id = 'command-palette-options';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Komendy');
    filter.setAttribute('aria-controls', list.id);
    let matches;
    let active;
    function select(index) {
      active = index;
      Array.from(list.children).forEach((item, i) => {
        item.classList.toggle('is-active', i === index);
        item.setAttribute('aria-selected', String(i === index));
      });
      const item = list.children[index];
      if (item) {
        filter.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView({ block: 'nearest' });
      } else filter.removeAttribute('aria-activedescendant');
    }
    function trap(event) {
      if (event.target !== filter) filter.focus();
    }
    function close() {
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('focusin', trap, true);
      overlay.remove();
      closePalette = null;
    }
    function dismiss() {
      close();
      focusTerminal();
    }
    function execute(index) {
      close();
      previous?.focus();
      window.actionsApi.run(matches[index].id);
    }
    function keydown(event) {
      event.stopImmediatePropagation();
      if (event.code === 'KeyP' && event.shiftKey && primaryModifier(event)
        && !secondaryPlatformModifier(event) && !event.altKey) {
        event.preventDefault();
        if (!event.repeat) window.actionsApi.run(id);
      } else if (handleKey(event.key, matches.length, active, select, execute, dismiss)) event.preventDefault();
    }
    function render() {
      matches = actions.map(action => ({ action, score: rank(action.title, filter.value) }))
        .filter(entry => Number.isFinite(entry.score)).sort((a, b) => a.score - b.score).map(entry => entry.action);
      list.replaceChildren();
      matches.forEach((action, index) => {
        const item = element('div', 'command-palette__item', list);
        item.id = 'command-option-' + index;
        item.setAttribute('role', 'option');
        item.textContent = action.title;
        for (const keys of action.defaultKeys) {
          element('kbd', '', item).textContent = formatShortcut(keys, isDarwinPlatform());
        }
        item.addEventListener('click', () => execute(index));
      });
      select(0);
    }
    closePalette = dismiss;
    overlay.addEventListener('click', event => { if (event.target === overlay) dismiss(); });
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('focusin', trap, true);
    filter.addEventListener('input', render);
    render();
    filter.focus();
  }
  let closePalette;
  if (typeof module !== 'undefined' && module.exports) module.exports = { rank, handleKey, formatShortcut };
  if (typeof window !== 'undefined') window.actionsApi.register({
    id, title: 'Paleta komend', defaultKeys: ['Mod+Shift+KeyP'], run: () => closePalette ? closePalette() : open()
  });
})();
