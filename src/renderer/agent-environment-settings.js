'use strict';

(() => {
  const api = window.settingsApi;
  const selector = document.getElementById('agentEnvironment');
  const status = document.getElementById('agentEnvironmentStatus');
  const permissions = document.getElementById('agentPermissions');
  const permissionsRow = document.getElementById('agentPermissionsRow');
  const permissionsHint = document.getElementById('agentPermissionsHint');
  if (!selector || !status) return;
  if (!api || window.edexCapabilities?.platform !== 'darwin') {
    selector.closest('section').hidden = true;
    return;
  }
  // The backend only injects permission flags where its zsh integration runs.
  const permissionsSupported = window.edexCapabilities?.agentPermissions === true;
  if (!permissionsSupported) {
    if (permissionsRow) permissionsRow.hidden = true;
    if (permissionsHint) permissionsHint.hidden = true;
  }

  const normalizePermissions = value => (value === 'yolo' ? 'yolo' : 'default');
  const staleNote = updated => (updated?.staleTerminals > 0
    ? ' Część otwartych terminali nadal używa poprzedniego ustawienia — otwórz je ponownie.'
    : '');

  selector.disabled = true;
  if (permissions) permissions.disabled = true;
  api.get().then(config => {
    selector.value = config.agentEnvironment === 'herdr' ? 'herdr' : 'direct';
    if (permissions && permissionsSupported) {
      permissions.value = normalizePermissions(config.agentPermissions);
      permissions.disabled = false;
    }
    selector.disabled = false;
  }).catch(() => {
    status.textContent = 'Nie udało się odczytać ustawienia środowiska agentów.';
  });

  selector.addEventListener('change', async () => {
    selector.disabled = true;
    status.textContent = 'Zapisywanie…';
    try {
      const updated = await api.update({ agentEnvironment: selector.value });
      selector.value = updated.agentEnvironment;
      status.textContent = `Zmiana obejmie kolejne uruchomienia agentów.${staleNote(updated)}`;
    } catch {
      const current = await api.get().catch(() => null);
      if (current) selector.value = current.agentEnvironment === 'herdr' ? 'herdr' : 'direct';
      status.textContent = current
        ? 'Nie udało się zapisać ustawienia.'
        : 'Nie udało się zapisać ani odczytać ustawienia. Stan nieznany.';
    } finally {
      selector.disabled = false;
    }
  });

  if (!permissions || !permissionsSupported) return;
  permissions.addEventListener('change', async () => {
    permissions.disabled = true;
    status.textContent = 'Zapisywanie…';
    try {
      const updated = await api.update({ agentPermissions: permissions.value });
      permissions.value = normalizePermissions(updated.agentPermissions);
      status.textContent = (updated.agentPermissions === 'yolo'
        ? 'YOLO: agenci startują bez pytań o zgodę i bez sandboxu.'
        : 'Agenci używają własnych ustawień uprawnień.') + staleNote(updated);
    } catch {
      const current = await api.get().catch(() => null);
      if (current) permissions.value = normalizePermissions(current.agentPermissions);
      status.textContent = current
        ? 'Nie udało się zapisać ustawienia uprawnień.'
        : 'Nie udało się zapisać ani odczytać ustawienia uprawnień. Stan nieznany.';
    } finally {
      permissions.disabled = false;
    }
  });
})();
