(() => {
  const api = window.windowsTasksApi;
  const menuBtn = document.getElementById('workspaceAddWindows');
  const dlg = document.getElementById('windowsTasksDialog');
  if (!api || !dlg) return;
  if (menuBtn) menuBtn.hidden = false;

  const form = document.getElementById('wtForm');
  const engineEl = document.getElementById('wtEngine');
  const targetEl = document.getElementById('wtTarget');
  const scriptEl = document.getElementById('wtScript');
  const runBtn = document.getElementById('wtRun');
  const formMsg = document.getElementById('wtFormMsg');
  const selectEl = document.getElementById('wtTaskSelect');
  const statusEl = document.getElementById('wtStatus');
  const stdoutEl = document.getElementById('wtStdout');
  const stderrEl = document.getElementById('wtStderr');
  const origScriptEl = document.getElementById('wtOrigScript');
  const eventsEl = document.getElementById('wtEvents');
  const closeBtn = document.getElementById('wtClose');
  const TARGET_ID = 'win11-cti';

  function updateRunContext() {
    const engine = engineEl.selectedOptions?.[0]?.textContent || engineEl.value || 'silnik';
    targetEl.textContent = `Host docelowy: ${TARGET_ID} · Silnik: ${engine}`;
    runBtn.textContent = `Uruchom na ${TARGET_ID} · ${engine}`;
  }
  engineEl.addEventListener('change', updateRunContext);
  updateRunContext();

  const labels = { queued: 'W kolejce', waiting_vm: 'Oczekiwanie na VM', running: 'W toku', succeeded: 'Zakończone', failed: 'Błąd', interrupted: 'Przerwane' };
  const terminal = new Set(['succeeded', 'failed', 'interrupted']);
  const acked = new Set();
  let probeSeq = 0;
  let selectedId = '';
  let pinnedTask = null;
  let submitting = false;
  let timer = null;
  let listSeq = 0;
  let detailSeq = 0;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleRefresh() {
    clearTimer();
    if (dlg.open) timer = setTimeout(refresh, 2500);
  }

  function clearOutputs(msg) {
    statusEl.textContent = msg;
    stdoutEl.textContent = '';
    stderrEl.textContent = '';
    origScriptEl.textContent = '';
    eventsEl.textContent = '';
  }

  function formatEvents(events) {
    if (!Array.isArray(events) || !events.length) return '';
    return events
      .map((e) => [e.at ? new Date(e.at).toLocaleTimeString('pl-PL') : '', e.message].filter(Boolean).join(' '))
      .join('\n');
  }

  function renderDetail(t) {
    if (!t) {
      clearOutputs('Brak danych zadania');
      return;
    }
    const parts = [
      'Status: ' + (labels[t.status] || t.status),
      t.host ? 'Host: ' + t.host : '',
      t.engineVersion ? 'Silnik: ' + t.engineVersion : '',
      t.exitCode !== undefined && t.exitCode !== null ? 'Kod: ' + t.exitCode : '',
      t.error ? 'Błąd: ' + t.error : ''
    ].filter(Boolean);
    statusEl.textContent = parts.join(' | ');
    stdoutEl.textContent = t.stdout || '';
    stderrEl.textContent = t.stderr || '';
    origScriptEl.textContent = t.script || '';
    eventsEl.textContent = formatEvents(t.events);

    if (dlg.open && t.id && t.id === selectedId && terminal.has(t.status) && !t.acknowledgedAt && !acked.has(t.id)) {
      acked.add(t.id);
      Promise.resolve(api.acknowledge(t.id)).catch(() => acked.delete(t.id));
    }
  }

  async function loadDetail(id) {
    const seq = ++detailSeq;
    if (!id) {
      clearOutputs('Brak zadań');
      return;
    }
    try {
      const task = await api.get(id);
      if (!dlg.open || seq !== detailSeq || id !== selectedId) return;
      renderDetail(task);
    } catch (err) {
      if (dlg.open && seq === detailSeq) {
        clearOutputs('Błąd pobierania: ' + err.message);
      }
    }
  }

  function syncSelect(items) {
    const ids = items.map((i) => String(i.id));
    if (!selectedId || !ids.includes(selectedId)) {
      selectedId = ids[0] || '';
    }
    while (selectEl.options.length > items.length) {
      selectEl.remove(selectEl.options.length - 1);
    }
    items.forEach((item, idx) => {
      const label = item.id + ' (' + (labels[item.status] || item.status) + ', ' + (item.engine || '-') + ')';
      let opt = selectEl.options[idx];
      if (!opt) {
        opt = document.createElement('option');
        selectEl.add(opt);
      }
      if (opt.value !== String(item.id)) opt.value = String(item.id);
      if (opt.textContent !== label) opt.textContent = label;
    });
    if (selectEl.value !== selectedId) selectEl.value = selectedId;
  }

  async function refresh() {
    if (!dlg.open) return;
    const seq = ++listSeq;
    clearTimer();
    try {
      const res = await api.list();
      if (!dlg.open || seq !== listSeq) return;
      const items = Array.isArray(res) ? [...res] : [];
      if (pinnedTask && !items.some(task => task.id === pinnedTask.id)) items.unshift(pinnedTask);
      syncSelect(items);
      await loadDetail(selectedId);
    } catch (err) {
      if (dlg.open && seq === listSeq) {
        statusEl.textContent = 'Błąd listy: ' + (err && err.message ? err.message : err);
      }
    } finally {
      if (dlg.open && seq === listSeq) scheduleRefresh();
    }
  }

  async function checkTarget() {
    const seq = ++probeSeq;
    const label = document.getElementById('wtTarget');
    label.textContent = 'win11-cti · sprawdzanie połączenia…';
    try {
      const [target] = await api.listTargets();
      if (!dlg.open || seq !== probeSeq) return;
      const states = { online: 'dostępny', offline: 'offline', unknown: 'stan nieznany' };
      label.textContent = target.name + ' · ' + (states[target.state] || 'stan nieznany');
    } catch (error) {
      if (dlg.open && seq === probeSeq) label.textContent = 'win11-cti · ' + error.message;
    }
  }

  if (menuBtn) {
    menuBtn.addEventListener('click', () => {
      if (!dlg.open) dlg.showModal();
      checkTarget();
      refresh();
    });
  }

  closeBtn.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => {
    clearTimer();
    listSeq++;
    detailSeq++;
  });

  selectEl.addEventListener('change', () => {
    selectedId = selectEl.value;
    clearOutputs('Wczytywanie zadania…');
    loadDetail(selectedId);
  });

  document.getElementById('wtLookup').addEventListener('submit', async event => {
    event.preventDefault();
    const id = document.getElementById('wtTaskId').value.trim();
    clearTimer();
    const seq = ++listSeq;
    try {
      const task = await api.get(id);
      if (!dlg.open || seq !== listSeq) return;
      pinnedTask = { id: task.id, engine: task.engine, status: task.status };
      selectedId = task.id;
      formMsg.textContent = '';
      refresh();
    } catch (error) {
      if (dlg.open && seq === listSeq) formMsg.textContent = error.message;
    } finally {
      if (dlg.open && seq === listSeq) scheduleRefresh();
    }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (submitting) return;
    const script = scriptEl.value;
    if (!script.trim()) return;
    submitting = true;
    runBtn.disabled = true;
    formMsg.textContent = 'Wysyłanie...';
    try {
      const task = await api.create({ targetId: TARGET_ID, engine: engineEl.value, script });
      formMsg.textContent = '';
      if (task && task.id) selectedId = String(task.id);
      if (dlg.open) refresh();
    } catch (err) {
      formMsg.textContent = 'Błąd: ' + (err && err.message ? err.message : err);
    } finally {
      submitting = false;
      runBtn.disabled = false;
    }
  });
})();
