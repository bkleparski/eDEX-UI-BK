'use strict';

// Electron logs rejected IPC calls to stderr. A launcher may close its end
// of the log pipe while the application and renderer are still running.
for (const stream of [process.stdout, process.stderr]) {
  stream?.on('error', error => {
    if (error.code !== 'EPIPE') throw error;
  });
}

const { sanitizePtyEnv } = require('./main/pty-env');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createZshNavigation, applyAgentNavigationUpdate } = require('./main/zsh-navigation');
const { fullVersion } = require('./main/app-version');
const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const url = require('node:url');
const pty = require('node-pty');
const { AssistantService } = require('./main/assistant/assistant-service');
const { LMStudioProvider } = require('./main/assistant/lmstudio-provider');
const browserGrants = require('./main/browser-grants');
const { LocalCliBridge } = require('./main/assistant/local-cli-bridge');
const { OllamaProvider } = require('./main/assistant/ollama-provider');
const { configureCloudProviders, requireConfiguredCloudProvider } = require('./main/assistant/orchestration');
const { ProviderRegistry } = require('./main/assistant/provider-registry');
const { saveClipboardImage } = require('./main/clipboard-image');
const { ConfigStore } = require('./main/config-store');
const {
  IMAGE_PREVIEW_MAX_BYTES, validDirectoryPath, validEntryPaths, validEntryName, pathExists,
  transferEntries, createImagePreviewCache, previewImageFile, listDirectoryFiles, listTerminalFiles
} = require('./main/files-operations');
const { safeLabel } = require('./main/format-utils');
const { createHerdrSessionsReader, herdrExecutable } = require('./main/herdr-sessions');
const { MONITOR_INTERVAL_MS, createMonitoringSession, collectMonitoringSample } = require('./main/monitoring');
const { listSshHosts } = require('./main/ssh-hosts');
const {
  collectTerminalMetadata, defaultShell, defaultStartupCwd, shellDisplayName, shellSpawnArgs, win32ShellArgs,
  reportTerminalCwd, readHerdrWorkerMetadata
} = require('./main/terminal-metadata');
const { BACKGROUND_CONCURRENCY, mapWithConcurrency, selectBackgroundSessions } = require('./main/metadata-scheduler');
const { installApplicationMenu } = require('./main/app-menu');
const { ensureThemesDirectory, readCustomThemes } = require('./main/themes');
const { createWorkspaceProjects } = require('./main/workspace-projects');
const { registerWorkspaceTools } = require('./main/workspace-tools');
const { createClient: createWindowsTasksClient } = require('./main/windows-tasks/client');
const { installMicrophoneMenu } = require('./main/microphone-access');
const { createUsageReader, readAgyUsage, readCodexUsage, readOpenCodeUsage } = require('./main/subscription-usage');

const isSmokeTest = process.env.EDEX_SMOKE_TEST === '1';
// EDEX_VISUAL_TEST: '1' = pełny test wizualny; 'compare' / 'update-golden' =
// golden computed-style Trona (src/main/e2e/tron-golden.js), bez interakcji.
const visualTestMode = process.env.EDEX_VISUAL_TEST;
const isTronGoldenTest = ['compare', 'update-golden'].includes(visualTestMode);
const isVisualTest = visualTestMode === '1' || isTronGoldenTest;
const forceOfflineTest = process.env.EDEX_FORCE_OFFLINE_TEST === '1';
const isFilesTest = process.env.EDEX_FILES_TEST === '1';
const isPanesTest = process.env.EDEX_PANES_TEST === '1';
const isShortcutsTest = process.env.EDEX_SHORTCUTS_TEST === '1';
const isStorageTest = ['1', 'verify'].includes(process.env.EDEX_STORAGE_TEST);
const isWorkspaceToolsTest = process.env.EDEX_WORKSPACE_TOOLS_TEST === '1';
const isWorkspacesTest = process.env.EDEX_WORKSPACES_TEST === '1';
const isAutomatedTest = isWorkspaceToolsTest || isWorkspacesTest || isSmokeTest || isVisualTest || isFilesTest || isPanesTest || isShortcutsTest || isStorageTest;
const visualTestWidth = Math.max(960, Number.parseInt(process.env.EDEX_VISUAL_WIDTH, 10) || 1440);
const visualTestHeight = Math.max(640, Number.parseInt(process.env.EDEX_VISUAL_HEIGHT, 10) || 900);
const minimumVisualTerminalWidthWithFilesPanel = visualTestWidth < 1200 ? 260 : 350;
const minimumVisualFileListHeight = visualTestHeight < 700 ? 24 : 30;
const visualBrowserRoot = path.join('/private/tmp', 'edex-ui-bk-phase13-browser');
const filesTestRoot = path.join('/private/tmp', 'edex-ui-bk-files-test');
const visualBrowserChild = path.join(visualBrowserRoot, 'child');
const visualBrowserFile = path.join(visualBrowserRoot, "O'Brien phase 11.txt");
const visualBrowserImage = path.join(visualBrowserChild, 'preview.svg');
const visualBrowserLargeImage = path.join(visualBrowserChild, 'too-large.png');
const terminals = new Map();
const shellNavigation = new WeakMap();
const terminalMetadataSessions = new Map();
const herdrHandoffContexts = new Map();
const monitoringSessions = new Map();
const fileWatchers = new Map();
const fileWatcherCleanupRegistered = new WeakSet();
const FILE_WATCH_DEBOUNCE_MS = 200;
let configStore;
let providerRegistry;
let localCliBridge;
let smokeTimeout;
let gracefulShutdownStarted = false;

let workspaceTestOwner;
let workspaceTestCwd;

const TERMINAL_METADATA_INTERVAL_MS = 500;
// 24 pane na obszar (MAX_SESSIONS w rendererze), ale obszary przełączane
// zachowują żywe PTY — limit okna musi pomieścić kilka obszarów naraz.
// 99 to pełna przestrzeń identyfikatorów tty-[0-9]{2}.
const MAX_TERMINALS_PER_WINDOW = 99;
// Mirror of MAX_TEXT_BYTES in src/renderer/osc52-clipboard.js, re-checked on
// this side of the bridge because the payload came out of terminal output.
const CLIPBOARD_MAX_TEXT_LENGTH = 1024 * 1024;
// What the smoke test's OSC 52 sequence carries; the renderer emits the
// matching escape (see initializeTerminal). The user's real clipboard is
// saved before the run and put back when it finishes — a test has no
// business leaving its marker sitting in someone's paste buffer.
const SMOKE_CLIPBOARD_MARKER = 'EDEX_OSC52_OK';
let smokeClipboardBackup = '';
const THEMES_DIR_NAME = 'themes';
const IMAGE_PREVIEW_MAX_SOURCE_DIMENSION = 480;
const imagePreviewCache = createImagePreviewCache();
const execFileAsync = promisify(execFile);

function herdrProfileName() {
  return 'ebartnet-ui-' + createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 12);
}

