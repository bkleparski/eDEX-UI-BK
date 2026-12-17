'use strict';

// Widoki obszaru roboczego poza terminalem: wiele niezależnych czatów (karty
// po prawej od kart terminala) oraz jedna przeglądarka na workspace, która może
// towarzyszyć dowolnemu czatowi. Stan trzymany jest per workspace; karta czatu
// powstaje lokalnie, a rozmowa w backendzie dopiero przy pierwszym wysłaniu lub
// zrzucie (wtedy openChat dostaje wybór dostawcy i modelu).
(() => {
  const api = window.workspaceToolsApi;
  if (!api) return;

  const $ = id => document.getElementById('workspace' + id);
  const surface = document.querySelector('.terminal-surface');
  const terminals = document.getElementById('terminalSessions');
  const library = window.tabsApi.library;
  const format = window.chatFormat;
  const workspaces = new Map();
  const handoffs = new Map();
  // Starszy backend nie zna dostawców: wtedy działa jeden czat bez pickera.
  const multi = typeof api.listProviders === 'function';
  const canSwitch = typeof api.switchChat === 'function';
  const providers = { list: null, loading: null, error: '', dirty: false };
  const CHOICE_KEY = 'edex-ui-bk.chatChoice.v1';
  const HOME_KEY = 'edex-ui-bk.browserStartPages.v1';
  let homePages = readHomePages();
  const MAX_TAB_TITLE = 28;
  let lastChoice = readChoice();
  let active;
  let selection;
  let layoutFrame;
  let lastBounds;
  let openBotVisible = false;
  let openBotSelected = false;
  let reloadOpenBot = false;
  let browserContextTarget = null;

  window.terminalApi?.onData(({ sessionId, data }) => {
    const handoff = handoffs.get(sessionId);
    if (!handoff || typeof data !== 'string') return;
    handoff.output = (handoff.output + data).slice(-4096);
    const escaped = handoff.marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(?:^|[\\r\\n])${escaped}(?:[\\r\\n]|$)`).test(handoff.output)) return;
    finishTerminalHandoff(sessionId);
  });
  window.tabsApi.onDisposeSession(session => {
    // A Herdr attach can detach while its worker keeps running. Once the marker
    // check has established a pending handoff, closing that PTY must not cause
    // an automatic second check and reconnect underneath the running worker.
    if (!handoffs.get(session.id)?.pending) finishTerminalHandoff(session.id);
  });

  function finishTerminalHandoff(sessionId, force = false) {
    const handoff = handoffs.get(sessionId);
    if (!handoff || handoff.checking || (handoff.pending && !force)) return;
    const { state, tab, token } = handoff;
    handoff.checking = true;
    api.resumeChatHandoff(state.id, tab.chatId, token, sessionId).then(chat => {
      if (chat?.handoffPending) {
        handoff.pending = true;
        tab.herdrHandoffSessionId = sessionId;
        tab.opened = true;
        tab.chat.message = chat.reason || 'Herdr nadal ma aktywnego workera.';
        if (state === current()) {
          if (state.activeKey === tab.key && state.view === 'terminal'
              && window.tabsApi.activeSessionId === sessionId) showChat(tab);
          else render();
        }
        return;
      }
      handoffs.delete(sessionId);
      delete tab.herdrHandoffSessionId;
      adopt(tab, chat);
      tab.opened = true;
      tab.error = '';
      if (state !== current()) return;
      if (state.activeKey === tab.key && state.view === 'terminal' && window.tabsApi.activeSessionId === sessionId) showChat(tab);
      else render();
    }).catch(error => {
      if (handoff.agentEnvironment === 'herdr') {
        handoff.pending = true;
        tab.herdrHandoffSessionId = sessionId;
        tab.opened = true;
        tab.chat.message = 'Nie udało się potwierdzić stanu workera Herdr. Sprawdź ponownie.';
        if (state === current()) render();
      } else {
        handoffs.delete(sessionId);
        tab.opened = false;
        chatError(tab, error);
      }
    }).finally(() => {
      handoff.checking = false;
    });
  }
  let dragging = null;
  let splitWidth = readSplit();
  const THREE_KEY = 'ebartnet.threePanels.v1';
  let ratios = [];
  try {
    const saved = JSON.parse(localStorage.getItem(THREE_KEY));
    if (Array.isArray(saved) && saved.length === 2 && saved.every(Number.isFinite)) ratios = saved;
  } catch { /* private storage */ }
  const split = window.browserSplit;
  const SPLIT_KEY = 'edex-ui-bk.browserWidth.v1';
  let tabsKey;
  let pickerKey;
  let effortKey;
  let modelMenuEntries = [];

  function readChoice() {
    try { return JSON.parse(localStorage.getItem(CHOICE_KEY)) || null; } catch { return null; }
  }

  function homePage(name, address) {
    if (typeof name !== 'string' || !name.trim() || name.length > 80
      || typeof address !== 'string' || address.length > 8192) return null;
    try {
      const url = new URL(address);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
      return { name: name.trim(), url: url.href };
    } catch { return null; }
  }

  function readHomePages() {
    try {
      const saved = JSON.parse(localStorage.getItem(HOME_KEY));
      if (Array.isArray(saved)) return saved.map(row => homePage(row?.name, row?.url)).filter(Boolean);
    } catch { /* start with the built-in page */ }
    return [{ name: 'Microsoft 365 Admin', url: 'https://admin.cloud.microsoft/' }];
  }

  function homeError(message) {
    $('HomeError').textContent = message;
    $('HomeError').hidden = !message;
  }

  function saveHomePages(pages) {
    try {
      localStorage.setItem(HOME_KEY, JSON.stringify(pages));
    } catch {
      homeError('Nie udało się zapisać stron startowych na tym urządzeniu.');
      return false;
    }
    homePages = pages;
    homeError('');
    renderHomePages();
    return true;
  }

  function renderHomePages() {
    const list = $('HomeList');
    list.replaceChildren();
    for (const page of homePages) {
      const row = element('li');
      const open = element('button', '', 'workspace-home-link');
      open.type = 'button';
      open.title = page.url;
      open.append(element('strong', page.name), element('small', new URL(page.url).host));
      open.addEventListener('click', () => navigateFromBar(page.url));
      const remove = element('button', '×', 'workspace-home-remove');
      remove.type = 'button';
      remove.title = 'Usuń stronę ' + page.name;
      remove.setAttribute('aria-label', remove.title);
      remove.addEventListener('click', () => {
        if (saveHomePages(homePages.filter(item => item !== page))) {
          (list.querySelector('button') || $('HomeEditor').querySelector('summary')).focus();
        }
      });
      row.append(open, remove);
      list.append(row);
    }
  }

  function readSplit() {
    try {
      const stored = Number.parseFloat(localStorage.getItem('edex-ui-bk.browserWidth.v1'));
      return Number.isFinite(stored) ? stored : null;
    } catch { return null; }
  }

  function saveSplit() {
    try { localStorage.setItem(SPLIT_KEY, String(splitWidth)); } catch { /* tryb prywatny */ }
  }

  function saveChoice(tab) {
    lastChoice = { providerId: tab.providerId, model: tab.model || null, effort: tab.effort || null };
    try { localStorage.setItem(CHOICE_KEY, JSON.stringify(lastChoice)); } catch { /* tryb prywatny */ }
  }

  function current() {
    return workspaces.get(active);
  }

  const chatTabs = state => state.tabs.filter(tab => tab.kind === 'chat');
  const activeChat = state => (state.view === 'chat' ? state.tabs.find(tab => tab.key === state.activeKey) : undefined);

  function syncWorkspace() {
    const id = library.active().id;
    const ids = library.state.workspaces.map(workspace => workspace.id);
    const key = ids.join(',') + '/' + id;
    if (key === selection) return;
    if (active && active !== id) {
      closeMenu(false);
      hideBrowserContextMenu();
      clearCredentialFields();
    }
    selection = key;
    active = id;
    for (const workspace of workspaces.keys()) {
      if (!ids.includes(workspace)) workspaces.delete(workspace);
    }
    if (!workspaces.has(id)) {
      workspaces.set(id, { id, address: '', images: new Map(), tabs: [], view: 'terminal', activeKey: null });
    }
    api.select(id, ids).catch(console.error);
    lastBounds = undefined;
    $('Address').value = current().address;
    render();
  }

  function browserVisible(state) {
    return Boolean(state?.browserOpened && !state.browserHidden);
  }

  function focusWorkspace() {
    if (activeChat(current())) $('Prompt').focus();
    else focusTerminal();
  }

  function render() {
    const state = current();
    const tab = activeChat(state);
    $('Chat').hidden = !tab;
    terminals.hidden = Boolean(tab);
    const browser = browserVisible(state);
    const sidePanel = openBotVisible || browser;
    $('OpenBot').hidden = !openBotVisible;
    const both = openBotVisible && browser;
    $('Browser').hidden = !browser;
    $('OpenBotDivider').hidden = !both;
    surface.classList.toggle('has-both-tools', both);
    $('BrowserDivider').hidden = !sidePanel;
    $('BrowserDivider').setAttribute('aria-label', both ? 'Szerokość terminala' : openBotVisible ? 'Szerokość OpenBot' : 'Szerokość przeglądarki');
    surface.classList.toggle('has-workspace-tool', Boolean(tab || sidePanel));
    surface.classList.toggle('has-workspace-browser', Boolean(sidePanel));
    $('AddChat').textContent = !multi && chatTabs(state).length ? 'Otwórz czat' : 'Nowy czat';
    $('AddBrowser').textContent = 'Nowa przeglądarka';
    renderTabs(state);
    renderBrowser(state);
    renderChat(state, tab);
    applySplit();
    scheduleLayout();
  }

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function clearCredentialFields() {
    $('Credentials').open = false;
    $('CredentialUsername').value = '';
    $('CredentialPassword').value = '';
    $('CredentialStatus').textContent = '';
  }

  // ---- karty -------------------------------------------------------------

  function tabLabel(tab) {
    if (tab.kind === 'browser') return 'Przeglądarka';
    const waiting = tab.chat?.approvals?.length || 0;
    return waiting ? `${tab.title} (${waiting})` : tab.title;
  }

  function renderTabs(state) {
    const visibleTabs = state.tabs.filter(tab => tab.kind !== 'browser' || browserVisible(state));
    const key = JSON.stringify([openBotVisible, state.id, state.view, state.activeKey, visibleTabs.map(tab => [
      tab.key, tabLabel(tab), Boolean(tab.chat?.busy), tab.chat?.state
    ])]);
    if (key === tabsKey) return syncTabSelection(state);
    tabsKey = key;
    window.workspacesUi?.render();
    const focused = document.activeElement?.closest?.('#workspaceTabs [data-key]')?.dataset.key;
    const container = $('Tabs');
    // The global tab is never persisted in the project's tab list.
    const tabs = openBotVisible ? [...visibleTabs, { kind: 'openbot', key: 'openbot', title: 'OpenBot' }] : visibleTabs;
    container.replaceChildren(...tabs.map(tab => {
      const group = element('div', '', 'tty-tab-group workspace-tab-group');
      group.dataset.key = tab.key;
      const button = element('button', tabLabel(tab), 'tty-tab hud-label workspace-tab');
      button.type = 'button';
      button.dataset.key = tab.key;
      button.dataset.kind = tab.kind;
      button.title = tab.kind === 'chat' ? tab.title : 'Przeglądarka';
      if (tab.kind === 'chat') {
        button.classList.toggle('is-busy', Boolean(tab.chat?.busy));
        button.addEventListener('click', () => showChat(tab));
      } else if (tab.kind === 'openbot') {
        button.classList.add('is-pane');
        button.title = 'OpenBot • wszystkie projekty';
        button.addEventListener('click', () => {
          selectOpenBot();
          api.focusOpenBot(state.id).catch(console.error);
        });
      } else {
        button.classList.add('is-pane');
        button.addEventListener('click', () => { markBrowser(true); $('Address').focus(); $('Address').select(); });
        button.addEventListener('contextmenu', event => {
          event.preventDefault();
          event.stopPropagation();
          showBrowserContextMenu(state.id, state.browser?.active ?? 0, event.clientX, event.clientY, true);
        });
      }
      const close = element('button', '×', 'workspace-tab-close');
      close.type = 'button';
      close.disabled = tab.chat?.state === 'suspended';
      close.setAttribute('aria-label', tab.kind === 'chat' ? `Zamknij czat „${tab.title}”` : 'Zamknij przeglądarkę');
      close.title = tab.kind === 'chat'
        ? (tab.chat?.busy ? 'Zamknij rozmowę i przerwij bieżące zadanie' : 'Zamknij rozmowę')
        : 'Zamknij przeglądarkę';
      if (tab.kind === 'openbot') {
        close.title = 'Ukryj OpenBot';
        close.setAttribute('aria-label', 'Ukryj kartę OpenBot');
      }
      close.addEventListener('click', event => {
        event.stopPropagation();
        if (tab.kind === 'openbot') return toggleOpenBot(false);
        if (tab.kind === 'chat') closeChat(tab); else closeBrowser();
      });
      group.append(button, close);
      return group;
    }));
    syncTabSelection(state);
    if (focused) container.querySelector(`.workspace-tab[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  function syncTabSelection(state) {
    if (!state) return;
    const browser = browserVisible(state) && state.browserSelected;
    document.getElementById('ttyTabs').dataset.foreground = String(!openBotSelected && !browser && state.view !== 'chat');
    for (const button of document.querySelectorAll('#ttyTabs .tty-tab, #workspaceTabs .workspace-tab')) {
      const terminal = Boolean(button.dataset.tabId);
      const selected = openBotSelected ? button.dataset.kind === 'openbot'
        : browser ? button.dataset.kind === 'browser'
        : state.view === 'chat' ? button.dataset.key === state.activeKey
        : terminal && button.dataset.tabId === window.tabsApi.activeTabId;
      button.classList.toggle('is-active', selected);
      button.setAttribute(terminal ? 'aria-selected' : 'aria-pressed', String(selected));
    }
  }

  function addChatTab(state) {
    const tab = {
      kind: 'chat', key: 'chat-' + crypto.randomUUID(), title: 'Nowy czat', draft: '', chat: null,
      opened: false, opening: null, error: '', submitting: false,
      chatId: multi ? 'c' + crypto.randomUUID().replaceAll('-', '').slice(0, 24) : null,
      providerId: null, model: null, effort: ''
    };
    applyDefaultChoice(tab);
    state.tabs.push(tab);
    return tab;
  }

  function applyDefaultChoice(tab) {
    if (!multi || tab.opened || tab.providerId || !providers.list) return;
    const choice = format.defaultChoice(providers.list, lastChoice);
    if (choice) {
      tab.providerId = choice.providerId;
      tab.model = choice.model;
      tab.effort = lastChoice?.providerId === choice.providerId ? lastChoice.effort || '' : '';
    }
  }

  function showChat(tab) {
    const state = current();
    openBotSelected = false;
    state.browserSelected = false;
    state.view = 'chat';
    state.activeKey = tab.key;
    render();
    $('Prompt').focus();
  }

  async function newChat() {
    const state = current();
    let tab = !multi && chatTabs(state)[0];
    if (!tab) tab = addChatTab(state);
    showChat(tab);
    if (multi) loadProviders(Boolean(providers.list) && !format.usableProviders(providers.list).length);
    else ensureOpen(state, tab).catch(() => {});
  }

  function nextAfterClose(state, index) {
    const chats = chatTabs(state);
    return chats[Math.min(index, chats.length - 1)];
  }

  function closeChat(tab) {
    const state = current();
    const index = chatTabs(state).indexOf(tab);
    if (index < 0 || tab.chat?.state === 'suspended') return;
    if (tab.chat?.busy && !window.confirm(`Rozmowa „${tab.title}” nadal pracuje. Zamknięcie przerwie jej działanie. Zamknąć rozmowę?`)) return;
    const wasActive = state.view === 'chat' && state.activeKey === tab.key;
    state.tabs.splice(state.tabs.indexOf(tab), 1);
    for (const id of [...state.images.keys()]) if (id === tab.chat?.attachment?.id) state.images.delete(id);
    if (api.closeChat && (tab.opened || tab.opening)) {
      Promise.resolve(tab.opening).catch(() => {}).then(() => api.closeChat(state.id, tab.chatId)).catch(console.error);
    }
    if (wasActive) {
      const next = nextAfterClose(state, index);
      if (next) { state.activeKey = next.key; } else { state.view = 'terminal'; state.activeKey = null; }
    }
    render();
    if (state.view === 'chat') $('Prompt').focus();
    else focusTerminal();
  }

  // ---- dostawcy ----------------------------------------------------------

  function setProviders(list) {
    providers.list = Array.isArray(list) ? list : [];
    providers.error = '';
    for (const state of workspaces.values()) chatTabs(state).forEach(applyDefaultChoice);
    window.dispatchEvent(new CustomEvent('chat-providers', { detail: providers.list }));
  }

  function loadProviders(refresh) {
    if (!multi) return Promise.resolve();
    if (providers.list && !providers.dirty && !refresh) return Promise.resolve(providers.list);
    if (providers.loading) return providers.loading;
    providers.dirty = false;
    providers.loading = api.listProviders(active, Boolean(refresh)).then(setProviders).catch(error => {
      providers.dirty = true;
      providers.error = errorText(error);
    }).finally(() => {
      providers.loading = null;
      if (workspaces.size) render();
    });
    return providers.loading;
  }

  window.addEventListener('chat-provider-toggled', ({ detail }) => {
    providers.dirty = true;
    if (!providers.list) return;
    providers.list = providers.list.map(provider => provider.id === detail.id
      ? { ...provider, enabled: detail.enabled } : provider);
    for (const state of workspaces.values()) chatTabs(state).forEach(applyDefaultChoice);
    if (workspaces.size) render();
  });

  const providerOf = tab => providers.list?.find(provider => provider.id === tab?.providerId);
  const detectedProviders = list => list.filter(provider => format.usable({ ...provider, enabled: true }));

  function pickerLocked(state, tab) {
    return Boolean(tab.opening || tab.switching || tab.submitting || state.capturing
      || tab.chat?.state === 'suspended' || tab.chat?.state === 'connecting' || tab.chat?.busy || tab.chat?.approvals?.length || (tab.opened && !canSwitch));
  }

  // ---- czat --------------------------------------------------------------

  const statusLabels = {
    inProgress: 'w toku', completed: 'gotowe', failed: 'błąd',
    declined: 'odmowa', interrupted: 'zatrzymano'
  };

  function openUrl(href, event) {
    return window.openWorkspaceWebLink(event, href);
  }

  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const field = element('textarea');
      field.value = text;
      document.body.append(field);
      field.select();
      document.execCommand('copy');
      field.remove();
    }
    if (button) {
      const label = button.textContent;
      button.textContent = 'Skopiowano';
      setTimeout(() => { button.textContent = label; }, 1200);
    } else if (typeof showClipboardToast === 'function') {
      showClipboardToast('SKOPIOWANO ADRES');
    }
  }

  const hooks = { openUrl, copy: copyText };

  function rowNode(row, preview) {
    const role = format.rowRole(row);
    const node = element('article', '', 'chat-row');
    node.dataset.id = row.id;
    node.dataset.role = role;
    if (role === 'activity') {
      const head = element('small', row.label + (row.status ? ' · ' + (statusLabels[row.status] || row.status) : ''));
      node.append(head);
      if (row.text) node.append(element('pre', row.text));
    } else {
      node.append(element('span', row.label, 'sr-only'));
      if (role === 'assistant') {
        node.append(format.renderMarkdown(document, row.text, hooks));
      } else if (row.text) {
        node.append(element('p', row.text, 'chat-plain'));
      }
    }
    if (preview) {
      const image = element('img');
      image.alt = 'Załączony obraz';
      image.src = preview;
      node.append(image);
    }
    if (row.attachmentName) node.append(element('p', 'Załącznik: ' + row.attachmentName, 'chat-file'));
    const source = row.url && format.renderSource(document, row.url, hooks);
    if (source) node.append(source);
    return node;
  }

  function renderRows(rows, images) {
    const transcript = $('Transcript');
    const stick = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 32;
    const previous = new Map([...transcript.children].map(node => [node.dataset.id, node]));
    for (const [index, row] of rows.entries()) {
      const rowState = JSON.stringify(row);
      const preview = images.get(row.attachmentId);
      const old = previous.get(row.id);
      if (old) previous.delete(row.id);
      let node = old;
      if (!old || old.rowState !== rowState || old.preview !== preview) {
        node = rowNode(row, preview);
        node.rowState = rowState;
        node.preview = preview;
        old?.replaceWith(node);
      }
      if (node !== transcript.children[index]) transcript.insertBefore(node, transcript.children[index] || null);
    }
    for (const node of previous.values()) node.remove();
    if (stick) transcript.scrollTop = transcript.scrollHeight;
  }

  function renderApprovals(state, tab) {
    const panel = $('Approvals');
    const approvals = tab.chat?.approvals || [];
    const key = JSON.stringify([state.id, tab.key, approvals, tab.chat?.cancelling]);
    if (panel.dataset.key === key) return;
    panel.dataset.key = key;
    panel.hidden = !approvals.length;
    panel.replaceChildren();
    for (const approval of approvals) {
      const card = element('article');
      card.append(element('strong', 'Zgoda · ' + approval.label), element('p', approval.detail));
      const provider = providerOf(tab);
      const context = element('p', '', 'workspace-approval-context');
      context.textContent = [
        provider ? `Dostawca: ${provider.name || provider.id}${tab.model ? ` · ${tab.model}` : ''}` : '',
        `Katalog: ${tab.chat?.cwd || library.active().name}`
      ].filter(Boolean).join(' · ');
      card.append(context);
      for (const allow of [false, true]) {
        const confirm = approval.permission ? 'Zezwól w tej turze' : 'Zezwól raz';
        const button = element('button', allow ? confirm : 'Odmów');
        button.type = 'button';
        button.disabled = Boolean(tab.chat.cancelling || (allow && !approval.canAccept));
        button.addEventListener('click', () => {
          button.disabled = true;
          api.decide(state.id, approval.key, allow, tab.chatId ?? undefined).catch(error => {
            button.disabled = false;
            chatError(tab, error);
          });
        });
        card.append(button);
      }
      panel.append(card);
    }
  }

  function option(value, label, title = '') {
    const node = element('option', label);
    node.value = value;
    if (title) node.title = title;
    return node;
  }

  const EFFORT_LABELS = {
    none: 'Wyłączony', minimal: 'Minimalny', low: 'Niski', medium: 'Średni', high: 'Wysoki', xhigh: 'Bardzo wysoki', max: 'Maksymalny'
  };

  function agyVariants(provider, id) {
    const family = id?.match(/^(.*)-(low|medium|high|xhigh|max|minimal)$/i)?.[1];
    if (!family) return [];
    return format.modelList(provider).filter(model =>
      model.id.match(/^(.*)-(low|medium|high|xhigh|max|minimal)$/i)?.[1] === family);
  }

  function effortOptions(own, tab) {
    const modelId = tab.model || own?.defaultModel;
    if (own?.id === 'agy') return agyVariants(own, modelId).map(model => ({ id: model.id.split('-').pop() }));
    if (own?.id === 'opencode') return tab.chat?.providerId === 'opencode' ? tab.chat.efforts || [] : [];
    const model = format.modelList(own).find(item => item.id === modelId);
    return Array.isArray(model?.efforts) ? model.efforts : [];
  }

  // Wysiłek rozumowania: tylko dla modeli, które zgłaszają poziomy (katalog Codex).
  function renderEffort(show, own, tab, locked) {
    const select = $('Effort');
    const efforts = effortOptions(own, tab);
    const variants = own?.id === 'agy' && efforts.length > 0;
    if (!efforts.some(item => item.id === tab.effort)) {
      tab.effort = variants ? (tab.model || own.defaultModel).split('-').pop() : '';
    }
    $('LoadEffort').hidden = !show || own?.id !== 'opencode' || (tab.chat?.providerId === 'opencode' && Array.isArray(tab.chat.efforts));
    $('LoadEffort').disabled = locked || Boolean(tab.opening);
    const key = JSON.stringify([tab.key, tab.model, tab.effort, efforts]);
    select.hidden = !show || !efforts.length;
    select.disabled = locked;
    if (key === effortKey) return;
    effortKey = key;
    select.replaceChildren(...(variants ? [] : [option('', 'Domyślny')]), ...efforts.map(item =>
      option(item.id, EFFORT_LABELS[item.id] || item.id, item.description || '')));
    select.value = tab.effort || '';
  }

  function renderProviderIcon() {
    const icons = window.agentIcons;
    const slot = $('ProviderIcon');
    if (!icons || !slot) return;
    slot.innerHTML = icons.svg(icons.forProvider($('Provider').value), 15);
  }

  function renderPicker(state, tab) {
    const list = providers.list || [];
    const usable = canSwitch ? detectedProviders(list) : format.usableProviders(list);
    const own = providerOf(tab);
    const choices = own && !usable.includes(own) ? [own, ...usable] : usable;
    const show = multi && choices.length > 0;
    const locked = pickerLocked(state, tab);
    const key = JSON.stringify([show, locked, tab.key, tab.providerId, tab.model, tab.chat?.efforts, choices.map(provider => [
      provider.id, provider.name, provider.enabled, usable.includes(provider), provider.defaultModel, format.modelList(provider)
    ])]);
    $('Provider').hidden = !show;
    if (key === pickerKey) return;
    pickerKey = key;
    const provider = $('Provider');
    const model = $('Model');
    const options = choices.map(item => {
      const node = option(item.id, (item.name || item.id) + (item.enabled ? '' : ' · włącz'));
      node.disabled = !usable.includes(item);
      return node;
    });
    if (!tab.providerId) options.unshift(option('', 'Wybierz dostawcę'));
    provider.replaceChildren(...options);
    provider.value = tab.providerId || '';
    provider.disabled = locked;
    const models = format.modelList(own);
    const entries = models.map(item => [item.id, item.name || item.id]);
    if (tab.model && !models.some(item => item.id === tab.model)) entries.unshift([tab.model, tab.model]);
    if (entries.length && !own?.defaultModel) entries.unshift(['', 'Domyślny']);
    model.replaceChildren(...entries.map(([id, label]) => option(id, label)));
    model.value = tab.model || (entries.some(([id]) => id === '') ? '' : own?.defaultModel || '');
    model.hidden = !show || !entries.length;
    model.disabled = locked || !usable.includes(own);
    renderModelPick(model);
    renderEffort(show, own, tab, locked);
    renderProviderIcon();
  }

  // ---- wyszukiwalny wybór modelu ---------------------------------------
  // Natywny select zostaje nośnikiem stanu (e2e, changeChoice), a widocznym
  // sterowaniem jest przycisk otwierający popover z polem wyszukiwania.

  function renderModelPick(model) {
    modelMenuEntries = [...model.options].map(item => [item.value, item.text]);
    const pick = $('ModelPick');
    pick.hidden = $('Provider').hidden;
    pick.disabled = $('Provider').disabled;
    const label = model.selectedOptions[0]?.text || $('Provider').selectedOptions[0]?.text || 'Wybierz model';
    const providerId = $('Provider').value;
    let short = label;
    if (providerId === 'opencode' && label.includes('/')) short = label.split('/').pop();
    if (providerId === 'agy') short = label.replace(/\s+\((?:low|medium|high|xhigh|max|minimal)\)$/i, '');
    $('ModelPickLabel').textContent = short;
    pick.title = label;
    if (pick.hidden) closeModelMenu();
  }

  // ---- widoczność modeli w menu (filtry trwałe) ------------------------
  // Użytkownik decyduje, których dostawców modeli i pojedynczych modeli nie
  // widzi w menu. Wybór zapamiętywany w localStorage.

  const MODEL_VISIBILITY_KEY = 'edex-ui-bk.chatModelVisibility.v1';
  let modelVisibility = readModelVisibility();

  function readModelVisibility() {
    try {
      const parsed = JSON.parse(localStorage.getItem(MODEL_VISIBILITY_KEY));
      return {
        hiddenProviders: Array.isArray(parsed?.hiddenProviders)
          ? parsed.hiddenProviders.filter(item => typeof item === 'string').slice(0, 64) : [],
        hiddenModels: Array.isArray(parsed?.hiddenModels)
          ? parsed.hiddenModels.filter(item => typeof item === 'string').slice(0, 256) : []
      };
    } catch { return { hiddenProviders: [], hiddenModels: [] }; }
  }

  function saveModelVisibility() {
    try { localStorage.setItem(MODEL_VISIBILITY_KEY, JSON.stringify(modelVisibility)); } catch { /* tryb prywatny */ }
  }

  const modelProviderOf = id => (id.includes('/') ? id.split('/')[0].toLowerCase() : '');

  function visibleModelEntries() {
    const query = $('ModelSearch').value.trim().toLowerCase();
    return modelMenuEntries.filter(([id, label]) => {
      if (id) {
        if (modelVisibility.hiddenModels.includes(id)) return false;
        const provider = modelProviderOf(id);
        if (provider && modelVisibility.hiddenProviders.includes(provider)) return false;
      }
      return !query || id.toLowerCase().includes(query) || label.toLowerCase().includes(query);
    });
  }

  function toggleModelProvider(provider) {
    modelVisibility.hiddenProviders = modelVisibility.hiddenProviders.includes(provider)
      ? modelVisibility.hiddenProviders.filter(item => item !== provider)
      : [...modelVisibility.hiddenProviders, provider];
    saveModelVisibility();
    buildModelChips();
    buildModelOptions();
  }

  function hideModel(id) {
    if (!modelVisibility.hiddenModels.includes(id)) modelVisibility.hiddenModels.push(id);
    saveModelVisibility();
    buildModelChips();
    buildModelOptions();
  }

  function resetModelVisibility() {
    modelVisibility = { hiddenProviders: [], hiddenModels: [] };
    saveModelVisibility();
    buildModelChips();
    buildModelOptions();
  }

  function buildModelChips() {
    const wrap = $('ModelChips');
    const providers = [...new Set(modelMenuEntries.map(([id]) => modelProviderOf(id)).filter(Boolean))].sort();
    const hiddenCount = modelVisibility.hiddenProviders.length + modelVisibility.hiddenModels.length;
    const chips = providers.map(provider => {
      const off = modelVisibility.hiddenProviders.includes(provider);
      const chip = element('button', provider, 'workspace-model-chip');
      chip.type = 'button';
      chip.classList.toggle('is-off', off);
      chip.setAttribute('aria-pressed', String(!off));
      chip.title = (off ? 'Pokaż modele ' : 'Ukryj modele ') + provider;
      chip.addEventListener('click', () => toggleModelProvider(provider));
      return chip;
    });
    if (hiddenCount) {
      const reset = element('button', '↺ Przywróć (' + hiddenCount + ')', 'workspace-model-chip workspace-model-reset');
      reset.type = 'button';
      reset.title = 'Przywróć ukrytych dostawców i modele';
      reset.addEventListener('click', resetModelVisibility);
      chips.push(reset);
    }
    wrap.replaceChildren(...chips);
    wrap.hidden = !chips.length;
  }

  const modelMenu = { active: 0, providerId: '' };

  function browseProvider(id) {
    modelMenu.providerId = id;
    modelMenu.active = 0;
    const provider = providerOf({ providerId: id });
    modelMenuEntries = format.modelList(provider).map(model => [model.id, model.name || model.id]);
    if (id === $('Provider').value) modelMenuEntries = [...$('Model').options].map(item => [item.value, item.text]);
    if (!modelMenuEntries.length && provider) modelMenuEntries.push(['', 'Domyślny']);
    $('ModelProviders').replaceChildren(...[...$('Provider').options].filter(item => item.value).map(item => {
      const row = element('button', '', 'workspace-provider-choice');
      row.type = 'button';
      row.disabled = item.disabled;
      row.setAttribute('aria-pressed', String(item.value === id));
      const icons = window.agentIcons;
      row.innerHTML = icons.svg(icons.forProvider(item.value), 18);
      const source = providerOf({ providerId: item.value });
      row.title = item.text;
      row.append(element('span', source?.name || item.text), element('small', String(format.modelList(source).length)));
      row.addEventListener('click', () => { browseProvider(item.value); $('ModelSearch').focus(); });
      return row;
    }));
    $('ModelSearch').value = '';
    buildModelChips();
    buildModelOptions();
  }

  function chooseModelOption(value) {
    closeModelMenu(true);
    if (modelMenu.providerId !== $('Provider').value) {
      changeChoice(providerOf({ providerId: modelMenu.providerId }), value || null);
      return;
    }
    const model = $('Model');
    if ((model.value || '') === value) return;
    model.value = value;
    model.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function buildModelOptions() {
    const list = $('ModelOptions');
    const entries = visibleModelEntries();
    const selected = $('Model').value || '';
    if (modelMenu.active >= entries.length) modelMenu.active = Math.max(0, entries.length - 1);
    list.replaceChildren(...entries.map(([id, label], index) => {
      const row = element('div', '', 'workspace-model-option');
      row.setAttribute('role', 'option');
      row.dataset.value = id;
      row.title = id && id !== label ? label + ' — ' + id : label;
      row.setAttribute('aria-selected', String(modelMenu.providerId === $('Provider').value && id === selected));
      if (index === modelMenu.active) row.classList.add('is-active');
      const caption = element('span', label, 'workspace-model-option-label');
      if (id && id !== label) caption.append(element('small', id, 'workspace-model-id'));
      row.append(caption);
      if (id) {
        const hide = element('button', '×', 'workspace-model-hide');
        hide.type = 'button';
        hide.title = 'Ukryj ten model';
        hide.addEventListener('click', event => {
          event.stopPropagation();
          hideModel(id);
        });
        row.append(hide);
      }
      row.addEventListener('click', () => chooseModelOption(id));
      return row;
    }));
    if (!entries.length) list.append(element('div', 'Brak wyników', 'workspace-model-empty'));
    list.querySelector('.workspace-model-option.is-active')?.scrollIntoView({ block: 'nearest' });
  }

  function openModelMenu() {
    const menu = $('ModelMenu');
    if (!menu.hidden) return closeModelMenu(true);
    menu.hidden = false;
    modelMenu.active = 0;
    $('ModelPick').setAttribute('aria-expanded', 'true');
    browseProvider($('Provider').value || [...$('Provider').options].find(item => item.value && !item.disabled)?.value);
    $('ModelSearch').focus();
  }

  function closeModelMenu(focusPick = false) {
    const menu = $('ModelMenu');
    if (menu.hidden) return;
    menu.hidden = true;
    $('ModelPick').setAttribute('aria-expanded', 'false');
    if (focusPick) $('ModelPick').focus();
  }

  $('ModelMenu').addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.stopPropagation(); closeModelMenu(true); }
  });
  $('ModelPick').addEventListener('click', openModelMenu);
  $('ModelSearch').addEventListener('input', () => {
    modelMenu.active = 0;
    buildModelOptions();
  });
  $('ModelSearch').addEventListener('keydown', event => {
    const entries = visibleModelEntries();
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeModelMenu(true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      modelMenu.active = Math.min(modelMenu.active + 1, Math.max(0, entries.length - 1));
      buildModelOptions();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      modelMenu.active = Math.max(modelMenu.active - 1, 0);
      buildModelOptions();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const entry = entries[modelMenu.active] || entries[0];
      if (entry) chooseModelOption(entry[0]);
    }
  });
  document.addEventListener('pointerdown', event => {
    if ($('ModelMenu').hidden) return;
    if ($('ModelMenu').contains(event.target) || $('ModelPick').contains(event.target)) return;
    closeModelMenu();
  });

  function emptyHint(tab) {
    if (!multi || tab.opened) return ['Nowy czat', 'Napisz wiadomość, aby zacząć.', false];
    if (!providers.list) {
      return ['Nowy czat', providers.error || 'Wykrywanie dostawców…', Boolean(providers.error)];
    }
    const available = canSwitch ? detectedProviders(providers.list) : format.usableProviders(providers.list);
    if (!available.length) {
      return ['Brak dostawcy', 'Sprawdź instalację i logowanie do lokalnego CLI dostawcy.', true];
    }
    return ['Nowy czat', 'Wybierz dostawcę i model, a potem napisz wiadomość.', false];
  }

  function canSend(state, tab) {
    const attachment = tab.chat?.attachment;
    const hasInput = Boolean(tab.draft.trim() || attachment);
    if (tab.submitting || tab.switching || state.capturing || tab.opening || !hasInput) return false;
    if (attachment?.kind === 'image' && !state.images.get(attachment.id)) return false;
    if (tab.chat?.state === 'suspended') return false;
    if (!tab.opened) return !multi || format.usable(providerOf(tab));
    return !tab.chat?.busy && tab.chat?.state === 'ready';
  }

  function chatStatus(tab) {
    const chat = tab.chat;
    if (tab.switching) return 'Zmienianie dostawcy lub modelu…';
    if (tab.error) return tab.error;
    if (chat?.message) return chat.message;
    if (chat?.cancelling) return 'Zatrzymywanie odpowiedzi…';
    if (chat?.busy) return (providerOf(tab)?.name || 'Asystent') + ' pracuje…';
    if (!tab.opened && !tab.opening) return '';
    return chat?.state === 'ready' ? '' : 'Łączenie…';
  }

  function growPrompt() {
    const prompt = $('Prompt');
    prompt.style.height = 'auto';
    prompt.style.height = Math.min(prompt.scrollHeight, 220) + 'px';
  }

  function renderChat(state, tab) {
    if (!tab) return;
    const chat = tab.chat;
    const name = library.active().name;
    $('ChatTitle').textContent = tab.title;
    $('ChatCwd').textContent = chat?.cwd || name;
    $('ChatCwd').title = chat?.cwd || name;
    const owner = state.id + '/' + tab.key;
    if ($('Prompt').dataset.owner !== owner) {
      $('Prompt').dataset.owner = owner;
      $('Prompt').value = tab.draft;
      growPrompt();
    }
    $('ChatStatus').textContent = chatStatus(tab);
    const pendingHerdrHandoff = chat?.state === 'suspended' && Boolean(tab.herdrHandoffSessionId);
    $('ChatConnect').textContent = pendingHerdrHandoff ? 'Sprawdź i wznów' : 'Połącz ponownie';
    $('ChatConnect').hidden = pendingHerdrHandoff
      ? Boolean(tab.switching || tab.opening)
      : Boolean(tab.switching || tab.opening || !tab.opened || chat?.state !== 'disconnected');
    $('ChatResume').hidden = chat?.state === 'suspended' || !api.listConversations || Boolean(chat?.busy || tab.switching || tab.opening)
      || (chat && !['codex', 'agy'].includes(chat.providerId));
    $('ChatResume').disabled = Boolean(chat?.busy || tab.switching || tab.opening);
    $('ChatTerminal').hidden = !api.suspendChat || !chat?.conversationId || chat?.state !== 'ready'
      || !['codex', 'agy'].includes(chat?.providerId)
      || window.edexCapabilities?.platform === 'win32';
    $('ChatTerminal').disabled = Boolean(tab.busy || chat?.approvals?.length || tab.switching);
    $('ChatCancel').hidden = !chat?.busy;
    $('ChatCancel').disabled = Boolean(chat?.cancelling);
    const attachment = chat?.attachment;
    const preview = state.images.get(attachment?.id);
    $('ChatSend').disabled = !canSend(state, tab);
    $('Prompt').readOnly = tab.submitting;
    $('AttachPage').hidden = !browserVisible(state);
    $('AttachPage').disabled = $('Capture').disabled;
    const image = $('AttachmentImage');
    $('Attachment').hidden = !attachment;
    if (attachment) {
      const provider = providerOf(tab);
      $('AttachmentTarget').textContent = `Do rozmowy „${tab.title}”${provider ? ` · ${provider.name || provider.id}${tab.model ? ` / ${tab.model}` : ''}` : ''}`;
    }
    if (attachment && image.dataset.id !== attachment.id) {
      image.dataset.id = attachment.id;
      if (preview) image.src = preview;
      else image.removeAttribute('src');
      if (attachment.url) {
        const source = format.renderSource(document, attachment.url, hooks);
        $('AttachmentUrl').replaceChildren(source || document.createTextNode(attachment.url || ''));
      } else {
        $('AttachmentUrl').replaceChildren(document.createTextNode(attachment.name || ''));
      }
    } else if (!attachment) {
      image.removeAttribute('src');
      delete image.dataset.id;
      $('AttachmentTarget').textContent = '';
    }
    $('AttachmentRemove').disabled = tab.submitting || Boolean(tab.switching);
    renderRows(chat?.rows || [], state.images);
    const empty = !(chat?.rows?.length) && !chat?.busy;
    $('Empty').hidden = !empty;
    $('Chat').querySelector('.workspace-chat-body').classList.toggle('is-empty', empty);
    if (empty) {
      const [title, hint, settings] = emptyHint(tab);
      $('EmptyTitle').textContent = title;
      $('EmptyHint').textContent = hint;
      $('EmptySettings').hidden = !settings;
    }
    renderPicker(state, tab);
    renderApprovals(state, tab);
  }

  function renderBrowser(state) {
    if (!state.browserOpened) return;
    const browser = state.browser;
    const selector = $('BrowserTabs');
    const signature = JSON.stringify([browser?.tabs, browser?.titles, browser?.active]);
    if (selector.dataset.tabs !== signature) {
      const focused = selector.contains(document.activeElement) ? document.activeElement.dataset : null;
      selector.replaceChildren(...(browser?.tabs || []).map((url, index) => {
        const label = browser.titles?.[index] || (url && new URL(url).host) || 'Nowa karta';
        const group = element('div', '', 'browser-tab-item');
        const active = index === browser.active;
        group.classList.toggle('is-active', active);
        const button = element('button', label, 'browser-tab-title');
        button.type = 'button';
        button.dataset.index = String(index);
        button.dataset.action = 'tab-select';
        button.title = url || label;
        button.setAttribute('aria-pressed', String(active));
        const close = element('button', '×', 'browser-tab-dismiss');
        close.type = 'button';
        close.dataset.index = String(index);
        close.dataset.action = 'tab-close';
        close.title = 'Zamknij kartę ' + label;
        close.setAttribute('aria-label', close.title);
        group.append(button, close);
        return group;
      }));
      selector.dataset.tabs = signature;
      if (focused) {
        const index = Math.min(Number(focused.index), selector.children.length - 1);
        selector.children[index]?.querySelector('[data-action="' + focused.action + '"]')?.focus({ preventScroll: true });
      }
      selector.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const blank = state.showHome || !(browser?.url || browser?.loading || browser?.error || state.browserError);
    $('BrowserBack').disabled = blank || !browser?.back;
    $('BrowserForward').disabled = blank || !browser?.forward;
    $('BrowserReload').disabled = blank || !browser?.url;
    const visiblePage = Boolean(!blank && browser?.url && !browser.loading && !browser.error);
    $('BrowserGrant').hidden = !window.terminalApi?.start || !api.controlBrowser;
    const grant = $('BrowserGrant');
    grant.setAttribute('aria-disabled', 'true');
    grant.title = browser?.cliShared ? 'Dostęp CLI aktywny dla wszystkich terminali tego okna' : 'Dostęp CLI wymaga widocznej karty HTTPS lub localhost';
    grant.setAttribute('aria-label', grant.title);
    grant.setAttribute('aria-pressed', String(Boolean(browser?.cliShared)));
    $('PageFocus').disabled = !visiblePage;
    $('BrowserFullscreen').disabled = !visiblePage;
    const credentialTools = typeof api.getBrowserCredential === 'function'
      && typeof api.saveBrowserCredential === 'function';
    const origin = (() => {
      try {
        const url = new URL(browser?.url || '');
        return url.protocol === 'https:' && browser?.profileId ? url.origin : '';
      } catch { return ''; }
    })();
    $('Credentials').hidden = !credentialTools || !origin;
    $('Credentials').querySelector('summary').textContent = origin
      ? 'Poświadczenia dla ' + new URL(origin).host
      : 'Poświadczenia dla tej strony';
    $('CredentialSave').textContent = origin
      ? 'Zapisz dla ' + new URL(origin).host
      : 'Zapisz poświadczenie';
    $('CredentialFill').hidden = !state.credential;
    $('CredentialDelete').hidden = !state.credential;
    $('CredentialUsername').value = state.credential?.username || $('CredentialUsername').value;
    $('CredentialUsername').readOnly = Boolean(state.credential);
    $('Capture').disabled = !visiblePage || Boolean(state.capturing || chatTabs(state).some(tab => tab.submitting || tab.switching || tab.opening));
    const targetChat = chatTabs(state).find(item => item.key === state.activeKey) || chatTabs(state)[0];
    const targetProvider = providerOf(targetChat);
    $('Capture').title = targetChat
      ? `Zrzut do „${targetChat.title}”${targetProvider ? ` · ${targetProvider.name || targetProvider.id}${targetChat.model ? ` / ${targetChat.model}` : ''}` : ''}`
      : 'Zrzut do nowego czatu';
    const status = state.browserError || browser?.error || (browser?.loading ? 'Ładowanie strony…' : '');
    $('BrowserStatus').textContent = status;
    $('BrowserStatus').hidden = !status;
    $('BrowserStatus').dataset.tone = state.browserError || browser?.error ? 'error' : 'info';
    $('BrowserBlank').hidden = !blank;
    $('BrowserHome').setAttribute('aria-expanded', String(Boolean(blank)));
    $('Browser').classList.toggle('is-blank', !$('BrowserBlank').hidden);
  }

  const modal = '.settings-backdrop:not([hidden]), .command-palette-backdrop, dialog[open],'
    + ' .tty-rename-popover:not([hidden]), .tty-context-menu:not([hidden]),'
    + ' #ttyContextMenu:not([hidden]), #workspaceBrowserContextMenu:not([hidden])';

  function layout() {
    layoutFrame = undefined;
    const state = current();
    if (!state) return;
    const browser = state.browser;
    const visible = !dragging && !document.querySelector(modal);
    function boundsFor(id) {
      const rect = $(id).getBoundingClientRect();
      const x = Math.ceil(rect.left);
      const y = Math.ceil(rect.top);
      const width = Math.floor(Math.min(rect.right, innerWidth)) - x;
      const height = Math.floor(Math.min(rect.bottom, innerHeight)) - y;
      return width > 0 && height > 0 ? { x, y, width, height } : null;
    }
    const web = visible && browserVisible(state) && browser?.url && !state.showHome && !browser.error
      ? boundsFor('Viewport') : null;
    const bot = visible && openBotVisible ? boundsFor('OpenBotView') : null;
    const key = JSON.stringify([state.id, web, bot]);
    if (key === lastBounds) return;
    lastBounds = key;
    if (state.browserOpened) api.layoutBrowser(state.id, web).catch(console.error);
    api.layoutOpenBot?.(state.id, bot, reloadOpenBot).catch(console.error);
    if (bot) reloadOpenBot = false;
  }

  // ---- dzielnik przeglądarki ---------------------------------------------

  function surfaceWidth() {
    const style = getComputedStyle(surface);
    return surface.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  }

  // At compact window widths the browser shares a single-column shell with
  // the terminal. Keep enough room for its toolbar; the saved preference is
  // still clamped only for this viewport and restored when the window grows.
  function preferredBrowserWidth() {
    return innerWidth <= 1000 ? 360 : undefined;
  }

  // Zapisana preferencja zostaje nietknięta; na ekranie widać wartość
  // dociętą do bieżącej szerokości (okno bywa węższe niż przy zapisie).
  function applySplit() {
    const divider = $('BrowserDivider');
    if (divider.hidden) return;
    const total = surfaceWidth();
    if (total <= 0) return;
    if (!$('OpenBotDivider').hidden) {
      const { space, min, side, bot, browser } = split.three(total, ...ratios);
      surface.style.setProperty('--workspace-browser-width', browser + 'px');
      surface.style.setProperty('--openbot-width', bot + 'px');
      surface.dataset.browserWidth = String(browser);
      for (const [node, low, high, value] of [
        [divider, bot + min, space - min, side],
        [$('OpenBotDivider'), min, side - min, bot]
      ]) {
        node.setAttribute('aria-valuemin', low);
        node.setAttribute('aria-valuemax', high);
        node.setAttribute('aria-valuenow', value);
        node.setAttribute('aria-valuetext', (node === divider ? space - value : value) + ' px');
      }
      return;
    }
    const minBrowser = preferredBrowserWidth();
    const { min, max } = split.bounds(total, minBrowser);
    const width = splitWidth === null ? split.defaultWidth(total, minBrowser) : split.clamp(splitWidth, total, minBrowser);
    surface.style.setProperty('--workspace-browser-width', width + 'px');
    divider.setAttribute('aria-valuemin', String(min));
    divider.setAttribute('aria-valuemax', String(max));
    divider.setAttribute('aria-valuenow', String(width));
    divider.setAttribute('aria-valuetext', `${openBotVisible ? 'OpenBot' : 'Przeglądarka'} ${width} px`);
    surface.dataset.browserWidth = String(width);
  }

  function setSplit(divider, width, { persist = true } = {}) {
    if (!$('OpenBotDivider').hidden) {
      const { space, side, bot } = split.three(surfaceWidth(), ...ratios);
      if (!space) return;
      const value = Math.max(Number(divider.getAttribute('aria-valuemin')),
        Math.min(Number(divider.getAttribute('aria-valuemax')), width));
      ratios = divider === $('OpenBotDivider') ? [side / space, value / space] : [value / space, bot / space];
      if (persist) {
        try { localStorage.setItem(THREE_KEY, JSON.stringify(ratios)); } catch { /* private storage */ }
      }
    } else {
      splitWidth = split.clamp(width, surfaceWidth(), preferredBrowserWidth());
      if (persist) saveSplit();
    }
    applySplit();
    refitTerminals();
    scheduleLayout();
  }

  function refitTerminals() {
    try { window.tabsApi.fitActiveTerminal(); } catch (error) { console.warn(error); }
  }

  // WebContentsView leży ponad rendererem i połyka zdarzenia myszy, więc na
  // czas przeciągania przeglądarka jest chowana (layout -> null), a przy
  // puszczeniu wraca na nowe granice. Bez tego drag w stronę przeglądarki
  // urywałby się nad natywnym widokiem.
  function beginDrag(event) {
    if (event.button !== 0 || dragging) return;
    event.preventDefault();
    const divider = event.currentTarget;
    dragging = { divider,
      id: event.pointerId, startX: event.clientX,
      startWidth: Number(divider.getAttribute('aria-valuenow')) || split.defaultWidth(surfaceWidth(), preferredBrowserWidth())
    };
    try { divider.setPointerCapture(event.pointerId); } catch { /* syntetyczny wskaźnik */ }
    document.body.classList.add('is-resizing-browser');
    $('Browser').classList.add('is-resizing');
    divider.classList.add('is-dragging');
    layout();
  }

  function moveDrag(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    setSplit(dragging.divider, dragging.startWidth + dragging.startX - event.clientX, { persist: false });
  }

  function endDrag(event) {
    if (!dragging || (event && event.pointerId !== undefined && event.pointerId !== dragging.id)) return;
    if (event?.type === 'pointerup') moveDrag(event);
    const divider = dragging.divider;
    try {
      if (divider.hasPointerCapture(dragging.id)) divider.releasePointerCapture(dragging.id);
    } catch { /* brak przechwycenia */ }
    dragging = null;
    document.body.classList.remove('is-resizing-browser');
    $('Browser').classList.remove('is-resizing');
    divider.classList.remove('is-dragging');
    setSplit(divider, Number(divider.getAttribute('aria-valuenow')));
    lastBounds = undefined;
    layout();
    refitTerminals();
  }

  for (const divider of [$('BrowserDivider'), $('OpenBotDivider')]) {
    divider.addEventListener('pointerdown', beginDrag);
    document.addEventListener('pointermove', moveDrag, true);
    divider.addEventListener('pointercancel', endDrag);
    divider.addEventListener('lostpointercapture', () => endDrag());
    document.addEventListener('pointerup', endDrag, true);
    if (divider === $('BrowserDivider')) window.addEventListener('blur', () => endDrag());
    divider.addEventListener('dblclick', () => {
      const both = !$('OpenBotDivider').hidden;
      if (both) ratios = [];
      else splitWidth = null;
      try { localStorage.removeItem(both ? THREE_KEY : SPLIT_KEY); } catch { /* tryb prywatny */ }
      applySplit();
      refitTerminals();
      scheduleLayout();
    });
    divider.addEventListener('keydown', event => {
      const current = Number(divider.getAttribute('aria-valuenow')) || split.defaultWidth(surfaceWidth(), preferredBrowserWidth());
      const step = event.shiftKey ? 48 : 16;
      const next = $('OpenBotDivider').hidden
        ? split.keyboardWidth(current, event.key, event.shiftKey, surfaceWidth(), preferredBrowserWidth())
        : ({ ArrowLeft: current + step, ArrowRight: current - step, Home: 0, End: surfaceWidth() })[event.key];
      if (!Number.isFinite(next)) return;
      event.preventDefault();
      setSplit(divider, next);
    });
  }

  function scheduleLayout() {
    if (layoutFrame !== undefined) return;
    layoutFrame = requestAnimationFrame(layout);
  }

  function errorText(error) {
    return String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function chatError(tab, error) {
    tab.error = errorText(error);
    if (current().tabs.includes(tab) && activeChat(current()) === tab) renderChat(current(), tab);
  }

  // Zachowaj wybór z katalogu, nawet gdy CLI rozwiąże alias do innej nazwy modelu.
  function adopt(tab, chat) {
    tab.chat = chat;
    if (chat?.chatId) tab.chatId = chat.chatId;
  }

  // Zakłada rozmowę w backendzie z wybranym dostawcą/modelem (idempotentnie).
  async function ensureOpen(state, tab) {
    if (tab.chat?.state === 'suspended') throw Error('Rozmowa jest aktywna w terminalu.');
    if (tab.opened) return tab;
    if (!tab.opening) {
      const options = multi && tab.providerId
        ? { chatId: tab.chatId, providerId: tab.providerId, ...(tab.model ? { model: tab.model } : {}) }
        : undefined;
      tab.error = '';
      tab.opening = (options
        ? api.openChat(state.id, window.tabsApi.activeSessionId, options)
        : api.openChat(state.id, window.tabsApi.activeSessionId)).then(chat => {
        adopt(tab, chat);
        tab.opened = true;
        if (multi) saveChoice(tab);
      }).catch(error => {
        chatError(tab, error);
        throw error;
      }).finally(() => {
        tab.opening = null;
        if (state === current()) render();
      });
      if (state === current()) render();
    }
    await tab.opening;
    return tab;
  }

  function showTerminal() {
    markBrowser(false);
    const state = current();
    if (state?.view !== 'chat') return;
    state.view = 'terminal';
    render();
    focusTerminal();
  }

  async function browserAction(action, url) {
    const state = current();
    state.browserError = '';
    try {
      await api.controlBrowser(state.id, action, url);
    } catch (error) {
      state.browserError = errorText(error);
      if (state === current()) { renderBrowser(state); scheduleLayout(); }
    }
  }

  async function refreshBrowserCredential(state) {
    const browser = state.browser;
    let origin = '';
    try {
      const url = new URL(browser?.url || '');
      if (url.protocol === 'https:' && browser?.profileId) origin = url.origin;
    } catch { /* No HTTPS origin to associate with a credential. */ }
    if (state.credentialOrigin === origin && state.credentialProfile === browser?.profileId) return;
    state.credentialOrigin = origin;
    state.credentialProfile = browser?.profileId;
    state.credential = null;
    if (state === current()) {
      clearCredentialFields();
    }
    if (!origin || typeof api.getBrowserCredential !== 'function') return;
    try {
      const result = await api.getBrowserCredential(state.id, origin);
      if (state.credentialOrigin !== origin || result.origin !== origin) return;
      state.credential = result.credential;
      if (state === current()) {
        if (state.credential) $('CredentialUsername').value = state.credential.username;
        $('CredentialStatus').textContent = state.credential ? 'Zapisane dla ' + new URL(origin).host : '';
        renderBrowser(state);
      }
    } catch (error) {
      if (state === current()) $('CredentialStatus').textContent = errorText(error);
    }
  }

  function toggleOpenBot(visible) {
    closeMenu(false);
    openBotVisible = visible;
    openBotSelected = visible;
    if (visible) current().browserSelected = false;
    render();
    refitTerminals();
    if (!visible) focusWorkspace();
  }

  $('AddOpenBot').addEventListener('click', () => toggleOpenBot(true));
  $('OpenBotHide').addEventListener('click', () => toggleOpenBot(false));
  $('OpenBotReload').addEventListener('click', () => {
    $('OpenBotView').textContent = 'Łączenie z OpenBot…';
    reloadOpenBot = true;
    lastBounds = undefined;
    scheduleLayout();
  });
  api.onOpenBotError?.(() => {
    $('OpenBotView').textContent = 'Nie udało się otworzyć OpenBot. Użyj ↻, aby spróbować ponownie.';
    api.layoutOpenBot(current().id, null).catch(console.error);
  });

  function showBrowserPanel(state) {
    state.browserHidden = false;
    openBotSelected = false;
    state.browserSelected = true;
    render();
    refitTerminals();
    $('Address').focus();
  }

  function toggleBrowser() {
    closeMenu(false);
    const state = current();
    if (!state.browserOpened) return openBrowser();
    if (!browserVisible(state)) return showBrowserPanel(state);
    hideBrowserContextMenu();
    state.browserHidden = true;
    state.browserSelected = false;
    render();
    focusWorkspace();
  }

  async function openBrowser(url) {
    const state = current();
    if (!state.browserOpened) state.tabs.push({ kind: 'browser', key: 'browser', title: 'Przeglądarka' });
    state.browserOpened = true;
    state.browserError = '';
    const profile = library.active().browserProfile;
    let saved;
    try { saved = JSON.parse(localStorage.getItem('browser-tabs-' + profile)); } catch { /* Storage unavailable. */ }
    const opening = api.openBrowser(state.id, profile, saved);
    showBrowserPanel(state);
    try {
      await opening;
      if (url && state === current()) {
        await navigateFromBar(url);
      }
    } catch (error) {
      state.browserError = errorText(error);
      if (state === current()) render();
    }
  }

  function closeBrowser() {
    hideBrowserContextMenu();
    const state = current();
    state.browserOpened = false;
    state.browserHidden = false;
    state.browserSelected = false;
    state.showHome = false;
    state.browser = null;
    state.credentialOrigin = '';
    state.credentialProfile = '';
    state.credential = null;
    clearCredentialFields();
    state.tabs = state.tabs.filter(tab => tab.kind !== 'browser');
    state.address = $('Address').value = '';
    lastBounds = undefined;
    window.workspacesUi?.render();
    api.closeBrowser(state.id).catch(console.error);
    render();
    if (state.view === 'chat') $('Prompt').focus();
    else focusTerminal();
  }

  function hideBrowserContextMenu() {
    const menu = $('BrowserContextMenu');
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    menu.setAttribute('aria-hidden', 'true');
    browserContextTarget = null;
    document.body.dataset.browserContextMenuOpen = 'false';
    scheduleLayout();
  }

  function showBrowserContextMenu(workspaceId, index, clientX, clientY, closeAll = false) {
    const state = workspaces.get(workspaceId);
    const tabs = state?.browser?.tabs || [];
    if (state !== current() || !browserVisible(state) || (!closeAll && (!Number.isInteger(index) || index < 0 || index >= tabs.length))) return false;
    const menu = $('BrowserContextMenu');
    browserContextTarget = { workspaceId, index, closeAll: Boolean(closeAll) };
    menu.hidden = false;
    menu.setAttribute('aria-hidden', 'false');
    menu.querySelector('[data-action="close"]').setAttribute('aria-label', closeAll ? 'Zamknij przeglądarkę' : 'Zamknij kartę');
    document.body.dataset.browserContextMenuOpen = 'true';
    window.positionTTYOverlay(menu, clientX, clientY);
    menu.querySelector('[data-action="close"]').focus({ preventScroll: true });
    scheduleLayout();
    return true;
  }

  async function closeBrowserEntry(workspaceId, index) {
    const state = workspaces.get(workspaceId);
    if (state !== current() || !state?.browserOpened) return;
    const tabs = state.browser?.tabs || [];
    if (!Number.isInteger(index) || index < 0 || index >= tabs.length) return;
    if (tabs.length === 1) return closeBrowser();
    markBrowser(true);
    try {
      await api.controlBrowser(workspaceId, 'tab-close', String(index));
      state.browserError = '';
      if (state === current()) {
        window.workspacesUi?.render();
        $('Address').focus({ preventScroll: true });
      }
    } catch (error) {
      state.browserError = errorText(error);
      if (state === current()) renderBrowser(state);
    }
  }

  $('BrowserContextMenu').addEventListener('click', event => {
    if (!event.target.closest('[data-action="close"]')) return;
    const target = browserContextTarget;
    hideBrowserContextMenu();
    if (!target || target.workspaceId !== current()?.id) return;
    if (target.closeAll) closeBrowser();
    else closeBrowserEntry(target.workspaceId, target.index);
  });
  $('BrowserContextMenu').addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    hideBrowserContextMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!browserContextTarget || $('BrowserContextMenu').contains(event.target)) return;
    hideBrowserContextMenu();
  }, true);
  window.addEventListener('resize', hideBrowserContextMenu);

  // Zrzut trafia do aktywnego czatu; bez czatu powstaje nowy z domyślnym wyborem.
  async function capture() {
    const state = current();
    if (state.capturing) return;
    let tab = state.tabs.find(item => item.key === state.activeKey && item.kind === 'chat') || chatTabs(state)[0];
    const created = !tab;
    if (created) {
      if (multi) await loadProviders(false);
      tab = addChatTab(state);
    }
    state.capturing = true;
    render();
    try {
      if (multi && !tab.opened && !format.usable(providerOf(tab))) {
        throw Error('Włącz dostawcę czatu w Ustawieniach, aby dołączyć zrzut.');
      }
      await ensureOpen(state, tab);
      const captured = await api.capture(state.id, window.tabsApi.activeSessionId, tab.chatId ?? undefined);
      const { id, preview, url } = captured.attachment;
      // PNG trafia do HUD tylko przy zrzucie; strumień niesie samo ID.
      state.images.set(id, preview);
      if (state.images.size > 12) state.images.delete(state.images.keys().next().value);
      adopt(tab, { ...captured, attachment: { id, url, kind: 'image', name: 'browser.png' } });
      tab.error = '';
      if (state !== current()) return;
      showChat(tab);
    } catch (error) {
      state.browserError = errorText(error);
      // Karta założona tylko na potrzeby nieudanego zrzutu nie zostaje w pasku.
      if (created && !tab.opened) state.tabs.splice(state.tabs.indexOf(tab), 1);
    } finally {
      state.capturing = false;
      if (state === current()) render();
    }
  }

  function closeMenu(refocus) {
    if ($('AddMenu').hidden) return;
    $('AddMenu').hidden = true;
    $('Add').setAttribute('aria-expanded', 'false');
    scheduleLayout();
    if (refocus) $('Add').focus();
  }

  $('Add').hidden = false;
  $('Add').addEventListener('click', () => {
    if (!$('AddMenu').hidden) return closeMenu(true);
    const rect = $('Add').getBoundingClientRect();
    const menu = $('AddMenu');
    menu.style.top = `${rect.bottom + 5}px`;
    menu.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - 210))}px`;
    menu.hidden = false;
    $('Add').setAttribute('aria-expanded', 'true');
    $('AddChat').focus();
    scheduleLayout();
  });
  document.addEventListener('pointerdown', event => {
    if (!$('AddMenu').contains(event.target) && event.target !== $('Add')) closeMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('AddMenu').hidden) {
      event.preventDefault();
      closeMenu(true);
    }
  });

  $('AddTerminal').addEventListener('click', () => {
    closeMenu(false);
    showTerminal();
    createTerminalSession().catch(console.error);
  });
  $('AddChat').addEventListener('click', () => { closeMenu(false); newChat(); });
  function openWorkspaceBrowser() {
    closeMenu(false);
    if (!current().browserOpened) return openBrowser();
    showBrowserPanel(current());
    return browserAction('tab-new');
  }
  $('AddBrowser').addEventListener('click', openWorkspaceBrowser);
  $('AddWindows').addEventListener('click', () => closeMenu(false));
  const panelActions = [
    { id: 'workspace.open-browser', title: 'Pokaż lub ukryj przeglądarkę projektu',
      defaultKeys: ['Mod+Shift+KeyB'], run: toggleBrowser }
  ];
  if (api.layoutOpenBot) {
    panelActions.push({ id: 'workspace.toggle-openbot', title: 'Pokaż lub ukryj panel OpenBot',
      defaultKeys: ['Mod+Shift+KeyO'], run: () => toggleOpenBot(!openBotVisible) });
  }
  for (const action of panelActions) window.actionsApi.register({ ...action, repeat: false });

  let sentPanelBindings;
  function syncPanelBindings() {
    if (!api.setPanelShortcuts || !current()) return;
    const bindings = Object.fromEntries(panelActions.map(({ id }) => [id, window.actionsApi.getKeys(id)]));
    const key = JSON.stringify(bindings);
    if (key === sentPanelBindings) return;
    sentPanelBindings = key;
    api.setPanelShortcuts(current().id, bindings).catch(error => {
      if (key === sentPanelBindings) sentPanelBindings = undefined;
      console.error(error);
    });
  }
  window.actionsApi.onBindingsChange(id => {
    if (panelActions.some(action => action.id === id)) syncPanelBindings();
  });
  api.onPanelShortcut?.(id => {
    if (!document.getElementById('appShell').inert && panelActions.some(action => action.id === id)) {
      window.actionsApi.run(id);
    }
  });
  window.actionsApi.register({
    id: 'workspace.new-chat', title: 'Nowy czat w obszarze roboczym',
    defaultKeys: ['Mod+Shift+KeyC'], run: () => newChat()
  });
  let conversationRequest = 0;
  async function loadConversationChoices(preferredProvider) {
    const request = ++conversationRequest;
    const state = current();
    const tab = activeChat(state);
    if (!tab) return;
    await loadProviders(false);
    if (request !== conversationRequest || !$('ConversationDialog').open) return;
    const choices = multi
      ? (providers.list?.filter(provider => ['codex', 'agy'].includes(provider.id) && format.usable(provider)) || [])
      : [{ id: tab.chat?.providerId || tab.providerId || 'codex', name: 'Codex' }];
    const providerOptions = choices.map(provider => option(provider.id, provider.name || provider.id));
    $('ConversationProvider').replaceChildren(...providerOptions);
    const providerId = preferredProvider || tab.chat?.providerId || tab.providerId || 'codex';
    $('ConversationProvider').value = choices.some(item => item.id === providerId) ? providerId : choices[0]?.id || '';
    $('ConversationSelect').replaceChildren();
    $('ConversationOpen').disabled = true;
    if (!$('ConversationProvider').value) {
      $('ConversationStatus').textContent = 'Brak dostępnych dostawców.';
      return;
    }
    $('ConversationStatus').textContent = 'Wczytywanie rozmów z bieżącego katalogu…';
    try {
      const conversations = await api.listConversations(state.id, window.tabsApi.activeSessionId,
        $('ConversationProvider').value, tab.chatId ?? undefined);
      if (request !== conversationRequest || state !== current() || activeChat(state) !== tab) return;
      $('ConversationSelect').replaceChildren(...conversations.map(conversation => {
        const label = conversation.name || conversation.preview || conversation.id;
        const updated = Number.isFinite(conversation.updatedAt)
          ? new Date(conversation.updatedAt).toLocaleString() : '';
        const item = option(conversation.id, `${label.slice(0, 100)}${updated ? ` · ${updated}` : ''}`);
        item.title = `${conversation.preview || conversation.name || conversation.id}\n${conversation.cwd}`;
        item.dataset.conversationId = conversation.id;
        return item;
      }));
      $('ConversationStatus').textContent = conversations.length
        ? 'Zakończ sesję CLI w terminalu, a następnie wybierz jej rozmowę z bieżącego katalogu.'
        : 'Brak rozmów do wznowienia w bieżącym katalogu.';
      $('ConversationOpen').disabled = true;
    } catch (error) {
      if (request === conversationRequest) $('ConversationStatus').textContent = errorText(error);
    }
  }
  $('ChatResume').addEventListener('click', async () => {
    if (typeof $('ConversationDialog').showModal !== 'function') return;
    $('ConversationDialog').showModal();
    await loadConversationChoices();
  });
  $('ConversationProvider').addEventListener('change', event => loadConversationChoices(event.target.value));
  $('ConversationSelect').addEventListener('change', () => {
    $('ConversationOpen').disabled = !$('ConversationSelect').selectedOptions.length;
  });
  $('ConversationCancel').addEventListener('click', () => $('ConversationDialog').close());
  $('ConversationForm').addEventListener('submit', async event => {
    event.preventDefault();
    const state = current();
    const tab = activeChat(state);
    const conversationId = $('ConversationSelect').selectedOptions[0]?.dataset.conversationId;
    const providerId = $('ConversationProvider').value;
    if (!tab || !conversationId || !providerId) return;
    $('ConversationOpen').disabled = true;
    $('ConversationStatus').textContent = 'Wznawianie wybranej rozmowy…';
    try {
      const chat = await api.resumeConversation(state.id, window.tabsApi.activeSessionId,
        tab.chatId ?? undefined, providerId, conversationId);
      if (state !== current() || activeChat(state) !== tab) return;
      adopt(tab, chat);
      tab.opened = true;
      tab.providerId = providerId;
      tab.model = chat.model;
      tab.error = '';
      const selected = $('ConversationSelect').selectedOptions[0];
      const title = selected?.textContent?.split(' · ')[0];
      if (title && tab.title === 'Nowy czat') tab.title = title.slice(0, MAX_TAB_TITLE);
      $('ConversationDialog').close();
      render();
    } catch (error) {
      $('ConversationStatus').textContent = errorText(error);
      $('ConversationOpen').disabled = false;
    }
  });
  $('ChatTerminal').addEventListener('click', async () => {
    const state = current();
    const tab = activeChat(state);
    if (!tab?.chat?.conversationId || tab.chat.busy) return;
    $('ChatTerminal').disabled = true;
    let handoff;
    try {
      handoff = await api.suspendChat(state.id, tab.chatId ?? undefined);
      if (state !== current()) throw Error('Workspace został przełączony.');
      const terminal = await createTerminalSession({
        initialCwd: handoff.cwd, activate: true,
        ...(handoff.agentEnvironment === 'herdr' && { herdrHandoffToken: handoff.handoffToken })
      });
      if (state !== current()) throw Error('Workspace został przełączony.');
      if (!terminal?.online) {
        throw Error('Nie udało się uruchomić nowego terminala.');
      }
      const marker = '__EBARTNET_CHAT_RETURN_' + crypto.randomUUID().replaceAll('-', '') + '__';
      handoffs.set(terminal.id, { state, tab, token: handoff.handoffToken, marker, output: '', agentEnvironment: handoff.agentEnvironment });
      tab.opened = false;
      tab.chat.state = 'suspended';
      tab.chat.message = 'Ta sama rozmowa działa w osobnym terminalu.';
      showTerminal();
      terminal.used = true;
      window.terminalApi.write(terminal.id, `${handoff.command}; printf '%s\\n' '${marker}'\r`);
    } catch (error) {
      if (handoff && ![...handoffs.values()].some(item => item.token === handoff.handoffToken)) {
        api.resumeChatHandoff(state.id, tab.chatId ?? undefined, handoff.handoffToken)
          .then(chat => { adopt(tab, chat); tab.opened = true; }).catch(() => {});
      }
      tab.error = errorText(error);
      if (state === current()) render();
    } finally { $('ChatTerminal').disabled = false; }
  });
  $('ChatHide').addEventListener('click', showTerminal);
  $('ChatConnect').addEventListener('click', () => {
    const state = current();
    const tab = activeChat(state);
    if (!tab) return;
    if (tab.herdrHandoffSessionId) {
      finishTerminalHandoff(tab.herdrHandoffSessionId, true);
      return;
    }
    tab.opened = false;
    ensureOpen(state, tab).catch(() => {});
  });
  $('EmptySettings').addEventListener('click', () => document.getElementById('settingsToggle')?.click());
  $('ChatCancel').addEventListener('click', () => {
    const state = current();
    const tab = activeChat(state);
    if (tab) api.cancel(state.id, tab.chatId ?? undefined).catch(error => chatError(tab, error));
  });
  $('AttachmentRemove').addEventListener('click', () => {
    const state = current();
    const tab = activeChat(state);
    const id = tab?.chat?.attachment?.id;
    if (!tab || !id || tab.switching) return;
    api.removeAttachment(state.id, id, tab.chatId ?? undefined).then(() => {
      state.images.delete(id);
      if (state === current()) renderChat(state, tab);
    }).catch(error => chatError(tab, error));
    $('Prompt').focus();
  });
  $('AttachPage').addEventListener('click', capture);

  // ---- załączniki z plików (spinacz, drag & drop, wklejenie) ------------

  function readFilePayload(file) {
    const image = /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(file.type);
    const textual = file.type.startsWith('text/') || file.type === ''
      || /\.(md|txt|json|js|mjs|cjs|ts|jsx|tsx|py|go|rs|java|c|h|cpp|hpp|css|html|yml|yaml|toml|sh|bash|zsh|sql|xml|csv|log|ini|cfg|conf|lock)$/i.test(file.name);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(Error('Nie udało się odczytać pliku.'));
      if (image) {
        if (file.size > 12 * 1024 * 1024) return void reject(Error('Obraz jest za duży (maks. 12 MB).'));
        reader.onload = () => {
          const dataUrl = String(reader.result);
          resolve({
            kind: 'image', name: file.name, mimeType: file.type,
            data: dataUrl.slice(dataUrl.indexOf(',') + 1), preview: dataUrl
          });
        };
        reader.readAsDataURL(file);
      } else if (textual) {
        if (file.size > 512 * 1024) return void reject(Error('Plik jest za duży (maks. 512 KB).'));
        reader.onload = () => resolve({
          kind: 'text', name: file.name, text: String(reader.result).slice(0, 200_000)
        });
        reader.readAsText(file);
      } else reject(Error('Ten typ pliku nie jest obsługiwany.'));
    });
  }

  async function attachFiles(files) {
    const state = current();
    const tab = activeChat(state);
    const list = [...(files || [])].filter(Boolean);
    if (!api.attachFile || !tab || !list.length || tab.switching || tab.submitting || state.capturing) return;
    if (list.length > 1) {
      chatError(tab, Error('Na razie można dołączyć jeden plik na wiadomość.'));
      return;
    }
    try {
      const payload = await readFilePayload(list[0]);
      await ensureOpen(state, tab);
      const attached = await api.attachFile(state.id, window.tabsApi.activeSessionId, payload, tab.chatId ?? undefined);
      const attachment = attached.attachment;
      if (attachment?.preview) {
        state.images.set(attachment.id, attachment.preview);
        if (state.images.size > 12) state.images.delete(state.images.keys().next().value);
      }
      if (attachment) {
        const bare = { ...attachment };
        delete bare.preview;
        adopt(tab, { ...attached, attachment: bare });
      } else adopt(tab, attached);
      tab.error = '';
    } catch (error) {
      if (current().tabs.includes(tab)) chatError(tab, error);
    }
    if (state === current()) render();
  }

  $('AttachFile').hidden = !api.attachFile;
  $('AttachFile').addEventListener('click', () => $('FilePicker').click());
  $('FilePicker').addEventListener('change', () => {
    attachFiles($('FilePicker').files);
    $('FilePicker').value = '';
  });

  // Przeciągnij i upuść plik na obszar czatu.
  const chatSection = $('Chat');
  chatSection.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    $('Composer').classList.add('is-dragover');
  });
  chatSection.addEventListener('dragleave', event => {
    if (!chatSection.contains(event.relatedTarget)) $('Composer').classList.remove('is-dragover');
  });
  chatSection.addEventListener('drop', event => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    $('Composer').classList.remove('is-dragover');
    attachFiles(event.dataTransfer.files);
  });
  async function changeChoice(provider, model) {
    const state = current();
    const tab = activeChat(state);
    if (!tab || !provider || pickerLocked(state, tab)) return;
    if (tab.providerId === provider.id && tab.model === model) return;
    tab.switching = true;
    tab.error = '';
    render();
    try {
      if (!provider.enabled) {
        const updated = await api.enableProvider(state.id, provider.id, true);
        window.dispatchEvent(new CustomEvent('chat-provider-toggled', { detail: updated }));
      }
      if (canSwitch) {
        if (!state.tabs.includes(tab)) return;
        const chat = await api.switchChat(state.id, { chatId: tab.chatId, providerId: provider.id, model });
        if (chat) {
          adopt(tab, chat);
          tab.opened = true;
        }
      }
      tab.providerId = provider.id;
      tab.model = model;
      tab.effort = '';
      saveChoice(tab);
    } catch (error) { chatError(tab, error); }
    finally {
      tab.switching = false;
      if (state === current()) render();
    }
  }

  $('Provider').addEventListener('change', () => {
    const provider = providerOf({ providerId: $('Provider').value });
    const model = format.modelList(provider).find(item => item.id === provider?.defaultModel);
    changeChoice(provider, model?.id ?? null);
  });
  $('Model').addEventListener('change', () => {
    changeChoice(providerOf(activeChat(current())), $('Model').value || null);
  });
  $('LoadEffort').addEventListener('click', async () => {
    const state = current();
    const tab = activeChat(state);
    if (!tab || pickerLocked(state, tab)) return;
    try {
      await ensureOpen(state, tab);
      if (!tab.chat?.efforts?.length) { tab.error = 'Model nie udostępnia regulacji wysiłku.'; render(); }
      else $('Effort').focus();
    } catch { /* ensureOpen displays the connection error. */ }
  });
  $('Effort').addEventListener('change', () => {
    const state = current();
    const tab = activeChat(state);
    if (!tab || pickerLocked(state, tab)) return;
    tab.effort = $('Effort').value || '';
    saveChoice(tab);
  });
  $('Prompt').addEventListener('input', () => {
    const state = current();
    const tab = activeChat(state);
    if (!tab) return;
    tab.draft = $('Prompt').value;
    tab.error = '';
    growPrompt();
    renderChat(state, tab);
  });
  $('Prompt').addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files || [])];
    if (!files.length) return;
    event.preventDefault();
    attachFiles(files);
  });
  $('Prompt').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) $('Composer').requestSubmit();
  });
  $('Composer').addEventListener('submit', async event => {
    event.preventDefault();
    const state = current();
    const tab = activeChat(state);
    if (!tab || state.capturing || !$('ChatSend').matches(':enabled')) return;
    const text = tab.draft;
    tab.submitting = true;
    tab.error = '';
    renderChat(state, tab);
    try {
      await ensureOpen(state, tab);
      await api.submit(state.id, text, tab.chat?.attachment?.id || null, tab.chatId ?? undefined, tab.effort || null);
      if (tab.title === 'Nowy czat' && text.trim()) tab.title = format.titleFromText(text).slice(0, MAX_TAB_TITLE);
      if (tab.draft === text) {
        tab.draft = '';
        if (state === current() && activeChat(state) === tab) {
          $('Prompt').value = '';
          growPrompt();
          if (document.activeElement === document.body) $('Prompt').focus();
        }
      }
    } catch (error) { chatError(tab, error); }
    finally {
      tab.submitting = false;
      if (state === current()) render();
    }
  });

  function navigateFromBar(url) {
    const state = current();
    state.showHome = false;
    state.address = $('Address').value = url;
    $('Address').focus();
    renderBrowser(state);
    scheduleLayout();
    return browserAction('go', url);
  }

  renderHomePages();
  $('HomeForm').addEventListener('submit', event => {
    event.preventDefault();
    const page = homePage($('HomeName').value, $('HomeUrl').value);
    if (!page) return homeError('Podaj nazwę i adres HTTP lub HTTPS bez danych logowania.');
    if (homePages.some(item => item.url === page.url)) return homeError('Ten adres jest już na liście.');
    if (saveHomePages([...homePages, page])) {
      $('HomeForm').reset();
      $('HomeEditor').open = false;
      $('HomeList').lastElementChild.firstElementChild.focus();
    }
  });
  function toggleHome() {
    const state = current();
    state.showHome = $('BrowserBlank').hidden;
    renderBrowser(state);
    scheduleLayout();
    if ($('BrowserBlank').hidden) $('BrowserHome').focus();
    else ($('HomeList').querySelector('button') || $('HomeEditor').querySelector('summary')).focus();
  }
  $('BrowserHome').addEventListener('click', toggleHome);
  $('Credentials').addEventListener('toggle', () => {
    const state = current();
    if ($('Credentials').open && state) refreshBrowserCredential(state);
  });
  $('CredentialsForm').addEventListener('submit', async event => {
    event.preventDefault();
    const state = current();
    const origin = state?.credentialOrigin;
    if (!origin) return;
    $('CredentialSave').disabled = true;
    $('CredentialStatus').textContent = 'Zapisywanie…';
    try {
      const credential = await api.saveBrowserCredential(
        state.id, origin, $('CredentialUsername').value, $('CredentialPassword').value
      );
      if (state !== current() || state.credentialOrigin !== origin) return;
      state.credential = credential;
      $('CredentialPassword').value = '';
      $('CredentialStatus').textContent = 'Zapisane dla ' + new URL(origin).host;
      renderBrowser(state);
    } catch (error) {
      if (state === current() && state.credentialOrigin === origin) $('CredentialStatus').textContent = errorText(error);
    } finally { $('CredentialSave').disabled = false; }
  });
  $('CredentialFill').addEventListener('click', async () => {
    const state = current();
    const origin = state?.credentialOrigin;
    if (!origin) return;
    $('CredentialStatus').textContent = 'Wypełniam widoczne pola…';
    try {
      const result = await api.fillBrowserCredential(state.id, origin);
      if (state !== current() || state.credentialOrigin !== origin) return;
      $('CredentialStatus').textContent = result.stopped === 'mfa'
        ? 'Zatrzymano na kroku MFA. Wprowadź kod ręcznie.'
        : result.stopped === 'ambiguous'
          ? 'Znaleziono kilka pól hasła. Wypełnienie zatrzymano.'
          : result.stopped === 'origin-changed'
            ? 'Strona się zmieniła. Sprawdź adres i spróbuj ponownie.'
          : result.filled
            ? 'Pola wypełnione. Sprawdź stronę i zatwierdź logowanie ręcznie.'
            : 'Nie znaleziono widocznych pól loginu ani hasła.';
    } catch (error) {
      if (state === current() && state.credentialOrigin === origin) $('CredentialStatus').textContent = errorText(error);
    }
  });
  $('CredentialDelete').addEventListener('click', async () => {
    const state = current();
    const origin = state?.credentialOrigin;
    if (!origin) return;
    try {
      await api.deleteBrowserCredential(state.id, origin);
      if (state !== current() || state.credentialOrigin !== origin) return;
      state.credential = null;
      $('CredentialUsername').value = '';
      $('CredentialPassword').value = '';
      $('CredentialStatus').textContent = 'Usunięto zapisane poświadczenie.';
      renderBrowser(state);
    } catch (error) { $('CredentialStatus').textContent = errorText(error); }
  });
  $('Browser').addEventListener('keydown', event => {
    if (event.key === 'Escape' && current().showHome) {
      event.preventDefault();
      toggleHome();
    }
  });

  $('Address').addEventListener('input', () => { current().address = $('Address').value; });
  $('AddressForm').addEventListener('submit', event => {
    event.preventDefault();
    const address = $('Address').value.trim();
    const local = /^(localhost|127(?:\.\d+){3}|\[::1\])(?=[:/]|$)/i.test(address);
    const url = local ? 'http://' + address : address;
    navigateFromBar(url);
  });
  for (const [id, action] of [
    ['BrowserFullscreen', 'fullscreen'], ['BrowserBack', 'back'], ['BrowserForward', 'forward'], ['BrowserReload', 'reload'], ['PageFocus', 'focus']
  ]) $(id).addEventListener('click', () => browserAction(action));
  $('BrowserTabs').addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (button) browserAction(button.dataset.action, button.dataset.index);
  });
  $('NewPage').addEventListener('click', () => browserAction('tab-new'));
  $('Capture').addEventListener('click', capture);
  $('BrowserClose').addEventListener('click', closeBrowser);

  function tabForEvent(state, value) {
    const chats = chatTabs(state);
    if (value?.chatId) {
      return chats.find(tab => tab.chatId === value.chatId);
    }
    return chats.find(tab => tab.opened || tab.opening);
  }

  api.onOpenUrl?.(url => openBrowser(url).catch(console.error));
  api.onEvent(({ workspace, type, value }) => {
    const state = workspaces.get(workspace);
    if (!state) return;
    if (type === 'chat') {
      const tab = tabForEvent(state, value);
      if (!tab) return;
      adopt(tab, value);
      tab.opened = tab.opened || value?.state !== 'disconnected' || Boolean(value?.rows?.length);
    }
    if (type === 'browser' && state.browserOpened) {
      const previousOrigin = (() => {
        try { return new URL(state.browser?.url || '').origin; } catch { return ''; }
      })();
      if (Array.isArray(value.tabs)) {
        try { localStorage.setItem('browser-tabs-' + value.profileId, JSON.stringify({ tabs: value.tabs, active: value.active })); } catch { /* Storage unavailable. */ }
      }
      if (value.active !== state.browser?.active) state.showHome = false;
      if (value.url !== state.browser?.url || value.active !== state.browser?.active) {
        state.browserError = '';
        state.address = value.url;
        if (state === current()) $('Address').value = value.url;
      }
      state.browser = value;
      let nextOrigin = '';
      try { nextOrigin = new URL(value.url || '').origin; } catch { /* no page */ }
      if (previousOrigin !== nextOrigin || state.credentialProfile !== value.profileId) refreshBrowserCredential(state);
    }
    if (type === 'browser' || (type === 'chat' && state !== current())) window.workspacesUi?.render();
    if (state !== current()) return;
    if (type === 'browser-focus' && browserVisible(state)) return markBrowser(true);
    if (type === 'address-focus' && browserVisible(state)) {
      $('Address').focus();
      $('Address').select();
    } else {
      render();
    }
  });

  const resize = new ResizeObserver(() => { applySplit(); scheduleLayout(); });
  resize.observe($('OpenBotView'));
  resize.observe($('Viewport'));
  resize.observe(surface);
  window.addEventListener('resize', () => { applySplit(); scheduleLayout(); });
  const overlays = new MutationObserver(scheduleLayout);
  overlays.observe(document.body, { childList: true });
  for (const overlay of document.querySelectorAll('dialog, .settings-backdrop, .tty-rename-popover, .tty-context-menu, #ttyContextMenu, #workspaceBrowserContextMenu')) {
    overlays.observe(overlay, { attributes: true, attributeFilter: ['hidden', 'open'] });
  }
  function chatEntries(id) {
    const state = workspaces.get(id);
    return state ? chatTabs(state).map(tab => ({
      key: tab.key, title: tabLabel(tab),
      selected: id === active && !state.browserSelected && activeChat(state) === tab
    })) : [];
  }

  function selectChat(key) {
    const tab = chatTabs(current()).find(item => item.key === key);
    if (tab) showChat(tab);
  }

  function browserEntries(id) {
    const state = workspaces.get(id);
    if (!browserVisible(state)) return [];
    return (state.browser?.tabs || ['']).map((url, index) => ({
      index, title: state.browser?.titles?.[index] || url || '',
      selected: id === active && state.browserSelected && index === (state.browser?.active ?? 0)
    }));
  }
  async function selectBrowser(index) {
    const state = current();
    if (!browserVisible(state)) return;
    markBrowser(true);
    await browserAction('tab-select', String(index));
    if (state !== current()) return;
    $('Address').focus();
    window.workspacesUi?.render();
  }
  function selectOpenBot() {
    if (!openBotVisible || !current()) return;
    openBotSelected = true;
    current().browserSelected = false;
    syncTabSelection(current());
    window.workspacesUi?.render();
  }
  api.onOpenBotFocus?.(selectOpenBot);
  function markBrowser(selected) {
    const state = current();
    if (!state || (!openBotSelected && Boolean(state.browserSelected) === selected)) return;
    openBotSelected = false;
    state.browserSelected = selected;
    syncTabSelection(state);
    window.workspacesUi?.render();
  }
  $('Browser').addEventListener('focusin', () => markBrowser(true));
  window.tabsApi.onChange(() => syncTabSelection(current()));
  $('Chat').addEventListener('focusin', () => markBrowser(false));
  terminals.addEventListener('focusin', () => markBrowser(false));
  window.workbenchUi = Object.freeze({ showTerminal, syncWorkspace, openBrowser, chatEntries, selectChat, browserEntries, selectBrowser, showBrowserContextMenu });
  syncWorkspace();
  syncPanelBindings();
})();
