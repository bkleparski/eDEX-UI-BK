'use strict';

// Quick SSH launcher popover (`⌘⇧H` / top HUD `SSH` button).
// Reads parsed host aliases from ~/.ssh/config via window.sshApi.listHosts()
// and opens `ssh -- <alias>` in a new tab (Enter / click) or side-by-side
// split (Shift+Enter / SPLIT button).
//
// Self-contained IIFE — mirrors settings-ui.js and theme-ui.js.

(() => {
  const SAFE_SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

  const toggleButton = document.getElementById('sshToggle');
  const dialog = document.getElementById('sshDialog');
  const closeButton = document.getElementById('sshClose');
  const searchInput = document.getElementById('sshSearchInput');
  const listElement = document.getElementById('sshHostList');
  const statusElement = document.getElementById('sshStatus');

  if (!toggleButton || !dialog || !searchInput || !listElement) return;

  let allHosts = [];
  let filteredHosts = [];
  let selectedIndex = 0;

  function formatHostMeta(host) {
    const parts = [];
    const target = host.user && host.hostName
      ? `${host.user}@${host.hostName}`
      : host.hostName || (host.user ? `${host.user}@${host.alias}` : '');
    if (target && target !== host.alias) parts.push(target);
    if (host.port && host.port !== 22) parts.push(`:${host.port}`);
    if (host.proxyJump) parts.push(`via ${host.proxyJump}`);
    return parts.join(' ');
  }

  function setOpen(open) {
    dialog.hidden = !open;
    dialog.setAttribute('aria-hidden', String(!open));
    toggleButton.setAttribute('aria-expanded', String(open));
    toggleButton.classList.toggle('is-on', open);
    if (!open) focusTerminal();
  }

  async function launchSshHost(host, { split = false } = {}) {
    if (!host || !SAFE_SSH_ALIAS.test(host.alias)) return;
    setOpen(false);
    const options = split && window.tabsApi.activeSessionId
      ? { splitFrom: window.tabsApi.activeSessionId, direction: 'row', manualName: host.alias, sshAlias: host.alias }
      : { manualName: host.alias, sshAlias: host.alias };
    const session = await createTerminalSession(options);
    if (!session || !session.online) return;
    session.used = true;
    window.terminalApi.write(session.id, `ssh -- ${host.alias}\r`);
  }

  function renderHostList() {
    const query = searchInput.value.trim().toLowerCase();
    filteredHosts = query
      ? allHosts.filter((host) => {
        const haystack = `${host.alias} ${host.hostName || ''} ${host.user || ''} ${host.proxyJump || ''}`.toLowerCase();
        return haystack.includes(query);
      })
      : allHosts.slice();

    if (selectedIndex >= filteredHosts.length) selectedIndex = Math.max(0, filteredHosts.length - 1);
    listElement.replaceChildren();

    if (filteredHosts.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'ssh-empty hud-label';
      empty.textContent = allHosts.length === 0
        ? 'BRAK HOSTÓW W ~/.ssh/config'
        : 'BRAK PASUJĄCYCH HOSTÓW';
      listElement.append(empty);
      statusElement.textContent = `0 / ${allHosts.length} HOSTÓW`;
      return;
    }

    filteredHosts.forEach((host, index) => {
      const row = document.createElement('li');
      row.className = 'ssh-host-row';
      row.dataset.index = String(index);
      row.classList.toggle('is-selected', index === selectedIndex);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === selectedIndex));

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'ssh-host-main';
      const aliasSpan = document.createElement('span');
      aliasSpan.className = 'ssh-host-alias';
      aliasSpan.textContent = host.alias;
      const metaSpan = document.createElement('span');
      metaSpan.className = 'ssh-host-meta hud-label';
      metaSpan.textContent = formatHostMeta(host);
      main.append(aliasSpan, metaSpan);
      main.addEventListener('click', () => {
        launchSshHost(host, { split: false }).catch((err) => console.error('SSH launch failed:', err));
      });

      const actions = document.createElement('div');
      actions.className = 'ssh-host-actions';
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'text-action hud-label';
      tabBtn.textContent = 'TAB';
      tabBtn.title = `Otwórz ${host.alias} w nowej zakładce (Enter)`;
      tabBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        launchSshHost(host, { split: false }).catch((err) => console.error('SSH launch failed:', err));
      });

      const splitBtn = document.createElement('button');
      splitBtn.type = 'button';
      splitBtn.className = 'text-action hud-label';
      splitBtn.textContent = 'SPLIT';
      splitBtn.title = `Otwórz ${host.alias} obok aktywnego panelu (⇧Enter)`;
      splitBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        launchSshHost(host, { split: true }).catch((err) => console.error('SSH split launch failed:', err));
      });

      actions.append(tabBtn, splitBtn);
      row.append(main, actions);
      row.addEventListener('mouseenter', () => {
        if (selectedIndex === index) return;
        selectedIndex = index;
        updateSelectionVisual();
      });
      listElement.append(row);
    });

    statusElement.textContent = `${filteredHosts.length} / ${allHosts.length} HOSTÓW · ENTER TAB · ⇧ENTER SPLIT`;
  }

  function updateSelectionVisual() {
    listElement.querySelectorAll('.ssh-host-row').forEach((row) => {
      const active = Number(row.dataset.index) === selectedIndex;
      row.classList.toggle('is-selected', active);
      row.setAttribute('aria-selected', String(active));
      if (active) row.scrollIntoView({ block: 'nearest' });
    });
  }

  async function openLauncher() {
    setOpen(true);
    searchInput.value = '';
    selectedIndex = 0;
    statusElement.textContent = 'WCZYTYWANIE ~/.ssh/config…';
    searchInput.focus({ preventScroll: true });
    try {
      const result = await window.sshApi?.listHosts?.();
      allHosts = Array.isArray(result?.hosts) ? result.hosts : [];
    } catch (error) {
      allHosts = [];
      statusElement.textContent = `BŁĄD ODCZYTU: ${error?.message || 'SSH CONFIG'}`;
    }
    renderHostList();
  }

  function toggleLauncher() {
    if (dialog.hidden) openLauncher();
    else setOpen(false);
  }

  toggleButton.addEventListener('click', toggleLauncher);
  closeButton?.addEventListener('click', () => setOpen(false));
  dialog.addEventListener('pointerdown', (event) => {
    if (event.target === dialog) setOpen(false);
  });

  searchInput.addEventListener('input', () => {
    selectedIndex = 0;
    renderHostList();
  });

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filteredHosts.length > 0) {
        selectedIndex = (selectedIndex + 1) % filteredHosts.length;
        updateSelectionVisual();
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filteredHosts.length > 0) {
        selectedIndex = (selectedIndex - 1 + filteredHosts.length) % filteredHosts.length;
        updateSelectionVisual();
      }
      return;
    }
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      const target = filteredHosts[selectedIndex];
      if (target) {
        launchSshHost(target, { split: event.shiftKey }).catch((err) => console.error('SSH launch failed:', err));
      }
    }
  });

  // ⇧⌘H przez rejestr akcji (actions.js); Escape zamykający dialog to klawisz
  // kontekstowy, zostaje tutaj.
  window.actionsApi.register({
    id: 'ssh.toggle-launcher',
    title: 'SSH: launcher',
    defaultKeys: ['Mod+Shift+KeyH'],
    run: toggleLauncher
  });
  document.addEventListener('keydown', (event) => {
    if (bootActive) return;
    if (event.key === 'Escape' && !dialog.hidden) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }, true);
})();