const herdrWorkerIdentityPattern = /^[a-zA-Z0-9._:-]{1,256}$/;
const herdrHandoffIdentityPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function herdrWorkerStatus(senderId, terminalSessionId, storedContext = null, handoffToken = null, release = false) {
  if (process.platform !== 'darwin') return { managed: false };
  if (!handoffToken) return { managed: false };
  const handoff = herdrHandoffContexts.get(handoffToken);
  if (release) {
    if (handoff?.senderId === senderId) herdrHandoffContexts.delete(handoffToken);
    return { managed: false };
  }
  if (handoff && handoff.senderId !== senderId) return { managed: true, available: false };
  const terminalId = validSessionId(terminalSessionId);
  const state = terminalId ? terminalMetadataSessions.get(senderId)?.states.get(terminalId) : null;
  const observed = storedContext || handoff?.workerContext || state?.herdrWorkerContext || (state ? readHerdrWorkerMetadata(state) : {});
  if (!herdrWorkerIdentityPattern.test(observed.herdrPaneId || '')
      || !herdrWorkerIdentityPattern.test(observed.herdrWorkspaceId || '')) {
    return handoff ? { managed: true, available: false } : { managed: false };
  }
  if (observed.herdrHandoffToken !== handoffToken) {
    return { managed: true, available: false };
  }
  const workerContext = {
    herdrPaneId: observed.herdrPaneId,
    herdrWorkspaceId: observed.herdrWorkspaceId,
    ...(herdrWorkerIdentityPattern.test(observed.herdrMachineId || '') && { herdrMachineId: observed.herdrMachineId }),
    ...(typeof observed.herdrAgentName === 'string' && observed.herdrAgentName.length <= 32
      && /^[a-z][a-z0-9_-]*$/.test(observed.herdrAgentName) && { herdrAgentName: observed.herdrAgentName }),
    herdrHandoffToken: handoffToken
  };
  herdrHandoffContexts.set(handoffToken, { senderId, sessionId: terminalId || handoff?.sessionId || null, workerContext });
  const executable = herdrExecutable();
  if (!executable) return { managed: true, available: false, workerContext };
  try {
    const { stdout } = await execFileAsync(executable,
      ['--session', herdrProfileName(), 'agent', 'get', workerContext.herdrPaneId],
      { timeout: 3_000, maxBuffer: 32 * 1024, encoding: 'utf8' });
    const response = JSON.parse(stdout);
    const agent = response?.result?.agent || response?.agent;
    if (agent?.pane_id === workerContext.herdrPaneId && agent?.workspace_id === workerContext.herdrWorkspaceId) {
      return { managed: true, active: true, workerContext };
    }
    const code = response?.error?.code || response?.result?.error?.code;
    if (typeof code === 'string' && /(?:agent|pane|target)_not_found/.test(code)) {
      return { managed: true, active: false, workerContext };
    }
    return { managed: true, available: false, workerContext };
  } catch (error) {
    let response;
    try { response = JSON.parse(error?.stdout || ''); } catch { /* No structured result is available. */ }
    const code = response?.error?.code || response?.result?.error?.code;
    if (typeof code === 'string' && /(?:agent|pane|target)_not_found/.test(code)) {
      return { managed: true, active: false, workerContext };
    }
    return { managed: true, available: false, workerContext };
  }
}

if (isAutomatedTest) {
  // A signed test copy must not interact with Chromium's real Keychain item.
  if (isWorkspaceToolsTest && process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');
  const testKind = isWorkspaceToolsTest ? 'workspace-tools' : isWorkspacesTest ? 'workspaces' : isStorageTest ? 'storage' : isSmokeTest ? 'smoke' : isFilesTest ? 'files' : 'visual';
  app.setPath('userData', path.join(os.tmpdir(), `edex-ui-bk-${testKind}-${process.pid}`));
  if (isStorageTest && process.env.EDEX_STORAGE_TEST === 'verify') {
    const testDirectory = process.env.EDEX_STORAGE_TEST_DIR;
    if (!testDirectory || !path.isAbsolute(testDirectory)) throw new Error('Missing OS storage test directory.');
    app.setPath('userData', testDirectory);
  }
}

function isTrustedSender(event) {
  const senderUrl = event.senderFrame?.url;
  if (typeof senderUrl !== 'string') return false;

  // fileURLToPath handles platform differences a raw pathname comparison does
  // not: on Windows the URL pathname is /C:/... with forward slashes while
  // path.join produces C:\... with backslashes, so the old string equality
  // rejected every renderer there.
  let senderPath;
  try {
    senderPath = url.fileURLToPath(senderUrl);
  } catch {
    return false;
  }
  const expectedPath = path.join(__dirname, 'renderer', 'index.html');
  return path.relative(senderPath, expectedPath) === '';
}

function requireTrustedSender(event) {
  if (!isTrustedSender(event)) {
    throw new Error('Rejected IPC request from an untrusted renderer.');
  }
}

function validSessionId(value) {
  return typeof value === 'string' && /^tty-[0-9]{2}$/.test(value) ? value : null;
}

function disposeTerminalMetadata(webContentsId) {
  const metadataSession = terminalMetadataSessions.get(webContentsId);
  if (!metadataSession) return;
  clearInterval(metadataSession.timer);
  terminalMetadataSessions.delete(webContentsId);
}

function disposeTerminal(webContentsId, sessionId = null) {
  const clientTerminals = terminals.get(webContentsId);
  if (!clientTerminals) return;
  const targets = sessionId
    ? [[sessionId, clientTerminals.get(sessionId)]]
    : [...clientTerminals.entries()];

  for (const [targetSessionId, terminal] of targets) {
    if (!terminal) continue;
    const state = terminalMetadataSessions.get(webContentsId)?.states.get(targetSessionId);
    rememberHerdrHandoffContext(webContentsId, targetSessionId,
      state?.herdrWorkerContext || (state ? readHerdrWorkerMetadata(state) : null));
    clientTerminals.delete(targetSessionId);
    shellNavigation.get(terminal)?.close();
    try {
      terminal.kill();
    } catch {
      // The shell may already have exited.
    }
  }

  if (clientTerminals.size === 0) {
    terminals.delete(webContentsId);
    disposeTerminalMetadata(webContentsId);
  }
}

async function pollTerminalMetadata(metadataSession, clientTerminals, sessionIds, concurrency) {
  const now = Date.now();
  const updates = (await mapWithConcurrency(sessionIds, concurrency, async (sessionId) => {
    const terminal = clientTerminals.get(sessionId);
    if (!terminal) return null;
    metadataSession.lastPolledAt.set(sessionId, now);
    try {
      let state = metadataSession.states.get(sessionId);
      if (!state) {
        state = { cwd: null, cwdCheckedAt: 0, commandStartedAt: null, commandName: null };
        metadataSession.states.set(sessionId, state);
      }
      const metadata = await collectTerminalMetadata(terminal, state, now);
      if (state.herdrHandoffToken && state.herdrWorkerContext?.herdrHandoffToken === state.herdrHandoffToken) {
        rememberHerdrHandoffContext(metadataSession.webContents.id, sessionId, state.herdrWorkerContext);
      }
      return { sessionId, ...metadata };
    } catch {
      return null;
    }
  })).filter(Boolean);
  if (updates.length > 0 && !metadataSession.webContents.isDestroyed()) {
    metadataSession.webContents.send('terminal:metadata', updates);
  }
}

function rememberHerdrHandoffContext(senderId, sessionId, workerContext) {
  const token = workerContext?.herdrHandoffToken;
  if (!token || !herdrHandoffIdentityPattern.test(token)) return;
  const existing = herdrHandoffContexts.get(token);
  if (existing?.senderId === senderId && existing.sessionId === sessionId) {
    herdrHandoffContexts.set(token, { senderId, sessionId, workerContext });
  }
}

// Aktywna sesja co tik (własny guard), sesje w tle osobno: round-robin,
// batch i ograniczona współbieżność - wolne lsof/ps tła nie blokuje aktywnej.
async function publishTerminalMetadata(webContentsId) {
  const metadataSession = terminalMetadataSessions.get(webContentsId);
  const clientTerminals = terminals.get(webContentsId);
  if (!metadataSession || !clientTerminals || metadataSession.webContents.isDestroyed()) return;
  const jobs = [];
  const activeId = metadataSession.activeSessionId;
  if (!metadataSession.activeInFlight && clientTerminals.has(activeId)) {
    metadataSession.activeInFlight = true;
    jobs.push(pollTerminalMetadata(metadataSession, clientTerminals, [activeId], 1)
      .finally(() => { metadataSession.activeInFlight = false; }));
  }
  if (!metadataSession.backgroundInFlight) {
    for (const id of metadataSession.lastPolledAt.keys()) {
      if (!clientTerminals.has(id)) metadataSession.lastPolledAt.delete(id);
    }
    const batch = selectBackgroundSessions([...clientTerminals.keys()], activeId, metadataSession.lastPolledAt, Date.now());
    if (batch.length > 0) {
      metadataSession.backgroundInFlight = true;
      jobs.push(pollTerminalMetadata(metadataSession, clientTerminals, batch, BACKGROUND_CONCURRENCY)
        .finally(() => { metadataSession.backgroundInFlight = false; }));
    }
  }
  await Promise.all(jobs);
}

function ensureTerminalMetadataSession(webContents, activeSessionId) {
  let metadataSession = terminalMetadataSessions.get(webContents.id);
  if (!metadataSession) {
    metadataSession = {
      webContents,
      activeSessionId,
      timer: null,
      activeInFlight: false,
      backgroundInFlight: false,
      lastPolledAt: new Map(),
      states: new Map()
    };
    terminalMetadataSessions.set(webContents.id, metadataSession);
    metadataSession.timer = setInterval(() => publishTerminalMetadata(webContents.id), TERMINAL_METADATA_INTERVAL_MS);
  }
  setTimeout(() => publishTerminalMetadata(webContents.id), 80);
  return metadataSession;
}

function imagePreviewData(buffer, mimeType) {
  try {
    const decoded = nativeImage.createFromBuffer(buffer);
    if (!decoded.isEmpty()) {
      const size = decoded.getSize();
      const scale = Math.min(1, IMAGE_PREVIEW_MAX_SOURCE_DIMENSION / Math.max(size.width, size.height));
      const preview = scale < 1
        ? decoded.resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
          quality: 'good'
        })
        : decoded;
      const previewSize = preview.getSize();
      return { dataUri: preview.toDataURL(), width: previewSize.width, height: previewSize.height };
    }
  } catch {
    // Chromium can still render supported image formats directly from a data URI.
  }
  return { dataUri: `data:${mimeType};base64,${buffer.toString('base64')}`, width: null, height: null };
}

