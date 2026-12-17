'use strict';
/* global window, document, ResizeObserver */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// The HUD has different row heights in Signal and Tron. Electron places
// the native macOS buttons in window coordinates, outside the CSS layout.
if (process.platform === 'darwin') {
  window.addEventListener('DOMContentLoaded', () => {
    const header = document.querySelector('.top-hud');
    if (!header) return;
    let previous;
    const align = () => {
      const row = header.getBoundingClientRect();
      const center = row.top + row.height / 2;
      if (center !== previous && center > 0) {
        previous = center;
        ipcRenderer.send('window:align-controls', center);
      }
    };
    new ResizeObserver(align).observe(header);
    align();
  }, { once: true });
}

contextBridge.exposeInMainWorld('appApi', Object.freeze({
  hudReady: () => ipcRenderer.send('window:hud-ready'),
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  // confirmed=true: renderer potwierdził już zamykanie (dialog/⌘Q z procesami),
  // więc before-quit nie pyta ponownie.
  quit: (confirmed) => ipcRenderer.send('app:request-quit', { confirmed }),
  onCloseTerminal: (callback) => subscribe('app:close-terminal', callback)
}));

contextBridge.exposeInMainWorld('subscriptionUsageApi', Object.freeze({
  read: provider => ipcRenderer.invoke('subscription-usage:read', provider)
}));

function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    throw new TypeError('IPC event callback must be a function.');
  }

  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('terminalApi', Object.freeze({
  changeDirectory: (sessionId, directoryPath) => ipcRenderer.invoke('terminal:change-directory', { sessionId, directoryPath }),
  openLink: (url) => ipcRenderer.invoke('terminal:open-link', { url }),
  start: (sessionId, dimensions) => ipcRenderer.invoke('terminal:start', { sessionId, ...dimensions }),
  write: (sessionId, data) => ipcRenderer.send('terminal:write', { sessionId, data }),
  resize: (sessionId, cols, rows) => ipcRenderer.send('terminal:resize', { sessionId, cols, rows }),
  close: (sessionId) => ipcRenderer.send('terminal:close', { sessionId }),
  setActive: (sessionId) => ipcRenderer.send('terminal:set-active', { sessionId }),
  reportCwd: (sessionId, cwd) => ipcRenderer.send('terminal:report-cwd', { sessionId, cwd }),
  onData: (callback) => subscribe('terminal:data', callback),
  onMetadata: (callback) => subscribe('terminal:metadata', callback),
  onExit: (callback) => subscribe('terminal:exit', callback),
  reportSmokeResult: (ok, details = null) => ipcRenderer.send('terminal:smoke-result', {
    ok: ok === true,
    details: details && typeof details === 'object' ? details : null
  })
}));

// OSC 52 writes go through main rather than navigator.clipboard: the browser
// API needs transient user activation, and an escape sequence arriving from
// the pty is by definition not one. See src/renderer/osc52-clipboard.js.
contextBridge.exposeInMainWorld('clipboardApi', Object.freeze({
  write: (text) => ipcRenderer.invoke('clipboard:write', { text }),
  saveImage: () => ipcRenderer.invoke('clipboard:save-image')
}));

contextBridge.exposeInMainWorld('sshApi', Object.freeze({
  listHosts: () => ipcRenderer.invoke('ssh:list-hosts')
}));

// Live Herdr agents of this app's own profile. Resolves to an array of
// { name, agent, status, cwd, paneId, workspaceId } — [] when the server
// answered with no agents — and rejects when the server cannot be read
// (message prefixed `herdr_unavailable:` or `herdr_read_failed:`).
if (process.platform === 'darwin') {
  contextBridge.exposeInMainWorld('herdrSessions', Object.freeze({
    async list() {
      const result = await ipcRenderer.invoke('herdr-sessions:list');
      if (result.error) throw new Error(result.error);
      return result.agents;
    }
  }));
}

if (process.platform === 'darwin') {
  contextBridge.exposeInMainWorld('windowsTasksApi', Object.freeze({
    listTargets: () => ipcRenderer.invoke('windows-tasks:listTargets'),
    create: input => ipcRenderer.invoke('windows-tasks:create', input),
    list: () => ipcRenderer.invoke('windows-tasks:list'),
    get: id => ipcRenderer.invoke('windows-tasks:get', id),
    acknowledge: id => ipcRenderer.invoke('windows-tasks:acknowledge', id)
  }));
}

contextBridge.exposeInMainWorld('monitoringApi', Object.freeze({
  start: () => ipcRenderer.invoke('monitoring:start'),
  stop: () => ipcRenderer.send('monitoring:stop'),
  onData: (callback) => subscribe('monitoring:data', callback)
}));

