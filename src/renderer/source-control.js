'use strict';

(() => {
  let panel, content, preview, location, revision = 0;
  // { sessionId, alias, path } when the panel shows a repository on a remote host.
  let remote = null;
  const remoteSupported = window.edexCapabilities?.gitRemote === true
    && typeof window.gitApi?.remote === 'function';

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

  function renderDiff(result, file) {
    preview.hidden = false;
    preview.replaceChildren();
    for (const line of result.text.split('\n')) {
      const row = element(preview, 'div', line || ' ');
      if (line.startsWith('+')) row.className = 'scm-add';
      if (line.startsWith('-')) row.className = 'scm-del';
    }
    if (!result.text) preview.textContent = file.type === '?' ? 'Plik nieśledzony — brak diff w indeksie Git.' : 'Brak różnic tekstowych.';
    if (result.truncated) element(preview, 'p', 'Podgląd obcięty.');
  }

  async function showDiff(id, file, cached) {
    const version = ++revision;
    preview.hidden = false;
    preview.textContent = 'Wczytywanie…';
    try {
      const result = await window.gitApi.diff(id, file.name, cached);
      if (version !== revision) return;
      renderDiff(result, file);
    } catch (error) { if (version === revision) preview.textContent = error.message; }
  }

  async function showRemoteDiff(id, file, cached) {
    const version = ++revision;
    preview.hidden = false;
    preview.textContent = 'Wczytywanie…';
    try {
      const result = await window.gitApi.remoteDiff(id, remote.path, file.name, cached);
      if (version !== revision) return;
      renderDiff(result, file);
    } catch (error) { if (version === revision) preview.textContent = error.message; }
  }

  function renderStatus(data, onDiff, actions = {}) {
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
      for (const f of files) {
        const row = element(content, 'div', '');
        row.className = 'scm-row';
        button(row, classify(f) + '  ' + (f.original ? f.original + ' → ' : '') + f.name, () => onDiff(f, label === 'Staged'));
        if (label === 'Staged' && actions.onUnstage) button(row, 'Wycofaj', () => actions.onUnstage(f));
        if ((label === 'Zmiany' || label === 'Nieśledzone') && actions.onStage) button(row, 'Przygotuj', () => actions.onStage(f));
      }
    }
    if (data.more) element(content, 'p', 'Pozostałe pliki: ' + data.more);
  }

  // Commit needs a fresh preview: the confirm button stays disabled until the
  // staged state and the target branch have been shown for the current index.
  function renderCommitBox(id) {
    const box = element(content, 'div', '');
    box.className = 'scm-commit';
    element(box, 'h4', 'Commit');
    const area = document.createElement('textarea');
    area.rows = 3;
    area.placeholder = 'Treść commita';
    area.setAttribute('aria-label', 'Treść commita');
    box.append(area);
    const row = element(box, 'div', '');
    row.className = 'scm-row';
    const preview = element(box, 'div', '');
    const confirm = button(row, 'Zatwierdź commit', async () => {
      confirm.disabled = true;
      try {
        const result = await window.gitApi.commit(id, area.value);
        preview.textContent = 'Commit ' + result.hash + ' na gałęzi ' + result.branch + ' (' + result.files + ' plików).';
        await refresh();
      } catch (error) {
        preview.textContent = error.message;
      }
    });
    confirm.disabled = true;
    button(row, 'Podgląd commita', async () => {
      confirm.disabled = true;
      preview.replaceChildren();
      try {
        const data = await window.gitApi.commitPreview(id);
        element(preview, 'p', 'Gałąź docelowa: ' + data.branch + (data.detached ? ' (odłączona głowica — commit zablokowany)' : ''));
        element(preview, 'p', 'Przygotowane pliki: ' + data.staged.length);
        for (const f of data.staged) element(preview, 'div', f.status + '  ' + f.name);
        if (data.conflicts.length) element(preview, 'p', 'Konflikty: ' + data.conflicts.join(', '));
        if (data.stat) element(preview, 'pre', data.stat);
        confirm.disabled = data.detached || data.conflicts.length > 0 || data.staged.length === 0;
      } catch (error) {
        preview.textContent = error.message;
      }
    });
  }

  function renderRemoteControls() {
    const row = element(content, 'div', '');
    row.className = 'scm-remote';
    element(row, 'strong', 'HOST ' + remote.alias);
    const input = document.createElement('input');
    input.type = 'text';
    input.value = remote.path;
    input.setAttribute('aria-label', 'Ścieżka repozytorium na hoście');
    const apply = () => { remote.path = input.value.trim() || '~'; refresh(); };
    input.addEventListener('keydown', event => { if (event.key === 'Enter') apply(); });
    row.append(input);
    button(row, 'Pokaż', apply);
    button(row, 'Lokalnie', () => { remote = null; refresh(); });
  }

  async function refreshRemote(id) {
    const version = ++revision;
    content.textContent = 'Wczytywanie…';
    preview.replaceChildren();
    preview.hidden = true;
    try {
      const data = await window.gitApi.remoteStatus(id, remote.path);
      if (version !== revision) return;
      if (!data.root) {
        content.textContent = 'Brak repozytorium na hoście ' + remote.alias + ' w ' + remote.path;
        renderRemoteControls();
        return;
      }
      renderStatus(data, (file, cached) => showRemoteDiff(id, file, cached));
      element(content, 'p', remote.alias + ':' + data.root);
      renderRemoteControls();
    } catch (error) {
      if (version !== revision) return;
      content.textContent = error.message;
      renderRemoteControls();
    }
  }

  async function runWrite(action) {
    try {
      await action();
    } catch (error) {
      content.textContent = error.message;
      return;
    }
    await refresh();
  }

  async function refresh() {
    if (!panel) return;
    const id = window.tabsApi.activeSessionId;
    if (remote && remote.sessionId === id) return refreshRemote(id);
    const version = ++revision;
    content.textContent = 'Wczytywanie…';
    preview.replaceChildren();
    preview.hidden = true;
    try {
      const data = await window.gitApi.status(id);
      if (version !== revision) return;
      if (!data.root) {
        const probe = remoteSupported ? await window.gitApi.remote(id).catch(() => null) : null;
        if (version !== revision) return;
        if (probe?.available) {
          remote = { sessionId: id, alias: probe.alias, path: '~' };
          return refreshRemote(id);
        }
        content.textContent = 'Brak repozytorium';
        return;
      }
      renderStatus(data, (file, cached) => showDiff(id, file, cached), {
        onStage: async file => { await runWrite(() => window.gitApi.stage(id, file.name)); },
        onUnstage: async file => { await runWrite(() => window.gitApi.unstage(id, file.name)); }
      });
      if (typeof window.gitApi.syncPreview === 'function') renderSyncControls(id, data);
      renderCommitBox(id);
    } catch (error) { if (version === revision) content.textContent = error.message; }
  }

  async function renderSyncControls(id, status) {
    const box = element(content, 'div', '');
    box.className = 'scm-commit';
    element(box, 'h4', 'Synchronizacja z remote');
    const info = element(box, 'p', status.upstream
      ? status.upstream + '  ↑' + status.ahead + ' ↓' + status.behind
      : 'Brak skonfigurowanego upstreamu');
    const buttons = element(box, 'div', '');
    buttons.className = 'scm-row';
    const fetchButton = button(buttons, 'Fetch', async () => {
      fetchButton.disabled = true;
      try {
        const fresh = await window.gitApi.fetch(id);
        info.textContent = fresh.upstream + '  ↑' + fresh.ahead + ' ↓' + fresh.behind;
        await refresh();
      } catch (error) { info.textContent = error.message; fetchButton.disabled = false; }
    });
    const pullButton = button(buttons, 'Pull', async () => {
      try {
        const data = await window.gitApi.syncPreview(id);
        const message = 'Fast-forward ' + data.branch + ' z ' + data.upstream + ', ' + data.behind + ' commitów. Kontynuować?';
        if (!data.clean || data.ahead || !data.behind || !window.confirm(message)) return;
        pullButton.disabled = true;
        await window.gitApi.pull(id, data);
        await refresh();
      } catch (error) { info.textContent = error.message; pullButton.disabled = false; }
    });
    const pushButton = button(buttons, 'Push', async () => {
      try {
        const data = await window.gitApi.syncPreview(id);
        const message = 'Wysłać ' + data.ahead + ' commitów z ' + data.branch + ' do ' + data.upstream + '?';
        if (!data.clean || data.behind || !data.ahead || !window.confirm(message)) return;
        pushButton.disabled = true;
        await window.gitApi.push(id, data);
        await refresh();
      } catch (error) { info.textContent = error.message; pushButton.disabled = false; }
    });
    fetchButton.disabled = !status.upstream;
    pullButton.disabled = true;
    pushButton.disabled = true;
    if (!status.upstream) return;
    const preview = await window.gitApi.syncPreview(id).catch(error => ({ error: error.message }));
    if (preview.error) info.textContent = preview.error;
    pullButton.disabled = !preview.behind || !preview.clean || Boolean(preview.ahead);
    pushButton.disabled = !preview.ahead || !preview.clean || Boolean(preview.behind);
  }

  function toggle() {
    if (panel) { revision++; panel.remove(); panel = null; remote = null; return; }
    panel = element(document.body, 'aside', '');
    panel.className = 'scm-panel';
    panel.setAttribute('aria-label', 'Source Control');
    const header = element(panel, 'header', '');
    element(header, 'strong', 'SOURCE CONTROL');
    button(header, 'Odśwież', refresh);
    button(header, 'Zamknij', toggle).focus();
    content = element(panel, 'section', '');
    content.setAttribute('aria-label', 'Stan repozytorium Git');
    content.tabIndex = 0;
    preview = element(panel, 'pre', '');
    preview.hidden = true;
    preview.tabIndex = 0;
    preview.setAttribute('aria-label', 'Podgląd zmian Git');
    refresh();
  }
  window.actionsApi.register({ id: 'scm.toggle', title: 'Source Control: pokaż/ukryj panel', run: toggle });
  window.actionsApi.register({ id: 'scm.refresh', title: 'Source Control: odśwież', run: refresh, when: () => Boolean(panel) });
  window.addEventListener('focus', refresh);
  window.terminalApi.onMetadata(batch => {
    const active = batch.find(m => m.sessionId === window.tabsApi.activeSessionId);
    if (!active) return;
    const key = JSON.stringify([active.sessionId, active.persistableCwd || active.cwd]);
    if (location !== key) {
      location = key;
      if (remote && remote.sessionId !== active.sessionId) remote = null;
      refresh();
    }
  });
})();