async function publishMonitoringSample(webContentsId) {
  const session = monitoringSessions.get(webContentsId);
  if (!session || session.inFlight || session.webContents.isDestroyed()) return null;
  session.inFlight = true;
  try {
    const sample = await collectMonitoringSample(session);
    if (!session.webContents.isDestroyed()) session.webContents.send('monitoring:data', sample);
    return sample;
  } finally {
    session.inFlight = false;
  }
}

function disposeMonitoring(webContentsId) {
  const session = monitoringSessions.get(webContentsId);
  if (!session) return;
  clearInterval(session.timer);
  monitoringSessions.delete(webContentsId);
}

function registerMonitoringIpc() {
  ipcMain.handle('monitoring:start', async (event) => {
    requireTrustedSender(event);
    const webContentsId = event.sender.id;
    if (monitoringSessions.has(webContentsId)) return publishMonitoringSample(webContentsId);

    const session = { ...createMonitoringSession(), webContents: event.sender, timer: null };
    monitoringSessions.set(webContentsId, session);
    event.sender.once('destroyed', () => disposeMonitoring(webContentsId));

    const initialSample = await publishMonitoringSample(webContentsId);
    if (!monitoringSessions.has(webContentsId)) return initialSample;
    session.timer = setInterval(() => publishMonitoringSample(webContentsId), MONITOR_INTERVAL_MS);
    return initialSample;
  });

  ipcMain.on('monitoring:stop', (event) => {
    if (!isTrustedSender(event)) return;
    disposeMonitoring(event.sender.id);
  });
}