contextBridge.exposeInMainWorld('gitApi', Object.freeze({
  status: sessionId => ipcRenderer.invoke('git:status', { sessionId }),
  diff: (sessionId, file, cached) => ipcRenderer.invoke('git:diff', { sessionId, file, cached }),
  stage: (sessionId, file) => ipcRenderer.invoke('git:stage', { sessionId, file }),
  unstage: (sessionId, file) => ipcRenderer.invoke('git:unstage', { sessionId, file }),
  commitPreview: sessionId => ipcRenderer.invoke('git:commit-preview', { sessionId }),
  commit: (sessionId, message) => ipcRenderer.invoke('git:commit', { sessionId, message }),
  remote: sessionId => ipcRenderer.invoke('git:remote', { sessionId }),
  remoteStatus: (sessionId, path) => ipcRenderer.invoke('git:remote-status', { sessionId, path }),
  remoteDiff: (sessionId, path, file, cached) => ipcRenderer.invoke('git:remote-diff', { sessionId, path, file, cached }),
  syncPreview: sessionId => ipcRenderer.invoke('git:sync-preview', { sessionId }),
  fetch: sessionId => ipcRenderer.invoke('git:fetch', { sessionId }),
  pull: (sessionId, expected) => ipcRenderer.invoke('git:pull', { sessionId, expected }),
  push: (sessionId, expected) => ipcRenderer.invoke('git:push', { sessionId, expected })
}));

contextBridge.exposeInMainWorld('searchApi', Object.freeze({
  project: (sessionId, query, options = {}) => ipcRenderer.invoke('search:project', {
    sessionId, query,
    caseSensitive: options.caseSensitive === true,
    wholeWord: options.wholeWord === true,
    regex: options.regex === true
  }),
  preview: (sessionId, id, file) => ipcRenderer.invoke('search:preview', { sessionId, id, file }),
  cancel: () => ipcRenderer.invoke('search:cancel')
}));

contextBridge.exposeInMainWorld('filesApi', Object.freeze({
  list: (sessionId, directoryPath = null, showHidden = false) => (
    ipcRenderer.invoke('files:list', { sessionId, directoryPath, showHidden: showHidden === true })
  ),
  listRemote: (sessionId, directoryPath = null, showHidden = false, expectedAlias = null) =>
    ipcRenderer.invoke('files:list-remote', { sessionId, directoryPath, showHidden, expectedAlias }),
  onChanged: (callback) => subscribe('files:changed', callback),
  stopWatching: () => ipcRenderer.send('files:unwatch'),
  preview: (filePath) => ipcRenderer.invoke('files:preview', { filePath }),
  open: (filePath) => ipcRenderer.invoke('files:open', { filePath }),
  reveal: (filePath) => ipcRenderer.invoke('files:reveal', { filePath }),
  rename: (filePath, name) => ipcRenderer.invoke('files:rename', { filePath, name }),
  trash: (filePaths) => ipcRenderer.invoke('files:trash', { filePaths }),
  transfer: (filePaths, destination, mode) => ipcRenderer.invoke('files:transfer', { filePaths, destination, mode }),
  makeDirectory: (parentPath, name) => ipcRenderer.invoke('files:mkdir', { parentPath, name }),
  chooseDirectory: (defaultPath = null) => ipcRenderer.invoke('files:choose-directory', { defaultPath }),
  confirm: (options) => ipcRenderer.invoke('files:confirm', options),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  pathForDropSupported: typeof webUtils?.getPathForFile === 'function'
}));

// Launcher „Obszary robocze” — patrz src/main/workspace-projects.js.
contextBridge.exposeInMainWorld('projectsApi', Object.freeze({
  defaultLocation: () => ipcRenderer.invoke('workspace-projects:default-location'),
  chooseDirectory: (options = {}) => ipcRenderer.invoke('workspace-projects:choose-directory', options),
  inspect: (input = {}) => ipcRenderer.invoke('workspace-projects:inspect', input),
  create: (input = {}) => ipcRenderer.invoke('workspace-projects:create', input),
  clone: (input = {}) => ipcRenderer.invoke('workspace-projects:clone', input)
}));

contextBridge.exposeInMainWorld('themesApi', Object.freeze({
  listCustom: () => ipcRenderer.invoke('themes:list-custom')
}));

contextBridge.exposeInMainWorld('settingsApi', Object.freeze({
  get: () => ipcRenderer.invoke('settings:get'),
  update: (patch) => ipcRenderer.invoke('settings:update', patch),
  listModels: (provider) => ipcRenderer.invoke('settings:list-models', { provider }),
  testProvider: (provider) => ipcRenderer.invoke('settings:test-provider', { provider })
}));

