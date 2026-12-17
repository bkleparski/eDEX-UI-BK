'use strict';

const { createPanelShortcuts } = require('./panel-shortcuts');
const { layoutOpenBot, disposeOpenBot } = require('./openbot-panel');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const {
  CodexChat, listCodexConversations, validateCodexConversationId, codexResumeCommand
} = require('./codex-chat');
const { AgyChat } = require('./agy-chat');
const { OpenCodeChat } = require('./opencode-chat');
const { NvidiaChat } = require('./nvidia-chat');
const { listAgyConversations, validateAgyConversationId, agyResumeCommand } = require('./agy-conversations');
const { WorkspaceProviders, PROVIDERS, MODEL_ID } = require('./workspace-providers');
const { WorkspaceBrowser } = require('./workspace-browser');
const { BrowserCredentials } = require('./browser-credentials');


const chatTypes = Object.freeze({ codex: CodexChat, agy: AgyChat, opencode: OpenCodeChat, nvidia: NvidiaChat });
const conversationAdapters = Object.freeze({
  codex: {
    list: (cwd, launch, version) => listCodexConversations(cwd, launch, version),
    validate: validateCodexConversationId, resumeCommand: codexResumeCommand,
    getId: chat => chat.threadId
  },
  agy: {
    list: listAgyConversations, validate: validateAgyConversationId, resumeCommand: agyResumeCommand,
    getId: chat => chat.sessionId
  }
});
const VALID_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function chatIdFor(payload) {
  const id = payload.chatId === undefined ? 'default' : payload.chatId;
  if (typeof id !== 'string' || !VALID_ID.test(id)) throw Error('Nieprawidłowy identyfikator czatu.');
  return id;
}