function registerTerminalIpc() {
  ipcMain.handle('terminal:open-link', async (event, payload = {}) => {
    requireTrustedSender(event);
    let target;
    try {
      target = new URL(payload.url);
    } catch {
      throw new Error('Invalid terminal link URL.');
    }
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Unsupported terminal link URL.');
    await shell.openExternal(target.href);
    return { opened: true };
  });

  ipcMain.handle('terminal:start', (event, options = {}) => {
    requireTrustedSender(event);
    const sessionId = validSessionId(options.sessionId);
    if (!sessionId) throw new Error('Invalid terminal session ID.');

    let clientTerminals = terminals.get(event.sender.id);
    if (!clientTerminals) {
      clientTerminals = new Map();
      terminals.set(event.sender.id, clientTerminals);
      event.sender.once('destroyed', () => disposeTerminal(event.sender.id));
    }

    if (clientTerminals.has(sessionId)) {
      return { started: true, sessionId };
    }

    if (clientTerminals.size >= MAX_TERMINALS_PER_WINDOW) throw new Error('Terminal session limit reached.');

    const cols = Number.isInteger(options.cols) ? Math.min(Math.max(options.cols, 2), 500) : 80;
    const rows = Number.isInteger(options.rows) ? Math.min(Math.max(options.rows, 1), 300) : 24;
    const shell = defaultShell();
    const resourcesRoot = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'resources');
    const assistantBinPath = path.join(resourcesRoot, 'bin');
    const osc7ScriptPath = path.join(resourcesRoot, 'shell-integration', 'osc7-prompt.ps1');
    const spawnArgs = process.platform === 'win32' ? win32ShellArgs(shell, osc7ScriptPath) : shellSpawnArgs();
    const requestedCwd = validDirectoryPath(options.cwd);
    let startupCwd = null;
    if (requestedCwd) {
      try {
        if (fs.statSync(requestedCwd).isDirectory()) startupCwd = requestedCwd;
      } catch {
        // Saved directory may have been deleted or unmounted; fall back cleanly.
      }
    }
    if (!startupCwd) startupCwd = workspaceTestCwd || defaultStartupCwd();
    const sender = event.sender;
    const browserSession = browserGrants.registerTerminal(sender.id, url => sender.send('browser:open-url', url));
    const agentConfig = configStore.get();
    const navigation = createZshNavigation(shell, resourcesRoot,
      process.platform === 'darwin' ? agentConfig.agentEnvironment : null,
      process.platform === 'darwin' ? agentConfig.agentPermissions : null);
    const herdrHandoffToken = typeof options.herdrHandoffToken === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.herdrHandoffToken)
      ? options.herdrHandoffToken : null;
    const spawnOptions = {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: startupCwd,
      env: {
        ...sanitizePtyEnv(process.env),
        EDEX_BROWSER_SESSION: browserSession,
        ...(process.platform !== 'win32' && { BROWSER: 'eb-open' }),
        SHELL: shell,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        ...(process.platform === 'darwin' && {
          EDEX_HERDR_SESSION: herdrProfileName(),
          EB_HERDR_HANDOFF_TOKEN: herdrHandoffToken || randomUUID(),
          PATH: assistantBinPath + path.delimiter + (process.env.PATH || '/usr/bin:/bin'),
          ...(!app.isPackaged && { EDEX_TASK_ELECTRON: process.execPath })
        }),
        ...localCliBridge?.environment(assistantBinPath),
        ...navigation?.env
      }
    };
    let terminal;
    try {
      terminal = pty.spawn(shell, spawnArgs, spawnOptions);
    } catch (error) {
      navigation?.close();
      browserGrants.unregisterTerminal(browserSession);
      throw error;
    }
    if (navigation) shellNavigation.set(terminal, navigation);

    clientTerminals.set(sessionId, terminal);
    ensureTerminalMetadataSession(event.sender, sessionId).states.set(sessionId, {
      cwd: startupCwd, startupCwd, cwdSource: null, cwdCheckedAt: 0, commandStartedAt: null, commandName: null, shellPath: shell, herdrMetadataFile: navigation?.herdrMetadataFile || null,
      ...(herdrHandoffToken && { herdrHandoffToken })
    });
    if (herdrHandoffToken) {
      herdrHandoffContexts.set(herdrHandoffToken, { senderId: sender.id, sessionId, workerContext: null });
    }

    terminal.onData((data) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('terminal:data', { sessionId, data });
      }
    });

    terminal.onExit(({ exitCode, signal }) => {
      const state = terminalMetadataSessions.get(event.sender.id)?.states.get(sessionId);
      rememberHerdrHandoffContext(event.sender.id, sessionId,
        state?.herdrWorkerContext || (state ? readHerdrWorkerMetadata(state) : null));
      navigation?.close();
      browserGrants.unregisterTerminal(browserSession);
      clientTerminals.delete(sessionId);
      const metadataSession = terminalMetadataSessions.get(event.sender.id);
      metadataSession?.states.delete(sessionId);
      if (metadataSession?.activeSessionId === sessionId) projectSearches.get(event.sender.id)?.cancel();
      if (clientTerminals.size === 0) {
        terminals.delete(event.sender.id);
        disposeTerminalMetadata(event.sender.id);
      }
      if (!event.sender.isDestroyed() && !gracefulShutdownStarted) {
        event.sender.send('terminal:exit', { sessionId, exitCode, signal });
      }
    });

    return { started: true, sessionId, pid: terminal.pid, shell, shellName: shellDisplayName(shell) };
  });

  ipcMain.handle('terminal:change-directory', async (event, payload = {}) => {
    requireTrustedSender(event);
    const sessionId = validSessionId(payload.sessionId);
    const destination = validDirectoryPath(payload.directoryPath);
    const metadata = terminalMetadataSessions.get(event.sender.id);
    if (!destination || sessionId !== metadata?.activeSessionId) return;
    const terminal = terminals.get(event.sender.id)?.get(sessionId);
    const state = metadata.states.get(sessionId);
    if (state && await shellNavigation.get(terminal)?.changeDirectory(destination)) {
      // Changing directory inside ZLE does not run the usual precmd/OSC 7 hook.
      state.cwdSource = null;
      state.cwdCheckedAt = 0;
    }
  });

  ipcMain.on('terminal:write', (event, payload) => {
    const sessionId = validSessionId(payload?.sessionId);
    const data = payload?.data;
    if (!isTrustedSender(event) || !sessionId || typeof data !== 'string' || data.length > 64 * 1024) return;
    terminals.get(event.sender.id)?.get(sessionId)?.write(data);
  });

  ipcMain.on('terminal:resize', (event, payload) => {
    const sessionId = validSessionId(payload?.sessionId);
    if (!isTrustedSender(event) || !sessionId || !Number.isInteger(payload.cols) || !Number.isInteger(payload.rows)) return;
    const cols = Math.min(Math.max(payload.cols, 2), 500);
    const rows = Math.min(Math.max(payload.rows, 1), 300);
    terminals.get(event.sender.id)?.get(sessionId)?.resize(cols, rows);
  });

  ipcMain.on('terminal:close', (event, payload) => {
    const sessionId = validSessionId(payload?.sessionId);
    if (!isTrustedSender(event) || !sessionId) return;
    const terminal = terminals.get(event.sender.id)?.get(sessionId);
    if (!terminal) return;
    try {
      terminal.kill();
    } catch {
      // The PTY may have exited between the renderer request and this handler.
    }
  });

  ipcMain.on('terminal:set-active', (event, payload) => {
    const sessionId = validSessionId(payload?.sessionId);
    if (!isTrustedSender(event) || !sessionId || !terminals.get(event.sender.id)?.has(sessionId)) return;
    const metadataSession = ensureTerminalMetadataSession(event.sender, sessionId);
    if (metadataSession.activeSessionId !== sessionId) projectSearches.get(event.sender.id)?.cancel();
    metadataSession.activeSessionId = sessionId;
  });

  // OSC 7 cwd reports (see osc7-cwd.js / terminal-metadata.js) — the
  // renderer already decoded the file:// URI, this just re-validates it as
  // untrusted text (it originated in terminal output) before it lands in
  // metadata state and out to renderTabLabel.
  ipcMain.on('terminal:report-cwd', (event, payload) => {
    const sessionId = validSessionId(payload?.sessionId);
    if (!isTrustedSender(event) || !sessionId || !terminals.get(event.sender.id)?.has(sessionId)) return;
    const state = terminalMetadataSessions.get(event.sender.id)?.states.get(sessionId);
    if (state) reportTerminalCwd(state, payload?.cwd);
  });

  // OSC 52 clipboard writes (see osc52-clipboard.js). The renderer decoded
  // and sanitised the payload, but it still originated in terminal output —
  // possibly several ssh hops away — so the size cap is re-applied here
  // rather than trusted. Goes through main because Electron's clipboard
  // needs no user gesture, unlike navigator.clipboard in the renderer, and
  // an OSC sequence never arrives during one.
  ipcMain.handle('clipboard:write', (event, payload = {}) => {
    requireTrustedSender(event);
    const text = payload?.text;
    if (typeof text !== 'string' || text.length === 0 || text.length > CLIPBOARD_MAX_TEXT_LENGTH) {
      return { status: 'rejected' };
    }
    clipboard.writeText(text);
    return { status: 'ok', bytes: Buffer.byteLength(text, 'utf8') };
  });

  // Saves an OS clipboard screenshot/image to a private 0700 temp folder so
  // Cmd+V / Ctrl+V inside the terminal pastes its shell-quoted file path.
  ipcMain.handle('clipboard:save-image', (event) => {
    requireTrustedSender(event);
    return saveClipboardImage({ clipboardImpl: clipboard, tempDir: os.tmpdir() });
  });

  ipcMain.handle('ssh:list-hosts', (event) => {
    requireTrustedSender(event);
    return { status: 'ok', hosts: listSshHosts() };
  });

  ipcMain.on('terminal:smoke-result', (event, result) => {
    if (!isSmokeTest) return;
    requireTrustedSender(event);
    clearTimeout(smokeTimeout);
    // The OSC 52 leg is checked here rather than in the renderer because the
    // renderer can only see that its IPC call resolved — whether the bytes
    // actually reached the OS clipboard is only observable on this side.
    const clipboardOk = clipboard.readText() === SMOKE_CLIPBOARD_MARKER;
    // An empty backup means there was no text to begin with — clear rather
    // than leaving an empty string sitting there as the clipboard's contents.
    if (smokeClipboardBackup) clipboard.writeText(smokeClipboardBackup);
    else clipboard.clear();
    const details = result?.details && typeof result.details === 'object'
      ? {
        stage: typeof result.details.stage === 'string' ? result.details.stage : null,
        reason: typeof result.details.reason === 'string' ? result.details.reason : null,
        smokeOutputTail: typeof result.details.smokeOutputTail === 'string' ? result.details.smokeOutputTail.slice(-400) : ''
      }
      : null;
    process.exitCode = result?.ok === true && clipboardOk ? 0 : 1;
    if (result?.ok === true && clipboardOk) {
      console.log('PTY smoke test passed: xterm renderer received output from /bin/zsh through node-pty.');
      console.log('OSC 52 smoke test passed: a clipboard escape from the pty reached the system clipboard.');
    } else if (result?.ok === true) {
      console.error('OSC 52 smoke test failed: the clipboard escape never reached the system clipboard.', details ? JSON.stringify(details) : '');
    } else {
      console.error('PTY smoke test failed.', details ? JSON.stringify(details) : '');
    }
    app.quit();
  });
}

