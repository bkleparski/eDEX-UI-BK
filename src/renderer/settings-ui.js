'use strict';

(() => {
  if (!window.settingsApi) return;

  const CLOUD_PROVIDERS = new Set(['openrouter', 'opencode-go', 'hermes']);
  const providerLabels = {
    ollama: 'OLLAMA',
    lmstudio: 'LM STUDIO',
    openrouter: 'OPENROUTER',
    'opencode-go': 'OPENCODE GO',
    hermes: 'HERMES / AGENT'
  };
  const elements = Object.fromEntries([
    'settingsToggle', 'settingsDialog', 'settingsClose', 'settingsSave', 'settingsStatus',
    'localProvider', 'localModel', 'braveApiKey',
    'openRouterApiKey', 'openCodeGoApiKey', 'openRouterModel', 'openCodeGoModel', 'braveState',
    'openRouterState', 'openCodeGoState', 'hermesUrl', 'hermesApiKey', 'hermesModel', 'hermesState'
  ].map((id) => [id, document.getElementById(id)]));

  const state = {
    config: null,
    settingsReturnFocus: null
  };

  function setStatus(element, text, status = 'ready') {
    element.textContent = text;
    element.dataset.state = status;
  }

  function errorText(error) {
    const message = typeof error?.message === 'string' ? error.message : 'REQUEST FAILED';
    return message.replace(/^Error invoking remote method '[^']+':\s*/i, '').slice(0, 240);
  }

  function credentialAvailable(provider) {
    if (!state.config) return false;
    if (provider === 'openrouter') return state.config.credentials.openRouterConfigured;
    if (provider === 'opencode-go') return state.config.credentials.openCodeGoConfigured;
    if (provider === 'hermes') return state.config.credentials.hermesConfigured && Boolean(state.config.endpoints.hermesUrl);
    return true;
  }

  function setCredentialState(element, configured) {
    element.textContent = configured ? 'CONFIGURED / VALUE HIDDEN' : 'NOT CONFIGURED';
    element.classList.toggle('is-configured', configured);
  }

  function fillSelect(select, models, selectedId, emptyLabel = 'NO MODELS DETECTED') {
    select.replaceChildren();
    const available = models.filter((model) => model.available !== false);
    if (available.length === 0) {
      const option = new Option(emptyLabel, '');
      option.disabled = true;
      option.selected = true;
      select.add(option);
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const model of models) {
      const protocol = model.protocol ? ` / ${String(model.protocol).toUpperCase()}` : '';
      const option = new Option(`${model.label}${protocol}`, model.id);
      option.disabled = model.available === false;
      select.add(option);
    }
    const wanted = models.some((model) => model.id === selectedId && model.available !== false)
      ? selectedId
      : available[0].id;
    select.value = wanted;
  }

  async function loadModels(provider, { select, selectedId }) {
    const status = elements.settingsStatus;
    if (!credentialAvailable(provider)) {
      fillSelect(select, [], '', provider === 'hermes' ? 'URL + API KEY REQUIRED' : 'API KEY REQUIRED');
      return;
    }
    select.disabled = true;
    setStatus(status, `SCANNING ${providerLabels[provider]}`);
    try {
      const models = await window.settingsApi.listModels(provider);
      fillSelect(select, models, selectedId);
      setStatus(status, `${models.filter((model) => model.available !== false).length} MODELS READY`);
    } catch (error) {
      fillSelect(select, [], '', 'PROVIDER OFFLINE');
      setStatus(status, errorText(error), 'error');
    }
  }

  function activeLocalModelSelect() {
    return state.config?.selection.models[elements.localProvider.value] || '';
  }

  async function refreshLocalModels() {
    const provider = elements.localProvider.value;
    return loadModels(provider, { select: elements.localModel, selectedId: activeLocalModelSelect() });
  }

  function openSettings() {
    state.settingsReturnFocus = document.activeElement;
    elements.settingsDialog.hidden = false;
    elements.settingsDialog.setAttribute('aria-hidden', 'false');
    elements.settingsToggle.setAttribute('aria-expanded', 'true');
    elements.localProvider.focus();
  }

  function closeSettings() {
    elements.settingsDialog.hidden = true;
    elements.settingsDialog.setAttribute('aria-hidden', 'true');
    elements.settingsToggle.setAttribute('aria-expanded', 'false');
    state.settingsReturnFocus?.focus?.();
  }

  async function loadSettings() {
    try {
      state.config = await window.settingsApi.get();
      elements.localProvider.value = state.config.selection.localProvider;
      elements.hermesUrl.value = state.config.endpoints.hermesUrl;
      setCredentialState(elements.braveState, state.config.credentials.braveConfigured);
      setCredentialState(elements.openRouterState, state.config.credentials.openRouterConfigured);
      setCredentialState(elements.openCodeGoState, state.config.credentials.openCodeGoConfigured);
      setCredentialState(elements.hermesState, credentialAvailable('hermes'));
      await Promise.all([
        refreshLocalModels(),
        state.config.credentials.openRouterConfigured
          ? loadModels('openrouter', { select: elements.openRouterModel, selectedId: state.config.selection.models.openrouter })
          : Promise.resolve(fillSelect(elements.openRouterModel, [], '', 'API KEY REQUIRED')),
        state.config.credentials.openCodeGoConfigured
          ? loadModels('opencode-go', { select: elements.openCodeGoModel, selectedId: state.config.selection.models['opencode-go'] })
          : Promise.resolve(fillSelect(elements.openCodeGoModel, [], '', 'API KEY REQUIRED')),
        loadModels('hermes', { select: elements.hermesModel, selectedId: state.config.selection.models.hermes })
      ]);
      setStatus(elements.settingsStatus, 'CONFIG LOADED');
    } catch (error) {
      setStatus(elements.settingsStatus, errorText(error), 'error');
    }
  }

  function secretPatch() {
    const secrets = {};
    if (elements.braveApiKey.value) secrets.braveApiKey = elements.braveApiKey.value;
    if (elements.openRouterApiKey.value) secrets.openRouterApiKey = elements.openRouterApiKey.value;
    if (elements.openCodeGoApiKey.value) secrets.openCodeGoApiKey = elements.openCodeGoApiKey.value;
    if (elements.hermesApiKey.value) secrets.hermesApiKey = elements.hermesApiKey.value;
    return secrets;
  }

  async function saveSettings() {
    elements.settingsSave.disabled = true;
    setStatus(elements.settingsStatus, 'WRITING CONFIG');
    try {
      const models = { ...state.config.selection.models };
      if (elements.localModel.value) models[elements.localProvider.value] = elements.localModel.value;
      if (elements.openRouterModel.value) models.openrouter = elements.openRouterModel.value;
      if (elements.openCodeGoModel.value) models['opencode-go'] = elements.openCodeGoModel.value;
      if (elements.hermesModel.value) models.hermes = elements.hermesModel.value;
      const secrets = secretPatch();
      state.config = await window.settingsApi.update({
        selection: { localProvider: elements.localProvider.value, models },
        endpoints: { hermesUrl: elements.hermesUrl.value },
        ...(Object.keys(secrets).length ? { secrets } : {})
      });
      elements.braveApiKey.value = '';
      elements.openRouterApiKey.value = '';
      elements.openCodeGoApiKey.value = '';
      elements.hermesApiKey.value = '';
      elements.hermesUrl.value = state.config.endpoints.hermesUrl;
      setCredentialState(elements.braveState, state.config.credentials.braveConfigured);
      setCredentialState(elements.openRouterState, state.config.credentials.openRouterConfigured);
      setCredentialState(elements.openCodeGoState, state.config.credentials.openCodeGoConfigured);
      setCredentialState(elements.hermesState, credentialAvailable('hermes'));
      setStatus(elements.settingsStatus, 'CONFIG SAVED');
      await loadModels('hermes', { select: elements.hermesModel, selectedId: state.config.selection.models.hermes });
    } catch (error) {
      setStatus(elements.settingsStatus, errorText(error), 'error');
    } finally {
      elements.settingsSave.disabled = false;
    }
  }

  function settingsProviderElements(provider) {
    const prefix = { openrouter: 'openRouter', 'opencode-go': 'openCodeGo', hermes: 'hermes' }[provider];
    return { input: elements[`${prefix}ApiKey`], key: `${prefix}ApiKey`,
      select: elements[`${prefix}Model`], status: elements[`${prefix}State`] };
  }

  async function persistTypedCredential(provider) {
    const { input, key, status } = settingsProviderElements(provider);
    const patch = {};
    if (input.value) patch.secrets = { [key]: input.value };
    if (provider === 'hermes') patch.endpoints = { hermesUrl: elements.hermesUrl.value };
    if (!Object.keys(patch).length) return;
    state.config = await window.settingsApi.update(patch);
    input.value = '';
    if (provider === 'hermes') elements.hermesUrl.value = state.config.endpoints.hermesUrl;
    setCredentialState(status, credentialAvailable(provider));
  }

  async function refreshSettingsProvider(provider) {
    try {
      if (CLOUD_PROVIDERS.has(provider)) await persistTypedCredential(provider);
      if (provider === 'local') {
        await refreshLocalModels();
      } else {
        const { select } = settingsProviderElements(provider);
        await loadModels(provider, { select, selectedId: state.config.selection.models[provider] });
      }
    } catch (error) {
      setStatus(elements.settingsStatus, errorText(error), 'error');
    }
  }

  async function testProvider(provider) {
    setStatus(elements.settingsStatus, `TESTING ${providerLabels[provider]}`);
    try {
      await persistTypedCredential(provider);
      const result = await window.settingsApi.testProvider(provider);
      const message = result.catalogOnly
        ? `CATALOG READY / ${result.modelCount} MODELS / KEY NOT BILLING VALIDATED`
        : `LINK VERIFIED / ${result.modelCount ?? 'KEY'} READY`;
      setStatus(elements.settingsStatus, message);
    } catch (error) {
      setStatus(elements.settingsStatus, errorText(error), 'error');
    }
  }

  elements.settingsToggle.addEventListener('click', openSettings);
  elements.settingsClose.addEventListener('click', closeSettings);
  elements.settingsDialog.addEventListener('click', (event) => {
    if (event.target === elements.settingsDialog) closeSettings();
  });
  elements.localProvider.addEventListener('change', refreshLocalModels);
  elements.settingsSave.addEventListener('click', saveSettings);
  for (const button of document.querySelectorAll('[data-refresh-provider]')) {
    button.addEventListener('click', () => refreshSettingsProvider(button.dataset.refreshProvider));
  }
  for (const button of document.querySelectorAll('[data-test-provider]')) {
    button.addEventListener('click', () => testProvider(button.dataset.testProvider));
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !elements.settingsDialog.hidden) {
      event.preventDefault();
      closeSettings();
    }
  });

  loadSettings();
})();