function registerWorkspaceTools({ requireTrustedSender, activeProjectCwd, launch, launchAgent, providers, configStore,
  credentials = new BrowserCredentials(app.getPath('userData'), { storage: safeStorage }),
  handoffCommandOverride = null, herdrWorkerStatus = null }) {
  const owners = new Map();
  const resuming = new Set();
  const enabledProviders = new Set(configStore?.get().chatProviders || ['codex']);
  const version = app.getVersion();
  const getApiKey = id => (id === 'nvidia' ? configStore?.get().secrets?.nvidiaApiKey || '' : '');
  const registry = providers || new WorkspaceProviders({ version, launchCodex: launch, getApiKey });

  function disposeSlot(slot) {
    slot?.chat?.dispose();
    slot?.replacement?.dispose();
  }

  function disposeEntry(entry) {
    for (const slot of entry.chats.values()) disposeSlot(slot);
    entry.chats.clear();
    entry.browser?.dispose();
    entry.disposed = true;
  }

  function handle(channel, action) {
    ipcMain.handle('workspace-tools:' + channel, (event, payload = {}) => {
      requireTrustedSender(event);
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || event.senderFrame !== event.sender.mainFrame) throw Error('Brak dostępu do narzędzi workspace.');
      const sender = event.sender;
      const senderId = sender.id;
      let owner = owners.get(senderId);
      if (!owner) {
        owner = { entries: new Map(), active: null };
        owners.set(senderId, owner);
        const cleanup = () => {
          if (owners.get(senderId) === owner) owners.delete(senderId);
          for (const entry of owner.entries.values()) disposeEntry(entry);
          disposeOpenBot(owner, window);
          owner.entries.clear();
        };
        window.once('closed', cleanup);
        sender.once('render-process-gone', cleanup);
        sender.on('did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
          if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) cleanup();
        });
      }
      const workspace = payload.workspace;
      if (typeof workspace !== 'string' || !VALID_ID.test(workspace)) {
        throw Error('Nieprawidłowy identyfikator workspace.');
      }
      if (!owner.entries.has(workspace) && owner.entries.size >= 12) throw Error('Limit obszarów roboczych.');
      const entry = owner.entries.get(workspace) || {
        chats: new Map()
      };
      owner.entries.set(workspace, entry);
      const send = (type, value) => {
        if (!sender.isDestroyed() && !entry.disposed) sender.send('workspace-tools:event', {
          workspace, type, value,
          ...(type === 'chat' && { chatId: value.chatId, providerId: value.providerId, model: value.model })
        });
      };
      return action({ window, event, owner, entry, workspace, send, payload });
    });
  }

  handle('select', ({ owner, workspace, payload }) => {
    if (owner.active !== workspace) {
      const previousBrowser = owner.entries.get(owner.active)?.browser;
      if (previousBrowser) { previousBrowser.layout(null); previousBrowser.update(); }
      owner.active = workspace;
    }
    if (Array.isArray(payload.ids) && payload.ids.length <= 12 && payload.ids.includes(workspace)) {
      for (const [id, entry] of owner.entries) {
        if (payload.ids.includes(id)) continue;
        disposeEntry(entry);
        owner.entries.delete(id);
      }
    }
  });

  handle('providers-list', async ({ payload }) =>
    (await registry.list(payload.refresh === true)).map(provider => ({
      ...provider, enabled: enabledProviders.has(provider.id)
    }))
  );

  handle('providers-settings', () => Object.keys(PROVIDERS).map(id => ({
    ...registry.localStatus(id), enabled: enabledProviders.has(id)
  })));

  handle('provider-enable', ({ payload }) => {
    const { providerId, enabled } = payload;
    if (typeof providerId !== 'string' || !Object.hasOwn(PROVIDERS, providerId) || typeof enabled !== 'boolean') {
      throw Error('Nieprawidłowe ustawienie dostawcy czatu.');
    }
    const provider = registry.localStatus(providerId);
    if (enabled && !provider.installed) {
      throw Error(provider.requiresApiKey ? 'Najpierw dodaj klucz API dostawcy.' : 'Najpierw zainstaluj lokalne CLI dostawcy.');
    }
    const next = new Set(enabledProviders);
    if (enabled) next.add(providerId);
    else next.delete(providerId);
    configStore?.update({ chatProviders: [...next] });
    if (enabled) enabledProviders.add(providerId);
    else {
      enabledProviders.delete(providerId);
      for (const owner of owners.values()) for (const item of owner.entries.values()) {
        for (const slot of item.chats.values()) if (slot.providerId === providerId) slot.chat?.cancel();
      }
    }
    return { ...provider, enabled };
  });

  handle('provider-api-key', async ({ payload }) => {
    const { providerId, apiKey } = payload;
    if (providerId !== 'nvidia' || typeof apiKey !== 'string' || apiKey.length > 4_096) {
      throw Error('Nieprawidłowy klucz API dostawcy.');
    }
    const trimmed = apiKey.trim();
    const next = new Set(enabledProviders);
    if (trimmed) next.add(providerId);
    else next.delete(providerId);
    configStore?.update({ secrets: { nvidiaApiKey: trimmed }, chatProviders: [...next] });
    if (trimmed) enabledProviders.add(providerId);
    else {
      enabledProviders.delete(providerId);
      for (const owner of owners.values()) for (const item of owner.entries.values()) {
        for (const slot of item.chats.values()) if (slot.providerId === providerId) slot.chat?.cancel();
      }
    }
    registry.invalidate?.(providerId);
    const inspected = await registry.inspect(providerId, true);
    return { ...inspected, enabled: enabledProviders.has(providerId) };
  });

  function validateChoice(providerId, model) {
    if (typeof providerId !== 'string' || !Object.hasOwn(chatTypes, providerId)) throw Error('Nieznany dostawca czatu.');
    if (model !== null && (typeof model !== 'string' || !MODEL_ID.test(model))) throw Error('Nieprawidłowy identyfikator modelu.');
    if (!enabledProviders.has(providerId)) throw Error('Włącz dostawcę czatu w tym workspace.');
  }

  async function checkProvider(providerId, model) {
    const provider = await registry.inspect(providerId);
    if (provider.status === 'api-key-required') throw Error('Dodaj klucz API dostawcy w Ustawieniach.');
    if (!provider.installed) throw Error('Nie znaleziono lokalnego CLI dostawcy.');
    if (provider.status === 'login-required') {
      throw Error(provider.requiresApiKey ? 'Nieprawidłowy klucz API dostawcy. Sprawdź go w Ustawieniach.' : 'Zaloguj się do lokalnego CLI dostawcy.');
    }
    if (provider.status !== 'ready') {
      throw Error(provider.requiresApiKey ? 'API dostawcy jest obecnie niedostępne.' : 'Lokalne CLI dostawcy jest obecnie niedostępne.');
    }
    if (model && !provider.models.some(candidate => candidate.id === model)) {
      throw Error(provider.requiresApiKey ? 'Wybrany model nie jest dostępny w API dostawcy.' : 'Wybrany model nie jest dostępny w lokalnym CLI.');
    }
  }

  function assertCurrent({ entry, workspace, owner }, chatId, slot) {
    if (entry.disposed || entry.chats.get(chatId) !== slot) throw Error('Czat został zamknięty.');
    if (workspace !== owner.active) throw Error('Workspace został przełączony.');
  }

  function createChat(slot, { cwd, chatId, providerId, model, conversationId = null, send }) {
    const Chat = chatTypes[providerId];
    const chat = new Chat({
      cwd, chatId, model, conversationId,
      publish: value => { if (slot.chat === chat) send('chat', value); },
      tempRoot: app.getPath('temp'), version,
      launch: providerId === 'codex' ? launch : launchAgent,
      getApiKey: () => getApiKey(providerId)
    });
    return chat;
  }

  function shellQuote(value) { return "'" + String(value).replaceAll("'", "'\\''") + "'"; }
  function commandText(command) {
    if (!command || typeof command.executable !== 'string' || !Array.isArray(command.args)
      || !command.args.every(argument => typeof argument === 'string')) throw Error('Nieprawidłowa komenda wznowienia.');
    return [command.executable, ...command.args].map(shellQuote).join(' ');
  }

  async function conversationsFor(providerId, cwd) {
    const adapter = conversationAdapters[providerId];
    if (!adapter?.list) throw Error('Ten dostawca nie udostępnia jeszcze listy wznawialnych rozmów.');
    const list = await adapter.list(cwd, providerId === 'codex' ? launch : launchAgent, version);
    return list.filter(item => {
      if (item?.cwd !== cwd || typeof item.id !== 'string') return false;
      try { return Boolean(adapter.validate(item.id)); } catch { return false; }
    });
  }

  function validatedConversationId(adapter, id) {
    if (!adapter?.validate) throw Error('Wznawianie rozmów tego dostawcy nie jest dostępne.');
    if (!adapter.validate(id)) throw Error('Nieprawidłowy identyfikator rozmowy.');
    return id;
  }

  async function ensureChat(context) {
    const { entry, payload, event, send } = context;
    const chatId = chatIdFor(payload);
    const existing = entry.chats.get(chatId);
    const providerId = payload.providerId === undefined ? existing?.providerId || 'codex' : payload.providerId;
    const model = payload.model === undefined ? existing?.model ?? null : payload.model;
    validateChoice(providerId, model);
    if (existing) {
      if (existing.handoffToken) throw Error('Rozmowa jest aktywna w terminalu.');
      if (existing.switching) throw Error('Trwa zmiana dostawcy lub modelu.');
      // Reconnecting may use either the selected alias or the resolved model.
      if (existing.providerId !== providerId || (model !== existing.model && model !== existing.chat?.model)) {
        throw Error('Zmień dostawcę lub model w kompozytorze.');
      }
      return existing.chat || existing.opening;
    }
    if (entry.chats.size >= 12) throw Error('Limit rozmów w tym workspace.');
    const slot = { providerId, model };
    entry.chats.set(chatId, slot);
    slot.opening = (async () => {
      const cwd = await activeProjectCwd(event, payload.sessionId);
      if (!cwd || !(await fs.stat(cwd)).isDirectory()) throw Error('Brak dostępnego lokalnego katalogu projektu.');
      const root = await fs.realpath(cwd);
      if (providerId !== 'codex' || model !== null) await checkProvider(providerId, model);
      assertCurrent(context, chatId, slot);
      if (!enabledProviders.has(providerId)) throw Error('Dostawca został wyłączony.');
      slot.chat = createChat(slot, { cwd: root, chatId, providerId, model, send });
      return slot.chat;
    })().catch(error => {
      if (entry.chats.get(chatId) === slot) entry.chats.delete(chatId);
      throw error;
    }).finally(() => { delete slot.opening; });
    return slot.opening;
  }

  handle('chat-open', async context => {
    const { owner, workspace } = context;
    if (workspace !== owner.active) throw Error('Workspace został przełączony.');
    const chat = await ensureChat(context);
    if (chat.disposed || workspace !== owner.active) throw Error('Czat został zamknięty lub workspace został przełączony.');
    await chat.connect();
    if (chat.disposed || workspace !== owner.active) throw Error('Czat został zamknięty lub workspace został przełączony.');
    return chat.snapshot();
  });

  handle('conversation-list', async context => {
    const { owner, event, payload, workspace } = context;
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    const providerId = payload.providerId;
    validateChoice(providerId, null);
    const cwd = await activeProjectCwd(event, payload.sessionId);
    if (!cwd || !(await fs.stat(cwd)).isDirectory()) throw Error('Brak dostępnego lokalnego katalogu projektu.');
    const root = await fs.realpath(cwd);
    await checkProvider(providerId, null);
    assertCurrent(context, chatIdFor(payload), context.entry.chats.get(chatIdFor(payload)));
    const conversations = await conversationsFor(providerId, root);
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    return conversations;
  });

  handle('conversation-resume', async context => {
    const { entry, owner, event, payload, send, workspace } = context;
    const chatId = chatIdFor(payload);
    const { providerId, conversationId } = payload;
    validateChoice(providerId, null);
    const adapter = conversationAdapters[providerId];
    validatedConversationId(adapter, conversationId);
    const slot = entry.chats.get(chatId);
    if (!slot && entry.chats.size >= 12) throw Error('Limit rozmów w tym workspace.');
    if (slot && (slot.handoffToken || slot.opening || slot.switching || slot.replacement || slot.chat?.turn || slot.chat?.approvals.size)) {
      throw Error('Poczekaj na zakończenie bieżącej operacji w czacie.');
    }
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    const previous = slot?.chat || null;
    const cwd = await activeProjectCwd(event, payload.sessionId);
    if (!cwd || !(await fs.stat(cwd)).isDirectory()) throw Error('Brak dostępnego lokalnego katalogu projektu.');
    const root = await fs.realpath(cwd);
    assertCurrent(context, chatId, slot);
    if (previous?.cwd === root && slot.providerId === providerId && adapter.getId(previous) === conversationId && previous.state === 'ready') return previous.snapshot();
    const available = await conversationsFor(providerId, root);
    if (!available.some(conversation => conversation.id === conversationId)) {
      throw Error('Nie znaleziono tej rozmowy jako nieaktywnej rozmowy CLI w bieżącym katalogu.');
    }
    assertCurrent(context, chatId, slot);
    const key = providerId + '/' + conversationId;
    if (resuming.has(key) || (slot?.chat || null) !== previous || slot?.switching || slot?.handoffToken ||
        slot?.chat?.connecting || slot?.chat?.turn || slot?.chat?.approvals.size) throw Error('Rozmowa jest zajęta.');
    for (const ownerState of owners.values()) for (const candidateEntry of ownerState.entries.values()) {
      for (const [candidateId, candidate] of candidateEntry.chats) {
        if (candidateId === chatId && candidateEntry === entry) continue;
        if (candidate.providerId === providerId && adapter.getId(candidate.chat || {}) === conversationId
          && (candidate.chat.state === 'ready' || candidate.chat.connecting || candidate.chat.turn || candidate.handoffToken)) {
          throw Error('Ta rozmowa jest już aktywna w innym czacie lub terminalu.');
        }
      }
    }
    const activeSlot = slot || { providerId, model: null };
    if (!slot) entry.chats.set(chatId, activeSlot);
    resuming.add(key);
    activeSlot.switching = true;
    try {
      await checkProvider(providerId, null);
      assertCurrent(context, chatId, activeSlot);
      const replacement = createChat(activeSlot, { cwd: root, chatId, providerId, model: null, conversationId, send });
      activeSlot.replacement = replacement;
      await replacement.connect();
      assertCurrent(context, chatId, activeSlot);
      if (replacement.state !== 'ready') throw Error('Nie udało się wznowić tej rozmowy.');
      Object.assign(activeSlot, { chat: replacement, providerId, model: null, conversationId });
      activeSlot.replacement = null;
      previous?.dispose();
      return replacement.snapshot();
    } finally {
      activeSlot.replacement?.dispose();
      activeSlot.replacement = null;
      activeSlot.switching = false;
      resuming.delete(key);
      if (!activeSlot.chat && entry.chats.get(chatId) === activeSlot) entry.chats.delete(chatId);
    }
  });

  handle('chat-suspend', ({ entry, owner, workspace, payload }) => {
    if (workspace !== owner.active) throw Error('Workspace został przełączony.');
    if (process.platform === 'win32') throw Error('Przejście rozmowy do terminala nie jest jeszcze dostępne w PowerShell.');
    const slot = entry.chats.get(chatIdFor(payload));
    const chat = slot?.chat;
    if (!chat || slot.handoffToken || slot.switching || slot.opening || chat.turn || chat.approvals.size) {
      throw Error('Zakończ bieżącą operację przed przejściem do terminala.');
    }
    const adapter = conversationAdapters[slot.providerId];
    if (!adapter?.validate || typeof chat.suspend !== 'function') {
      throw Error('Przejście tej rozmowy do terminala nie jest dostępne.');
    }
    const conversationId = validatedConversationId(adapter, adapter.getId(chat));
    if ([...owners.values()].some(other => [...other.entries.values()].some(candidate =>
      [...candidate.chats.values()].some(item => item !== slot
        && conversationAdapters[item.providerId]?.getId(item.chat || {}) === conversationId
        && (item.chat.state === 'ready' || item.chat.turn || item.handoffToken))))) {
      throw Error('Ta rozmowa jest już aktywna w innym czacie.');
    }
    const command = commandText(handoffCommandOverride
      ? handoffCommandOverride({ providerId: slot.providerId, conversationId })
      : adapter.resumeCommand(conversationId));
    chat.suspend();
    const handoffToken = randomUUID();
    slot.handoffEnvironment = configStore?.get().agentEnvironment === 'herdr' ? 'herdr' : 'direct';
    slot.handoffToken = handoffToken;
    return {
      providerId: slot.providerId, conversationId, cwd: chat.cwd, handoffToken,
      command, agentEnvironment: slot.handoffEnvironment
    };
  });

  handle('chat-resume-handoff', async ({ entry, event, payload }) => {
    const slot = entry.chats.get(chatIdFor(payload));
    if (!slot?.chat || !slot.handoffToken || slot.handoffToken !== payload.handoffToken) {
      throw Error('Powrót do rozmowy CLI nie jest już aktywny.');
    }
    if (slot.handoffEnvironment === 'herdr' && herdrWorkerStatus) {
      const sessionId = typeof payload.terminalSessionId === 'string' ? payload.terminalSessionId : null;
      const status = await herdrWorkerStatus(event.sender.id, sessionId, slot.herdrWorkerContext || null, slot.handoffToken);
      if (status?.managed && status.workerContext) slot.herdrWorkerContext = status.workerContext;
      if (status?.managed && (status.active || status.available === false)) {
        return {
          handoffPending: true,
          reason: status.active
            ? 'Herdr nadal ma aktywnego workera. Sprawdź ponownie po jego zakończeniu.'
            : 'Nie udało się potwierdzić stanu workera Herdr. Sprawdź ponownie za chwilę.'
        };
      }
    }
    await slot.chat.connect();
    if (slot.handoffEnvironment === 'herdr' && herdrWorkerStatus) {
      await herdrWorkerStatus(event.sender.id, null, slot.herdrWorkerContext || null, slot.handoffToken, true);
    }
    delete slot.handoffToken;
    delete slot.handoffEnvironment;
    delete slot.herdrWorkerContext;
    if (entry.chats.get(chatIdFor(payload)) !== slot) {
      throw Error('Workspace został przełączony.');
    }
    return slot.chat.snapshot();
  });

  handle('chat-switch', async context => {
    const { entry, payload, send } = context;
    const chatId = chatIdFor(payload);
    const { providerId, model } = payload;
    const slot = entry.chats.get(chatId);
    assertCurrent(context, chatId, slot);
    validateChoice(providerId, model);
    if (!slot) return null;
    const previous = slot.chat;
    if (slot.handoffToken || slot.opening || slot.switching || entry.captureInProgress || !previous
      || previous.connecting || previous.turn || previous.approvals.size) {
      throw Error('Poczekaj na zakończenie bieżącej operacji w czacie.');
    }
    if (slot.providerId === providerId && slot.model === model) return previous.snapshot();

    slot.switching = true;
    try {
      await checkProvider(providerId, model);
      assertCurrent(context, chatId, slot);
      const replacement = createChat(slot, { cwd: previous.cwd, chatId, providerId, model, send });
      slot.replacement = replacement;
      await replacement.connect();
      assertCurrent(context, chatId, slot);
      if (!enabledProviders.has(providerId)) throw Error('Dostawca został wyłączony.');
      if (replacement.state !== 'ready') throw Error('Połączenie z dostawcą zostało zamknięte.');

      replacement.inheritTranscript(previous);
      replacement.attachment = previous.attachment;
      Object.assign(slot, { chat: replacement, providerId, model });
      slot.replacement = null;
      previous.dispose();
      return replacement.snapshot();
    } finally {
      slot.replacement?.dispose();
      slot.replacement = null;
      slot.switching = false;
    }
  });

  handle('chat-close', ({ entry, payload }) => {
    const id = chatIdFor(payload);
    if (entry.chats.get(id)?.handoffToken) throw Error('Rozmowa jest aktywna w terminalu.');
    disposeSlot(entry.chats.get(id));
    entry.chats.delete(id);
  });

  for (const [name, action] of [
    ['submit', (chat, data) => chat.submit(data.text, data.attachmentId, data.effort)],
    ['cancel', chat => chat.cancel()],
    ['decide', (chat, data) => chat.decide(data.key, data.allow)],
    ['remove', (chat, data) => chat.removeAttachment(data.id)]
  ]) {
    handle('chat-' + name, ({ entry, owner, workspace, payload }) => {
      const slot = entry.chats.get(chatIdFor(payload));
      const chat = slot?.chat;
      if (owner.active !== workspace || !chat) throw Error('Brak aktywnego czatu.');
      if (slot.switching) throw Error('Trwa zmiana dostawcy lub modelu.');
      if (name === 'submit' && !enabledProviders.has(chat.providerId)) throw Error('Dostawca został wyłączony.');
      return action(chat, payload);
    });
  }

  const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
  const MAX_TEXT_CHARS = 200_000;

  // Załącznik z kompozytoru: obraz (miniatura w podglądzie) albo plik tekstowy
  // doczepiany do wiadomości. Rozmiary i typy walidowane po stronie main.
  function attachmentPayload(file) {
    if (!file || typeof file !== 'object') throw Error('Nieprawidłowy załącznik.');
    const name = typeof file.name === 'string' ? file.name.slice(0, 200) : '';
    if (file.kind === 'text') {
      if (typeof file.text !== 'string' || !file.text.trim()) throw Error('Plik jest pusty lub nie udało się go odczytać.');
      return {
        kind: 'text', name, text: file.text.slice(0, MAX_TEXT_CHARS),
        mimeType: typeof file.mimeType === 'string' && file.mimeType ? file.mimeType.slice(0, 100) : 'text/plain'
      };
    }
    const mimeType = typeof file.mimeType === 'string' && /^image\/(png|jpe?g|gif|webp|bmp)$/.test(file.mimeType)
      ? file.mimeType : null;
    const data = typeof file.data === 'string' ? Buffer.from(file.data, 'base64') : null;
    if (!mimeType || !data?.length) throw Error('Nieprawidłowy obraz.');
    if (data.length > MAX_IMAGE_BYTES) throw Error('Obraz jest za duży (maks. 12 MB).');
    return {
      kind: 'image', name, mimeType, data,
      preview: typeof file.preview === 'string' && file.preview.startsWith('data:image/') ? file.preview : null
    };
  }

  handle('chat-attach-file', async context => {
    const { owner, workspace, entry } = context;
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    const existing = entry.chats.get(chatIdFor(context.payload));
    if (existing?.switching) throw Error('Trwa zmiana dostawcy lub modelu.');
    const attachment = attachmentPayload(context.payload.file);
    const chat = await ensureChat(context);
    if (chat.disposed || owner.active !== workspace) throw Error('Czat został zamknięty lub workspace został przełączony.');
    chat.attach(attachment);
    chat.connect().catch(() => {});
    return chat.snapshot(true);
  });

  handle('panel-shortcuts', ({ window, owner, payload }) => {
    owner.handlePanelShortcut = createPanelShortcuts(payload.bindings, id => {
      if (window.isDestroyed()) return;
      window.webContents.focus();
      window.webContents.send('workspace-panel-shortcut', id);
    });
  });

  handle('openbot-focus', ({ owner, workspace }) => {
    if (owner.active === workspace && owner.openBot?.getVisible()) owner.openBot.webContents.focus();
  });

  handle('openbot-layout', ({ owner, window, workspace, payload }) => {
    if (owner.active === workspace) layoutOpenBot(owner, window, payload.bounds, payload.reload);
  });

  handle('browser-open', ({ window, owner, workspace, entry, send, payload }) => {
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    if (!entry.browser) {
      entry.browser = new WorkspaceBrowser(window, value => send('browser', value), () => send('address-focus'),
        payload.profileId, payload.saved, () => send('browser-focus'),
        (event, input) => owner.active === workspace && owner.handlePanelShortcut?.(event, input));
    }
    entry.browser.update();
  });

  handle('browser-layout', ({ owner, workspace, entry, payload }) => {
    if (owner.active === workspace) entry.browser?.layout(payload.bounds);
  });

  handle('browser-action', ({ owner, workspace, entry, payload }) => {
    if (owner.active === workspace) entry.browser?.navigate(payload.action, payload.url);
  });

  function credentialContext(owner, workspace, entry, expectedOrigin, requireVisible = true) {
    const browser = entry.browser;
    if (owner.active !== workspace || !browser || browser.contents.isDestroyed()
        || (requireVisible && !browser.visible)) {
      throw Error(requireVisible ? 'Otwórz widoczną stronę w przeglądarce.' : 'Otwórz stronę w przeglądarce.');
    }
    const origin = new URL(browser.contents.getURL());
    if (origin.protocol !== 'https:' || origin.username || origin.password) {
      throw Error('Poświadczenia można użyć tylko na stronie HTTPS.');
    }
    if (expectedOrigin !== undefined && (typeof expectedOrigin !== 'string' || origin.origin !== expectedOrigin)) {
      throw Error('Strona zmieniła się. Sprawdź adres i otwórz panel poświadczeń ponownie.');
    }
    return { browser, origin: origin.origin, profileId: browser.profileId };
  }

  handle('browser-credentials-get', ({ owner, workspace, entry, payload }) => {
    const { origin, profileId } = credentialContext(owner, workspace, entry, payload.origin, false);
    return { origin, credential: credentials.get(profileId, origin) };
  });

  handle('browser-credentials-save', ({ owner, workspace, entry, payload }) => {
    const { origin, profileId } = credentialContext(owner, workspace, entry, payload.origin);
    return credentials.put(profileId, origin, payload.username, payload.password);
  });

  handle('browser-credentials-delete', ({ owner, workspace, entry, payload }) => {
    const { origin, profileId } = credentialContext(owner, workspace, entry, payload.origin);
    return credentials.remove(profileId, origin);
  });

  handle('browser-credentials-fill', async ({ owner, workspace, entry, payload }) => {
    const { browser, origin, profileId } = credentialContext(owner, workspace, entry);
    if (payload.origin !== origin) return { filled: false, stopped: 'origin-changed' };
    const credential = credentials.load()[credentials.key(profileId, origin)];
    if (!credential) throw Error('Brak zapisanego poświadczenia dla tej strony.');
    const pageOrigin = origin;
    const username = credential.username;
    const password = credential.password;
    const result = await browser.contents.executeJavaScriptInIsolatedWorld(1002, [{
      code: `(() => {
        if (location.origin !== ${JSON.stringify(pageOrigin)}) return { filled: false, stopped: 'origin-changed' };
        const visible = el => el.getClientRects().length > 0 && !el.disabled;
        const fields = [...document.querySelectorAll('input')].filter(visible);
        const otp = el => el.autocomplete === 'one-time-code'
          || /otp|one.?time|verification|verify.?code|mfa|passcode|(^|[_-])code($|[_-])/i.test(el.name + ' ' + el.id);
        if (fields.some(otp)) return { filled: false, stopped: 'mfa' };
        const passwordFields = fields.filter(el => el.type === 'password'
          && el.autocomplete !== 'new-password' && !el.readOnly);
        if (passwordFields.length > 1) return { filled: false, stopped: 'ambiguous' };
        const passwordField = passwordFields[0];
        const userFields = fields.filter(el => !el.readOnly && (el.type === 'email' || el.autocomplete === 'username'
          || /user|login|email|identifier/i.test(el.name + ' ' + el.id + ' ' + el.autocomplete)));
        const userField = userFields.length === 1 ? userFields[0] : null;
        const setValue = (el, value) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        let filled = false;
        if (userField && ${JSON.stringify(username)} && userField.type !== 'password') {
          setValue(userField, ${JSON.stringify(username)}); filled = true;
        }
        if (passwordField) { setValue(passwordField, ${JSON.stringify(password)}); filled = true; }
        return { filled };
      })()`
    }]);
    if (owner.active !== workspace || entry.browser !== browser || new URL(browser.contents.getURL()).origin !== origin) {
      return { filled: false, stopped: 'origin-changed' };
    }
    return result;
  });

  handle('browser-close', ({ entry }) => {
    entry.browser?.dispose();
    entry.browser = null;
  });

  handle('capture', async context => {
    const { owner, workspace, entry } = context;
    if (owner.active !== workspace || !entry.browser) throw Error('Otwórz widoczną stronę.');
    if (entry.captureInProgress) throw Error('Przechwytywanie jest już w toku.');
    const browser = entry.browser;
    const id = chatIdFor(context.payload);
    const existing = entry.chats.get(id);
    if (existing?.switching) throw Error('Trwa zmiana dostawcy lub modelu.');
    if (!existing && context.payload.chatId !== undefined) throw Error('Brak aktywnego czatu.');
    entry.captureInProgress = true;
    try {
      const attachment = await browser.capture();
      if (existing && entry.chats.get(id) !== existing) throw Error('Czat został zamknięty.');
      if (owner.active !== workspace || entry.browser !== browser || entry.disposed) throw Error('Widok strony został zamknięty.');
      const chat = await ensureChat(context);
      if (chat.disposed || owner.active !== workspace || entry.browser !== browser || entry.disposed) {
        throw Error('Widok strony lub czat został zamknięty.');
      }
      chat.attach(attachment);
      chat.connect().catch(() => {});
      return chat.snapshot(true);
    } finally { entry.captureInProgress = false; }
  });

  app.on('before-quit', () => {
    for (const owner of owners.values()) {
      for (const entry of owner.entries.values()) disposeEntry(entry);
      owner.entries.clear();
    }
  });

  return window => owners.get(window.webContents.id);
}

module.exports = { registerWorkspaceTools };