// Read-only list of the Herdr agents running in this app's own profile.
// The renderer passes nothing: the profile comes from userData, so the only
// thing the channel can do is read `herdr agent list` (see
// src/main/herdr-sessions.js). An unreachable server rejects — [] means the
// server answered and has no agents.
function registerHerdrSessionsIpc() {
  const reader = createHerdrSessionsReader({ profile: herdrProfileName, resolveExecutable: herdrExecutable });
  ipcMain.handle('herdr-sessions:list', async (event) => {
    requireTrustedSender(event);
    try { return { agents: await reader.list() }; }
    catch (error) { return { error: error.message }; }
  });
}

function disposeFileWatcher(webContentsId) {
  const state = fileWatchers.get(webContentsId);
  if (!state) return;
  clearTimeout(state.debounceTimer);
  try {
    state.watcher?.close();
  } catch {
    // Watcher may already be in a broken/closed state — nothing more to clean up.
  }
  fileWatchers.delete(webContentsId);
}

// fs.watch (FSEvents on macOS) fires several events for a single file
// operation — this collapses a burst into one push, ~200ms after it settles.
function scheduleFileChangeNotification(webContentsId) {
  const state = fileWatchers.get(webContentsId);
  if (!state) return;
  clearTimeout(state.debounceTimer);
  state.debounceTimer = setTimeout(() => {
    if (!state.sender.isDestroyed()) state.sender.send('files:changed', { cwd: state.watchedPath });
  }, FILE_WATCH_DEBOUNCE_MS);
}

// Keeps at most one fs.watch per window, pointed at whatever directory
// files:list just resolved — swaps it (close old, open new) whenever that
// directory changes. Returns whether a live watcher now covers
// `directoryPath`; the renderer falls back to fast polling when it doesn't
// (EMFILE/ENOSPC, network shares, or a watcher that later reports an error —
// directory removed, permissions changed, etc).
function ensureFileWatcher(event, directoryPath) {
  const webContentsId = event.sender.id;
  const existing = fileWatchers.get(webContentsId);
  if (existing && existing.watchedPath === directoryPath && existing.watcher) return true;

  disposeFileWatcher(webContentsId);
  if (!fileWatcherCleanupRegistered.has(event.sender)) {
    fileWatcherCleanupRegistered.add(event.sender);
    event.sender.once('destroyed', () => disposeFileWatcher(webContentsId));
  }

  const state = { watchedPath: directoryPath, watcher: null, debounceTimer: null, sender: event.sender };
  try {
    state.watcher = fs.watch(directoryPath, { persistent: false }, () => {
      scheduleFileChangeNotification(webContentsId);
    });
    state.watcher.on('error', () => disposeFileWatcher(webContentsId));
    fileWatchers.set(webContentsId, state);
    return true;
  } catch {
    // EMFILE, ENOSPC, or a path fs.watch can't cover (some network mounts).
    return false;
  }
}

const gitStatus = require('./main/git-status');
const gitRemote = require('./main/git-status-remote');
const { createProjectSearch } = require('./main/project-search');
const { trustedProjectCwd } = require('./main/project-file-preview');
const projectSearches = new Map();

// Jedno wyszukiwanie na okno: nowe zapytanie zabija proces poprzedniego.
function projectSearchFor(sender) {
  const webContentsId = sender.id;
  let searcher = projectSearches.get(webContentsId);
  if (!searcher) {
    searcher = createProjectSearch();
    projectSearches.set(webContentsId, searcher);
    sender.once('destroyed', () => {
      searcher.cancel();
      projectSearches.delete(webContentsId);
    });
  }
  return searcher;
}

function sessionCwd(event, sessionId) {
  const id = validSessionId(sessionId);
  if (!id || !terminals.get(event.sender.id)?.has(id)) throw Error('Invalid terminal session ID.');
  const state = terminalMetadataSessions.get(event.sender.id)?.states.get(id);
  return state?.processCwd || state?.cwd;
}

function activeProjectCwd(event, sessionId) {
  const metadata = terminalMetadataSessions.get(event.sender.id);
  const terminal = terminals.get(event.sender.id)?.get(validSessionId(sessionId));
  if (!terminal || metadata?.activeSessionId !== sessionId) throw Error('Brak aktywnej sesji terminala.');
  return trustedProjectCwd(terminal, metadata.states.get(sessionId)?.startupCwd);
}

