'use strict';

(() => {
  let panel, content, preview, location, revision = 0;
  function element(parent, tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  }
  function button(parent, label, action) {
    const node = element(parent, 'button', label);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  async function showDiff(id, file, cached) {
    const version = ++revision;
    preview.textContent = 'Wczytywanie…';
    try {
      const result = await window.gitApi.diff(id, file.name, cached);
      if (version !== revision) return;
      preview.replaceChildren();
      for (const line of result.text.split('\n')) {
        const row = element(preview, 'div', line || ' ');
        if (line.startsWith('+')) row.className = 'scm-add';
        if (line.startsWith('-')) row.className = 'scm-del';
      }
      if (!result.text) preview.textContent = file.type === '?' ? 'Plik nieśledzony — brak diff w indeksie Git.' : 'Brak różnic tekstowych.';
      if (result.truncated) element(preview, 'p', 'Podgląd obcięty.');
    } catch (error) { if (version === revision) preview.textContent = error.message; }
  }

  async function refresh() {
    if (!panel) return;
    const version = ++revision;
    const id = window.tabsApi.activeSessionId;
    content.textContent = 'Wczytywanie…';
    preview.replaceChildren();
    try {
      const data = await window.gitApi.status(id);
      if (version !== revision) return;
      if (!data.root) { content.textContent = 'Brak repozytorium'; return; }
      content.replaceChildren();
      element(content, 'h3', data.branch + (data.upstream ? ' → ' + data.upstream + '  ↑' + data.ahead + ' ↓' + data.behind : ''));
      if (!data.files.length) element(content, 'p', 'Brak zmian');
      const groups = [
        ['Staged', f => '12'.includes(f.type) && f.xy[0] !== '.' && f.xy[0]],
        ['Zmiany', f => '12'.includes(f.type) && f.xy[1] !== '.' && f.xy[1]],
        ['Nieśledzone', f => f.type === '?' && '?'],
        ['Konflikty', f => f.type === 'u' && 'U']
      ];
      for (const [label, classify] of groups) {
        const files = data.files.filter(classify);
        if (!files.length) continue;
        element(content, 'h4', label);
        for (const f of files) button(content, classify(f) + '  ' + (f.original ? f.original + ' → ' : '') + f.name,
          () => showDiff(id, f, label === 'Staged'));
      }
      if (data.more) element(content, 'p', 'Pozostałe pliki: ' + data.more);
    } catch (error) { if (version === revision) content.textContent = error.message; }
  }
  function toggle() {
    if (panel) { revision++; panel.remove(); panel = null; return; }
    panel = element(document.body, 'aside', '');
    panel.className = 'scm-panel';
    panel.setAttribute('aria-label', 'Source Control');
    const header = element(panel, 'header', '');
    element(header, 'strong', 'SOURCE CONTROL');
    button(header, 'Odśwież', refresh);
    button(header, 'Zamknij', toggle).focus();
    content = element(panel, 'section', '');
    preview = element(panel, 'pre', '');
    refresh();
  }
  window.actionsApi.register({ id: 'scm.toggle', title: 'Source Control: pokaż/ukryj panel', run: toggle });
  window.actionsApi.register({ id: 'scm.refresh', title: 'Source Control: odśwież', run: refresh, when: () => Boolean(panel) });
  window.addEventListener('focus', refresh);
  window.terminalApi.onMetadata(batch => {
    const active = batch.find(m => m.sessionId === window.tabsApi.activeSessionId);
    if (!active) return;
    const key = JSON.stringify([active.sessionId, active.persistableCwd || active.cwd]);
    if (location !== key) { location = key; refresh(); }
  });
})();
