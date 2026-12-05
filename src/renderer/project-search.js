'use strict';

// Wyniki prowadzą do podglądu pliku w obszarze terminala.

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
  let copyButton;
  let session;
  let preview;
  let editorLoad;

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
    copyButton.disabled = !items[active];
    const item = items[active];
    if (!item) { input.removeAttribute('aria-activedescendant'); return; }
    item.row.classList.add('is-active');
    item.row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', item.row.id);
    item.row.scrollIntoView({ block: 'nearest' });
  }

  function loadEditor() {
    if (editorLoad) return editorLoad;
    editorLoad = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'editor.bundle.js';
      script.onload = () => resolve(window.filePreviewEditor);
      script.onerror = () => {
        script.remove();
        editorLoad = null;
        reject(new Error('Nie udało się załadować podglądu.'));
      };
      document.head.append(script);
    });
    return editorLoad;
  }

  async function copyMatch(item, report) {
    const label = `${item.file.path}:${item.match.line}`;
    try {
      const result = await window.clipboardApi.write(`${item.file.absolutePath}:${item.match.line}`);
      if (result?.status !== 'ok') throw new Error('clipboard');
      report(`Skopiowano ${label}`, 'copied');
    } catch {
      report(`Nie udało się skopiować ${label}`, 'error');
    }
  }

  function closePreview({ restoreSearch = true } = {}) {
    if (!preview) return;
    preview.editor?.destroy();
    preview.node.remove();
    preview = null;
    if (restoreSearch && panel) {
      panel.hidden = false;
      input.focus();
    }
  }

  async function activate(index) {
    const item = items[index];
    if (!item || preview || session !== window.tabsApi.activeSession()) return;
    select(index);
    panel.hidden = true;
    const node = element(document.querySelector('.terminal-surface'), 'aside', 'file-preview');
    node.setAttribute('aria-label', 'Podgląd pliku tylko do odczytu');
    node.tabIndex = -1;
    const opened = { node, editor: null };
    preview = opened;
    const header = element(node, 'header', 'file-preview__header');
    const label = `${item.file.path}:${item.match.line}`;
    element(header, 'strong', 'file-preview__path', label).title = label;
    const copy = element(header, 'button', '', 'Kopiuj ścieżkę');
    const back = element(header, 'button', '', 'Wróć do wyników');
    copy.type = back.type = 'button';
    back.addEventListener('click', () => closePreview());
    const notice = element(node, 'div', 'file-preview__status', 'Wczytuję…');
    notice.setAttribute('role', 'status');
    const body = element(node, 'div', 'file-preview__body');
    copy.addEventListener('click', () => copyMatch(item, (message, state) => {
      notice.textContent = message;
      notice.dataset.state = state;
    }));
    node.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closePreview();
    });
    node.focus();

    try {
      const result = await window.searchApi.preview(session.id, item.resultId, item.file.path);
      if (preview !== opened) return;
      if (result.status !== 'ok') {
        notice.dataset.state = 'error';
        notice.textContent = result.message;
        if (document.activeElement === node) back.focus();
        return;
      }
      const editor = await loadEditor();
      if (preview !== opened) return;
      const mounted = editor.mount(body, result.text, item.match);
      opened.editor = mounted.view;
      notice.textContent = mounted.beyondEnd
        ? `Linia ${item.match.line} już nie istnieje. Pokazano linię ${mounted.line}.`
        : (mounted.unchanged || item.match.clipped ? 'Tylko do odczytu' : 'Treść trafienia zmieniła się od wyszukiwania.');
      if (document.activeElement === node) mounted.view.focus();
    } catch (error) {
      if (preview !== opened) return;
      notice.dataset.state = 'error';
      notice.textContent = cleanError(error);
      if (document.activeElement === node) back.focus();
    }
  }

  function resetResults() {
    list.replaceChildren();
    items = [];
    active = -1;
    copyButton.disabled = true;
    input.removeAttribute('aria-activedescendant');
  }

  function render(result) {
    resetResults();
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
        items.push({ row, file, match, resultId: result.id });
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
    resetResults();
    if (!query) {
      window.searchApi.cancel().catch(() => {});
      setStatus('');
      return;
    }
    if (!session?.online) { setStatus('Brak aktywnej sesji terminala.', 'error'); return; }
    setStatus('Szukam…', 'busy');
    try {
      const result = await window.searchApi.project(session.id, query, { ...options });
      if (version !== revision || !panel || result?.status === 'cancelled') return;
      render(result);
    } catch (error) {
      if (version === revision && panel) setStatus(cleanError(error), 'error');
    }
  }

  function schedule() {
    clearTimeout(timer);
    revision++;
    resetResults();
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
      if (items.length) activate(Math.max(0, active));
      else runSearch();
    }
  }

  function open() {
    if (panel) {
      if (preview) closePreview();
      else { input.focus(); input.select(); }
      return;
    }
    session = window.tabsApi.activeSession();
    previousFocus = document.activeElement;
    panel = element(document.body, 'aside', 'search-panel');
    panel.setAttribute('aria-label', 'Szukaj w projekcie');
    const header = element(panel, 'header', 'search-panel__header');
    element(header, 'strong', 'search-panel__title', 'SZUKAJ W PROJEKCIE');
    copyButton = element(header, 'button', '', 'Kopiuj ścieżkę');
    copyButton.type = 'button';
    copyButton.disabled = true;
    copyButton.addEventListener('click', () => {
      const item = items[active];
      const currentStatus = status;
      if (item) copyMatch(item, (message, state) => {
        if (currentStatus.isConnected) setStatus(message, state);
      });
    });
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

  function close({ restoreFocus = true } = {}) {
    if (!panel) return;
    closePreview({ restoreSearch: false });
    clearTimeout(timer);
    timer = null;
    revision++;
    window.searchApi.cancel().catch(() => {});
    panel.remove();
    panel = null;
    session = null;
    items = [];
    active = -1;
    const target = previousFocus;
    previousFocus = null;
    if (restoreFocus && target?.isConnected && typeof target.focus === 'function') target.focus();
  }

  new MutationObserver(() => {
    if (panel && session !== window.tabsApi.activeSession()) close({ restoreFocus: false });
  }).observe(document.body, { attributes: true, attributeFilter: ['data-active-pane-id'] });
  window.tabsApi.onDisposeSession((disposed) => {
    if (panel && session === disposed) close({ restoreFocus: false });
  });

  // ⇧⌘F - wolny w rejestrze i legendzie (⌘F to FILES/terminal).
  window.actionsApi.register({ id: 'search.project', title: 'Szukaj w projekcie', defaultKeys: ['Mod+Shift+KeyF'], run: open });
  window.actionsApi.register({ id: 'search.project-close', title: 'Szukaj w projekcie: zamknij', run: close, when: () => Boolean(panel) });
})();
