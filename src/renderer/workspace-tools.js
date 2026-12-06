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

  window.terminalApi?.onData(({ sessionId, data }) => {
    const handoff = handoffs.get(sessionId);
    if (!handoff || typeof data !== 'string') return;
    handoff.output = (handoff.output + data).slice(-4096);
    const escaped = handoff.marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(?:^|[\\r\\n])${escaped}(?:[\\r\\n]|$)`).test(handoff.output)) return;
    finishTerminalHandoff(sessionId);
  });
  window.tabsApi.onDisposeSession(session => finishTerminalHandoff(session.id));

  function finishTerminalHandoff(sessionId) {
    const handoff = handoffs.get(sessionId);
    if (!handoff) return;
    handoffs.delete(sessionId);
    const { state, tab, token } = handoff;
    api.resumeChatHandoff(state.id, tab.chatId, token).then(chat => {
      adopt(tab, chat);
      tab.opened = true;
      tab.error = '';
      if (state !== current()) return;
      if (state.activeKey === tab.key && state.view === 'terminal' && window.tabsApi.activeSessionId === sessionId) showChat(tab);
      else render();
    }).catch(error => {
      tab.opened = false;
      chatError(tab, error);
    });
  }
  let dragging = null;
  let splitWidth = readSplit();
  const split = window.browserSplit;
  const SPLIT_KEY = 'edex-ui-bk.browserWidth.v1';
  let tabsKey;
  let pickerKey;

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
    lastChoice = { providerId: tab.providerId, model: tab.model || null };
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

  function render() {
    const state = current();
    const tab = activeChat(state);
    $('Chat').hidden = !tab;
    terminals.hidden = Boolean(tab);
    $('Browser').hidden = !state.browserOpened;
    $('BrowserDivider').hidden = !state.browserOpened;
    surface.classList.toggle('has-workspace-tool', Boolean(tab || state.browserOpened));
    surface.classList.toggle('has-workspace-browser', Boolean(state.browserOpened));
    $('AddChat').textContent = !multi && chatTabs(state).length ? 'Otwórz czat' : 'Nowy czat';
    $('AddBrowser').textContent = state.browserOpened ? 'Pokaż przeglądarkę' : 'Nowa przeglądarka';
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
    const key = JSON.stringify([state.id, state.view, state.activeKey, state.tabs.map(tab => [
      tab.key, tabLabel(tab), Boolean(tab.chat?.busy), tab.chat?.state
    ])]);
    if (key === tabsKey) return;
    tabsKey = key;
    const focused = document.activeElement?.closest?.('#workspaceTabs [data-key]')?.dataset.key;
    const container = $('Tabs');
    container.replaceChildren(...state.tabs.map(tab => {
      const group = element('div', '', 'tty-tab-group workspace-tab-group');
      group.dataset.key = tab.key;
      const button = element('button', tabLabel(tab), 'tty-tab hud-label workspace-tab');
      button.type = 'button';
      button.dataset.key = tab.key;
      button.dataset.kind = tab.kind;
      button.title = tab.kind === 'chat' ? tab.title : 'Przeglądarka';
      if (tab.kind === 'chat') {
        const selected = state.view === 'chat' && state.activeKey === tab.key;
        button.setAttribute('aria-pressed', String(selected));
        button.classList.toggle('is-active', selected);
        button.classList.toggle('is-busy', Boolean(tab.chat?.busy));
        button.addEventListener('click', () => showChat(tab));
      } else {
        button.classList.add('is-pane');
        button.addEventListener('click', () => { $('Address').focus(); $('Address').select(); });
      }
      const close = element('button', '×', 'workspace-tab-close');
      close.type = 'button';
      close.disabled = tab.chat?.state === 'suspended';
      close.setAttribute('aria-label', tab.kind === 'chat' ? `Zamknij czat „${tab.title}”` : 'Zamknij przeglądarkę');
      close.title = tab.kind === 'chat'
        ? (tab.chat?.busy ? 'Zamknij rozmowę i przerwij bieżące zadanie' : 'Zamknij rozmowę')
        : 'Zamknij przeglądarkę';
      close.addEventListener('click', event => {
        event.stopPropagation();
        if (tab.kind === 'chat') closeChat(tab); else closeBrowser();
      });
      group.append(button, close);
      return group;
    }));
    if (focused) container.querySelector(`.workspace-tab[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  function addChatTab(state) {
    const tab = {
      kind: 'chat', key: 'chat-' + crypto.randomUUID(), title: 'Nowy czat', draft: '', chat: null,
      opened: false, opening: null, error: '', submitting: false,
      chatId: multi ? 'c' + crypto.randomUUID().replaceAll('-', '').slice(0, 24) : null,
      providerId: null, model: null
    };
    applyDefaultChoice(tab);
    state.tabs.push(tab);
    return tab;
  }

  function applyDefaultChoice(tab) {
    if (!multi || tab.opened || tab.providerId || !providers.list) return;
    const choice = format.defaultChoice(providers.list, lastChoice);
    if (choice) { tab.providerId = choice.providerId; tab.model = choice.model; }
  }

  function showChat(tab) {
    const state = current();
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
    if (event?.altKey && window.terminalApi?.openLink) {
      window.terminalApi.openLink(href).catch(console.error);
    } else {
      window.workbenchUi.openBrowser(href);
    }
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
      image.alt = 'Zrzut strony';
      image.src = preview;
      node.append(image);
    }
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

  function option(value, label) {
    const node = element('option', label);
    node.value = value;
    return node;
  }

  function renderPicker(state, tab) {
    const list = providers.list || [];
    const usable = canSwitch ? detectedProviders(list) : format.usableProviders(list);
    const own = providerOf(tab);
    const choices = own && !usable.includes(own) ? [own, ...usable] : usable;
    const show = multi && choices.length > 0;
    const locked = pickerLocked(state, tab);
    const key = JSON.stringify([show, locked, tab.key, tab.providerId, tab.model, choices.map(provider => [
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
  }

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
    if (attachment && !state.images.get(attachment.id)) return false;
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
    $('ChatConnect').hidden = Boolean(tab.switching || tab.opening || !tab.opened || chat?.state !== 'disconnected');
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
    $('AttachPage').hidden = !state.browserOpened;
    $('AttachPage').disabled = $('Capture').disabled;
    const image = $('AttachmentImage');
    $('Attachment').hidden = !preview;
    if (preview) {
      const provider = providerOf(tab);
      $('AttachmentTarget').textContent = `Do rozmowy „${tab.title}”${provider ? ` · ${provider.name || provider.id}${tab.model ? ` / ${tab.model}` : ''}` : ''}`;
    }
    if (preview && image.dataset.id !== attachment.id) {
      image.dataset.id = attachment.id;
      image.src = preview;
      const source = format.renderSource(document, attachment.url, hooks);
      $('AttachmentUrl').replaceChildren(source || document.createTextNode(attachment.url || ''));
    } else if (!preview) {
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
    const blank = state.showHome || !(browser?.url || browser?.loading || browser?.error || state.browserError);
    $('BrowserBack').disabled = blank || !browser?.back;
    $('BrowserForward').disabled = blank || !browser?.forward;
    $('BrowserReload').disabled = blank || !browser?.url;
    const visiblePage = Boolean(!blank && browser?.url && !browser.loading && !browser.error);
    $('BrowserGrant').hidden = !window.terminalApi?.start || !api.controlBrowser;
    $('BrowserGrant').disabled = !visiblePage;
    const grant = $('BrowserGrant');
    let browserHost = '';
    try { browserHost = new URL(browser?.url || '').host; } catch { /* brak poprawnego adresu */ }
    const activeSession = window.tabsApi.activeSession?.();
    const terminalContext = activeSession
      ? `${activeSession.manualName || activeSession.id}${activeSession.lastCwd ? ` · ${activeSession.lastCwd}` : ''}`
      : 'brak aktywnego terminala';
    grant.title = browser?.grantedTerminal
      ? `Cofnij dostęp terminala ${browser.grantedTerminal} do ${browserHost}`
      : `Przyznaj terminalowi ${terminalContext} dostęp do ${browserHost}`;
    grant.setAttribute('aria-label', grant.title);
    grant.setAttribute('aria-pressed', String(Boolean(browser?.grantedTerminal)));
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
    + ' .tty-rename-popover:not([hidden]), .tty-context-menu:not([hidden])';

  function layout() {
    layoutFrame = undefined;
    const state = current();
    if (!state?.browserOpened) return;
    const browser = state.browser;
    const shown = browser?.url && !state.showHome && !browser.error && !dragging
      && !$('Browser').hidden && !document.querySelector(modal);
    let bounds = null;
    if (shown) {
      const rect = $('Viewport').getBoundingClientRect();
      const x = Math.ceil(rect.left);
      const y = Math.ceil(rect.top);
      const width = Math.floor(Math.min(rect.right, innerWidth)) - x;
      const height = Math.floor(Math.min(rect.bottom, innerHeight)) - y;
      if (width > 0 && height > 0) bounds = { x, y, width, height };
    }
    const key = JSON.stringify(bounds);
    if (key === lastBounds) return;
    lastBounds = key;
    api.layoutBrowser(state.id, bounds).catch(console.error);
  }

  // ---- dzielnik przeglądarki ---------------------------------------------

  function surfaceWidth() {
    const style = getComputedStyle(surface);
    return surface.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  }

  // Zapisana preferencja zostaje nietknięta; na ekranie widać wartość
  // dociętą do bieżącej szerokości (okno bywa węższe niż przy zapisie).
  function applySplit() {
    const divider = $('BrowserDivider');
    if (divider.hidden || !current()?.browserOpened) return;
    const total = surfaceWidth();
    if (total <= 0) return;
    const { min, max } = split.bounds(total);
    const width = splitWidth === null ? split.defaultWidth(total) : split.clamp(splitWidth, total);
    surface.style.setProperty('--workspace-browser-width', width + 'px');
    divider.setAttribute('aria-valuemin', String(min));
    divider.setAttribute('aria-valuemax', String(max));
    divider.setAttribute('aria-valuenow', String(width));
    divider.setAttribute('aria-valuetext', `Przeglądarka ${width} px`);
    surface.dataset.browserWidth = String(width);
  }

  function setSplit(width, { persist = true } = {}) {
    splitWidth = split.clamp(width, surfaceWidth());
    if (persist) saveSplit();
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
    const divider = $('BrowserDivider');
    dragging = {
      id: event.pointerId, startX: event.clientX,
      startWidth: Number(divider.getAttribute('aria-valuenow')) || split.defaultWidth(surfaceWidth())
    };
    try { divider.setPointerCapture(event.pointerId); } catch { /* syntetyczny wskaźnik */ }
    document.body.classList.add('is-resizing-browser');
    $('Browser').classList.add('is-resizing');
    divider.classList.add('is-dragging');
    layout();
  }

  function moveDrag(event) {
    if (!dragging || event.pointerId !== dragging.id) return;
    setSplit(dragging.startWidth + dragging.startX - event.clientX, { persist: false });
  }

  function endDrag(event) {
    if (!dragging || (event && event.pointerId !== undefined && event.pointerId !== dragging.id)) return;
    if (event?.type === 'pointerup') moveDrag(event);
    const divider = $('BrowserDivider');
    try {
      if (divider.hasPointerCapture(dragging.id)) divider.releasePointerCapture(dragging.id);
    } catch { /* brak przechwycenia */ }
    dragging = null;
    document.body.classList.remove('is-resizing-browser');
    $('Browser').classList.remove('is-resizing');
    divider.classList.remove('is-dragging');
    setSplit(Number(divider.getAttribute('aria-valuenow')));
    lastBounds = undefined;
    layout();
    refitTerminals();
  }

  {
    const divider = $('BrowserDivider');
    divider.addEventListener('pointerdown', beginDrag);
    document.addEventListener('pointermove', moveDrag, true);
    divider.addEventListener('pointercancel', endDrag);
    divider.addEventListener('lostpointercapture', () => endDrag());
    document.addEventListener('pointerup', endDrag, true);
    window.addEventListener('blur', () => endDrag());
    divider.addEventListener('dblclick', () => {
      splitWidth = null;
      try { localStorage.removeItem(SPLIT_KEY); } catch { /* tryb prywatny */ }
      applySplit();
      refitTerminals();
      scheduleLayout();
    });
    divider.addEventListener('keydown', event => {
      const current = Number(divider.getAttribute('aria-valuenow')) || split.defaultWidth(surfaceWidth());
      const next = split.keyboardWidth(current, event.key, event.shiftKey, surfaceWidth());
      if (next === null) return;
      event.preventDefault();
      setSplit(next);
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
    const state = current();
    if (state?.view !== 'chat') return;
    state.view = 'terminal';
    render();
    focusTerminal();
  }

  async function browserAction(action, url) {
    const state = current();
    let expectedOrigin = '';
    let targetSessionId = window.tabsApi.activeSessionId;
    let expectedGrantedTerminal = '';
    let grantAction = action;
    if (action === 'grant') {
      const browser = state.browser;
      const session = window.tabsApi.activeSession?.();
      const revoke = Boolean(browser?.grantedTerminal);
      try { expectedOrigin = new URL(browser?.url || '').origin; } catch { /* brak poprawnego adresu */ }
      if (!expectedOrigin) return;
      const target = revoke ? browser.grantedTerminal : session?.id;
      if (!target) { state.browserError = 'Wybierz aktywny terminal CLI.'; renderBrowser(state); return; }
      const terminal = revoke
        ? browser.grantedTerminal
        : `${session.manualName || session.id} (${session.id})${session.lastCwd ? ` · ${session.lastCwd}` : ''}`;
      grantAction = revoke ? 'revoke' : 'grant';
      targetSessionId = target;
      expectedGrantedTerminal = revoke ? browser.grantedTerminal : '';
      const host = new URL(expectedOrigin).host;
      if (!window.confirm(revoke
        ? `Cofnąć dostęp terminala ${terminal} do strony ${host}?`
        : `Przyznać terminalowi ${terminal} dostęp do strony ${host}? Z tego terminala CLI będzie mogło odczytywać widoczną stronę i klikać lub wypełniać pola. Logowanie i MFA pozostają ręczne.`)) return;
    }
    state.browserError = '';
    try {
      await api.controlBrowser(state.id, grantAction, action === 'grant' ? expectedOrigin : url,
        action === 'grant' ? targetSessionId : window.tabsApi.activeSessionId, expectedGrantedTerminal);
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

  async function openBrowser(url) {
    const state = current();
    if (!state.browserOpened) state.tabs.push({ kind: 'browser', key: 'browser', title: 'Przeglądarka' });
    state.browserOpened = true;
    state.browserError = '';
    const opening = api.openBrowser(state.id, library.active().browserProfile);
    render();
    $('Address').focus();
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
    const state = current();
    state.browserOpened = false;
    state.showHome = false;
    state.browser = null;
    state.credentialOrigin = '';
    state.credentialProfile = '';
    state.credential = null;
    clearCredentialFields();
    state.tabs = state.tabs.filter(tab => tab.kind !== 'browser');
    state.address = $('Address').value = '';
    lastBounds = undefined;
    api.closeBrowser(state.id).catch(console.error);
    render();
    if (state.view === 'chat') $('Prompt').focus();
    else focusTerminal();
  }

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
      adopt(tab, { ...captured, attachment: { id, url } });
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
    return openBrowser();
  }
  $('AddBrowser').addEventListener('click', openWorkspaceBrowser);
  $('AddWindows').addEventListener('click', () => closeMenu(false));
  window.actionsApi.register({
    id: 'workspace.open-browser', title: 'Otwórz przeglądarkę workspace',
    defaultKeys: ['Mod+Shift+KeyB'], run: openWorkspaceBrowser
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
      const terminal = await createTerminalSession({ initialCwd: handoff.cwd, activate: true });
      if (state !== current()) throw Error('Workspace został przełączony.');
      if (!terminal?.online) {
        throw Error('Nie udało się uruchomić nowego terminala.');
      }
      const marker = '__EBARTNET_CHAT_RETURN_' + crypto.randomUUID().replaceAll('-', '') + '__';
      handoffs.set(terminal.id, { state, tab, token: handoff.handoffToken, marker, output: '' });
      tab.opened = false;
      tab.chat.state = 'suspended';
      tab.chat.message = 'Ta sama rozmowa działa w osobnym terminalu.';
      showTerminal();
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
  $('Prompt').addEventListener('input', () => {
    const state = current();
    const tab = activeChat(state);
    if (!tab) return;
    tab.draft = $('Prompt').value;
    tab.error = '';
    growPrompt();
    renderChat(state, tab);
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
      await api.submit(state.id, text, tab.chat?.attachment?.id || null, tab.chatId ?? undefined);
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
    ['BrowserGrant', 'grant'], ['BrowserFullscreen', 'fullscreen'], ['BrowserBack', 'back'], ['BrowserForward', 'forward'], ['BrowserReload', 'reload'], ['PageFocus', 'focus']
  ]) $(id).addEventListener('click', () => browserAction(action));
  $('Capture').addEventListener('click', capture);
  $('BrowserClose').addEventListener('click', closeBrowser);

  function tabForEvent(state, value) {
    const chats = chatTabs(state);
    if (value?.chatId) {
      return chats.find(tab => tab.chatId === value.chatId);
    }
    return chats.find(tab => tab.opened || tab.opening);
  }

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
      if (value.url && value.url !== state.browser?.url) {
        state.browserError = '';
        state.address = value.url;
        if (state === current()) $('Address').value = value.url;
      }
      state.browser = value;
      let nextOrigin = '';
      try { nextOrigin = new URL(value.url || '').origin; } catch { /* no page */ }
      if (previousOrigin !== nextOrigin || state.credentialProfile !== value.profileId) refreshBrowserCredential(state);
    }
    if (state !== current()) return;
    if (type === 'address-focus') {
      $('Address').focus();
      $('Address').select();
    } else {
      render();
    }
  });

  const resize = new ResizeObserver(() => { applySplit(); scheduleLayout(); });
  resize.observe($('Viewport'));
  resize.observe(surface);
  window.addEventListener('resize', () => { applySplit(); scheduleLayout(); });
  const overlays = new MutationObserver(scheduleLayout);
  overlays.observe(document.body, { childList: true });
  for (const overlay of document.querySelectorAll('dialog, .settings-backdrop, .tty-rename-popover, .tty-context-menu')) {
    overlays.observe(overlay, { attributes: true, attributeFilter: ['hidden', 'open'] });
  }
  window.workbenchUi = Object.freeze({ showTerminal, syncWorkspace, openBrowser });
  syncWorkspace();
})();