function registerFilesIpc() {
  ipcMain.handle('files:list-remote', async (event, payload = {}) => {
    requireTrustedSender(event);
    const id = validSessionId(payload.sessionId);
    const terminal = terminals.get(event.sender.id)?.get(id);
    if (!terminal) throw Error('Brak sesji terminala.');
    return require('./main/ssh-directory').listRemoteDirectory(
      terminal, payload.directoryPath, payload.showHidden === true, payload.expectedAlias
    );
  });
  ipcMain.handle('search:project', (event, payload = {}) => {
    requireTrustedSender(event);
    const cwd = activeProjectCwd(event, payload.sessionId);
    return projectSearchFor(event.sender).search(cwd, payload.query, payload, payload.sessionId);
  });
  ipcMain.handle('search:preview', (event, payload = {}) => {
    requireTrustedSender(event);
    const cwd = activeProjectCwd(event, payload.sessionId);
    return projectSearchFor(event.sender).preview(cwd, payload.sessionId, payload.id, payload.file);
  });
  ipcMain.handle('search:cancel', (event) => {
    requireTrustedSender(event);
    projectSearches.get(event.sender.id)?.cancel();
    return { status: 'ok' };
  });
  for (const method of ['status', 'diff']) {
    ipcMain.handle('git:' + method, (event, payload = {}) => {
      requireTrustedSender(event);
      return gitStatus[method](sessionCwd(event, payload.sessionId), payload.file, payload.cached);
    });
  }
  // Write operations stay inside the session's own repository; the message
  // travels as an argument, never through a shell.
  ipcMain.handle('git:stage', (event, payload = {}) => {
    requireTrustedSender(event);
    return gitStatus.stage(sessionCwd(event, payload.sessionId), payload.file);
  });
  ipcMain.handle('git:unstage', (event, payload = {}) => {
    requireTrustedSender(event);
    return gitStatus.unstage(sessionCwd(event, payload.sessionId), payload.file);
  });
  ipcMain.handle('git:commit-preview', (event, payload = {}) => {
    requireTrustedSender(event);
    return gitStatus.commitPreview(sessionCwd(event, payload.sessionId));
  });
  ipcMain.handle('git:commit', (event, payload = {}) => {
    requireTrustedSender(event);
    return gitStatus.commit(sessionCwd(event, payload.sessionId), payload.message);
  });
  for (const method of ['syncPreview', 'fetch', 'pull', 'push']) {
    ipcMain.handle('git:' + (method === 'syncPreview' ? 'sync-preview' : method), (event, payload = {}) => {
      requireTrustedSender(event);
      return gitStatus[method](sessionCwd(event, payload.sessionId), payload.expected);
    });
  }
  // The remote host always comes from the session's own `ssh <alias>` process;
  // the renderer only supplies the path inside that host.
  async function remoteAliasForSession(event, sessionId) {
    const id = validSessionId(sessionId);
    const terminal = id ? terminals.get(event.sender.id)?.get(id) : null;
    const result = await gitRemote.probe(terminal || null);
    if (!result.available) throw new Error(result.reason || 'Zdalny Source Control jest niedostępny.');
    return result.alias;
  }
  ipcMain.handle('git:remote', async (event, payload = {}) => {
    requireTrustedSender(event);
    const id = validSessionId(payload.sessionId);
    const terminal = id ? terminals.get(event.sender.id)?.get(id) : null;
    return gitRemote.probe(terminal || null);
  });
  ipcMain.handle('git:remote-status', async (event, payload = {}) => {
    requireTrustedSender(event);
    return gitRemote.remoteStatus(await remoteAliasForSession(event, payload.sessionId), payload.path);
  });
  ipcMain.handle('git:remote-diff', async (event, payload = {}) => {
    requireTrustedSender(event);
    return gitRemote.remoteDiff(await remoteAliasForSession(event, payload.sessionId), payload.path, payload.file, payload.cached);
  });
  ipcMain.handle('files:list', async (event, payload = {}) => {
    requireTrustedSender(event);
    const sessionId = validSessionId(payload.sessionId);
    const showHidden = payload.showHidden === true;
    if (!sessionId) throw new Error('Invalid terminal session ID.');
    let result;
    if (payload.directoryPath !== null && payload.directoryPath !== undefined) {
      const directoryPath = validDirectoryPath(payload.directoryPath);
      if (!directoryPath) {
        return { status: 'error', sessionId, cwd: null, parentPath: null, entries: [], totalCount: 0, truncated: false };
      }
      result = await listDirectoryFiles(directoryPath, sessionId, showHidden);
    } else {
      const terminal = terminals.get(event.sender.id)?.get(sessionId);
      if (!terminal) {
        return { status: 'error', sessionId, cwd: null, parentPath: null, entries: [], totalCount: 0, truncated: false };
      }
      const trackedCwd = terminalMetadataSessions.get(event.sender.id)?.states.get(sessionId)?.cwd;
      result = await listTerminalFiles(terminal, sessionId, showHidden, trackedCwd);
    }
    // Keep the watcher pointed at whatever directory this call just
    // resolved — swaps it when the caller has moved elsewhere, and reports
    // back whether a live watcher is actually covering it (the renderer
    // falls back to fast polling when it isn't).
    result.watching = result.status === 'ok' ? ensureFileWatcher(event, result.cwd) : false;
    return result;
  });

  ipcMain.on('files:unwatch', (event) => {
    if (!isTrustedSender(event)) return;
    disposeFileWatcher(event.sender.id);
  });

  ipcMain.handle('files:preview', async (event, payload = {}) => {
    requireTrustedSender(event);
    return previewImageFile(payload.filePath, imagePreviewCache, imagePreviewData);
  });

  ipcMain.handle('files:open', async (event, payload = {}) => {
    requireTrustedSender(event);
    const [target] = validEntryPaths(payload.filePath) || [];
    if (!target) throw new Error('Invalid file path.');
    const message = await shell.openPath(target);
    if (message) throw new Error(safeLabel(message, 'Could not open the file.', 160));
    return { status: 'ok' };
  });

  ipcMain.handle('files:reveal', async (event, payload = {}) => {
    requireTrustedSender(event);
    const [target] = validEntryPaths(payload.filePath) || [];
    if (!target) throw new Error('Invalid file path.');
    shell.showItemInFolder(target);
    return { status: 'ok' };
  });

  ipcMain.handle('files:rename', async (event, payload = {}) => {
    requireTrustedSender(event);
    const [target] = validEntryPaths(payload.filePath) || [];
    const name = validEntryName(payload.name);
    if (!target || !name) throw new Error('Invalid rename request.');
    const destination = path.join(path.dirname(target), name);
    if (destination === target) return { status: 'ok', target };
    if (await pathExists(destination)) throw new Error('A file with that name already exists.');
    await fs.promises.rename(target, destination);
    return { status: 'ok', target: destination };
  });

  ipcMain.handle('files:trash', async (event, payload = {}) => {
    requireTrustedSender(event);
    const targets = validEntryPaths(payload.filePaths);
    if (!targets) throw new Error('Invalid delete request.');
    const results = [];
    for (const target of targets) {
      try {
        await shell.trashItem(target);
        results.push({ path: target, status: 'ok' });
      } catch (error) {
        results.push({ path: target, status: 'error', reason: safeLabel(error.message, 'Could not move to Trash.', 160) });
      }
    }
    return { status: results.some((item) => item.status === 'error') ? 'partial' : 'ok', results };
  });

  ipcMain.handle('files:transfer', async (event, payload = {}) => {
    requireTrustedSender(event);
    const targets = validEntryPaths(payload.filePaths);
    const mode = payload.mode === 'copy' ? 'copy' : 'move';
    if (!targets) throw new Error('Invalid transfer request.');
    return transferEntries(targets, payload.destination, mode);
  });

  ipcMain.handle('files:mkdir', async (event, payload = {}) => {
    requireTrustedSender(event);
    const parent = validDirectoryPath(payload.parentPath);
    const name = validEntryName(payload.name);
    if (!parent || !name) throw new Error('Invalid folder request.');
    const destination = path.join(parent, name);
    if (await pathExists(destination)) throw new Error('That folder already exists.');
    await fs.promises.mkdir(destination);
    return { status: 'ok', target: destination };
  });

  ipcMain.handle('files:choose-directory', async (event, payload = {}) => {
    requireTrustedSender(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    const defaultPath = validDirectoryPath(payload.defaultPath);
    const result = await dialog.showOpenDialog(window, {
      title: 'Wybierz katalog docelowy',
      buttonLabel: 'Przenieś tutaj',
      properties: ['openDirectory', 'createDirectory'],
      ...(defaultPath ? { defaultPath } : {})
    });
    if (result.canceled || !result.filePaths.length) return { status: 'cancelled' };
    return { status: 'ok', directory: result.filePaths[0] };
  });

  ipcMain.handle('files:confirm', async (event, payload = {}) => {
    requireTrustedSender(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showMessageBox(window, {
      type: 'warning',
      buttons: ['Anuluj', safeLabel(payload.confirmLabel, 'Potwierdź', 40)],
      defaultId: 1,
      cancelId: 0,
      message: safeLabel(payload.message, 'Potwierdzić operację?', 200),
      detail: safeLabel(payload.detail, '', 400) || undefined
    });
    return { confirmed: result.response === 1 };
  });
}

// Launcher „Obszary robocze”: wybór folderu, nowy projekt i klonowanie.
// Wszystkie operacje na dysku są w src/main/workspace-projects.js; tutaj tylko
// natywne okno wyboru katalogu i sprawdzenie nadawcy IPC.
function registerWorkspaceProjectsIpc() {
  const projects = createWorkspaceProjects({ homedir: () => app.getPath('home') });
  ipcMain.handle('workspace-projects:default-location', async (event) => {
    requireTrustedSender(event);
    return projects.defaultLocation();
  });
  ipcMain.handle('workspace-projects:choose-directory', async (event, payload = {}) => {
    requireTrustedSender(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    const mode = payload.mode === 'location' ? 'location' : 'folder';
    const defaultPath = validDirectoryPath(payload.defaultPath) || (await projects.defaultLocation()).location;
    const result = await dialog.showOpenDialog(window, {
      title: mode === 'location' ? 'Wybierz lokalizację projektu' : 'Wybierz folder obszaru roboczego',
      buttonLabel: mode === 'location' ? 'Wybierz' : 'Otwórz',
      properties: mode === 'location' ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
      defaultPath
    });
    if (result.canceled || !result.filePaths.length) return { status: 'cancelled' };
    return { status: 'ok', directory: result.filePaths[0] };
  });
  ipcMain.handle('workspace-projects:inspect', async (event, payload = {}) => {
    requireTrustedSender(event);
    return projects.inspect(payload.root);
  });
  ipcMain.handle('workspace-projects:create', async (event, payload = {}) => {
    requireTrustedSender(event);
    return projects.create(payload);
  });
  ipcMain.handle('workspace-projects:clone', async (event, payload = {}) => {
    requireTrustedSender(event);
    return projects.clone(payload);
  });
}

function registerWindowsTasksIpc() {
  const client = createWindowsTasksClient({
    ...(isAutomatedTest && { directory: path.join(app.getPath('userData'), 'windows-tasks') })
  });
  for (const method of ['listTargets', 'create', 'list', 'get', 'acknowledge']) {
    ipcMain.handle('windows-tasks:' + method, (event, argument) => {
      requireTrustedSender(event);
      if (event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Żądanie zadania Windows musi pochodzić z głównej ramki aplikacji.');
      }
      return client[method](argument);
    });
  }
  client.wake().catch(error => console.error('Nie udało się wznowić zadań Windows:', error.message));
}

function themesDirectory() {
  return path.join(app.getPath('userData'), THEMES_DIR_NAME);
}

function registerThemesIpc() {
  ipcMain.handle('themes:list-custom', (event) => {
    requireTrustedSender(event);
    return readCustomThemes(themesDirectory());
  });
}

function registerSettingsIpc(usageReaders) {
  ipcMain.handle('settings:get', (event) => {
    requireTrustedSender(event);
    return configStore.getPublic();
  });

  ipcMain.handle('settings:update', (event, patch) => {
    requireTrustedSender(event);
    const updated = configStore.update(patch);
    // Every open terminal is updated on its own: one failing rename must not
    // leave the rest on the previous mode while the UI already shows the new one.
    const staleTerminals = (patch.agentEnvironment !== undefined || patch.agentPermissions !== undefined)
      ? applyAgentNavigationUpdate(
        [...terminals.values()].flatMap(sessions => [...sessions.values()].map(terminal => shellNavigation.get(terminal))),
        {
          environment: patch.agentEnvironment !== undefined ? updated.agentEnvironment : undefined,
          permissions: patch.agentPermissions !== undefined ? updated.agentPermissions : undefined
        })
      : 0;
    if (patch.secrets && Object.hasOwn(patch.secrets, 'openCodeGoApiKey')) {
      usageReaders.set('opencode', createUsageReader(() => readOpenCodeUsage(configStore.get().secrets.openCodeGoApiKey)));
    }
    configureCloudProviders(configStore, providerRegistry);
    return { ...updated, staleTerminals };
  });

  ipcMain.handle('settings:list-models', async (event, payload = {}) => {
    requireTrustedSender(event);
    const provider = payload.provider;
    const config = configureCloudProviders(configStore, providerRegistry);
    requireConfiguredCloudProvider(provider, config);
    return providerRegistry.listModels(provider);
  });

  ipcMain.handle('settings:test-provider', async (event, payload = {}) => {
    requireTrustedSender(event);
    const providerId = payload.provider;
    const config = configureCloudProviders(configStore, providerRegistry);
    requireConfiguredCloudProvider(providerId, config);
    const provider = providerRegistry.get(providerId);
    if (typeof provider.testConnection === 'function') return provider.testConnection();
    const models = await provider.listModels();
    return { ok: true, modelCount: models.length };
  });
}

function createWindow() {
  if (isFilesTest) {
    require('./main/e2e/files-test').setupFixtures({ filesTestRoot });
  }

  if (isVisualTest && !isTronGoldenTest) {
    require('./main/e2e/visual-test').setupFixtures({
      visualBrowserChild, visualBrowserRoot, visualBrowserFile, visualBrowserImage,
      visualBrowserLargeImage, IMAGE_PREVIEW_MAX_BYTES
    });
  }

  let backgroundColor = '#02080a';
  try {
    const { windowTheme } = configStore.get();
    if (windowTheme === 'light') backgroundColor = '#f2f2f5';
    if (windowTheme === 'dark') backgroundColor = '#0e0e11';
  } catch {
    // The UI can still open when OS secret storage is unavailable.
  }
  const window = new BrowserWindow({
    width: isVisualTest ? visualTestWidth : 1440,
    height: isVisualTest ? visualTestHeight : 900,
    minWidth: 960,
    minHeight: 640,
    center: true,
    frame: true,
    fullscreen: false,
    fullscreenable: true,
    resizable: true,
    // The inset traffic lights are a macOS convention (and trafficLightPosition
    // is a no-op everywhere else anyway) — Linux gets the platform's own
    // window chrome instead of an empty gap where the lights would be.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 27, y: 36 } } : {}),
    show: false,
    backgroundColor,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  if (isSmokeTest) require('./main/e2e/smoke-test').verifyLightStartup(window);

  // The HUD is local-only. Links use the validated terminal:open-link IPC.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);

  // Czerwony krzyzyk nie kończy aplikacji — ukrywa okno (standard macOS).
  // Dock wznawia je przez 'activate' z żywymi agentami; prawdziwe wyjście idzie
  // przez ⌘Q/menu.
  window.on('close', (event) => {
    if (!isAutomatedTest && !gracefulShutdownStarted) {
      event.preventDefault();
      window.hide();
    }
  });

  const firstPaint = new Promise(resolve => window.once('ready-to-show', resolve));
  const hudReady = new Promise(resolve => {
    window.webContents.ipc.on('window:hud-ready', event => {
      if (isTrustedSender(event)) resolve();
    });
  });
  const loading = window.loadFile(
    path.join(__dirname, 'renderer', 'index.html'),
    isAutomatedTest
      ? { query: { test: isWorkspaceToolsTest ? 'workspace-tools' : isWorkspacesTest ? 'workspaces' : isSmokeTest ? 'smoke' : isFilesTest ? 'files' : isPanesTest ? 'panes' : isShortcutsTest ? 'shortcuts' : 'visual' } }
      : undefined
  );

  if (!isAutomatedTest) {
    const updates = require('./main/release-updates');
    const postUpdate = updates.hasInstalledUpdateNotice(app);
    // Keep the normal boot animation. On the first launch after installation
    // the first visible frame must already contain the HUD behind the sheet.
    Promise.all([loading, firstPaint, postUpdate && hudReady]).then(async () => {
      if (window.isDestroyed()) return;
      window.show();
      await hudReady;
      if (window.isDestroyed() || process.platform !== 'darwin') return;
      const stopUpdates = updates.createReleaseUpdateController({
        app, dialog, browserWindow: window, spawn: require('node:child_process').spawn
      });
      if (stopUpdates) window.once('closed', stopUpdates);
    }).catch(() => {
      if (window.isDestroyed() || gracefulShutdownStarted) return;
      dialog.showErrorBox('EBARTNET-UI', 'Nie udało się wczytać interfejsu aplikacji.');
      window.close();
    });
  }

  if (isSmokeTest) {
    smokeClipboardBackup = clipboard.readText();
    smokeTimeout = require('./main/e2e/smoke-test').scheduleSmokeTimeout();
  }

  if (isTronGoldenTest) {
    require('./main/e2e/tron-golden').runTronGoldenTest(window, { mode: visualTestMode });
  } else if (isVisualTest) {
    require('./main/e2e/visual-test').runVisualTest(window, {
      visualBrowserRoot, visualBrowserChild, visualBrowserFile, visualBrowserImage,
      visualBrowserLargeImage, visualTestWidth, visualTestHeight,
      minimumVisualTerminalWidthWithFilesPanel, minimumVisualFileListHeight, forceOfflineTest
    });
  }

  if (isFilesTest) {
    require('./main/e2e/files-test').runFilesTest(window, { filesTestRoot });
  }

  if (isPanesTest) {
    require('./main/e2e/panes-test').runPanesTest(window, () => [...(terminals.get(window.webContents.id)?.values() || [])].map(pty => pty.pid));
  }

  if (isShortcutsTest) {
    require('./main/e2e/shortcuts-test').runShortcutsTest(window);
  }

  if (isWorkspaceToolsTest) {
    require('./main/e2e/workspace-tools-test').runWorkspaceToolsTest(window, workspaceTestOwner, workspaceTestCwd);
  }

  if (isWorkspacesTest) {
    require('./main/e2e/workspaces-test').runWorkspacesTest(window);
  }
}

// The npm package was renamed from `edex-ui-bk` to `ebartnet-ui`, which moves the
// Electron userData directory. Carry the existing configuration over once so the
// stored provider credentials survive the rename.
function migrateLegacyUserData() {
  if (isAutomatedTest) return;
  const currentPath = app.getPath('userData');
  const legacyPath = path.join(path.dirname(currentPath), 'edex-ui-bk');
  if (legacyPath === currentPath) return;
  const currentConfig = path.join(currentPath, 'config.json');
  const legacyConfig = path.join(legacyPath, 'config.json');
  if (!fs.existsSync(legacyConfig)) return;
  // Protect the retained legacy copy too, before copying it to the new profile.
  new ConfigStore(legacyPath, { secretStorage: safeStorage }).get();
  if (fs.existsSync(currentConfig)) return;
  fs.mkdirSync(currentPath, { recursive: true, mode: 0o700 });
  fs.copyFileSync(legacyConfig, currentConfig, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(currentConfig, 0o600);
}

app.whenReady().then(async () => {
  if (!isAutomatedTest) {
    // Menu aplikacji „posiada" ⌘W/⌘Q i przekazuje je dalej (app-menu.js).
    installApplicationMenu(require('electron'), {
      onQuit: () => app.quit(),
      onCloseTerminal: () => {
        const [window] = BrowserWindow.getAllWindows();
        window?.webContents.send('app:close-terminal');
      }
    });
    installMicrophoneMenu(require('electron'));
    if (process.platform === 'darwin') require('eb-macos-quit-hold')();
  }
  if (isStorageTest) {
    try {
      await require('./main/e2e/storage-test').runStorageTest({ app, safeStorage });
      app.exit(0);
    } catch {
      console.error('OS storage test failed. No user configuration was accessed.');
      app.exit(1);
    }
    return;
  }
  if (isSmokeTest) require('./main/e2e/smoke-test').prepareLightStartup();
  migrateLegacyUserData();
  ensureThemesDirectory(themesDirectory());
  configStore = new ConfigStore(app.getPath('userData'), { secretStorage: safeStorage });
  providerRegistry = new ProviderRegistry([new OllamaProvider(), new LMStudioProvider()]);
  configureCloudProviders(configStore, providerRegistry);
  const assistantService = new AssistantService({ registry: providerRegistry, configStore });
  localCliBridge = new LocalCliBridge({ userDataPath: app.getPath('userData'), assistantService, configStore });
  try {
    await localCliBridge.start();
  } catch (error) {
    console.error(`Local assistant CLI bridge unavailable: ${error.message}`);
  }
  registerTerminalIpc();
  registerHerdrSessionsIpc();
  if (process.platform === 'darwin') registerWindowsTasksIpc();
  if (isWorkspaceToolsTest) {
    const fixture = require('./main/e2e/workspace-tools-test');
    workspaceTestCwd = fixture.setupWorkspaceToolsTest(app.getPath('userData'));
    workspaceTestOwner = registerWorkspaceTools({
      requireTrustedSender, activeProjectCwd, launch: fixture.launchFakeCodex,
      launchAgent: fixture.launchFakeAgent, providers: fixture.fixtureProviders(),
      configStore: fixture.createTestConfigStore(),
      herdrWorkerStatus: fixture.createHerdrWorkerStatus(),
      credentials: fixture.createTestBrowserCredentials(app.getPath('userData')),
      handoffCommandOverride: () => ({ executable: 'read', args: ['-r', 'fixtureReply'] })
    });
  } else {
    registerWorkspaceTools({ requireTrustedSender, activeProjectCwd, configStore, herdrWorkerStatus });
  }
  if (process.platform === 'darwin') {
    ipcMain.on('window:align-controls', (event, center) => {
      requireTrustedSender(event);
      if (!Number.isFinite(center) || center < 8 || center > 96) return;
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) return;
      const y = Math.round(center * event.sender.getZoomFactor() - 7);
      window.setWindowButtonPosition({ x: 27, y: Math.max(0, y) });
    });
  }
  ipcMain.handle('app:get-version', async (event) => {
    requireTrustedSender(event);
    if (app.isPackaged && process.platform === 'darwin') {
      const plist = path.join(process.resourcesPath, '..', 'Info.plist');
      const { stdout } = await execFileAsync('/usr/bin/plutil', ['-extract', 'CFBundleVersion', 'raw', '-o', '-', plist]);
      return stdout.trim();
    }
    return fullVersion() || app.getVersion();
  });
  const usageReaders = new Map([
    ['codex', createUsageReader(() => readCodexUsage(app.getVersion()))],
    ['agy', createUsageReader(readAgyUsage)],
    ['opencode', createUsageReader(() => readOpenCodeUsage(configStore.get().secrets.openCodeGoApiKey))]
  ]);
  ipcMain.handle('subscription-usage:read', (event, provider) => {
    requireTrustedSender(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    const visible = !isAutomatedTest && window?.isVisible() && !window.isMinimized();
    return usageReaders.get(provider)?.(visible) ?? null;
  });
  registerFilesIpc();
  registerWorkspaceProjectsIpc();
  registerMonitoringIpc();
  registerSettingsIpc(usageReaders);
  registerThemesIpc();
  createWindow();

  app.on('activate', () => {
    // Kliknięcie ikony Docka wznawia ukryte okno (czerwony krzyzyk je ukrywa)
    // albo tworzy nowe, gdy nie ma żadnego.
    const [window] = BrowserWindow.getAllWindows();
    if (window) {
      if (!window.isVisible()) window.show();
      window.focus();
    } else {
      createWindow();
    }
  });
}).catch(() => {
  // Never include provider keys or raw configuration/parser errors in logs.
  console.error('Application startup failed. Check access to the OS key store and configuration.');
  dialog.showErrorBox('EBARTNET-UI - konfiguracja',
    'Nie udało się bezpiecznie odczytać konfiguracji. Sprawdź dostęp do pęku kluczy. Nie kasuj pliku config.json.');
  app.exit(1);
});

app.on('window-all-closed', () => {
  app.quit();
});

// Zamknięcie ostatniego terminala po potwierdzeniu w rendererze.
ipcMain.on('app:request-quit', (event, payload = {}) => {
  if (!isTrustedSender(event)) return;
  if (payload.confirmed !== true) return;
  app.quit();
});

app.on('before-quit', (event) => {
  if (gracefulShutdownStarted) return;
  event.preventDefault();
  gracefulShutdownStarted = true;
  clearTimeout(smokeTimeout);
  for (const webContentsId of terminals.keys()) {
    disposeTerminal(webContentsId);
  }
  for (const webContentsId of monitoringSessions.keys()) {
    disposeMonitoring(webContentsId);
  }
  localCliBridge?.stop().catch((error) => console.error(`Cannot stop local assistant CLI bridge: ${error.message}`));
  setTimeout(() => app.exit(process.exitCode || 0), 250);
});
