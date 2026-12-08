'use strict';

// Ustawienia -> Dostawcy czatu: lista włączonych dostawców (wersja, status,
// przełącznik), odświeżanie wykrywania i dodawanie z wykrytych kandydatów.
// Wykrywanie w ustawieniach sprawdza lokalne pliki CLI i ostatni znany status.
// bez tego API (wersja web, starszy backend) sekcja pozostaje ukryta.
(() => {
  const api = window.workspaceToolsApi;
  const format = window.chatFormat;
  if (!api?.listProviderSettings || !api.enableProvider || !format) return;

  const $ = id => document.getElementById(id);
  const section = $('providerSection');
  if (!section) return;
  const state = { list: [], shown: new Set(), busy: new Set(), loading: false, loaded: false };

  const workspace = () => window.tabsApi.library.active().id;
  const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').slice(0, 200);

  function setStatus(text, tone = '') {
    $('providerStatus').textContent = text;
    $('providerStatus').dataset.state = tone;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  async function toggle(provider, enabled) {
    if (state.loading || state.busy.has(provider.id)) return;
    const switchSelector = `[data-provider="${provider.id}"] button`;
    const restoreFocus = document.activeElement === $('providerList').querySelector(switchSelector);
    state.busy.add(provider.id);
    render();
    try {
      const updated = await api.enableProvider(workspace(), provider.id, enabled);
      const index = state.list.findIndex(item => item.id === provider.id);
      const next = updated && typeof updated === 'object' ? { ...provider, ...updated } : { ...provider, enabled };
      if (index >= 0) state.list[index] = next;
      if (enabled) state.shown.add(provider.id);
      setStatus(enabled ? provider.name + ' włączony.' : provider.name + ' wyłączony.');
      window.dispatchEvent(new CustomEvent('chat-provider-toggled', { detail: next }));
    } catch (error) {
      setStatus(errorText(error), 'error');
    } finally {
      state.busy.delete(provider.id);
      render();
      if (restoreFocus && document.activeElement === document.body && !section.closest('[hidden]')) {
        $('providerList').querySelector(switchSelector)?.focus();
      }
    }
  }

  function row(provider) {
    const item = el('li', 'provider-row');
    item.dataset.provider = provider.id;
    const info = el('div', 'provider-info');
    const name = el('div', 'provider-name');
    const icons = window.agentIcons;
    if (icons) {
      const icon = el('span', 'provider-icon');
      icon.innerHTML = icons.svg(icons.forProvider(provider.id), 15);
      name.append(icon);
    }
    name.append(el('strong', '', provider.name || provider.id));
    if (provider.version) name.append(el('span', 'provider-version', provider.version));
    const status = el('div', 'provider-status');
    status.dataset.status = provider.status || (provider.installed ? 'ready' : 'missing');
    status.append(el('span', 'provider-dot'), document.createTextNode(format.statusLabel(provider)));
    info.append(name, status);
    const toggleButton = el('button', 'provider-switch');
    toggleButton.type = 'button';
    toggleButton.setAttribute('role', 'switch');
    toggleButton.setAttribute('aria-checked', String(Boolean(provider.enabled)));
    toggleButton.setAttribute('aria-label', (provider.enabled ? 'Wyłącz ' : 'Włącz ') + (provider.name || provider.id));
    toggleButton.disabled = state.loading || state.busy.has(provider.id) || (!provider.installed && !provider.enabled);
    toggleButton.addEventListener('click', () => toggle(provider, !provider.enabled));
    item.append(info, toggleButton);
    return item;
  }

  function candidates() {
    return format.candidateProviders(state.list).filter(provider => !state.shown.has(provider.id));
  }

  function renderCandidates() {
    const panel = $('providerCandidates');
    panel.replaceChildren();
    const found = candidates();
    if (!found.length) {
      panel.append(el('p', 'provider-empty', 'Nie wykryto kolejnych dostawców. Zainstaluj CLI i użyj „Odśwież”.'));
      return;
    }
    for (const provider of found) {
      const item = el('div', 'provider-candidate');
      const label = el('span', '', provider.name || provider.id);
      if (provider.version) label.append(el('span', 'provider-version', provider.version));
      const add = el('button', 'text-action hud-label', 'DODAJ');
      add.type = 'button';
      add.disabled = state.busy.has(provider.id);
      add.setAttribute('aria-label', 'Dodaj ' + (provider.name || provider.id));
      add.addEventListener('click', () => toggle(provider, true));
      item.append(label, add);
      panel.append(item);
    }
  }

  function render() {
    const shown = state.list.filter(provider => state.shown.has(provider.id));
    $('providerCount').textContent = shown.length ? String(shown.length) : '';
    const list = $('providerList');
    list.replaceChildren(...shown.map(row));
    if (!shown.length) {
      list.append(el('li', 'provider-empty', state.loaded
        ? 'Brak włączonych dostawców. Użyj „+ Dodaj”, aby włączyć wykrytego.' : 'Wykrywanie dostawców…'));
    }
    $('providerRefresh').disabled = state.loading || state.busy.size > 0;
    $('providerAdd').disabled = state.loading;
    if (!$('providerCandidates').hidden) renderCandidates();
  }

  async function load(refresh) {
    if (state.loading || state.busy.size) return;
    const restoreFocus = document.activeElement === $('providerRefresh');
    state.loading = true;
    setStatus(refresh ? 'Ponowne wykrywanie…' : '');
    render();
    try {
      const list = await api.listProviderSettings(workspace());
      state.list = Array.isArray(list) ? list : [];
      state.shown = new Set(state.list.filter(provider => provider.enabled).map(provider => provider.id));
      state.loaded = true;
      setStatus('');
    } catch (error) {
      state.loaded = true;
      setStatus(errorText(error), 'error');
    } finally {
      state.loading = false;
      render();
      if (restoreFocus && document.activeElement === document.body && !section.closest('[hidden]')) {
        $('providerRefresh').focus();
      }
    }
  }

  function toggleCandidates(open = $('providerCandidates').hidden) {
    $('providerCandidates').hidden = !open;
    $('providerAdd').setAttribute('aria-expanded', String(open));
    if (open) renderCandidates();
  }

  section.hidden = false;
  $('providerRefresh').addEventListener('click', () => load(true));
  $('providerAdd').addEventListener('click', () => toggleCandidates());
  $('settingsToggle')?.addEventListener('click', () => {
    toggleCandidates(false);
    load(false);
  });
  window.addEventListener('chat-providers', ({ detail }) => {
    const catalog = new Map(detail.map(provider => [provider.id, provider]));
    for (const provider of state.list) {
      const current = catalog.get(provider.id);
      if (provider.installed && current?.installed) {
        provider.version = current.version;
        provider.status = current.status;
      }
    }
    if (!section.closest('[hidden]') && !section.contains(document.activeElement)) render();
  });
  render();
})();
