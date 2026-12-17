'use strict';

const js = require('@eslint/js');
const globals = require('globals');

// src/renderer/*.js are plain global-scope <script> tags (no bundler, no ES
// modules) — see src/renderer/index.html. Six of them (theme.js,
// telemetry-ui.js, terminal-panes.js, file-browser.js, panel-resizer.js,
// renderer.js) declare top-level functions/consts that other renderer
// scripts call as bare globals; the others (settings-ui.js, filesystem-ui.js,
// theme-ui.js, ssh-launcher.js, actions.js, tabs.js) wrap everything in an
// IIFE and only ever *consume* those globals.
//
// This is the full cross-file surface. Each "owner" file below gets this
// list MINUS its own names — for sourceType:'script', a file's top-level
// declarations live in the same scope as configured globals, so including a
// file's own names in its own globals would collide (no-redeclare) and
// reassigning a `let` would look like writing a read-only global
// (no-global-assign). The three IIFE-only consumer files get the full list
// unfiltered, since they never declare any of these names themselves.
const rendererSharedGlobals = {
  DEFAULT_THEME: 'readonly',
  FONT_SIZES: 'readonly',
  HUD_ACCENTS: 'readonly',
  NERD_FALLBACK: 'readonly',
  PASTE_PREVIEW_LINES: 'readonly',
  PROCESS_LIST_LIMIT: 'readonly',
  SCROLLBACK_SIZES: 'readonly',
  TERMINAL_COLORS: 'readonly',
  TERMINAL_FONTS: 'readonly',
  THEME_STORAGE_KEY: 'readonly',
  WORKSPACE_SESSION_STORAGE_KEY: 'readonly',
  WORKSPACE_SESSION_VERSION: 'readonly',
  accentById: 'readonly',
  applyHudTokens: 'readonly',
  isDarwinPlatform: 'readonly',
  applyPlatformShortcutGlyphs: 'readonly',
  applySelectionClasses: 'readonly',
  applyTerminalAppearance: 'readonly',
  applyTheme: 'readonly',
  beginFileRename: 'readonly',
  beginSplitterDrag: 'readonly',
  beginTTYRename: 'readonly',
  bootActive: 'readonly',
  bootTimer: 'readonly',
  browseDirectory: 'readonly',
  browsedDirectory: 'readonly',
  cacheImagePreview: 'readonly',
  cachedImagePreview: 'readonly',
  clearFileDropTarget: 'readonly',
  clearFileSelection: 'readonly',
  closeActivePane: 'readonly',
  closeFileFilter: 'readonly',
  closeTTYSession: 'readonly',
  closeTerminalSearch: 'readonly',
  commitFileRename: 'readonly',
  commitTTYRename: 'readonly',
  confirmCloseActiveTTY: 'readonly',
  confirmCloseTTYTab: 'readonly',
  confirmPasteWarning: 'readonly',
  copyPathsToClipboard: 'readonly',
  createFileIcon: 'readonly',
  createPaneChip: 'readonly',
  createPanelResizer: 'readonly',
  createSplitter: 'readonly',
  createTerminalSession: 'readonly',
  currentDirectoryPath: 'readonly',
  currentTheme: 'readonly',
  dropTestMarker: 'readonly',
  dropTestMime: 'readonly',
  dropTestOutput: 'readonly',
  droppedFilePaths: 'readonly',
  enterPaneZoom: 'readonly',
  exitPaneZoom: 'readonly',
  fileBrowserBusy: 'readonly',
  fileBrowserMode: 'readonly',
  fileBrowserRequestId: 'readonly',
  fileClipboard: 'readonly',
  fileContextPaths: 'readonly',
  fileDragDepth: 'readonly',
  fileFilterQuery: 'readonly',
  fileIconPaths: 'readonly',
  fileOperationInFlight: 'readonly',
  fileRefreshInFlight: 'readonly',
  fileRefreshTimer: 'readonly',
  fileRenameTarget: 'readonly',
  fileSelection: 'readonly',
  fileSelectionAnchor: 'readonly',
  fileSortAscending: 'readonly',
  fileSortKey: 'readonly',
  fileTypeMarker: 'readonly',
  finishBoot: 'readonly',
  fitActiveTerminal: 'readonly',
  fitSession: 'readonly',
  focusPaneInDirection: 'readonly',
  focusTerminal: 'readonly',
  formatCapacity: 'readonly',
  formatConnectionLabel: 'readonly',
  formatConnectionState: 'readonly',
  formatFileModified: 'readonly',
  formatFileSize: 'readonly',
  formatPercent: 'readonly',
  formatProcessValue: 'readonly',
  formatRate: 'readonly',
  formatUptime: 'readonly',
  getFileBrowserMode: 'readonly',
  getPasteWarningSessionId: 'readonly',
  getTerminalSearchSessionId: 'readonly',
  getTtyContextSessionId: 'readonly',
  getTtyRenameSessionId: 'readonly',
  getZoomedSessionId: 'readonly',
  handleBootClick: 'readonly',
  handleBootInput: 'readonly',
  handleCommandCompleted: 'readonly',
  handleFileBrowserKeydown: 'readonly',
  handleRowSelection: 'readonly',
  handleTerminalPasteCapture: 'readonly',
  hasFileDrag: 'readonly',
  hideFileContextMenu: 'readonly',
  hideFileRename: 'readonly',
  hideImagePreview: 'readonly',
  hidePasteWarning: 'readonly',
  hideTTYContextMenu: 'readonly',
  hideTTYRename: 'readonly',
  imagePreviewCache: 'readonly',
  imagePreviewCacheChars: 'readonly',
  imagePreviewCacheLimit: 'readonly',
  imagePreviewCacheMaxChars: 'readonly',
  imagePreviewCacheTtlMs: 'readonly',
  imagePreviewCursorX: 'readonly',
  imagePreviewCursorY: 'readonly',
  imagePreviewDwellMs: 'readonly',
  imagePreviewExtensions: 'readonly',
  imagePreviewHoverStartedAt: 'readonly',
  imagePreviewPath: 'readonly',
  imagePreviewRequestToken: 'readonly',
  imagePreviewTimer: 'readonly',
  initializeBoot: 'readonly',
  initializeControls: 'readonly',
  initializeFileBrowser: 'readonly',
  initializeFileDrop: 'readonly',
  initializeMonitoring: 'readonly',
  initializePasteWarning: 'readonly',
  initializeProcessSort: 'readonly',
  initializeProcessView: 'readonly',
  initializeTTYContextMenu: 'readonly',
  initializeTerminal: 'readonly',
  initializeTerminalSearch: 'readonly',
  insertDroppedPaths: 'readonly',
  internalFilePathMime: 'readonly',
  isPreviewableImage: 'readonly',
  isSmokeTest: 'readonly',
  isTypingInForeignInput: 'readonly',
  isVisualTest: 'readonly',
  lastConnections: 'readonly',
  lastFileBrowserResult: 'readonly',
  lastProcesses: 'readonly',
  listeners: 'readonly',
  loadWebglAddon: 'readonly',
  matchesFileFilter: 'readonly',
  normalizeTheme: 'readonly',
  numeric: 'readonly',
  openFileEntry: 'readonly',
  openFileFilter: 'readonly',
  openTerminalSearch: 'readonly',
  paneLabel: 'readonly',
  paneResizeObserver: 'readonly',
  paneZoomPath: 'readonly',
  panelDropTestMarker: 'readonly',
  parseOsc7Cwd: 'readonly',
  persistableTerminalCwd: 'readonly',
  shouldPersistTerminalCwd: 'readonly',
  parseOsc52Clipboard: 'readonly',
  createWorkspaceLibrary: 'readonly',
  parseWorkspaceSession: 'readonly',
  pasteClipboardImage: 'readonly',
  pasteWarningSessionId: 'readonly',
  pasteWarningText: 'readonly',
  positionImagePreview: 'readonly',
  positionTTYOverlay: 'readonly',
  positionTerminalSearchBar: 'readonly',
  presentImagePreview: 'readonly',
  primaryModifier: 'readonly',
  processSortKey: 'readonly',
  processViewKey: 'readonly',
  pushHistory: 'readonly',
  quoteShellPath: 'readonly',
  readSetting: 'readonly',
  readStoredTheme: 'readonly',
  reconcileImagePreviewRow: 'readonly',
  recordSystemVisibilityState: 'readonly',
  refreshFileBrowser: 'readonly',
  registerFileBrowserActions: 'readonly',
  removeBootListeners: 'readonly',
  removePaneContainer: 'readonly',
  renderConnections: 'readonly',
  renderCoreLoads: 'readonly',
  renderCurrentFileBrowserResult: 'readonly',
  renderFileBrowser: 'readonly',
  renderMonitoring: 'readonly',
  renderPaneChips: 'readonly',
  renderProcesses: 'readonly',
  renderTabLabel: 'readonly',
  renderTerminalTabLabel: 'readonly',
  resetTTYName: 'readonly',
  resumeLiveFileBrowser: 'readonly',
  runFileContextAction: 'readonly',
  runFileOperation: 'readonly',
  runTerminalSearch: 'readonly',
  sanitizeWorkspaceSession: 'readonly',
  saveTheme: 'readonly',
  scheduleImagePreview: 'readonly',
  secondaryPlatformModifier: 'readonly',
  selectableEntries: 'readonly',
  serializeWorkspaceSession: 'readonly',
  setFileDropTarget: 'readonly',
  setFileOperationStatus: 'readonly',
  setFileSelection: 'readonly',
  setMeter: 'readonly',
  setProcessSortKey: 'readonly',
  setProcessView: 'readonly',
  setStackedMeter: 'readonly',
  setSystemGroupVisible: 'readonly',
  setWarningState: 'readonly',
  showClipboardToast: 'readonly',
  showFileContextMenu: 'readonly',
  showHiddenFiles: 'readonly',
  showImagePreviewImage: 'readonly',
  showImagePreviewMessage: 'readonly',
  showPasteWarning: 'readonly',
  showTTYContextMenu: 'readonly',
  smokeCompleted: 'readonly',
  smokeMarker: 'readonly',
  smokeOutput: 'readonly',
  sortFileEntries: 'readonly',
  sortProcesses: 'readonly',
  sparklinePoints: 'readonly',
  splitActivePane: 'readonly',
  splitPaneContainer: 'readonly',
  startFileBrowserPolling: 'readonly',
  stopFileBrowserPolling: 'readonly',
  stopFileBrowserWatching: 'readonly',
  storageKeys: 'readonly',
  telemetryHistory: 'readonly',
  terminalAppearance: 'readonly',
  terminalColorById: 'readonly',
  terminalFitFrame: 'readonly',
  terminalFocusRequested: 'readonly',
  terminalFontById: 'readonly',
  terminalSearchDecorations: 'readonly',
  terminalSearchOptions: 'readonly',
  terminalSearchSessionId: 'readonly',
  terminalTheme: 'readonly',
  testMode: 'readonly',
  themedTerminalPalette: 'readonly',
  toggleActivePaneZoom: 'readonly',
  toggleDotfiles: 'readonly',
  toggleFileFilter: 'readonly',
  toggleScanlines: 'readonly',
  toggleSystemGroup: 'readonly',
  transferSelection: 'readonly',
  trashSelection: 'readonly',
  ttyContextSessionId: 'readonly',
  ttyRenameSessionId: 'readonly',
  updateClock: 'readonly',
  updateDotfilesState: 'readonly',
  updateFileBrowserMode: 'readonly',
  updateFileStatusBar: 'readonly',
  updateScanlines: 'readonly',
  updateSortIndicators: 'readonly',
  updateTerminalMetadata: 'readonly',
  updateTerminalSearchCount: 'readonly',
  writeSetting: 'readonly',
  zoomedSessionId: 'readonly'
};

