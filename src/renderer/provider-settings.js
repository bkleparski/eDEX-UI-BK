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
  const state = { list: [], shown: new Set(), busy: new Set(), editingKey: null, loading: false, loaded: false };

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
    const switchSelector = `[data-provider="${provider.id}"] .provider-switch`;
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

  async function saveApiKey(provider, apiKey) {
    if (state.loading || state.busy.has(provider.id) || !api.saveProviderApiKey) return;
    state.busy.add(provider.id);
    setStatus(apiKey.trim() ? 'Weryfikowanie klucza API…' : 'Usuwanie klucza API…');
    render();
    try {
      const updated = await api.saveProviderApiKey(workspace(), provider.id, apiKey);
      const index = state.list.findIndex(item => item.id === provider.id);
      const next = updated && typeof updated === 'object' ? { ...provider, ...updated } : provider;
      if (index >= 0) state.list[index] = next;
      if (apiKey.trim()) {
        state.shown.add(provider.id);
        state.editingKey = null;
        if (next.status === 'login-required') {
          setStatus('Klucz zapisany, ale ' + (provider.name || provider.id) + ' odrzucił uwierzytelnienie.', 'error');
        } else if (next.status === 'unavailable') {
          setStatus('Klucz zapisany, ale API ' + (provider.name || provider.id) + ' jest chwilowo niedostępne.', 'error');
        } else {
          setStatus('Klucz API ' + (provider.name || provider.id) + ' zapisany.');
        }
      } else {
        state.editingKey = null;
        setStatus('Klucz API ' + (provider.name || provider.id) + ' usunięty.');
      }
      window.dispatchEvent(new CustomEvent('chat-provider-toggled', { detail: next }));
    } catch (error) {
      setStatus(errorText(error), 'error');
    } finally {
      state.busy.delete(provider.id);
      render();
    }
  }

  function keyForm(provider) {
    const form = el('form', 'provider-key-form');
    const input = el('input', 'provider-key-input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = provider.configured ? 'Wklej nowy klucz API (nvapi-…)' : 'Wklej klucz API (nvapi-…)';
    input.setAttribute('aria-label', 'Klucz API ' + (provider.name || provider.id));
    input.disabled = state.loading || state.busy.has(provider.id);

    const save = el('button', 'text-action hud-label', 'Zapisz');
    save.type = 'submit';
    save.disabled = state.loading || state.busy.has(provider.id);

    const cancel = el('button', 'text-action hud-label', 'Anuluj');
    cancel.type = 'button';
    cancel.disabled = state.busy.has(provider.id);
    cancel.addEventListener('click', () => {
      state.editingKey = null;
      if (!provider.enabled && !provider.configured) state.shown.delete(provider.id);
      render();
    });

    form.append(input, save);
    if (provider.configured) {
      const clear = el('button', 'text-action hud-label provider-key-clear', 'Usuń');
      clear.type = 'button';
      clear.disabled = state.loading || state.busy.has(provider.id);
      clear.addEventListener('click', () => saveApiKey(provider, ''));
      form.append(clear);
    }
    form.append(cancel);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        setStatus('Wklej klucz API przed zapisaniem.', 'error');
        input.focus();
        return;
      }
      saveApiKey(provider, value);
    });
    return form;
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

    const controls = el('div', 'provider-row-controls');
    if (provider.requiresApiKey && api.saveProviderApiKey) {
      const keyButton = el('button', 'text-action hud-label provider-key-toggle',
        provider.configured ? 'Klucz API' : 'Dodaj klucz');
      keyButton.type = 'button';
      keyButton.disabled = state.loading || state.busy.has(provider.id);
      keyButton.setAttribute('aria-expanded', String(state.editingKey === provider.id));
      keyButton.addEventListener('click', () => {
        state.editingKey = state.editingKey === provider.id ? null : provider.id;
        render();
        if (state.editingKey === provider.id) {
          $('providerList').querySelector(`[data-provider="${provider.id}"] .provider-key-input`)?.focus();
        }
      });
      controls.append(keyButton);
    }

    const toggleButton = el('button', 'provider-switch');
    toggleButton.type = 'button';
    toggleButton.setAttribute('role', 'switch');
    toggleButton.setAttribute('aria-checked', String(Boolean(provider.enabled)));
    toggleButton.setAttribute('aria-label', (provider.enabled ? 'Wyłącz ' : 'Włącz ') + (provider.name || provider.id));
    toggleButton.disabled = state.loading || state.busy.has(provider.id) || (!provider.installed && !provider.enabled);
    toggleButton.addEventListener('click', () => toggle(provider, !provider.enabled));
    controls.append(toggleButton);

    item.append(info, controls);
    if (provider.requiresApiKey && state.editingKey === provider.id) {
      item.append(keyForm(provider));
    }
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
      const add = el('button', 'text-action hud-label', provider.requiresApiKey && !provider.configured ? 'KLUCZ API' : 'DODAJ');
      add.type = 'button';
      add.disabled = state.busy.has(provider.id);
      add.setAttribute('aria-label', 'Dodaj ' + (provider.name || provider.id));
      add.addEventListener('click', () => {
        if (provider.requiresApiKey && !provider.configured) {
          state.shown.add(provider.id);
          state.editingKey = provider.id;
          toggleCandidates(false);
          render();
          $('providerList').querySelector(`[data-provider="${provider.id}"] .provider-key-input`)?.focus();
        } else {
          toggle(provider, true);
        }
      });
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
    state.editingKey = null;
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
