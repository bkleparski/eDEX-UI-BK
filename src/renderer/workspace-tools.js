'use strict';

(() => {
  const api = window.workspaceToolsApi;
  if (!api) return;

  const $ = id => document.getElementById('workspace' + id);
  const surface = document.querySelector('.terminal-surface');
  const terminals = document.getElementById('terminalSessions');
  const library = window.tabsApi.library;
  const workspaces = new Map();
  const statusLabels = {
    inProgress: 'w toku', completed: 'gotowe', failed: 'błąd',
    declined: 'odmowa', interrupted: 'zatrzymano'
  };
  let active;
  let selection;
  let layoutFrame;
  let lastBounds;

  function current() {
    return workspaces.get(active);
  }

  function syncWorkspace() {
    const id = library.active().id;
    const ids = library.state.workspaces.map(workspace => workspace.id);
    const key = ids.join(',') + '/' + id;
    if (key === selection) return;
    if (active && active !== id) closeMenu(false);
    selection = key;
    active = id;
    for (const workspace of workspaces.keys()) {
      if (!ids.includes(workspace)) workspaces.delete(workspace);
    }
    if (!workspaces.has(id)) workspaces.set(id, { id, draft: '', address: '', images: new Map() });
    api.select(id, ids).catch(console.error);
    lastBounds = undefined;
    $('Prompt').value = current().draft;
    $('Address').value = current().address;
    render();
  }

  function render() {
    const state = current();
    $('ChatTab').hidden = !state.chatOpened;
    $('AddChat').textContent = state.chatOpened ? 'Otwórz czat · Codex' : 'Nowy czat · Codex';
    $('AddBrowser').textContent = state.browserOpened ? 'Pokaż przeglądarkę' : 'Nowa przeglądarka';
    $('ChatTab').setAttribute('aria-pressed', String(Boolean(state.showChat)));
    $('ChatTab').classList.toggle('is-active', Boolean(state.showChat));
    const waiting = state.chat?.approvals.length || 0;
    $('ChatTab').textContent = waiting ? `Codex (${waiting})` : 'Codex';
    $('Chat').hidden = !state.showChat;
    terminals.hidden = Boolean(state.showChat);
    $('Browser').hidden = !state.browserOpened;
    surface.classList.toggle('has-workspace-tool', Boolean(state.showChat || state.browserOpened));
    surface.classList.toggle('has-workspace-browser', Boolean(state.browserOpened));
    renderChat(state);
    renderBrowser(state);
    scheduleLayout();
  }

  function element(tag, value) {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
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
        node = element('article');
        node.dataset.id = row.id;
        node.rowState = rowState;
        node.preview = preview;
        node.append(element('strong', row.label));
        if (row.status) node.append(element('small', ' · ' + (statusLabels[row.status] || row.status)));
        if (row.text) node.append(element('p', row.text));
        if (preview) {
          const image = element('img');
          image.alt = 'Zrzut strony wysłany do Codexa';
          image.src = preview;
          node.append(image);
        }
        if (row.url) node.append(element('p', row.url));
        old?.replaceWith(node);
      }
      if (node !== transcript.children[index]) transcript.insertBefore(node, transcript.children[index] || null);
    }
    for (const node of previous.values()) node.remove();
    if (stick) transcript.scrollTop = transcript.scrollHeight;
  }

  function renderApprovals(state) {
    const panel = $('Approvals');
    const approvals = state.chat?.approvals || [];
    const key = JSON.stringify([state.id, approvals, state.chat?.cancelling]);
    if (panel.dataset.key === key) return;
    panel.dataset.key = key;
    panel.hidden = !approvals.length;
    panel.replaceChildren();
    for (const approval of approvals) {
      const card = element('article');
      const heading = element('strong', 'Zgoda · ' + approval.label);
      const detail = element('p', approval.detail);
      card.append(heading, detail);
      for (const allow of [false, true]) {
        const confirm = approval.permission ? 'Zezwól w tej turze' : 'Zezwól raz';
        const button = element('button', allow ? confirm : 'Odmów');
        button.type = 'button';
        button.disabled = Boolean(state.chat.cancelling || (allow && !approval.canAccept));
        button.addEventListener('click', () => {
          button.disabled = true;
          api.decide(state.id, approval.key, allow).catch(error => {
            button.disabled = false;
            chatError(state, error);
          });
        });
        card.append(button);
      }
      panel.append(card);
    }
  }

  function renderChat(state) {
    if (!state.showChat) return;
    const chat = state.chat;
    const name = library.active().name;
    $('ChatCwd').textContent = chat?.cwd || name;
    $('ChatCwd').title = chat?.cwd || name;
    $('ChatStatus').textContent = state.chatError || chat?.message
      || (chat?.cancelling ? 'Zatrzymywanie odpowiedzi…' : chat?.busy ? 'Codex pracuje…'
        : chat?.state === 'ready' ? '' : 'Łączenie z lokalnym Codex CLI…');
    $('ChatConnect').hidden = Boolean(state.opening || (chat && chat.state !== 'disconnected'));
    $('ChatCancel').hidden = !chat?.busy;
    $('ChatCancel').disabled = Boolean(chat?.cancelling);
    const attachment = chat?.attachment;
    const preview = state.images.get(attachment?.id);
    $('ChatSend').disabled = Boolean(state.submitting || state.capturing || chat?.busy || chat?.state !== 'ready'
      || (attachment && !preview) || (!state.draft.trim() && !attachment));
    $('Prompt').readOnly = Boolean(state.submitting);
    const image = $('AttachmentImage');
    $('Attachment').hidden = !preview;
    if (preview && image.dataset.id !== attachment.id) {
      image.dataset.id = attachment.id;
      image.src = preview;
      $('AttachmentUrl').textContent = attachment.url;
    } else if (!preview) {
      image.removeAttribute('src');
      delete image.dataset.id;
    }
    $('AttachmentRemove').disabled = Boolean(state.submitting);
    renderRows(chat?.rows || [], state.images);
    renderApprovals(state);
  }

  function renderBrowser(state) {
    if (!state.browserOpened) return;
    const browser = state.browser;
    $('BrowserBack').disabled = !browser?.back;
    $('BrowserForward').disabled = !browser?.forward;
    $('BrowserReload').disabled = !browser?.url;
    const visiblePage = Boolean(browser?.url && !browser.loading && !browser.error);
    $('PageFocus').disabled = !visiblePage;
    $('Capture').disabled = !visiblePage || Boolean(state.capturing || state.submitting || state.opening);
    const status = state.browserError || browser?.error || (browser?.loading
      ? 'Ładowanie strony…' : browser?.url ? '' : 'Wpisz adres HTTP lub HTTPS.');
    $('BrowserStatus').textContent = status;
    $('BrowserStatus').hidden = !status;
  }

  const modal = '.settings-backdrop:not([hidden]), .command-palette-backdrop, dialog[open],'
    + ' .tty-rename-popover:not([hidden]), .tty-context-menu:not([hidden])';

  function layout() {
    layoutFrame = undefined;
    const state = current();
    if (!state?.browserOpened) return;
    const browser = state.browser;
    const shown = browser?.url && !browser.error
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

  function scheduleLayout() {
    if (layoutFrame !== undefined) return;
    layoutFrame = requestAnimationFrame(layout);
  }

  function errorText(error) {
    return error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function chatError(state, error) {
    state.chatError = errorText(error);
    if (state === current()) renderChat(state);
  }

  async function openChat() {
    const state = current();
    state.chatOpened = state.showChat = true;
    state.chatError = '';
    if (!state.opening && (!state.chat || state.chat.state === 'disconnected')) {
      state.opening = api.openChat(state.id, window.tabsApi.activeSessionId).then(chat => {
        state.chat = chat;
      }).catch(error => {
        chatError(state, error);
        throw error;
      }).finally(() => {
        state.opening = null;
        if (state === current()) render();
      });
    }
    render();
    $('Prompt').focus();
    await state.opening;
    return state;
  }

  function showTerminal() {
    const state = current();
    if (!state?.showChat) return;
    state.showChat = false;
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

  async function openBrowser(url) {
    const state = current();
    state.browserOpened = true;
    state.browserError = '';
    const opening = api.openBrowser(state.id);
    render();
    $('Address').focus();
    try {
      await opening;
      if (url && state === current()) {
        state.address = $('Address').value = url;
        await browserAction('go', url);
      }
    } catch (error) {
      state.browserError = errorText(error);
      if (state === current()) render();
    }
  }

  async function capture() {
    const state = current();
    if (state.capturing || state.submitting) return;
    state.capturing = true;
    render();
    try {
      const captured = await api.capture(state.id, window.tabsApi.activeSessionId);
      const { id, preview, url } = captured.attachment;
      // The PNG travels to the HUD only at capture. Streamed state carries
      // its ID; retain the latest previews across workspace switches.
      state.images.set(id, preview);
      if (state.images.size > 12) state.images.delete(state.images.keys().next().value);
      state.chat = { ...captured, attachment: { id, url } };
      if (state !== current()) return;
      state.chatOpened = state.showChat = true;
      state.chatError = '';
      render();
      $('Prompt').focus();
    } catch (error) {
      state.browserError = errorText(error);
    }
    finally {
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
    menu.style.left = `${Math.min(rect.left, innerWidth - 210)}px`;
    menu.hidden = false;
    $('Add').setAttribute('aria-expanded', 'true');
    $('AddTerminal').focus();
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
  $('AddChat').addEventListener('click', () => { closeMenu(false); openChat().catch(() => {}); });
  $('AddBrowser').addEventListener('click', () => { closeMenu(false); openBrowser(); });
  $('ChatTab').addEventListener('click', () => openChat().catch(() => {}));
  $('ChatHide').addEventListener('click', showTerminal);
  $('ChatConnect').addEventListener('click', () => openChat().catch(() => {}));
  $('ChatCancel').addEventListener('click', () => {
    const state = current();
    api.cancel(state.id).catch(error => chatError(state, error));
  });
  $('AttachmentRemove').addEventListener('click', () => {
    const state = current();
    const id = state.chat?.attachment?.id;
    api.removeAttachment(state.id, id).then(() => {
      state.images.delete(id);
      if (state === current()) renderChat(state);
    }).catch(error => chatError(state, error));
    $('Prompt').focus();
  });
  $('Prompt').addEventListener('input', () => {
    const state = current();
    state.draft = $('Prompt').value;
    state.chatError = '';
    renderChat(state);
  });
  $('Composer').addEventListener('submit', async event => {
    event.preventDefault();
    const state = current();
    if (state.capturing || !$('ChatSend').matches(':enabled')) return;
    state.submitting = true;
    state.chatError = '';
    renderChat(state);
    try {
      await api.submit(state.id, state.draft, state.chat?.attachment?.id || null);
      state.draft = '';
      if (state === current()) {
        $('Prompt').value = '';
        if (document.activeElement === document.body) $('Prompt').focus();
      }
    } catch (error) { chatError(state, error); }
    finally {
      state.submitting = false;
      if (state === current()) renderChat(state);
    }
  });

  $('Address').addEventListener('input', () => { current().address = $('Address').value; });
  $('AddressForm').addEventListener('submit', event => {
    event.preventDefault();
    const address = $('Address').value.trim();
    const local = /^(localhost|127(?:\.\d+){3}|\[::1\])(?=[:/]|$)/i.test(address);
    const url = local ? 'http://' + address : address;
    browserAction('go', url);
  });
  for (const [id, action] of [
    ['BrowserBack', 'back'], ['BrowserForward', 'forward'], ['BrowserReload', 'reload'], ['PageFocus', 'focus']
  ]) $(id).addEventListener('click', () => browserAction(action));
  $('Capture').addEventListener('click', capture);
  $('BrowserClose').addEventListener('click', () => {
    const state = current();
    state.browserOpened = false;
    state.browser = null;
    state.address = $('Address').value = '';
    lastBounds = undefined;
    api.closeBrowser(state.id).catch(console.error);
    render();
    if (state.showChat) $('Prompt').focus();
    else focusTerminal();
  });

  api.onEvent(({ workspace, type, value }) => {
    const state = workspaces.get(workspace);
    if (!state) return;
    if (type === 'chat') state.chat = value;
    if (type === 'browser' && state.browserOpened) {
      if (value.url && value.url !== state.browser?.url) {
        state.browserError = '';
        state.address = value.url;
        if (state === current()) $('Address').value = value.url;
      }
      state.browser = value;
    }
    if (state !== current()) return;
    if (type === 'address-focus') {
      $('Address').focus();
      $('Address').select();
    } else {
      render();
    }
  });

  const resize = new ResizeObserver(scheduleLayout);
  resize.observe($('Viewport'));
  resize.observe(surface);
  window.addEventListener('resize', scheduleLayout);
  const overlays = new MutationObserver(scheduleLayout);
  overlays.observe(document.body, { childList: true });
  for (const overlay of document.querySelectorAll('dialog, .settings-backdrop, .tty-rename-popover, .tty-context-menu')) {
    overlays.observe(overlay, { attributes: true, attributeFilter: ['hidden', 'open'] });
  }
  window.workbenchUi = Object.freeze({ showTerminal, syncWorkspace, openBrowser });
  syncWorkspace();
})();