// Electron has every OS-level feature — see src/renderer/web-preload.js's
// version of this same global for what the web preview has to fall back to
// instead (and file-browser.js for how it adapts its UI on these flags).
// `platform` is process.platform verbatim ('darwin' | 'linux' | 'win32') —
// src/renderer/platform-utils.js reads it to decide the primary shortcut
// modifier (⌘ vs Ctrl) and which glyphs to show.
contextBridge.exposeInMainWorld('edexCapabilities', Object.freeze({
  trash: true,
  reveal: true,
  openFile: true,
  nativeDialogs: true,
  // Agent permission injection lives in the zsh integration, which only the
  // macOS Electron build installs (see src/main/zsh-navigation.js).
  agentPermissions: process.platform === 'darwin',
  // Remote Git over SSH reads the session's own `ssh <alias>` process, which
  // only the macOS Electron build can inspect.
  gitRemote: process.platform === 'darwin',
  platform: process.platform
}));

const workspaceInvoke = (channel, workspace, payload = {}) => (
  ipcRenderer.invoke('workspace-tools:' + channel, { workspace, ...payload })
);

contextBridge.exposeInMainWorld('workspaceToolsApi', Object.freeze({
  select: (workspace, ids) => workspaceInvoke('select', workspace, { ids }),
  listProviders: (workspace, refresh = false) => workspaceInvoke('providers-list', workspace, { refresh }),
  listProviderSettings: workspace => workspaceInvoke('providers-settings', workspace),
  enableProvider: (workspace, providerId, enabled) => workspaceInvoke('provider-enable', workspace, { providerId, enabled }),
  saveProviderApiKey: (workspace, providerId, apiKey) => workspaceInvoke('provider-api-key', workspace, { providerId, apiKey }),
  openChat: (workspace, sessionId, { providerId, model, chatId, conversationId } = {}) => (
    workspaceInvoke('chat-open', workspace, { sessionId, providerId, model, chatId, conversationId })
  ),
  listConversations: (workspace, sessionId, providerId, chatId) => (
    workspaceInvoke('conversation-list', workspace, { sessionId, providerId, chatId })
  ),
  resumeConversation: (workspace, sessionId, chatId, providerId, conversationId) => (
    workspaceInvoke('conversation-resume', workspace, { sessionId, chatId, providerId, conversationId })
  ),
  suspendChat: (workspace, chatId) => workspaceInvoke('chat-suspend', workspace, { chatId }),
  resumeChatHandoff: (workspace, chatId, handoffToken, terminalSessionId = null) => (
    workspaceInvoke('chat-resume-handoff', workspace, { chatId, handoffToken, terminalSessionId })
  ),
  switchChat: (workspace, { chatId, providerId, model }) => (
    workspaceInvoke('chat-switch', workspace, { chatId, providerId, model })
  ),
  closeChat: (workspace, chatId) => workspaceInvoke('chat-close', workspace, { chatId }),
  submit: (workspace, text, attachmentId, chatId, effort = null) => (
    workspaceInvoke('chat-submit', workspace, { text, attachmentId, chatId, effort })
  ),
  attachFile: (workspace, sessionId, file, chatId) => (
    workspaceInvoke('chat-attach-file', workspace, { sessionId, file, chatId })
  ),
  cancel: (workspace, chatId) => workspaceInvoke('chat-cancel', workspace, { chatId }),
  decide: (workspace, key, allow, chatId) => workspaceInvoke('chat-decide', workspace, { key, allow, chatId }),
  removeAttachment: (workspace, id, chatId) => workspaceInvoke('chat-remove', workspace, { id, chatId }),
  setPanelShortcuts: (workspace, bindings) => workspaceInvoke('panel-shortcuts', workspace, { bindings }),
  onPanelShortcut: callback => subscribe('workspace-panel-shortcut', callback),
  layoutOpenBot: (workspace, bounds, reload) => workspaceInvoke('openbot-layout', workspace, { bounds, reload }),
  focusOpenBot: workspace => workspaceInvoke('openbot-focus', workspace, {}),
  onOpenBotFocus: callback => subscribe('openbot-focus', callback),
  onOpenBotError: callback => subscribe('openbot-load-error', callback),
  openBrowser: (workspace, profileId, saved) => workspaceInvoke('browser-open', workspace, { profileId, saved }),
  closeBrowser: workspace => workspaceInvoke('browser-close', workspace),
  layoutBrowser: (workspace, bounds) => workspaceInvoke('browser-layout', workspace, { bounds }),
  controlBrowser: (workspace, action, url) => workspaceInvoke('browser-action', workspace, { action, url }),
  getBrowserCredential: (workspace, origin) => workspaceInvoke('browser-credentials-get', workspace, { origin }),
  saveBrowserCredential: (workspace, origin, username, password) => workspaceInvoke('browser-credentials-save', workspace, { origin, username, password }),
  fillBrowserCredential: (workspace, origin) => workspaceInvoke('browser-credentials-fill', workspace, { origin }),
  deleteBrowserCredential: (workspace, origin) => workspaceInvoke('browser-credentials-delete', workspace, { origin }),
  capture: (workspace, sessionId, chatId) => workspaceInvoke('capture', workspace, { sessionId, chatId }),
  onOpenUrl: callback => subscribe('browser:open-url', callback),
  onEvent: callback => subscribe('workspace-tools:event', callback)
}));
