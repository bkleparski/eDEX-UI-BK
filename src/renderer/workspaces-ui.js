'use strict';

/* exported createWorkspacesUi */

// Launcher „Obszary robocze” (wzorzec z lomi): lista obszarów z katalogiem na
// dysku i menu „+” — Nowy projekt, Folder lokalny, URL Git, Repozytorium
// GitHub. Utworzenie/wskazanie obszaru dodaje wpis do biblioteki workspace'ów
// (src/renderer/workspace-session.js) i przełącza na niego terminale, których
// pierwszy panel startuje w tym katalogu.
//
// Moduł nie zakłada miejsca panelu w DOM: używa tylko identyfikatorów z
// index.html, więc można go przesunąć w miejsce panelu FILES bez zmian w
// logice. Operacje na dysku wykonuje wyłącznie main przez window.projectsApi.

function createWorkspacesUi(options = {}) {
  const win = options.window || globalThis.window;
  const doc = options.document || globalThis.document;
  if (!win || !doc) return null;

  const byId = (id) => doc.getElementById(id);
  const elements = {
    panel: byId('workspacesPanel'),
    toggle: byId('workspacesToggle'),
    add: byId('workspacesAdd'),
    close: byId('workspacesClose'),
    menu: byId('workspacesAddMenu'),
    list: byId('workspacesList'),
    error: byId('workspacesError'),
    status: byId('workspacesStatus'),
    dialog: byId('workspacesDialog'),
    form: byId('workspacesForm'),
    title: byId('workspacesDialogTitle'),
    valueLabel: byId('workspacesValueLabel'),
    valueInput: byId('workspacesValueInput'),
    locationBlock: byId('workspacesLocationBlock'),
    locationPath: byId('workspacesLocation'),
    locationChange: byId('workspacesLocationChange'),
    locationInput: byId('workspacesLocationInput'),
    dialogError: byId('workspacesDialogError'),
    dialogClose: byId('workspacesDialogClose'),
    dialogCancel: byId('workspacesDialogCancel'),
    submit: byId('workspacesDialogSubmit')
  };

  const projects = options.projectsApi || win.projectsApi;
  const tabs = options.tabsApi || win.tabsApi;
  const libraryApi = options.libraryApi || win.workspaceLibraryApi;
  const library = tabs?.library;
  const nativeDialogs = options.nativeDialogs ?? (win.edexCapabilities?.nativeDialogs === true);
  if (!elements.panel || !elements.list || !elements.toggle || !projects || !library) {
    if (elements.toggle) elements.toggle.hidden = true;
    return null;
  }

  const supportsFinder = win.edexCapabilities?.platform === 'darwin' && win.edexCapabilities.openFile;

  async function openInFinder(root) {
    setError(null);
    try { await win.filesApi.open(root); }
    catch (error) {
      setPanel(true);
      setError('Nie udało się otworzyć katalogu w Finderze: ' + error.message);
    }
  }

  const MODES = {
    new: { title: 'Nowy projekt', label: 'Nazwa projektu', placeholder: 'my-app', submit: 'Utwórz projekt' },
    folder: { title: 'Folder lokalny', label: 'Ścieżka folderu', placeholder: '/Users/bartek/Projekty', submit: 'Otwórz folder' },
    assign: { title: 'Przypisz katalog', label: 'Ścieżka folderu', placeholder: '/Users/bartek/Projekty', submit: 'Przypisz katalog' },
    git: { title: 'URL Git', label: 'Adres URL Git', placeholder: 'https://github.com/wlasciciel/repo.git', submit: 'Sklonuj' },
    github: { title: 'Repozytorium GitHub', label: 'Właściciel/repo', placeholder: 'wlasciciel/repo', submit: 'Sklonuj' }
  };

  // Panel jest widoczny domyślnie (zajął miejsce FILES w siatce).
  let isOpen = !elements.panel.hidden;
  let busy = false;
  let dialogMode = null;
  let assignWorkspaceId = null;
  let location = null;
  let openWorkspaceMenu = null;
  let draggingWorkspaceId = null;
  let deferredRender = false;
  const projectInfo = new Map();
  const sessionButtons = new Map();
  const WORKSPACE_DRAG_TYPE = 'application/x-edex-workspace-id';

  function setMessage(node, message) {
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }

  const setError = (message) => setMessage(elements.error, message);
  const setDialogError = (message) => setMessage(elements.dialogError, message);
  const setStatus = (message) => { if (elements.status) elements.status.textContent = message || ''; };

  function closeWorkspaceMenu() {
    if (!openWorkspaceMenu) return;
    const menu = openWorkspaceMenu;
    openWorkspaceMenu = null;
    if (menu.matches(':popover-open')) menu.hidePopover();
    if (deferredRender && !draggingWorkspaceId) {
      queueMicrotask(() => {
        if (!openWorkspaceMenu && !draggingWorkspaceId && deferredRender) {
          deferredRender = false;
          renderList();
        }
      });
    }
  }

  function moveWorkspace(workspaceId, targetIndex) {
    const workspaces = library.state.workspaces;
    const from = workspaces.findIndex((workspace) => workspace.id === workspaceId);
    if (from < 0 || !Number.isInteger(targetIndex)) return false;
    const to = Math.max(0, Math.min(targetIndex, workspaces.length - 1));
    if (from === to) return false;
    const [workspace] = workspaces.splice(from, 1);
    workspaces.splice(to, 0, workspace);
    tabs.persist();
    renderList();
    return true;
  }

  function repoLabel(count) {
    if (count === 1) return '1 repozytorium';
    const last = count % 10;
    const teens = count % 100 >= 12 && count % 100 <= 14;
    return `${count} ${last >= 2 && last <= 4 && !teens ? 'repozytoria' : 'repozytoriów'}`;
  }

  function renderList() {
    if (draggingWorkspaceId || openWorkspaceMenu?.matches(':popover-open')) {
      deferredRender = true;
      return;
    }
    const list = elements.list;
    list.textContent = '';
    sessionButtons.clear();
    const workspaces = library.state.workspaces;
    for (const workspace of workspaces) {
      const item = doc.createElement('li');
      item.className = 'wsx-item';
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'wsx-row' + (workspace.id === library.state.activeId ? ' is-active' : '');
      button.dataset.workspaceId = workspace.id;
      if (workspace.id === library.state.activeId) button.setAttribute('aria-current', 'true');

      const icon = doc.createElement('span');
      icon.className = 'wsx-row-icon';
      icon.textContent = workspace.root ? '▤' : '◇';
      icon.setAttribute('aria-hidden', 'true');
      const info = projectInfo.get(workspace.root);
      if (info?.githubOwner) {
        const avatar = doc.createElement('img');
        avatar.className = 'wsx-owner-avatar';
        avatar.alt = '';
        avatar.referrerPolicy = 'no-referrer';
        avatar.addEventListener('error', () => avatar.remove(), { once: true });
        avatar.src = 'https://avatars.githubusercontent.com/' + encodeURIComponent(info.githubOwner) + '?s=64';
        icon.append(avatar);
      }

      const body = doc.createElement('span');
      const name = doc.createElement('span');
      name.className = 'wsx-row-name';
      name.textContent = workspace.name;
      const root = doc.createElement('span');
      root.className = 'wsx-row-path';
      root.textContent = workspace.root || 'Katalog nieprzypisany';
      root.title = workspace.root || '';
      const meta = doc.createElement('span');
      meta.className = 'wsx-row-meta';
      const count = info?.repositories;
      meta.textContent = Number.isInteger(count) ? repoLabel(count)
        : (workspace.root ? '' : 'Terminal bez przypisanego katalogu');

      const sessions = tabs.workspaceSessions(workspace.id);
      const terminals = sessions.length;
      const ending = terminals === 1 ? 'terminal' :
        (terminals % 10 >= 2 && terminals % 10 <= 4 && !(terminals % 100 >= 12 && terminals % 100 <= 14) ? 'terminale' : 'terminali');
      meta.textContent = [terminals + ' ' + ending, meta.textContent].filter(Boolean).join(' · ');
      body.append(name, root, meta);
      button.append(icon, body);
      button.addEventListener('click', () => { switchTo(workspace.id); });
      const dragHandle = doc.createElement('button');
      dragHandle.type = 'button';
      dragHandle.className = 'wsx-drag-handle icon-action';
      dragHandle.textContent = '⠿';
      dragHandle.draggable = true;
      dragHandle.setAttribute('aria-label', 'Przeciągnij, aby zmienić kolejność: ' + workspace.name);
      dragHandle.title = dragHandle.getAttribute('aria-label');
      dragHandle.addEventListener('click', (event) => event.stopPropagation());
      dragHandle.addEventListener('dragstart', (event) => {
        draggingWorkspaceId = workspace.id;
        event.dataTransfer?.setData(WORKSPACE_DRAG_TYPE, workspace.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        item.classList.add('is-dragging');
        closeWorkspaceMenu();
      });
      dragHandle.addEventListener('dragend', () => {
        item.classList.remove('is-dragging');
        list.querySelectorAll('.wsx-item.is-drop-target').forEach((node) => {
          node.classList.remove('is-drop-target', 'drop-before', 'drop-after');
        });
        draggingWorkspaceId = null;
        if (deferredRender) { deferredRender = false; renderList(); }
      });
      item.addEventListener('dragover', (event) => {
        if (!event.dataTransfer?.types?.includes(WORKSPACE_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        item.classList.add('is-drop-target');
        const after = event.clientY >= item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2;
        item.classList.toggle('drop-before', !after);
        item.classList.toggle('drop-after', after);
      });
      item.addEventListener('dragleave', (event) => {
        if (!item.contains(event.relatedTarget)) item.classList.remove('is-drop-target', 'drop-before', 'drop-after');
      });
      item.addEventListener('drop', (event) => {
        if (!event.dataTransfer?.types?.includes(WORKSPACE_DRAG_TYPE)) return;
        event.preventDefault();
        item.classList.remove('is-drop-target', 'drop-before', 'drop-after');
        const draggedId = event.dataTransfer?.getData(WORKSPACE_DRAG_TYPE);
        if (!draggedId || draggedId === workspace.id) return;
        const target = workspaces.findIndex((entry) => entry.id === workspace.id);
        const dragged = workspaces.findIndex((entry) => entry.id === draggedId);
        if (target < 0 || dragged < 0) return;
        const after = event.clientY >= item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2;
        moveWorkspace(draggedId, target + (after ? 1 : 0) - (dragged < target ? 1 : 0));
      });
      const more = doc.createElement('button');
      more.type = 'button';
      more.className = 'wsx-more icon-action';
      more.textContent = '⋯';
      more.setAttribute('aria-label', 'Zarządzaj obszarem ' + workspace.name);
      const menu = doc.createElement('div');
      menu.className = 'wsx-options';
      menu.popover = 'manual';
      more.setAttribute('aria-expanded', 'false');
      menu.addEventListener('toggle', () => {
        more.setAttribute('aria-expanded', String(menu.matches(':popover-open')));
      });
      for (const [action, label] of [['rename', 'Zmień nazwę obszaru roboczego'], ['delete', 'Usuń obszar roboczy…']]) {
        const option = doc.createElement('button');
        option.type = 'button';
        option.className = 'wsx-option';
        option.classList.toggle('is-destructive', action === 'delete');
        option.textContent = label;
        option.disabled = action === 'delete' && workspaces.length === 1;
        option.addEventListener('click', async () => {
          closeWorkspaceMenu();
          try { await libraryApi.manage(workspace.id, action); }
          catch (error) { setError(error.message); }
          renderList();
        });
        menu.append(option);
      }
      const assign = doc.createElement('button');
      assign.type = 'button';
      assign.className = 'wsx-option';
      assign.textContent = workspace.root ? 'Zmień katalog…' : 'Przypisz katalog…';
      assign.addEventListener('click', async () => {
        closeWorkspaceMenu();
        await assignDirectory(workspace.id);
      });
      menu.append(assign);
      if (supportsFinder && workspace.root) {
        const open = doc.createElement('button');
        open.type = 'button';
        open.className = 'wsx-option';
        open.textContent = 'Otwórz katalog w Finderze';
        open.addEventListener('click', () => {
          closeWorkspaceMenu();
          return openInFinder(workspace.root);
        });
        menu.append(open);
      }
      function toggleOptions(event) {
        event.preventDefault();
        if (openWorkspaceMenu === menu && menu.matches(':popover-open')) { closeWorkspaceMenu(); return; }
        closeWorkspaceMenu();
        menu.showPopover();
        openWorkspaceMenu = menu;
        const anchor = event.type === 'contextmenu'
          ? { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY }
          : more.getBoundingClientRect();
        positionWorkspaceMenu(menu, anchor);
        menu.firstElementChild.focus();
      }
      more.addEventListener('click', toggleOptions);
      button.addEventListener('contextmenu', toggleOptions);
      const card = doc.createElement('div');
      card.className = 'wsx-card';
      card.append(button, dragHandle, more, menu);
      item.append(card);
      const browsers = win.workbenchUi?.browserEntries(workspace.id) || [];
      const chats = win.workbenchUi?.chatEntries?.(workspace.id) || [];
      if (sessions.length || chats.length || browsers.length) {
        const children = doc.createElement('ul');
        children.className = 'wsx-terminals';
        children.setAttribute('aria-label', 'Terminale, czaty i przeglądarki obszaru ' + workspace.name);
        for (const [index, session] of sessions.entries()) {
          const child = doc.createElement('li');
          const terminal = doc.createElement('button');
          terminal.type = 'button';
          terminal.className = 'wsx-terminal';
          terminal.dataset.sessionId = session.id;
          const label = tabs.workspaceSessionName(workspace.id, session) || 'Terminal ' + (index + 1);
          terminal.textContent = label;
          terminal.title = label;
          sessionButtons.set(session.id, { button: terminal, workspaceId: workspace.id, index });
          if (workspace.id === library.state.activeId && session.id === tabs.activeSessionId && !chats.some(chat => chat.selected) && !browsers.some(browser => browser.selected)) {
            terminal.setAttribute('aria-current', 'true');
          }
          terminal.addEventListener('click', async () => {
            if (workspace.id !== library.state.activeId && !await switchTo(workspace.id)) return;
            if (tabs.sessions.has(session.id)) {
              win.workbenchUi?.showTerminal();
              tabs.switchSession(session.id);
            }
          });
          terminal.addEventListener('contextmenu', async event => {
            event.preventDefault();
            event.stopPropagation();
            if (workspace.id !== library.state.activeId && !await switchTo(workspace.id)) return;
            if (!tabs.sessions.has(session.id)) return;
            const scope = tabs.tabSessions(session.tabId).length === 1 ? 'tab' : 'pane';
            win.showTTYContextMenu(session.id, event.clientX, event.clientY, scope);
          });
          child.append(terminal);
          children.append(child);
        }
        for (const chat of chats) {
          const child = doc.createElement('li');
          const entry = doc.createElement('button');
          entry.type = 'button';
          entry.className = 'wsx-terminal wsx-chat';
          entry.textContent = chat.title;
          entry.title = chat.title;
          if (chat.selected) entry.setAttribute('aria-current', 'true');
          entry.addEventListener('click', async () => {
            if (workspace.id !== library.state.activeId && !await switchTo(workspace.id)) return;
            win.workbenchUi.selectChat(chat.key);
          });
          child.append(entry);
          children.append(child);
        }
        for (const browser of browsers) {
          const child = doc.createElement('li');
          const entry = doc.createElement('button');
          entry.type = 'button';
          entry.className = 'wsx-terminal wsx-browser';
          entry.textContent = browsers.length === 1 ? 'Przeglądarka' : 'Przeglądarka ' + (browser.index + 1);
          entry.title = browser.title || entry.textContent;
          if (browser.selected) entry.setAttribute('aria-current', 'true');
          entry.addEventListener('click', async () => {
            if (workspace.id !== library.state.activeId && !await switchTo(workspace.id)) return;
            await win.workbenchUi.selectBrowser(browser.index);
          });
          entry.addEventListener('contextmenu', async event => {
            event.preventDefault();
            event.stopPropagation();
            if (workspace.id !== library.state.activeId && !await switchTo(workspace.id)) return;
            win.workbenchUi.showBrowserContextMenu(workspace.id, browser.index, event.clientX, event.clientY);
          });
          child.append(entry);
          children.append(child);
        }
        item.append(children);
      }
      list.append(item);
    }
  }

  function syncTerminalLabel(session) {
    if (!isOpen || !session) return;
    const entry = sessionButtons.get(session.id);
    if (!entry) return;
    const label = tabs.workspaceSessionName(entry.workspaceId, session) || 'Terminal ' + (entry.index + 1);
    if (entry.button.textContent !== label) entry.button.textContent = label;
    if (entry.button.title !== label) entry.button.title = label;
  }

  function positionWorkspaceMenu(menu, anchor) {
    const bounds = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(anchor.right - bounds.width, win.innerWidth - bounds.width - 4)) + 'px';
    menu.style.top = (anchor.bottom + bounds.height + 4 <= win.innerHeight
      ? anchor.bottom + 4 : Math.max(4, anchor.top - bounds.height - 4)) + 'px';
  }

  doc.addEventListener('pointerdown', (event) => {
    if (!openWorkspaceMenu) return;
    const activeCard = openWorkspaceMenu.parentElement;
    if (openWorkspaceMenu.contains(event.target)
      || activeCard?.querySelector('.wsx-more') === event.target.closest?.('.wsx-more')) return;
    closeWorkspaceMenu();
  }, true);
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !openWorkspaceMenu) return;
    event.preventDefault();
    const trigger = openWorkspaceMenu.parentElement?.querySelector('.wsx-more');
    closeWorkspaceMenu();
    trigger?.focus();
  }, true);

  async function refreshCounts() {
    const roots = [...new Set(library.state.workspaces.map(workspace => workspace.root).filter(Boolean))];
    await Promise.all(roots.map(async (root) => {
      try {
        const info = await projects.inspect({ root });
        if (info?.root === root && Number.isInteger(info.repositories)) projectInfo.set(root, info);
        else projectInfo.delete(root);
      } catch { projectInfo.delete(root); }
    }));
    renderList();
  }

  function showMenu(visible) {
    if (!elements.menu) return;
    elements.menu.hidden = !visible;
    elements.add?.setAttribute('aria-expanded', String(visible));
  }

  function setPanel(visible) {
    isOpen = visible;
    elements.panel.hidden = !visible;
    elements.toggle.setAttribute('aria-expanded', String(visible));
    elements.toggle.setAttribute('aria-pressed', String(visible));
    elements.toggle.classList.toggle('is-on', visible);
    if (visible) {
      renderList();
      refreshCounts();
    } else {
      closeWorkspaceMenu();
      showMenu(false);
    }
  }

  function togglePanel() { setPanel(!isOpen); }

  async function ensureLocation() {
    if (location) return location;
    try {
      const result = await projects.defaultLocation();
      if (typeof result?.location === 'string' && result.location) location = result.location;
    } catch (error) {
      setError(`Nie udało się odczytać domyślnej lokalizacji: ${error?.message || error}`);
    }
    if (location && elements.locationPath) {
      elements.locationPath.textContent = location;
      elements.locationPath.title = location;
    }
    return location;
  }

  function openDialog(mode) {
    const config = MODES[mode];
    if (!config) return;
    showMenu(false);
    dialogMode = mode;
    setDialogError(null);
    setError(null);
    elements.title.textContent = config.title;
    elements.valueLabel.textContent = config.label;
    elements.valueInput.placeholder = config.placeholder;
    elements.valueInput.value = '';
    elements.valueInput.required = true;
    elements.valueInput.disabled = false;
    elements.submit.textContent = config.submit;
    elements.submit.disabled = false;

    const needsLocation = ['new', 'git', 'github'].includes(mode);
    elements.locationBlock.hidden = !needsLocation;
    elements.locationChange.hidden = !nativeDialogs;
    elements.locationInput.hidden = nativeDialogs;
    elements.locationInput.disabled = nativeDialogs;
    elements.locationInput.required = needsLocation && !nativeDialogs;
    if (!nativeDialogs) elements.locationInput.value = location || '';
    if (elements.locationPath) {
      elements.locationPath.textContent = location || '…';
      elements.locationPath.title = location || '';
    }
    ensureLocation();
    elements.dialog.showModal();
    elements.valueInput.focus();
  }

  function closeDialog() {
    dialogMode = null;
    assignWorkspaceId = null;
    elements.dialog.close();
  }

  async function chooseLocation() {
    if (busy) return;
    busy = true;
    try {
      const result = await projects.chooseDirectory({ mode: 'location', defaultPath: location });
      if (result?.status === 'ok' && result.directory) {
        location = result.directory;
        elements.locationPath.textContent = location;
        elements.locationPath.title = location;
        if (!nativeDialogs) elements.locationInput.value = location;
        setStatus(`Lokalizacja: ${location}`);
      }
    } catch (error) {
      setDialogError(`Nie udało się wybrać lokalizacji: ${error?.message || error}`);
    } finally { busy = false; }
  }

  // Dodaje obszar z katalogiem i przełącza na niego pracę. Ten sam folder nie
  // tworzy duplikatu — przełączamy na istniejący wpis.
  async function adopt({ root, name, source, warning = null }) {
    const existing = library.findByRoot(root);
    if (existing) {
      if (existing.id === library.state.activeId) {
        setPanel(true);
        setStatus(`Pracujesz w ${existing.root}`);
        return true;
      }
      setStatus(`Folder jest już obszarem „${existing.name}”. Przełączam.`);
      return switchTo(existing.id);
    }
    if (libraryApi?.hasRoom?.() === false) {
      setError('Osiągnięto limit 12 obszarów roboczych.');
      return false;
    }
    const item = library.add(name, false, { root, source });
    if (!item) { setError('Nie udało się dodać obszaru roboczego.'); return false; }
    let switched = false;
    try {
      switched = libraryApi?.switchTo
        ? await libraryApi.switchTo(item.id)
        : await tabs.changeWorkspace(item.id);
    } catch (error) {
      setError(`Nie udało się przełączyć obszaru: ${error?.message || error}`);
    }
    if (!switched) {
      library.remove(item.id);
      setError('Nie udało się uruchomić terminali w nowym obszarze.');
      libraryApi?.refresh?.();
      renderList();
      return false;
    }
    libraryApi?.refresh?.();
    tabs.persist();
    setPanel(true);
    setError(null);
    setStatus(`Pracujesz w ${item.root}${warning ? ` · ${warning}` : ''}`);
    return true;
  }

  async function switchTo(id) {
    if (busy) return false;
    if (id === library.state.activeId) { setPanel(true); return true; }
    busy = true;
    try {
      const switched = libraryApi?.switchTo
        ? await libraryApi.switchTo(id)
        : await tabs.changeWorkspace(id);
      if (!switched) {
        setError('Nie udało się przełączyć obszaru: odtworzenie terminali nie powiodło się.');
        return false;
      }
      libraryApi?.refresh?.();
      renderList();
      setError(null);
      setStatus(`Obszar: ${library.active().name}`);
      return true;
    } catch (error) {
      setError(`Nie udało się przełączyć obszaru: ${error?.message || error}`);
      return false;
    } finally { busy = false; }
  }

  async function pickFolder() {
    if (!nativeDialogs) { openDialog('folder'); return; }
    if (busy) return;
    busy = true;
    setStatus('Wybierz folder obszaru roboczego…');
    try {
      const result = await projects.chooseDirectory({ mode: 'folder', defaultPath: location });
      if (result?.status !== 'ok' || !result.directory) { setStatus('Anulowano wybór folderu.'); return; }
      const info = await projects.inspect({ root: result.directory });
      await adopt({ root: info.root, name: info.name, source: 'local' });
    } catch (error) {
      setError(error?.message || String(error));
    } finally { busy = false; }
  }

  async function assignDirectoryPath(id, root) {
    const workspace = library.state.workspaces.find(item => item.id === id);
    if (!workspace) throw new Error('Obszar roboczy nie istnieje.');
    tabs.saveNow?.();
    const updated = library.setRoot(root, 'local', workspace.id);
    if (!updated) throw new Error('Nie udało się przypisać katalogu.');
    tabs.persist();
    libraryApi?.refresh?.();
    renderList();
    await refreshCounts();
    setError(null);
    setStatus(`Przypisano ${root} do obszaru „${workspace.name}”.`);
    return true;
  }

  async function assignDirectory(id = library.state.activeId) {
    const workspace = library.state.workspaces.find(item => item.id === id);
    if (!workspace) { setError('Obszar roboczy nie istnieje.'); return false; }
    if (busy || tabs.switching) return false;
    setPanel(true);
    if (!nativeDialogs) {
      assignWorkspaceId = workspace.id;
      openDialog('assign');
      elements.valueInput.value = workspace.root || '';
      elements.valueInput.focus();
      return true;
    }
    busy = true;
    setError(null);
    setStatus(`Wybierz katalog dla obszaru „${workspace.name}”…`);
    try {
      const result = await projects.chooseDirectory({
        mode: 'folder', defaultPath: workspace.root || location
      });
      if (result?.status !== 'ok' || !result.directory) {
        setStatus('Anulowano wybór folderu.');
        return false;
      }
      const inspected = await projects.inspect({ root: result.directory });
      const root = inspected?.root;
      if (typeof root !== 'string' || !root) throw new Error('Wybrany folder nie ma prawidłowej ścieżki.');
      const assigned = await assignDirectoryPath(workspace.id, root);
      return assigned;
    } catch (error) {
      setError(error?.message || String(error));
      return false;
    } finally { busy = false; }
  }

  async function submitDialog(event) {
    event.preventDefault?.();
    if (busy || !dialogMode) return;
    const value = elements.valueInput.value.trim();
    if (!value) return;
    const parent = nativeDialogs ? location : elements.locationInput.value.trim();
    if (['new', 'git', 'github'].includes(dialogMode) && !parent) { setDialogError('Wybierz lokalizację.'); return; }
    busy = true;
    elements.submit.disabled = true;
    setDialogError(null);
    try {
      let result;
      if (dialogMode === 'new') result = await projects.create({ parent, name: value, gitInit: true });
      else if (dialogMode === 'folder' || dialogMode === 'assign') result = await projects.inspect({ root: value });
      else if (dialogMode === 'github') result = await projects.clone({ parent, github: value });
      else result = await projects.clone({ parent, url: value });
      const root = result?.root;
      if (typeof root !== 'string' || !root) throw new Error('Brak ścieżki obszaru roboczego.');
      const name = result?.name || value.split(/[/:]/).filter(Boolean).pop() || value;
      const targetWorkspaceId = dialogMode === 'assign' ? assignWorkspaceId : null;
      if (targetWorkspaceId) {
        await assignDirectoryPath(targetWorkspaceId, root);
        closeDialog();
      } else {
        const source = dialogMode === 'folder' ? 'local' : dialogMode;
        closeDialog();
        await adopt({ root, name, source, warning: result?.warning });
      }
    } catch (error) {
      setDialogError(error?.message || String(error));
    } finally {
      busy = false;
      elements.submit.disabled = false;
    }
  }

  elements.toggle.addEventListener('click', togglePanel);
  elements.close.addEventListener('click', () => setPanel(false));
  elements.add.addEventListener('click', () => showMenu(elements.menu.hidden));
  elements.menu.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-wsx-mode]');
    if (!button) return;
    const mode = button.dataset.wsxMode;
    showMenu(false);
    if (mode === 'folder') pickFolder();
    else openDialog(mode);
  });
  doc.addEventListener('click', (event) => {
    if (elements.menu.hidden) return;
    if (!event.target.closest?.('#workspacesAddMenu') && !event.target.closest?.('#workspacesAdd')) showMenu(false);
  });
  elements.panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !elements.menu.hidden) { showMenu(false); event.stopPropagation?.(); }
  });
  elements.form.addEventListener('submit', submitDialog);
  elements.locationChange.addEventListener('click', chooseLocation);
  elements.dialogClose.addEventListener('click', closeDialog);
  elements.dialogCancel.addEventListener('click', closeDialog);
  elements.dialog.addEventListener('close', () => { dialogMode = null; assignWorkspaceId = null; });

  const registry = options.actionsApi || win.actionsApi;
  if (registry?.register) {
    if (supportsFinder) {
      registry.register({ id: 'workspaces.open-finder', title: 'Otwórz katalog projektu w Finderze',
        defaultKeys: ['Mod+KeyF'], when: () => !tabs.switching && Boolean(library.active()?.root),
        run: () => openInFinder(library.active().root) });
    }
    registry.register({ id: 'workspaces.panel', title: 'Obszary robocze: pokaż panel', run: () => setPanel(true) });
    registry.register({ id: 'workspaces.new', title: 'Obszary robocze: nowy projekt', when: () => !busy,
      run: () => { setPanel(true); openDialog('new'); } });
    registry.register({ id: 'workspaces.folder', title: 'Obszary robocze: folder lokalny', defaultKeys: ['Mod+KeyN'],
      when: () => !busy && !dialogMode,
      run: () => { setPanel(true); pickFolder(); } });
    registry.register({ id: 'workspaces.assign-directory', title: 'Obszary robocze: przypisz katalog',
      when: () => !busy && Boolean(library.active()), run: () => assignDirectory(library.state.activeId) });
  }

  win.addEventListener?.('workspaces:changed', () => { renderList(); });
  tabs.onChange?.(() => { if (isOpen) renderList(); });
  ensureLocation();
  setPanel(isOpen);

  return Object.freeze({
    open: () => setPanel(true),
    close: () => setPanel(false),
    toggle: togglePanel,
    openDialog,
    pickFolder,
    assignDirectory,
    render: renderList,
    syncTerminalLabel,
    state: () => ({ isOpen, busy, dialogMode, location, workspaces: library.state.workspaces.length })
  });
}

if (typeof window !== 'undefined') {
  window.workspacesUi = createWorkspacesUi();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createWorkspacesUi };
}
