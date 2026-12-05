'use strict';

const fs = require('node:fs/promises');
const { app, BrowserWindow, ipcMain } = require('electron');
const { CodexChat } = require('./codex-chat');
const { ClaudeChat } = require('./claude-chat');
const { AgyChat } = require('./agy-chat');
const { WorkspaceProviders, PROVIDERS, MODEL_ID } = require('./workspace-providers');
const { WorkspaceBrowser } = require('./workspace-browser');

const chatTypes = Object.freeze({ codex: CodexChat, claude: ClaudeChat, agy: AgyChat });
const VALID_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function chatIdFor(payload) {
  const id = payload.chatId === undefined ? 'default' : payload.chatId;
  if (typeof id !== 'string' || !VALID_ID.test(id)) throw Error('Nieprawidłowy identyfikator czatu.');
  return id;
}

function registerWorkspaceTools({ requireTrustedSender, activeProjectCwd, launch, launchAgent, providers, configStore }) {
  const owners = new Map();
  const enabledProviders = new Set(configStore?.get().chatProviders || ['codex']);
  const version = app.getVersion();
  const registry = providers || new WorkspaceProviders({ version, launchCodex: launch });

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
      owner.entries.get(owner.active)?.browser?.layout(null);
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
    if (enabled && !provider.installed) throw Error('Najpierw zainstaluj lokalne CLI dostawcy.');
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

  function validateChoice(providerId, model) {
    if (typeof providerId !== 'string' || !Object.hasOwn(chatTypes, providerId)) throw Error('Nieznany dostawca czatu.');
    if (model !== null && (typeof model !== 'string' || !MODEL_ID.test(model))) throw Error('Nieprawidłowy identyfikator modelu.');
    if (!enabledProviders.has(providerId)) throw Error('Włącz dostawcę czatu w tym workspace.');
  }

  async function checkProvider(providerId, model) {
    const provider = await registry.inspect(providerId);
    if (!provider.installed) throw Error('Nie znaleziono lokalnego CLI dostawcy.');
    if (provider.status === 'login-required') throw Error('Zaloguj się do lokalnego CLI dostawcy.');
    if (provider.status !== 'ready') throw Error('Lokalne CLI dostawcy jest obecnie niedostępne.');
    if (model && !provider.models.some(candidate => candidate.id === model)) {
      throw Error('Wybrany model nie jest dostępny w lokalnym CLI.');
    }
  }

  function assertCurrent({ entry, workspace, owner }, chatId, slot) {
    if (entry.disposed || entry.chats.get(chatId) !== slot) throw Error('Czat został zamknięty.');
    if (workspace !== owner.active) throw Error('Workspace został przełączony.');
  }

  function createChat(slot, { cwd, chatId, providerId, model, send }) {
    const Chat = chatTypes[providerId];
    const chat = new Chat({
      cwd, chatId, model,
      publish: value => { if (slot.chat === chat) send('chat', value); },
      tempRoot: app.getPath('temp'), version, launch: providerId === 'codex' ? launch : launchAgent
    });
    return chat;
  }

  async function ensureChat(context) {
    const { entry, payload, event, send } = context;
    const chatId = chatIdFor(payload);
    const existing = entry.chats.get(chatId);
    const providerId = payload.providerId === undefined ? existing?.providerId || 'codex' : payload.providerId;
    const model = payload.model === undefined ? existing?.model ?? null : payload.model;
    validateChoice(providerId, model);
    if (existing) {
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

  handle('chat-switch', async context => {
    const { entry, payload, send } = context;
    const chatId = chatIdFor(payload);
    const { providerId, model } = payload;
    const slot = entry.chats.get(chatId);
    assertCurrent(context, chatId, slot);
    validateChoice(providerId, model);
    if (!slot) return null;
    const previous = slot.chat;
    if (slot.opening || slot.switching || entry.captureInProgress || !previous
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
    disposeSlot(entry.chats.get(id));
    entry.chats.delete(id);
  });

  for (const [name, action] of [
    ['submit', (chat, data) => chat.submit(data.text, data.attachmentId)],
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

  handle('browser-open', ({ window, owner, workspace, entry, send }) => {
    if (owner.active !== workspace) throw Error('Workspace został przełączony.');
    if (!entry.browser) {
      entry.browser = new WorkspaceBrowser(window, value => send('browser', value), () => send('address-focus'));
    }
    entry.browser.update();
  });

  handle('browser-layout', ({ owner, workspace, entry, payload }) => {
    if (owner.active === workspace) entry.browser?.layout(payload.bounds);
  });

  handle('browser-action', ({ owner, workspace, entry, payload }) => {
    if (owner.active === workspace) entry.browser?.navigate(payload.action, payload.url);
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
