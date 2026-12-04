'use strict';

// Panel "Szukaj w projekcie" (tylko odczyt). Wyniki z window.searchApi
// (src/main/project-search.js) pogrupowane po pliku. Enter/klik na trafieniu
// kopiuje 'ścieżka:linia' do schowka - jak ⌥⌘C w FILES; nic nie trafia do
// terminala. Panel istnieje w DOM tylko, gdy jest otwarty.

(() => {
  const DEBOUNCE_MS = 250;
  const TOGGLES = [
    ['caseSensitive', 'Aa', 'Rozróżniaj wielkość liter'],
    ['wholeWord', 'ab', 'Całe słowo'],
    ['regex', '.*', 'Wyrażenie regularne']
  ];

  // Dzieli linię na fragmenty [tekst, czyTrafienie] wg zakresów [start, end).
  function segments(text, ranges) {
    const parts = [];
    let position = 0;
    const sorted = [...(ranges || [])].sort((a, b) => a[0] - b[0]);
    for (const [rawStart, rawEnd] of sorted) {
      const start = Math.max(position, Math.min(rawStart, text.length));
      const end = Math.min(Math.max(rawEnd, start), text.length);
      if (end <= start) continue;
      if (start > position) parts.push([text.slice(position, start), false]);
      parts.push([text.slice(start, end), true]);
      position = end;
    }
    if (position < text.length || parts.length === 0) parts.push([text.slice(position), false]);
    return parts;
  }

  function cleanError(error) {
    return String(error?.message || error || 'Błąd wyszukiwania')
      .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  }

  function summary(result) {
    const parts = [`Trafienia: ${result.total}`, `pliki: ${result.fileCount}`, result.engine];
    if (result.reason === 'timeout') parts.push('przekroczono 5 s - wyniki częściowe');
    else if (result.truncated) parts.push('obcięto (limit 500 trafień / 200 plików)');
    return parts.join(' · ');
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { segments, cleanError, summary };
  if (typeof window === 'undefined' || !window.actionsApi) return;

  const options = { caseSensitive: false, wholeWord: false, regex: false };
  let panel = null;
  let input;
  let status;
  let rootLabel;
  let list;
  let timer = null;
  let revision = 0;
  let items = [];
  let active = -1;
  let lastQuery = '';
  let previousFocus = null;

  function element(parent, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }

  function setStatus(text, state = '') {
    status.textContent = text;
    status.dataset.state = state;
  }

  function select(index) {
    if (items[active]) items[active].row.classList.remove('is-active');
    if (items[active]) items[active].row.setAttribute('aria-selected', 'false');
    active = index;
    const item = items[active];
    if (!item) { input.removeAttribute('aria-activedescendant'); return; }
    item.row.classList.add('is-active');
    item.row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', item.row.id);
    item.row.scrollIntoView({ block: 'nearest' });
  }

  async function activate(index) {
    const item = items[index];
    if (!item) return;
    select(index);
    const label = `${item.file.path}:${item.match.line}`;
    try {
      const result = await window.clipboardApi?.write(`${item.file.absolutePath}:${item.match.line}`);
      if (result?.status !== 'ok') throw new Error('clipboard');
      setStatus(`Skopiowano ${label}`, 'copied');
    } catch {
      setStatus(`Nie udało się skopiować ${label}`, 'error');
    }
  }

  function render(result) {
    list.replaceChildren();
    items = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    rootLabel.textContent = result.root || '';
    rootLabel.title = result.root || '';
    if (result.status !== 'ok') { setStatus(result.message || 'Błąd wyszukiwania', 'error'); return; }
    setStatus(result.total ? summary(result) : `Brak trafień · ${result.engine}`, result.truncated ? 'warning' : '');
    for (const file of result.files) {
      const group = element(list, 'div', 'search-panel__file');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', file.path);
      const head = element(group, 'div', 'search-panel__file-head');
      element(head, 'span', 'search-panel__path', file.path).title = file.absolutePath;
      element(head, 'span', 'search-panel__count', String(file.matches.length) + (file.limited ? '+' : ''));
      for (const match of file.matches) {
        const index = items.length;
        const row = element(group, 'div', 'search-panel__match');
        row.id = `search-panel-hit-${index}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        element(row, 'span', 'search-panel__line', String(match.line));
        const text = element(row, 'span', 'search-panel__text');
        for (const [part, hit] of segments(match.text, match.ranges)) {
          if (hit) element(text, 'span', 'search-panel__hit', part);
          else text.append(document.createTextNode(part));
        }
        row.addEventListener('mousedown', event => event.preventDefault());
        row.addEventListener('click', () => activate(index));
        items.push({ row, file, match });
      }
    }
  }

  async function runSearch() {
    clearTimeout(timer);
    timer = null;
    if (!panel) return;
    const query = input.value;
    lastQuery = query;
    const version = ++revision;
    if (!query) {
      window.searchApi.cancel().catch(() => {});
      list.replaceChildren();
      items = [];
      active = -1;
      setStatus('');
      return;
    }
    const sessionId = window.tabsApi?.activeSessionId;
    if (!sessionId) { setStatus('Brak aktywnej sesji terminala.', 'error'); return; }
    setStatus('Szukam…', 'busy');
    try {
      const result = await window.searchApi.project(sessionId, query, { ...options });
      if (version !== revision || !panel || result?.status === 'cancelled') return;
      render(result);
    } catch (error) {
      if (version === revision && panel) setStatus(cleanError(error), 'error');
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(runSearch, DEBOUNCE_MS);
  }

  function handleKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.target !== input || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!items.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      select(active < 0 ? (step > 0 ? 0 : items.length - 1) : (active + step + items.length) % items.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (active >= 0) activate(active);
      else runSearch();
    }
  }

  function open() {
    if (panel) { input.focus(); input.select(); return; }
    previousFocus = document.activeElement;
    panel = element(document.body, 'aside', 'search-panel');
    panel.setAttribute('aria-label', 'Szukaj w projekcie');
    const header = element(panel, 'header', 'search-panel__header');
    element(header, 'strong', 'search-panel__title', 'SZUKAJ W PROJEKCIE');
    const closeButton = element(header, 'button', 'search-panel__close', 'Zamknij');
    closeButton.type = 'button';
    closeButton.addEventListener('click', close);

    const row = element(panel, 'div', 'search-panel__query');
    input = element(row, 'input', 'search-panel__input');
    input.type = 'text';
    input.maxLength = 200;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'Szukaj w projekcie…';
    input.setAttribute('aria-label', 'Szukaj w projekcie');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'search-panel-results');
    input.setAttribute('aria-autocomplete', 'list');
    input.value = lastQuery;
    input.addEventListener('input', schedule);
    for (const [key, label, title] of TOGGLES) {
      const toggle = element(row, 'button', 'search-panel__toggle', label);
      toggle.type = 'button';
      toggle.title = title;
      toggle.dataset.option = key;
      toggle.setAttribute('aria-label', title);
      toggle.setAttribute('aria-pressed', String(options[key]));
      toggle.addEventListener('mousedown', event => event.preventDefault());
      toggle.addEventListener('click', () => {
        options[key] = !options[key];
        toggle.setAttribute('aria-pressed', String(options[key]));
        runSearch();
      });
    }

    const meta = element(panel, 'div', 'search-panel__meta');
    status = element(meta, 'div', 'search-panel__status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    rootLabel = element(meta, 'div', 'search-panel__root');
    list = element(panel, 'div', 'search-panel__results');
    list.id = 'search-panel-results';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Wyniki wyszukiwania');
    panel.addEventListener('keydown', handleKey);
    input.focus();
    input.select();
    if (lastQuery) runSearch();
  }

  function close() {
    if (!panel) return;
    clearTimeout(timer);
    timer = null;
    revision++;
    window.searchApi.cancel().catch(() => {});
    panel.remove();
    panel = null;
    items = [];
    active = -1;
    const target = previousFocus;
    previousFocus = null;
    if (target?.isConnected && typeof target.focus === 'function') target.focus();
  }

  // ⇧⌘F - wolny w rejestrze i legendzie (⌘F to FILES/terminal).
  window.actionsApi.register({ id: 'search.project', title: 'Szukaj w projekcie', defaultKeys: ['Mod+Shift+KeyF'], run: open });
  window.actionsApi.register({ id: 'search.project-close', title: 'Szukaj w projekcie: zamknij', run: close, when: () => Boolean(panel) });
})();