function withoutOwn(...ownNames) {
  const result = { ...rendererSharedGlobals };
  for (const name of ownNames) delete result[name];
  return result;
}

// UMD globals from the vendored xterm.js + addon <script> tags in index.html
// (loaded straight from node_modules, no bundler) — only renderer.js uses
// them, harmless to declare everywhere.
const rendererEnvGlobals = {
  ...globals.browser,
  Terminal: 'readonly',
  FitAddon: 'readonly',
  SearchAddon: 'readonly',
  WebLinksAddon: 'readonly',
  WebglAddon: 'readonly',
  // telemetry-ui.js and file-browser.js each end with a
  // `typeof module !== 'undefined'` guard exporting pure functions for
  // node:test (see test/renderer/*.test.js) — dead code in the browser,
  // but ESLint still parses it as this file's script scope.
  module: 'readonly'
};

const rendererRules = {
  // The codebase's convention for an intentionally-unused callback argument
  // (event handlers, IPC listeners) is a leading underscore, e.g.
  // `(_event, payload) => ...`. Keep the rest of no-unused-vars active — it
  // still catches real dead code.
  'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_' }]
};

module.exports = [
  {
    ignores: ['node_modules/**', 'dist/**', 'coverage/**', 'src/renderer/editor.bundle.js']
  },
  js.configs.recommended,
  {
    files: ['src/renderer/platform-utils.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn('isDarwinPlatform', 'applyPlatformShortcutGlyphs', 'primaryModifier', 'quoteShellPath', 'secondaryPlatformModifier')
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/herdr-workers.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: { ...rendererEnvGlobals, ...withoutOwn('createHerdrWorkerRegistry', 'herdrWorkerLabel') }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/osc7-cwd.js', 'src/renderer/osc94-progress.js', 'src/renderer/agent-status.js', 'src/renderer/agent-names.js', 'src/renderer/browser-split.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        // agent-status.js resolves the shared osc94-progress.js parser via
        // require() in node:test, where no <script> tag loads it — dead code
        // in the browser, same story as the `module` guard above.
        require: 'readonly',
        ...withoutOwn('parseOsc7Cwd', 'persistableTerminalCwd', 'shouldPersistTerminalCwd')
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/osc52-clipboard.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn('parseOsc52Clipboard')
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/workspace-session.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn(
          'WORKSPACE_SESSION_STORAGE_KEY', 'WORKSPACE_SESSION_VERSION',
          'createWorkspaceLibrary', 'parseWorkspaceSession', 'sanitizeWorkspaceSession', 'serializeWorkspaceSession'
        )
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/theme.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn(
          'DEFAULT_THEME', 'FONT_SIZES', 'HUD_ACCENTS', 'NERD_FALLBACK', 'SCROLLBACK_SIZES',
          'TERMINAL_COLORS', 'TERMINAL_FONTS', 'THEME_STORAGE_KEY', 'accentById', 'applyHudTokens',
          'applyTheme', 'currentTheme', 'listeners', 'normalizeTheme', 'readStoredTheme', 'saveTheme',
          'terminalAppearance', 'terminalColorById', 'terminalFontById'
        )
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/telemetry-ui.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn(
          'PROCESS_LIST_LIMIT', 'formatCapacity', 'formatConnectionLabel', 'formatConnectionState',
          'formatPercent', 'formatProcessValue', 'formatRate', 'formatUptime', 'initializeMonitoring',
          'initializeProcessSort', 'initializeProcessView', 'lastConnections', 'lastProcesses', 'numeric',
          'processSortKey', 'processViewKey', 'pushHistory', 'renderConnections', 'renderCoreLoads',
          'renderMonitoring', 'renderProcesses', 'setMeter', 'setProcessSortKey', 'setProcessView',
          'setStackedMeter', 'setWarningState', 'sortProcesses', 'sparklinePoints', 'telemetryHistory',
          'updateClock'
        )
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/terminal-panes.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn(
          'PASTE_PREVIEW_LINES', 'beginSplitterDrag', 'beginTTYRename', 'closeActivePane',
          'closeTTYSession', 'closeTerminalSearch', 'commitTTYRename', 'confirmCloseActiveTTY',
          'confirmCloseTTYTab', 'confirmPasteWarning',
          'createPaneChip', 'createSplitter', 'enterPaneZoom', 'exitPaneZoom', 'focusPaneInDirection',
          'getPasteWarningSessionId', 'getTerminalSearchSessionId', 'getTtyContextSessionId', 'getTtyRenameSessionId',
          'getZoomedSessionId', 'handleTerminalPasteCapture', 'hidePasteWarning', 'hideTTYContextMenu',
          'hideTTYRename', 'initializePasteWarning', 'initializeTTYContextMenu',
          'initializeTerminalSearch', 'openTerminalSearch', 'paneLabel', 'paneZoomPath',
          'pasteClipboardImage', 'pasteWarningSessionId', 'pasteWarningText', 'positionTTYOverlay',
          'positionTerminalSearchBar', 'removePaneContainer', 'renderPaneChips', 'renderTabLabel',
          'renderTerminalTabLabel', 'resetTTYName', 'runTerminalSearch', 'showPasteWarning',
          'showTTYContextMenu', 'splitActivePane', 'splitPaneContainer', 'terminalSearchDecorations',
          'terminalSearchOptions', 'terminalSearchSessionId', 'toggleActivePaneZoom',
          'ttyContextSessionId', 'ttyRenameSessionId', 'updateTerminalSearchCount', 'zoomedSessionId'
        )
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/file-browser.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn(
          'applySelectionClasses', 'beginFileRename', 'browseDirectory', 'browsedDirectory',
          'cacheImagePreview', 'cachedImagePreview', 'clearFileSelection', 'closeFileFilter',
          'commitFileRename', 'copyPathsToClipboard', 'createFileIcon', 'currentDirectoryPath',
          'fileBrowserBusy', 'fileBrowserMode', 'fileBrowserRequestId', 'fileClipboard',
          'fileContextPaths', 'fileFilterQuery', 'fileIconPaths', 'fileOperationInFlight',
          'fileRefreshInFlight', 'fileRefreshTimer', 'fileRenameTarget', 'fileSelection',
          'fileSelectionAnchor', 'fileSortAscending', 'fileSortKey', 'fileTypeMarker',
          'formatFileModified', 'formatFileSize', 'getFileBrowserMode', 'handleFileBrowserKeydown',
          'handleRowSelection', 'hideFileContextMenu', 'hideFileRename', 'hideImagePreview',
          'imagePreviewCache', 'imagePreviewCacheChars', 'imagePreviewCacheLimit',
          'imagePreviewCacheMaxChars', 'imagePreviewCacheTtlMs', 'imagePreviewCursorX',
          'imagePreviewCursorY', 'imagePreviewDwellMs', 'imagePreviewExtensions',
          'imagePreviewHoverStartedAt', 'imagePreviewPath', 'imagePreviewRequestToken',
          'imagePreviewTimer', 'initializeFileBrowser', 'isPreviewableImage', 'lastFileBrowserResult',
          'matchesFileFilter', 'openFileEntry', 'openFileFilter', 'positionImagePreview',
          'presentImagePreview', 'reconcileImagePreviewRow', 'refreshFileBrowser',
          'renderCurrentFileBrowserResult', 'renderFileBrowser', 'resumeLiveFileBrowser',
          'runFileContextAction', 'runFileOperation', 'scheduleImagePreview', 'selectableEntries',
          'setFileOperationStatus', 'setFileSelection', 'showFileContextMenu', 'showHiddenFiles',
          'showImagePreviewImage', 'showImagePreviewMessage', 'sortFileEntries',
          'startFileBrowserPolling', 'stopFileBrowserPolling', 'stopFileBrowserWatching',
          'registerFileBrowserActions', 'toggleDotfiles', 'toggleFileFilter',
          'transferSelection', 'trashSelection', 'updateDotfilesState', 'updateFileBrowserMode',
          'updateFileStatusBar', 'updateSortIndicators'
        )
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/panel-resizer.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn('createPanelResizer')
      }
    },
    rules: rendererRules
  },
  {
    files: ['src/renderer/renderer.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...withoutOwn(
          'applyTerminalAppearance', 'bootActive', 'bootTimer', 'clearFileDropTarget',
          'createTerminalSession', 'dropTestMarker', 'dropTestMime', 'dropTestOutput',
          'droppedFilePaths', 'fileDragDepth', 'finishBoot', 'fitActiveTerminal',
          'fitSession', 'focusTerminal', 'handleBootClick', 'handleBootInput',
          'handleCommandCompleted', 'hasFileDrag', 'initializeBoot',
          'initializeControls', 'initializeFileDrop', 'initializeTerminal', 'insertDroppedPaths',
          'internalFilePathMime', 'isSmokeTest', 'isTypingInForeignInput', 'isVisualTest',
          'loadWebglAddon', 'paneResizeObserver', 'panelDropTestMarker', 'readSetting',
          'recordSystemVisibilityState', 'removeBootListeners',
          'setFileDropTarget', 'setSystemGroupVisible', 'showClipboardToast', 'smokeCompleted',
          'smokeMarker', 'smokeOutput', 'storageKeys', 'terminalFitFrame',
          'terminalFocusRequested', 'terminalTheme', 'testMode', 'themedTerminalPalette',
          'toggleScanlines', 'toggleSystemGroup', 'updateScanlines',
          'updateTerminalMetadata', 'writeSetting'
        )
      }
    },
    rules: rendererRules
  },
  {
    // settings-ui.js, filesystem-ui.js, theme-ui.js, ssh-launcher.js,
    // actions.js and tabs.js each wrap their whole body in an IIFE — they only
    // ever *consume* the shared renderer globals, never declare any of them, so
    // no filtering needed here. actions.js / tabs.js expose window.actionsApi /
    // window.tabsApi instead (like window.themeApi), so their former bare
    // globals (terminalSessions, activeSessionId, ...) are no longer declared.
    files: [
      'src/renderer/settings-ui.js', 'src/renderer/agent-environment-settings.js', 'src/renderer/filesystem-ui.js', 'src/renderer/theme-ui.js', 'src/renderer/windows-tasks.js', 'src/renderer/pane-move.js',
      'src/renderer/herdr-sessions.js', 'src/renderer/source-control.js', 'src/renderer/workspace-tools.js', 'src/renderer/provider-settings.js', 'src/renderer/chat-format.js', 'src/renderer/agent-icons.js', 'src/renderer/project-search.js', 'src/renderer/command-palette.js', 'src/renderer/ssh-launcher.js', 'src/renderer/actions.js', 'src/renderer/tabs.js', 'src/renderer/workspaces-ui.js',
      'src/renderer/confirm-dialog.js', 'src/renderer/quit-flow.js'
    ],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: {
        ...rendererEnvGlobals,
        ...rendererSharedGlobals
      }
    },
    rules: rendererRules
  },
  {
    // Injected by src/server/index.js only (see transformIndexHtml) — never
    // loaded by Electron. Self-contained IIFE, so it only needs the plain
    // browser environment, none of the other renderer scripts' shared globals.
    files: ['src/renderer/web-preload.js'],
    languageOptions: {
      sourceType: 'script',
      ecmaVersion: 'latest',
      globals: rendererEnvGlobals
    },
    rules: rendererRules
  },
  {
    files: ['src/main.js', 'src/preload.js', 'src/main/**/*.js', 'src/server/**/*.js', 'scripts/**/*.js', 'test/**/*.js', 'eslint.config.js'],
    languageOptions: {
      sourceType: 'commonjs',
      ecmaVersion: 'latest',
      globals: {
        ...globals.node
      }
    },
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Stripping ANSI/OSC escape sequences and raw control bytes from
      // terminal output and untrusted text (safeLabel, cleanText,
      // sanitizeTerminalText) is core functionality here, not a typo — the
      // whole point of these regexes is to match \x00-\x1f/\x7f etc.
      'no-control-regex': 'off'
    }
  }
];
