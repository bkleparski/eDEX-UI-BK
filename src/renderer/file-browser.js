'use strict';

/* exported
  applySelectionClasses, beginFileRename, browseDirectory, browsedDirectory, cacheImagePreview,
  cachedImagePreview, clearFileSelection, closeFileFilter, commitFileRename,
  copyPathsToClipboard, createFileIcon, currentDirectoryPath, fileBrowserBusy, fileBrowserMode,
  fileBrowserRequestId, fileClipboard, fileContextPaths, fileFilterQuery, fileIconPaths,
  fileOperationInFlight, fileRefreshInFlight, fileRefreshTimer, fileRenameTarget,
  fileSelection, fileSelectionAnchor, fileSortAscending, fileSortKey, fileTypeMarker,
  formatFileModified, formatFileSize, getFileBrowserMode, handleFileBrowserKeydown,
  handleRowSelection, hideFileContextMenu, hideFileRename, hideImagePreview, imagePreviewCache,
  imagePreviewCacheChars, imagePreviewCacheLimit, imagePreviewCacheMaxChars,
  imagePreviewCacheTtlMs, imagePreviewCursorX, imagePreviewCursorY, imagePreviewDwellMs,
  imagePreviewExtensions, imagePreviewHoverStartedAt, imagePreviewPath,
  imagePreviewRequestToken, imagePreviewTimer, initializeFileBrowser, isPreviewableImage,
  lastFileBrowserResult, matchesFileFilter, openFileEntry, openFileFilter,
  positionImagePreview, presentImagePreview, reconcileImagePreviewRow, refreshFileBrowser,
  renderCurrentFileBrowserResult, renderFileBrowser, resumeLiveFileBrowser,
  runFileContextAction, runFileOperation, scheduleImagePreview, selectableEntries,
  setFileOperationStatus, setFileSelection, showFileContextMenu, showHiddenFiles,
  showImagePreviewImage, showImagePreviewMessage, sortFileEntries, startFileBrowserPolling,
  stopFileBrowserPolling, stopFileBrowserWatching, toggleDotfiles, toggleFileFilter,
  transferSelection, trashSelection, updateDotfilesState, updateFileBrowserMode,
  updateFileStatusBar, updateSortIndicators, registerFileBrowserActions
*/

const imagePreviewExtensions = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;
const imagePreviewDwellMs = 200;
const imagePreviewCacheLimit = 24;
const imagePreviewCacheTtlMs = 60_000;
const imagePreviewCacheMaxChars = 48 * 1024 * 1024;
let fileRefreshTimer = null;
let fileRefreshInFlight = false;
// Set from the `watching` flag on each files:list response — main.js keeps
// an fs.watch on the resolved directory when it can, and pushes
// files:changed on activity. True means polling is just a slow safety net
// (fs.watch on macOS doesn't always report metadata-only changes); false
// means fs.watch isn't covering this directory and polling is the only
// signal, so it runs fast instead.
let fileWatchingActive = false;
const FILE_POLL_INTERVAL_WATCHING_MS = 10_000;
const FILE_POLL_INTERVAL_FALLBACK_MS = 1_500;
let fileBrowserMode = 'live';
let browsedDirectory = null;
let showHiddenFiles = false;
let fileBrowserRequestId = 0;
let lastFileBrowserResult = null;
const fileSelection = new Set();
let fileSelectionAnchor = null;
let fileSortKey = 'name';
let fileSortAscending = true;
let fileFilterQuery = '';
let fileClipboard = null;
let fileContextPaths = [];
let fileRenameTarget = null;
let fileOperationInFlight = false;
let imagePreviewTimer = null;
let imagePreviewRequestToken = 0;
let imagePreviewHoverStartedAt = 0;
let imagePreviewPath = null;
let imagePreviewCursorX = 0;
let imagePreviewCursorY = 0;
const imagePreviewCache = new Map();
let imagePreviewCacheChars = 0;
let remoteDirectory = null;
let remoteAlias = null;
let remoteRequestId = 0;
let remoteSessionId = null;
let remoteAvailable = false;
let localFileTitle = null;

function sshAliasForSession(session) {
  if (typeof session?.sshAlias === 'string' && session.sshAlias) return session.sshAlias;
  const command = String(session?.sshCommand || session?.autoTitle || '');
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  const clean = value => value.replace(/^['"]|['"]$/g, '');
  const sshIndex = tokens.findIndex(token => /(?:^|\/)ssh$/.test(clean(token)));
  if (sshIndex < 0) return null;
  const optionsWithValue = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w']);
  const args = tokens.slice(sshIndex + 1).map(clean);
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === '--') {
      const target = args[index + 1] || '';
      const alias = target.includes('@') ? target.slice(target.lastIndexOf('@') + 1) : target;
      return /^[a-zA-Z0-9._-]{1,253}$/.test(alias) ? alias : null;
    }
    if (optionsWithValue.has(value)) { index += 1; continue; }
    if (/^-[a-zA-Z]$/.test(value) || value.startsWith('-')) continue;
    const alias = value.includes('@') ? value.slice(value.lastIndexOf('@') + 1) : value;
    return /^[a-zA-Z0-9._-]{1,253}$/.test(alias) ? alias : null;
  }
  return null;
}

function activeSshSession() {
  const session = window.tabsApi.activeSession();
  if (!session?.runningSsh) return null;
  return { session, alias: sshAliasForSession(session) };
}

function ensureRemoteTree() {
  let tree = document.getElementById('remoteFileTree');
  if (tree) return tree;
  tree = document.createElement('ol');
  tree.id = 'remoteFileTree';
  tree.className = 'remote-file-tree';
  tree.setAttribute('aria-label', 'Zdalne katalogi SSH');
  tree.hidden = true;
  document.getElementById('filesView').append(tree);
  return tree;
}

function joinRemotePath(parent, name) {
  const separator = parent.includes('\\') ? '\\' : '/';
  const normalized = parent.replace(/[\\/]+$/, '');
  return `${normalized}${separator}${name}`;
}

function renderRemoteFileBrowser(result, alias) {
  const panel = document.getElementById('filesPanel');
  panel.classList.add('files-panel--remote-ssh');
  const tree = ensureRemoteTree();
  tree.hidden = false;
  tree.replaceChildren();
  document.getElementById('fileBrowserMode').textContent = 'SSH';
  document.getElementById('fileBrowserMode').disabled = true;
  document.getElementById('fileBrowserMode').title = 'Read-only remote directory view';
  document.getElementById('fileBrowserSession').textContent = alias || 'SSH';
  document.getElementById('fileBrowserCount').textContent = result?.status === 'ok'
    ? `${result.totalCount ?? result.entries?.length ?? 0} ITEMS` : '-- ITEMS';
  if (localFileTitle === null) localFileTitle = document.getElementById('filesSectionTitle').textContent;
  document.getElementById('filesSectionTitle').textContent = 'REMOTE FILES';
  document.getElementById('dotfilesToggle').hidden = true;
  const cwdNode = document.getElementById('fileBrowserCwd');
  cwdNode.textContent = result?.status === 'ok' ? `SSH ${alias} · ${result.cwd}` : `SSH ${alias || 'HOST'} · ${result?.error || 'CONNECTING'}`;
  cwdNode.title = result?.cwd || '';
  if (result?.status !== 'ok') {
    const message = document.createElement('li');
    message.className = 'remote-file-message hud-label';
    message.textContent = result?.error || 'REMOTE DIRECTORY UNAVAILABLE';
    tree.append(message);
    return;
  }
  if (result.parentPath) {
    const parent = document.createElement('li');
    parent.className = 'remote-file-row remote-file-row--directory';
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.path = result.parentPath;
    button.textContent = '[D] ..';
    parent.append(button);
    tree.append(parent);
  }
  for (const entry of result.entries || []) {
    const row = document.createElement('li');
    row.className = `remote-file-row remote-file-row--${entry.type === 'directory' ? 'directory' : 'file'}`;
    const marker = entry.type === 'directory' ? '[D]' : entry.type === 'link' ? '[L]' : '[F]';
    const label = document.createElement('span');
    label.textContent = `${marker} ${entry.name}${entry.type === 'directory' ? '/' : ''}`;
    if (entry.type === 'directory') {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.path = entry.fullPath || joinRemotePath(result.cwd, entry.name);
      button.append(label);
      row.append(button);
    } else row.append(label);
    tree.append(row);
  }
}

function fileTypeMarker(type) {
  if (type === 'directory') return '[D]';
  if (type === 'link') return '[L]';
  if (type === 'file') return '[F]';
  return '[?]';
}

const fileIconPaths = {
  parent: ['M3 7.5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z', 'M12 17v-5m0 0-2.2 2.2M12 12l2.2 2.2'],
  directory: ['M3 7.5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z'],
  file: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4'],
  link: [
    'M10.5 13.5a3.5 3.5 0 0 1 0-5l2-2a3.5 3.5 0 0 1 5 5l-1 1',
    'M13.5 10.5a3.5 3.5 0 0 1 0 5l-2 2a3.5 3.5 0 0 1-5-5l1-1'
  ],
  other: ['M6 3.5h8l4 4v13H6z']
};

function createFileIcon(entry) {
  const key = entry.parent ? 'parent' : fileIconPaths[entry.type] ? entry.type : 'other';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'file-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const definition of fileIconPaths[key]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', definition);
    svg.append(path);
  }
  return svg;
}

function formatFileSize(bytes) {
  const value = numeric(bytes);
  if (value === null) return '--';
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / (1024 ** 2)).toFixed(1)} MB`;
  return `${(value / (1024 ** 3)).toFixed(1)} GB`;
}

function formatFileModified(modifiedMs) {
  const value = numeric(modifiedMs);
  if (value === null) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const datePart = date.toLocaleDateString('pl-PL', sameYear ? { day: '2-digit', month: 'short' } : { day: '2-digit', month: 'short', year: 'numeric' });
  const timePart = date.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} ${timePart}`;
}

function isPreviewableImage(entry) {
  return entry?.type === 'file' && imagePreviewExtensions.test(entry.fullPath || '');
}

function cachedImagePreview(filePath) {
  const cached = imagePreviewCache.get(filePath);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    imagePreviewCache.delete(filePath);
    imagePreviewCacheChars -= cached.chars;
    return null;
  }
  imagePreviewCache.delete(filePath);
  imagePreviewCache.set(filePath, cached);
  return cached.response;
}

function cacheImagePreview(filePath, response) {
  const chars = typeof response?.dataUri === 'string' ? response.dataUri.length : 128;
  if (chars > imagePreviewCacheMaxChars) return;
  const existing = imagePreviewCache.get(filePath);
  if (existing) imagePreviewCacheChars -= existing.chars;
  imagePreviewCache.set(filePath, { response, chars, expiresAt: Date.now() + imagePreviewCacheTtlMs });
  imagePreviewCacheChars += chars;
  while (imagePreviewCache.size > imagePreviewCacheLimit || imagePreviewCacheChars > imagePreviewCacheMaxChars) {
    const oldestPath = imagePreviewCache.keys().next().value;
    const oldest = imagePreviewCache.get(oldestPath);
    imagePreviewCache.delete(oldestPath);
    imagePreviewCacheChars -= oldest.chars;
  }
}

function positionImagePreview() {
  const preview = document.getElementById('fileImagePreview');
  if (preview.hidden) return;
  const margin = 8;
  const offset = 16;
  const rect = preview.getBoundingClientRect();
  let left = imagePreviewCursorX + offset;
  let top = imagePreviewCursorY + offset;
  if (left + rect.width > window.innerWidth - margin) left = imagePreviewCursorX - rect.width - offset;
  if (top + rect.height > window.innerHeight - margin) top = imagePreviewCursorY - rect.height - offset;
  left = Math.min(Math.max(margin, left), Math.max(margin, window.innerWidth - rect.width - margin));
  top = Math.min(Math.max(margin, top), Math.max(margin, window.innerHeight - rect.height - margin));
  preview.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

function hideImagePreview(reason = 'leave') {
  const preview = document.getElementById('fileImagePreview');
  const image = document.getElementById('fileImagePreviewImage');
  const wasActive = imagePreviewPath !== null || !preview.hidden;
  clearTimeout(imagePreviewTimer);
  imagePreviewTimer = null;
  imagePreviewRequestToken += 1;
  imagePreviewPath = null;
  image.onload = null;
  image.onerror = null;
  image.removeAttribute('src');
  image.hidden = true;
  preview.hidden = true;
  preview.setAttribute('aria-hidden', 'true');
  preview.dataset.state = 'hidden';
  document.body.dataset.imagePreviewVisible = 'false';
  if (reason === 'drag' && wasActive) document.body.dataset.imagePreviewHiddenByDrag = 'true';
}

function showImagePreviewMessage(message, fileName, requestToken) {
  if (requestToken !== imagePreviewRequestToken || !imagePreviewPath) return;
  const preview = document.getElementById('fileImagePreview');
  const image = document.getElementById('fileImagePreviewImage');
  const messageNode = document.getElementById('fileImagePreviewMessage');
  image.hidden = true;
  messageNode.hidden = false;
  messageNode.textContent = message;
  document.getElementById('fileImagePreviewLabel').textContent = fileName;
  preview.dataset.state = 'message';
  preview.hidden = false;
  preview.setAttribute('aria-hidden', 'false');
  document.body.dataset.imagePreviewVisible = 'true';
  requestAnimationFrame(positionImagePreview);
}

function showImagePreviewImage(response, fileName, requestToken) {
  if (requestToken !== imagePreviewRequestToken || !imagePreviewPath
    || typeof response.dataUri !== 'string' || !response.dataUri.startsWith('data:image/')) return;
  const preview = document.getElementById('fileImagePreview');
  const image = document.getElementById('fileImagePreviewImage');
  const messageNode = document.getElementById('fileImagePreviewMessage');
  image.onload = () => {
    if (requestToken !== imagePreviewRequestToken || !imagePreviewPath) return;
    messageNode.hidden = true;
    image.hidden = false;
    document.getElementById('fileImagePreviewLabel').textContent = fileName;
    preview.dataset.state = 'image';
    preview.hidden = false;
    preview.setAttribute('aria-hidden', 'false');
    document.body.dataset.imagePreviewVisible = 'true';
    document.body.dataset.imagePreviewNaturalWidth = String(image.naturalWidth);
    document.body.dataset.imagePreviewNaturalHeight = String(image.naturalHeight);
    requestAnimationFrame(positionImagePreview);
  };
  image.onerror = () => {
    if (requestToken === imagePreviewRequestToken) hideImagePreview('decode-error');
  };
  image.src = response.dataUri;
}

function presentImagePreview(response, fileName, requestToken) {
  if (response?.status === 'ok') {
    showImagePreviewImage(response, fileName, requestToken);
  } else if (response?.status === 'too-large') {
    showImagePreviewMessage('FILE TOO LARGE', fileName, requestToken);
  } else if (requestToken === imagePreviewRequestToken) {
    hideImagePreview('unavailable');
  }
}

function scheduleImagePreview(row, clientX, clientY) {
  const filePath = row?.dataset.path;
  if (!filePath || row.dataset.previewable !== 'true') return;
  clearTimeout(imagePreviewTimer);
  imagePreviewRequestToken += 1;
  const requestToken = imagePreviewRequestToken;
  imagePreviewPath = filePath;
  imagePreviewCursorX = clientX;
  imagePreviewCursorY = clientY;
  imagePreviewHoverStartedAt = Date.now();
  imagePreviewTimer = setTimeout(async () => {
    imagePreviewTimer = null;
    if (requestToken !== imagePreviewRequestToken || imagePreviewPath !== filePath) return;
    document.body.dataset.imagePreviewDwellMs = String(Date.now() - imagePreviewHoverStartedAt);
    const cached = cachedImagePreview(filePath);
    if (cached) {
      document.body.dataset.imagePreviewCacheHit = 'true';
      presentImagePreview(cached, row.dataset.name, requestToken);
      return;
    }
    document.body.dataset.imagePreviewRequestCount = String(
      (Number(document.body.dataset.imagePreviewRequestCount) || 0) + 1
    );
    try {
      const response = await window.filesApi.preview(filePath);
      if (response?.status === 'ok' || response?.status === 'too-large') cacheImagePreview(filePath, response);
      presentImagePreview(response, row.dataset.name, requestToken);
    } catch {
      if (requestToken === imagePreviewRequestToken) hideImagePreview('ipc-error');
    }
  }, imagePreviewDwellMs);
}

function reconcileImagePreviewRow(list) {
  if (!imagePreviewPath) return;
  const replacement = [...list.querySelectorAll('.file-row[data-previewable="true"]')]
    .find((row) => row.dataset.path === imagePreviewPath);
  if (!replacement) {
    hideImagePreview('listing-changed');
    return;
  }
  const rect = replacement.getBoundingClientRect();
  if (imagePreviewCursorX < rect.left || imagePreviewCursorX > rect.right
    || imagePreviewCursorY < rect.top || imagePreviewCursorY > rect.bottom) {
    hideImagePreview('pointer-left');
    return;
  }
}

// Minimal read accessor for tabs.js (switchTerminalSession needs to
// know this without owning it).
function getFileBrowserMode() {
  return fileBrowserMode;
}

function updateFileBrowserMode(mode) {
  fileBrowserMode = mode === 'browsing' ? 'browsing' : 'live';
  const browsing = fileBrowserMode === 'browsing';
  const chip = document.getElementById('fileBrowserMode');
  chip.textContent = browsing ? 'BROWSING' : 'LIVE';
  chip.classList.toggle('is-on', browsing);
  chip.dataset.mode = fileBrowserMode;
  chip.disabled = !browsing;
  chip.setAttribute('aria-pressed', String(browsing));
  chip.title = browsing ? 'RESUME LIVE TRACKING' : 'LIVE CWD TRACKING';
  document.body.dataset.fileBrowserMode = fileBrowserMode;
}

function updateDotfilesState() {
  const toggle = document.getElementById('dotfilesToggle');
  toggle.textContent = showHiddenFiles ? 'DOTS SHOWN' : 'DOTS HIDDEN';
  toggle.classList.toggle('is-on', showHiddenFiles);
  toggle.setAttribute('aria-pressed', String(showHiddenFiles));
  toggle.setAttribute('aria-label', showHiddenFiles ? 'Ukryj ukryte pliki' : 'Pokaz ukryte pliki');
  toggle.title = showHiddenFiles ? 'HIDE DOTFILES (⌘⇧.)' : 'SHOW DOTFILES (⌘⇧.)';
  document.body.dataset.dotfilesVisible = String(showHiddenFiles);
}

function toggleDotfiles() {
  showHiddenFiles = !showHiddenFiles;
  document.body.dataset.dotfilesToggleCount = String(
    (Number(document.body.dataset.dotfilesToggleCount) || 0) + 1
  );
  fileBrowserRequestId += 1;
  fileRefreshInFlight = false;
  updateDotfilesState();
  refreshFileBrowser();
  focusTerminal();
}

function fileBrowserBusy() {
  return fileOperationInFlight
    || !document.getElementById('fileContextMenu').hidden
    || !document.getElementById('fileRenamePopover').hidden;
}

function currentDirectoryPath() {
  return lastFileBrowserResult?.status === 'ok' ? lastFileBrowserResult.cwd : null;
}

function selectableEntries() {
  const entries = Array.isArray(lastFileBrowserResult?.entries) ? lastFileBrowserResult.entries : [];
  return sortFileEntries(entries.filter(matchesFileFilter));
}

function matchesFileFilter(entry) {
  if (!fileFilterQuery) return true;
  return entry.name.toLowerCase().includes(fileFilterQuery);
}

function sortFileEntries(entries) {
  const direction = fileSortAscending ? 1 : -1;
  return [...entries].sort((left, right) => {
    // Folders stay grouped above files regardless of the active sort column.
    const leftDirectory = left.type === 'directory' ? 0 : 1;
    const rightDirectory = right.type === 'directory' ? 0 : 1;
    if (leftDirectory !== rightDirectory) return leftDirectory - rightDirectory;
    if (fileSortKey === 'size') {
      return ((left.sizeBytes ?? -1) - (right.sizeBytes ?? -1)) * direction
        || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    }
    if (fileSortKey === 'modified') {
      return ((left.modifiedMs ?? 0) - (right.modifiedMs ?? 0)) * direction
        || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    }
    return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }) * direction;
  });
}

function updateSortIndicators() {
  for (const button of document.querySelectorAll('.file-sort-btn')) {
    const active = button.dataset.sortKey === fileSortKey;
    button.classList.toggle('is-active', active);
    button.dataset.direction = active ? (fileSortAscending ? 'asc' : 'desc') : '';
  }
}

function updateFileStatusBar() {
  const selected = [...fileSelection];
  const entries = Array.isArray(lastFileBrowserResult?.entries) ? lastFileBrowserResult.entries : [];
  const chosen = entries.filter((entry) => selected.includes(entry.fullPath));
  const totalBytes = chosen.reduce((sum, entry) => sum + (numeric(entry.sizeBytes) ?? 0), 0);
  const label = document.getElementById('fileStatusSelection');
  if (chosen.length === 0) {
    label.textContent = 'NIC NIE ZAZNACZONO';
  } else if (chosen.length === 1) {
    label.textContent = `${chosen[0].name} · ${chosen[0].type === 'directory' ? 'KATALOG' : formatFileSize(chosen[0].sizeBytes)}`;
  } else {
    label.textContent = `${chosen.length} ZAZNACZONE · ${formatFileSize(totalBytes)}`;
  }
  const clipboard = document.getElementById('fileStatusClipboard');
  clipboard.textContent = fileClipboard
    ? `SCHOWEK: ${fileClipboard.paths.length} · ${fileClipboard.mode === 'copy' ? 'KOPIUJ' : 'PRZENIEŚ'}`
    : '';
  const paste = document.getElementById('filePasteHere');
  if (paste) {
    paste.hidden = !fileClipboard || fileClipboard.paths.length === 0;
    paste.textContent = fileClipboard ? `WKLEJ TUTAJ (${fileClipboard.paths.length})` : 'WKLEJ TUTAJ';
    paste.title = fileClipboard ? `Wklej ${fileClipboard.paths.length} elementów do ${currentDirectoryPath() || 'bieżącego katalogu'}` : 'Wklej do bieżącego katalogu';
    paste.setAttribute('aria-label', paste.title);
  }
  document.body.dataset.fileSelectionCount = String(chosen.length);
}

function applySelectionClasses() {
  for (const row of document.querySelectorAll('#fileList .file-row')) {
    row.classList.toggle('is-selected', fileSelection.has(row.dataset.path));
  }
  updateFileStatusBar();
}

function setFileSelection(paths) {
  fileSelection.clear();
  for (const item of paths) fileSelection.add(item);
  applySelectionClasses();
}

function clearFileSelection() {
  fileSelection.clear();
  fileSelectionAnchor = null;
  applySelectionClasses();
}

function handleRowSelection(row, event) {
  const visible = selectableEntries().map((entry) => entry.fullPath);
  const filePath = row.dataset.path;
  if (event.shiftKey && fileSelectionAnchor && visible.includes(fileSelectionAnchor)) {
    const from = visible.indexOf(fileSelectionAnchor);
    const to = visible.indexOf(filePath);
    const [start, end] = from < to ? [from, to] : [to, from];
    setFileSelection(visible.slice(start, end + 1));
    return;
  }
  if (primaryModifier(event)) {
    if (fileSelection.has(filePath)) fileSelection.delete(filePath);
    else fileSelection.add(filePath);
    fileSelectionAnchor = filePath;
    applySelectionClasses();
    return;
  }
  fileSelectionAnchor = filePath;
  setFileSelection([filePath]);
}

function setFileOperationStatus(message) {
  document.getElementById('fileStatusOperation').textContent = message;
}

async function runFileOperation(label, task) {
  if (fileOperationInFlight) return null;
  fileOperationInFlight = true;
  setFileOperationStatus(label);
  try {
    return await task();
  } catch (error) {
    const text = typeof error?.message === 'string' ? error.message : 'OPERACJA NIE POWIODLA SIE';
    setFileOperationStatus(text.replace(/^Error invoking remote method '[^']+':\s*/i, '').slice(0, 120));
    document.body.dataset.fileOperationError = 'true';
    return null;
  } finally {
    fileOperationInFlight = false;
    fileBrowserRequestId += 1;
    fileRefreshInFlight = false;
    await refreshFileBrowser(fileBrowserMode === 'browsing' ? browsedDirectory : null);
    updateFileStatusBar();
  }
}

// window.edexCapabilities is set by both preload.js (Electron, every flag
// true, zero behavior change) and web-preload.js (the web preview, every
// flag false) — see src/preload.js and src/renderer/web-preload.js. Reading
// a flag as `!== true` rather than `=== false` means a capability this
// build doesn't know about yet defaults to "unavailable", not "available".
function hasCapability(name) {
  return window.edexCapabilities?.[name] === true;
}

// --- HUD-styled confirm/choose-directory dialogs ---------------------------
// Electron keeps using its native dialog.showMessageBox/showOpenDialog
// (window.filesApi.confirm/chooseDirectory) unconditionally — these two only
// run when edexCapabilities.nativeDialogs is false (the web preview, which
// has no native dialogs to call). Same popover pattern as the paste-warning
// and rename popovers: an absolutely-positioned .hud-frame, Escape/backdrop
// dismiss, a resolver stashed in module state.

let hudConfirmResolve = null;

function hideHudConfirm(confirmed) {
  const popover = document.getElementById('hudConfirmPopover');
  if (popover.hidden) return;
  popover.hidden = true;
  popover.setAttribute('aria-hidden', 'true');
  const resolve = hudConfirmResolve;
  hudConfirmResolve = null;
  resolve?.({ confirmed });
}

function showHudConfirm({ message, detail, confirmLabel } = {}) {
  return new Promise((resolve) => {
    hudConfirmResolve = resolve;
    document.getElementById('hudConfirmLabel').textContent = message || 'POTWIERDŹ OPERACJĘ?';
    document.getElementById('hudConfirmDetail').textContent = detail || '';
    document.getElementById('hudConfirmOk').textContent = confirmLabel || 'OK';
    const popover = document.getElementById('hudConfirmPopover');
    popover.hidden = false;
    popover.setAttribute('aria-hidden', 'false');
    document.getElementById('hudConfirmCancel').focus();
  });
}

let hudDirectoryPickerResolve = null;
let hudDirectoryPickerPath = null;

async function loadHudDirectoryPickerEntries(directoryPath) {
  const list = document.getElementById('hudDirectoryPickerList');
  const selectButton = document.getElementById('hudDirectoryPickerSelect');
  list.textContent = '';
  selectButton.disabled = true;
  const result = await window.filesApi.list(window.tabsApi.activeSessionId, directoryPath || null, false);
  if (result?.status !== 'ok') {
    document.getElementById('hudDirectoryPickerPath').textContent = directoryPath || '~';
    const errorRow = document.createElement('div');
    errorRow.className = 'hud-directory-picker-empty hud-label';
    errorRow.textContent = 'NIE MOŻNA ODCZYTAĆ KATALOGU';
    list.appendChild(errorRow);
    return;
  }
  hudDirectoryPickerPath = result.cwd;
  document.getElementById('hudDirectoryPickerPath').textContent = result.cwd;
  selectButton.disabled = false;

  if (result.parentPath) {
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'hud-directory-picker-row hud-label';
    up.textContent = '.. (KATALOG NADRZĘDNY)';
    up.addEventListener('click', () => loadHudDirectoryPickerEntries(result.parentPath));
    list.appendChild(up);
  }

  const directories = result.entries.filter((entry) => entry.type === 'directory');
  if (directories.length === 0 && !result.parentPath) {
    const emptyRow = document.createElement('div');
    emptyRow.className = 'hud-directory-picker-empty hud-label';
    emptyRow.textContent = 'BRAK PODKATALOGÓW';
    list.appendChild(emptyRow);
  }
  for (const entry of directories) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'hud-directory-picker-row hud-label';
    row.textContent = entry.name;
    row.addEventListener('click', () => loadHudDirectoryPickerEntries(entry.fullPath));
    list.appendChild(row);
  }
}

function hideHudDirectoryPicker(result) {
  const popover = document.getElementById('hudDirectoryPickerPopover');
  if (popover.hidden) return;
  popover.hidden = true;
  popover.setAttribute('aria-hidden', 'true');
  const resolve = hudDirectoryPickerResolve;
  hudDirectoryPickerResolve = null;
  resolve?.(result);
}

function showHudDirectoryPicker(defaultPath) {
  return new Promise((resolve) => {
    hudDirectoryPickerResolve = resolve;
    const popover = document.getElementById('hudDirectoryPickerPopover');
    popover.hidden = false;
    popover.setAttribute('aria-hidden', 'false');
    loadHudDirectoryPickerEntries(defaultPath || currentDirectoryPath());
  });
}

function initializeHudFileDialogs() {
  document.getElementById('hudConfirmOk').addEventListener('click', () => hideHudConfirm(true));
  document.getElementById('hudConfirmCancel').addEventListener('click', () => hideHudConfirm(false));
  document.getElementById('hudDirectoryPickerCancel').addEventListener('click', () => hideHudDirectoryPicker({ status: 'cancelled' }));
  document.getElementById('hudDirectoryPickerSelect').addEventListener('click', () => (
    hideHudDirectoryPicker({ status: 'ok', directory: hudDirectoryPickerPath })
  ));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!document.getElementById('hudConfirmPopover').hidden) {
      event.preventDefault();
      event.stopPropagation();
      hideHudConfirm(false);
    } else if (!document.getElementById('hudDirectoryPickerPopover').hidden) {
      event.preventDefault();
      event.stopPropagation();
      hideHudDirectoryPicker({ status: 'cancelled' });
    }
  }, true);
}

// Electron keeps calling window.filesApi.confirm/chooseDirectory straight —
// these two only route to the HUD dialogs above when there's no native
// dialog to fall back to.
function requestConfirmation(options) {
  return hasCapability('nativeDialogs') ? window.filesApi.confirm(options) : showHudConfirm(options);
}

function requestDirectoryChoice(defaultPath) {
  return hasCapability('nativeDialogs') ? window.filesApi.chooseDirectory(defaultPath) : showHudDirectoryPicker(defaultPath);
}

function openFileEntry(filePath, type) {
  if (!filePath) return;
  if (type === 'directory') {
    clearFileSelection();
    browseDirectory(filePath);
    return;
  }
  if (!hasCapability('openFile')) {
    setFileOperationStatus('OTWIERANIE PLIKÓW NIEDOSTĘPNE W PODGLĄDZIE WWW');
    return;
  }
  runFileOperation('OTWIERANIE…', async () => {
    await window.filesApi.open(filePath);
    document.body.dataset.fileOpenCount = String((Number(document.body.dataset.fileOpenCount) || 0) + 1);
  });
}

function hideFileContextMenu() {
  const menu = document.getElementById('fileContextMenu');
  menu.hidden = true;
  menu.setAttribute('aria-hidden', 'true');
  fileContextPaths = [];
  document.body.dataset.fileContextMenuOpen = 'false';
}

function showFileContextMenu(clientX, clientY) {
  const menu = document.getElementById('fileContextMenu');
  fileContextPaths = [...fileSelection];
  if (fileContextPaths.length === 0) return;
  const multiple = fileContextPaths.length > 1;
  const suffix = multiple ? ` (${fileContextPaths.length})` : '';
  const labels = {
    open: multiple ? `OTWÓRZ${suffix}` : 'OTWÓRZ',
    rename: 'ZMIEŃ NAZWĘ',
    insert: `DODAJ ŚCIEŻKĘ DO TERMINALA${suffix}`,
    'copy-path': `KOPIUJ ŚCIEŻKĘ${suffix}`,
    copy: `KOPIUJ${suffix}`,
    move: `PRZENIEŚ…${suffix}`,
    reveal: 'POKAŻ W FINDERZE',
    // No OS Trash outside Electron — fs.rm is a permanent delete there, so
    // the label says so instead of promising a Kosz that doesn't exist.
    trash: hasCapability('trash') ? `USUŃ DO KOSZA${suffix}` : `USUŃ (NIEODWRACALNE)${suffix}`
  };
  for (const item of menu.querySelectorAll('[data-file-action]')) {
    const action = item.dataset.fileAction;
    item.textContent = labels[action] || item.textContent;
    // Renaming only makes sense for exactly one entry; revealing in Finder
    // needs both exactly one entry AND Electron.
    item.hidden = (multiple && (action === 'rename' || action === 'reveal'))
      || (action === 'reveal' && !hasCapability('reveal'));
  }
  menu.hidden = false;
  menu.setAttribute('aria-hidden', 'false');
  document.body.dataset.fileContextMenuOpen = 'true';
  positionTTYOverlay(menu, clientX, clientY);
}

function hideFileRename() {
  const popover = document.getElementById('fileRenamePopover');
  popover.hidden = true;
  popover.setAttribute('aria-hidden', 'true');
  fileRenameTarget = null;
  document.body.dataset.fileRenameOpen = 'false';
}

function beginFileRename(filePath, { create = false } = {}) {
  const row = [...document.querySelectorAll('#fileList .file-row')].find((item) => item.dataset.path === filePath);
  const popover = document.getElementById('fileRenamePopover');
  const input = document.getElementById('fileRenameInput');
  fileRenameTarget = create ? { mode: 'create', parent: filePath } : { mode: 'rename', path: filePath };
  document.getElementById('fileRenameLabel').textContent = create ? 'NAZWA NOWEGO FOLDERU' : 'NOWA NAZWA';
  input.value = create ? '' : (row?.dataset.name || '');
  popover.hidden = false;
  popover.setAttribute('aria-hidden', 'false');
  document.body.dataset.fileRenameOpen = 'true';
  const anchor = row?.getBoundingClientRect();
  positionTTYOverlay(popover, anchor ? anchor.left : window.innerWidth / 2, anchor ? anchor.bottom : window.innerHeight / 2);
  input.focus();
  input.select();
}

function commitFileRename() {
  const input = document.getElementById('fileRenameInput');
  const name = input.value.trim();
  const target = fileRenameTarget;
  if (!target || !name) {
    hideFileRename();
    return;
  }
  hideFileRename();
  if (target.mode === 'create') {
    runFileOperation('TWORZENIE FOLDERU…', () => window.filesApi.makeDirectory(target.parent, name));
    return;
  }
  runFileOperation('ZMIANA NAZWY…', async () => {
    const result = await window.filesApi.rename(target.path, name);
    if (result?.target) setFileSelection([result.target]);
    document.body.dataset.fileRenameCount = String((Number(document.body.dataset.fileRenameCount) || 0) + 1);
    return result;
  });
}

async function copyPathsToClipboard(paths) {
  const payload = paths.join('\n');
  try {
    const result = await window.clipboardApi?.write(payload);
    if (result?.status !== 'ok') throw new Error('Clipboard unavailable');
    setFileOperationStatus(`SKOPIOWANO ${paths.length === 1 ? 'ŚCIEŻKĘ' : `${paths.length} ŚCIEŻEK`}`);
  } catch {
    setFileOperationStatus('NIE UDAŁO SIĘ SKOPIOWAĆ ŚCIEŻKI');
  }
}

function transferSelection(paths, mode) {
  runFileOperation(mode === 'copy' ? 'KOPIOWANIE…' : 'PRZENOSZENIE…', async () => {
    const choice = await requestDirectoryChoice(currentDirectoryPath());
    if (choice?.status !== 'ok') return null;
    const result = await window.filesApi.transfer(paths, choice.directory, mode);
    document.body.dataset.fileTransferCount = String((Number(document.body.dataset.fileTransferCount) || 0) + 1);
    return result;
  });
}

async function pasteFileClipboardHere() {
  const payload = fileClipboard;
  const destination = currentDirectoryPath();
  if (!payload?.paths?.length || !destination) return;
  const count = payload.paths.length;
  const countLabel = value => value === 1 ? '1 ELEMENT'
    : value % 10 >= 2 && value % 10 <= 4 && (value % 100 < 12 || value % 100 > 14)
      ? `${value} ELEMENTY` : `${value} ELEMENTÓW`;
  await runFileOperation(`WKLEJANIE ${countLabel(count)}…`, async () => {
    const result = await window.filesApi.transfer(payload.paths, destination, payload.mode);
    const results = Array.isArray(result?.results) ? result.results : [];
    const succeeded = results.filter(item => item.status === 'ok').length;
    const failed = Math.max(count - succeeded, 0);
    const message = results.length === 0 || result?.status === 'error'
      ? 'NIE UDAŁO SIĘ UZYSKAĆ WYNIKU WKLEJANIA'
      : failed
        ? `WKLEJONO ${succeeded}/${count} · BŁĘDY: ${failed}`
      : `WKLEJONO ${countLabel(succeeded)}`;
    document.getElementById('fileStatusOperation').textContent = message;
    document.body.dataset.filePasteResult = message;
    return result;
  });
}

async function trashSelection(paths) {
  const hasDirectory = [...document.querySelectorAll('#fileList .file-row')]
    .some((row) => paths.includes(row.dataset.path) && row.dataset.type === 'directory');
  const permanent = !hasCapability('trash');
  // Reversible (real OS Trash, Electron only) skips the prompt for a single
  // file — irreversible (fs.rm, the web preview) always asks, no exceptions.
  if (permanent || hasDirectory || paths.length > 1) {
    const confirmation = await requestConfirmation({
      message: permanent
        ? (paths.length > 1 ? `Usunąć trwale ${paths.length} elementów? Tej operacji nie można cofnąć.` : 'Usunąć trwale ten element? Tej operacji nie można cofnąć.')
        : (paths.length > 1 ? `Przenieść ${paths.length} elementów do Kosza?` : 'Przenieść katalog do Kosza?'),
      detail: paths.slice(0, 8).map((item) => item.split('/').pop()).join('\n'),
      confirmLabel: permanent ? 'Usuń trwale' : 'Do Kosza'
    });
    if (!confirmation?.confirmed) return;
  }
  runFileOperation('USUWANIE…', async () => {
    const result = await window.filesApi.trash(paths);
    clearFileSelection();
    document.body.dataset.fileTrashCount = String((Number(document.body.dataset.fileTrashCount) || 0) + 1);
    return result;
  });
}

function runFileContextAction(action) {
  const paths = [...fileContextPaths];
  hideFileContextMenu();
  if (paths.length === 0) return;
  const row = [...document.querySelectorAll('#fileList .file-row')].find((item) => item.dataset.path === paths[0]);
  if (action === 'open') {
    if (paths.length === 1) {
      openFileEntry(paths[0], row?.dataset.type);
    } else if (hasCapability('openFile')) {
      paths.forEach((item) => window.filesApi.open(item).catch(() => {}));
    } else {
      setFileOperationStatus('OTWIERANIE PLIKÓW NIEDOSTĘPNE W PODGLĄDZIE WWW');
    }
  } else if (action === 'rename') {
    beginFileRename(paths[0]);
  } else if (action === 'insert') {
    insertDroppedPaths(paths, 'browser');
  } else if (action === 'copy-path') {
    copyPathsToClipboard(paths);
  } else if (action === 'copy') {
    fileClipboard = { mode: 'copy', paths };
    document.getElementById('fileStatusOperation').textContent = '';
    updateFileStatusBar();
  } else if (action === 'move') {
    transferSelection(paths, 'move');
  } else if (action === 'reveal') {
    if (hasCapability('reveal')) window.filesApi.reveal(paths[0]).catch(() => {});
  } else if (action === 'trash') {
    trashSelection(paths);
  }
}

function stopFileBrowserPolling() {
  if (fileRefreshTimer !== null) clearTimeout(fileRefreshTimer);
  fileRefreshTimer = null;
}

// A recursive setTimeout (rather than setInterval) so the cadence can adapt
// on the fly: fast (fallback) while fs.watch isn't covering the current
// directory, slow (safety net) once it is — each tick just re-reads
// fileWatchingActive, no need to tear down/recreate a timer to switch.
function scheduleNextFileBrowserPoll() {
  const intervalMs = fileWatchingActive ? FILE_POLL_INTERVAL_WATCHING_MS : FILE_POLL_INTERVAL_FALLBACK_MS;
  fileRefreshTimer = setTimeout(async () => {
    await refreshFileBrowser();
    scheduleNextFileBrowserPoll();
  }, intervalMs);
}

function startFileBrowserPolling() {
  stopFileBrowserPolling();
  scheduleNextFileBrowserPoll();
}

// Tears down the main-process fs.watch for this window. Called wherever the
// FILES panel actually closes (filesystem-ui.js) and on unload — window
// close is also covered independently, main-side, by main.js's own
// webContents 'destroyed' cleanup, so nothing is left watching either way.
function stopFileBrowserWatching() {
  fileWatchingActive = false;
  window.filesApi.stopWatching();
}

function resumeLiveFileBrowser({ refresh = true } = {}) {
  browsedDirectory = null;
  fileBrowserRequestId += 1;
  fileRefreshInFlight = false;
  updateFileBrowserMode('live');
  startFileBrowserPolling();
  if (refresh) refreshFileBrowser();
}

function renderCurrentFileBrowserResult() {
  renderFileBrowser(lastFileBrowserResult);
}

function renderFileBrowser(result) {
  lastFileBrowserResult = result;
  const list = document.getElementById('fileList');
  const viewMode = document.body.dataset.fileViewMode || 'compact';
  list.classList.toggle('file-list--detailed', viewMode === 'detailed');
  list.classList.toggle('file-list--tiles', viewMode === 'tiles');
  document.getElementById('fileListColumns').hidden = viewMode !== 'detailed';
  list.replaceChildren();
  const ready = result?.status === 'ok';
  document.body.dataset.fileBrowserReady = String(ready);
  document.getElementById('fileBrowserError').hidden = ready;
  document.getElementById('fileBrowserSession').textContent = window.tabsApi.activeSessionId
    ? window.tabsApi.activeSessionId.replace('tty-', 'TTY ')
    : 'TTY --';
  document.getElementById('fileBrowserCount').textContent = ready
    ? `${result.totalCount}${result.truncated ? '+' : ''} ITEMS`
    : '-- ITEMS';
  const cwd = ready && result.cwd ? result.cwd : 'N/A';
  const cwdNode = document.getElementById('fileBrowserCwd');
  cwdNode.textContent = `CWD ${cwd}`;
  cwdNode.title = ready && result.cwd ? result.cwd : '';

  if (!ready) {
    hideImagePreview('listing-unavailable');
    clearFileSelection();
    return;
  }
  const visibleEntries = selectableEntries();
  updateSortIndicators();
  const filterCount = document.getElementById('fileFilterCount');
  filterCount.textContent = fileFilterQuery
    ? `${visibleEntries.length}/${result.entries?.length ?? 0}`
    : '';

  // Drop selected paths that no longer exist so the status bar cannot lie.
  const availablePaths = new Set((result.entries || []).map((entry) => entry.fullPath));
  for (const selected of [...fileSelection]) {
    if (!availablePaths.has(selected)) fileSelection.delete(selected);
  }

  const entries = [...visibleEntries];
  if (result.parentPath && !fileFilterQuery) {
    entries.unshift({ name: '..', fullPath: result.parentPath, type: 'directory', parent: true });
  }

  if (entries.length === 0) {
    hideImagePreview('listing-empty');
    const empty = document.createElement('li');
    empty.className = 'file-empty hud-label';
    empty.textContent = fileFilterQuery ? 'BRAK DOPASOWAN' : 'DIRECTORY EMPTY';
    list.append(empty);
    updateFileStatusBar();
    return;
  }

  entries.forEach((entry) => {
    const row = document.createElement('li');
    row.className = `file-row file-row--${entry.type}`;
    if (entry.parent) row.classList.add('file-row--parent');
    row.draggable = true;
    row.dataset.path = entry.fullPath;
    row.dataset.type = entry.type;
    row.dataset.name = entry.name;
    if (isPreviewableImage(entry)) {
      row.classList.add('file-row--image');
      row.dataset.previewable = 'true';
    }
    row.title = entry.fullPath;
    const marker = document.createElement('span');
    marker.className = 'file-marker';
    marker.textContent = fileTypeMarker(entry.type);
    const icon = createFileIcon(entry);
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = entry.parent ? '..' : `${entry.name}${entry.type === 'directory' ? '/' : ''}`;
    const size = document.createElement('span');
    size.className = 'file-size';
    size.textContent = entry.parent ? '' : entry.type === 'directory' ? '--' : formatFileSize(entry.sizeBytes);
    const modified = document.createElement('span');
    modified.className = 'file-modified';
    modified.textContent = entry.parent ? '' : formatFileModified(entry.modifiedMs);
    row.append(marker, icon, name, size, modified);
    list.append(row);
  });
  applySelectionClasses();
  reconcileImagePreviewRow(list);
}

async function refreshRemoteFileBrowser(directoryPath = null) {
  const active = activeSshSession();
  if (!active) return;
  if (!window.filesApi?.listRemote) {
    remoteAvailable = true;
    renderRemoteFileBrowser({ error: 'Remote directory service unavailable' }, active.alias);
    return;
  }
  const { session, alias } = active;
  const sessionId = session.id;
  if (remoteSessionId !== sessionId) {
    remoteSessionId = sessionId;
    remoteDirectory = null;
    remoteAlias = null;
  }
  if (directoryPath !== null) remoteDirectory = directoryPath;
  const requestId = ++remoteRequestId;
  const expectedAlias = directoryPath !== null ? remoteAlias : (remoteAlias || alias || undefined);
  renderRemoteFileBrowser(null, alias);
  try {
    const result = await window.filesApi.listRemote(sessionId, remoteDirectory, showHiddenFiles, expectedAlias);
    if (requestId !== remoteRequestId || sessionId !== window.tabsApi.activeSessionId || !activeSshSession()) return;
    if (result?.alias) remoteAlias = result.alias;
    if (result?.status === 'ok') remoteDirectory = result.cwd;
    renderRemoteFileBrowser(result, result?.alias || remoteAlias || alias);
  } catch (error) {
    if (requestId === remoteRequestId) renderRemoteFileBrowser({ error: error?.message }, alias);
  }
}

async function refreshFileBrowser(directoryPath = null, navigation = null) {
  if (document.getElementById('filesPanel').hidden) return;
  const ssh = activeSshSession();
  if (ssh) {
    if (!remoteAvailable) {
      remoteAvailable = true;
      remoteSessionId = null;
      clearFileSelection();
      hideFileContextMenu();
      hideFileRename();
      hideImagePreview('ssh');
      lastFileBrowserResult = null;
      fileBrowserRequestId += 1;
      fileRefreshInFlight = false;
      stopFileBrowserPolling();
      stopFileBrowserWatching();
    }
    return refreshRemoteFileBrowser(directoryPath);
  }
  if (remoteAvailable) {
    remoteAvailable = false;
    remoteRequestId += 1;
    remoteSessionId = null;
    remoteDirectory = null;
    remoteAlias = null;
    document.getElementById('filesPanel').classList.remove('files-panel--remote-ssh');
    const remoteTree = document.getElementById('remoteFileTree');
    if (remoteTree) { remoteTree.hidden = true; remoteTree.replaceChildren(); }
    if (localFileTitle !== null) document.getElementById('filesSectionTitle').textContent = localFileTitle;
    document.getElementById('dotfilesToggle').hidden = false;
    updateFileBrowserMode('live');
    startFileBrowserPolling();
  }
  if (fileRefreshInFlight) return;
  // A live refresh would rebuild the list under an open menu or rename field.
  if (fileBrowserBusy() && directoryPath === null) return;
  const requestedSessionId = window.tabsApi.activeSessionId;
  const requestedMode = fileBrowserMode;
  const requestedDirectory = requestedMode === 'browsing' ? (directoryPath || browsedDirectory) : null;
  if (!requestedSessionId) {
    renderFileBrowser(null);
    return;
  }

  const requestId = ++fileBrowserRequestId;
  fileRefreshInFlight = true;
  try {
    const [result] = await Promise.all([
      window.filesApi.list(requestedSessionId, requestedDirectory, showHiddenFiles),
      navigation
    ]);
    fileWatchingActive = result?.watching === true;
    if (requestId !== fileBrowserRequestId || requestedSessionId !== window.tabsApi.activeSessionId
      || requestedMode !== fileBrowserMode) return;
    if (requestedMode === 'browsing' && result?.status === 'ok') browsedDirectory = result.cwd;
    renderFileBrowser(result);
  } catch {
    fileWatchingActive = false;
    if (requestId === fileBrowserRequestId && requestedSessionId === window.tabsApi.activeSessionId) renderFileBrowser(null);
  } finally {
    if (requestId === fileBrowserRequestId) fileRefreshInFlight = false;
  }
}

function browseDirectory(directoryPath) {
  if (typeof directoryPath !== 'string' || directoryPath.length === 0) return;
  browsedDirectory = directoryPath;
  fileBrowserRequestId += 1;
  fileRefreshInFlight = false;
  stopFileBrowserPolling();
  updateFileBrowserMode('browsing');
  const sessionId = window.tabsApi.activeSessionId;
  const navigation = window.terminalApi?.changeDirectory?.(sessionId, directoryPath)?.catch(() => {});
  return refreshFileBrowser(directoryPath, navigation);
}

function initializeFileBrowser() {
  window.refreshFileBrowser = refreshFileBrowser;
  const remoteTree = ensureRemoteTree();
  remoteTree.addEventListener('click', event => {
    const button = event.target.closest('button[data-path]');
    if (button) refreshFileBrowser(button.dataset.path);
  });
  const list = document.getElementById('fileList');
  const modeChip = document.getElementById('fileBrowserMode');
  const dotfilesToggle = document.getElementById('dotfilesToggle');

  // Finder semantics: a single click selects, a double click opens or enters.
  list.addEventListener('click', (event) => {
    const row = event.target.closest('.file-row');
    if (!row) {
      clearFileSelection();
      return;
    }
    if (row.classList.contains('file-row--parent')) {
      clearFileSelection();
      return;
    }
    handleRowSelection(row, event);
  });

  list.addEventListener('dblclick', (event) => {
    const row = event.target.closest('.file-row');
    if (!row) return;
    openFileEntry(row.dataset.path, row.dataset.type);
  });

  list.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.file-row');
    event.preventDefault();
    if (!row || row.classList.contains('file-row--parent')) return;
    if (!fileSelection.has(row.dataset.path)) {
      fileSelectionAnchor = row.dataset.path;
      setFileSelection([row.dataset.path]);
    }
    showFileContextMenu(event.clientX, event.clientY);
  });

  list.addEventListener('pointerover', (event) => {
    const row = event.target.closest('.file-row[data-previewable="true"]');
    if (!row || row.contains(event.relatedTarget)) return;
    scheduleImagePreview(row, event.clientX, event.clientY);
  });

  list.addEventListener('pointermove', (event) => {
    const row = event.target.closest('.file-row[data-previewable="true"]');
    if (!row || row.dataset.path !== imagePreviewPath) return;
    imagePreviewCursorX = event.clientX;
    imagePreviewCursorY = event.clientY;
    positionImagePreview();
  });

  list.addEventListener('pointerout', (event) => {
    const row = event.target.closest('.file-row[data-previewable="true"]');
    if (!row || row.contains(event.relatedTarget) || row.dataset.path !== imagePreviewPath) return;
    hideImagePreview('leave');
  });

  list.addEventListener('dragstart', (event) => {
    const row = event.target.closest('.file-row');
    if (!row || !event.dataTransfer) return;
    hideImagePreview('drag');
    // Dragging a selected row carries the whole selection into the terminal.
    const dragged = fileSelection.has(row.dataset.path) && fileSelection.size > 1
      ? [...fileSelection]
      : [row.dataset.path];
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData('text/plain', dragged.join('\n'));
    event.dataTransfer.setData(internalFilePathMime, dragged.join('\n'));
    for (const item of document.querySelectorAll('#fileList .file-row')) {
      if (dragged.includes(item.dataset.path)) item.classList.add('is-dragging');
    }
    document.body.classList.add('file-browser-dragging');
    document.body.dataset.fileBrowserDragStarted = 'true';
  });

  list.addEventListener('dragend', (_event) => {
    for (const item of document.querySelectorAll('#fileList .file-row.is-dragging')) {
      item.classList.remove('is-dragging');
    }
    document.body.classList.remove('file-browser-dragging');
  });

  modeChip.addEventListener('click', () => {
    if (fileBrowserMode === 'browsing') resumeLiveFileBrowser();
  });
  dotfilesToggle.addEventListener('click', toggleDotfiles);

  for (const button of document.querySelectorAll('.file-sort-btn')) {
    button.addEventListener('click', () => {
      const key = button.dataset.sortKey;
      if (fileSortKey === key) fileSortAscending = !fileSortAscending;
      else {
        fileSortKey = key;
        // Sizes and dates read best largest/newest first.
        fileSortAscending = key === 'name';
      }
      renderCurrentFileBrowserResult();
    });
  }

  for (const item of document.getElementById('fileContextMenu').querySelectorAll('[data-file-action]')) {
    item.addEventListener('click', () => runFileContextAction(item.dataset.fileAction));
  }

  document.getElementById('fileNewFolder').addEventListener('click', () => {
    const parent = currentDirectoryPath();
    if (parent) beginFileRename(parent, { create: true });
  });

  document.getElementById('fileFilterToggle').addEventListener('click', toggleFileFilter);

  const filterInput = document.getElementById('fileFilterInput');
  filterInput.addEventListener('input', () => {
    fileFilterQuery = filterInput.value.trim().toLowerCase();
    renderCurrentFileBrowserResult();
  });
  filterInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFileFilter();
    }
  });

  const renameInput = document.getElementById('fileRenameInput');
  renameInput.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commitFileRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      hideFileRename();
      focusTerminal();
    }
  });

  document.addEventListener('pointerdown', (event) => {
    const menu = document.getElementById('fileContextMenu');
    if (!menu.hidden && !menu.contains(event.target)) hideFileContextMenu();
    const popover = document.getElementById('fileRenamePopover');
    if (!popover.hidden && !popover.contains(event.target)) hideFileRename();
    const confirmPopover = document.getElementById('hudConfirmPopover');
    if (!confirmPopover.hidden && !confirmPopover.contains(event.target)) hideHudConfirm(false);
    const directoryPopover = document.getElementById('hudDirectoryPickerPopover');
    if (!directoryPopover.hidden && !directoryPopover.contains(event.target)) hideHudDirectoryPicker({ status: 'cancelled' });
  }, true);

  list.addEventListener('scroll', () => hideImagePreview('scroll'), { passive: true });
  window.addEventListener('resize', positionImagePreview);
  window.addEventListener('blur', () => hideImagePreview('blur'));

  // Pushed by main.js's fs.watch on the resolved directory (debounced there)
  // — just triggers an immediate refresh; refreshFileBrowser's own guards
  // (hidden panel, in-flight, busy) decide whether that actually does
  // anything.
  window.filesApi.onChanged(() => refreshFileBrowser());

  updateFileBrowserMode('live');
  updateDotfilesState();
  updateSortIndicators();
  updateFileStatusBar();
  startFileBrowserPolling();
  initializeHudFileDialogs();
  window.addEventListener('beforeunload', () => {
    stopFileBrowserPolling();
    stopFileBrowserWatching();
  }, { once: true });
}

function toggleFileFilter() {
  const bar = document.getElementById('fileFilterBar');
  if (bar.hidden) openFileFilter(); else closeFileFilter();
}

function openFileFilter() {
  const bar = document.getElementById('fileFilterBar');
  bar.hidden = false;
  document.getElementById('fileFilterToggle').setAttribute('aria-pressed', 'true');
  document.getElementById('fileFilterInput').focus();
}

function closeFileFilter() {
  const bar = document.getElementById('fileFilterBar');
  bar.hidden = true;
  document.getElementById('fileFilterToggle').setAttribute('aria-pressed', 'false');
  document.getElementById('fileFilterInput').value = '';
  fileFilterQuery = '';
  renderCurrentFileBrowserResult();
  focusTerminal();
}

// Keyboard control for the file panel. Only active while the panel is open and the
// terminal does not own the keystroke (the shell keeps priority for plain typing).
// Klawisze kontekstowe zaznaczenia w panelu FILES (Escape, Enter, Backspace,
// Delete) oraz Escape menu kontekstowego. Skróty z modyfikatorem ⌘ są w
// rejestrze akcji - registerFileBrowserActions().
function handleFileBrowserKeydown(event) {
  const panel = document.getElementById('filesPanel');
  if (panel.hidden || bootActive || remoteAvailable) return;
  if (!document.getElementById('fileRenamePopover').hidden) return;
  const filterFocused = document.activeElement === document.getElementById('fileFilterInput');

  if (event.key === 'Escape' && !document.getElementById('fileContextMenu').hidden) {
    event.preventDefault();
    hideFileContextMenu();
    return;
  }
  if (filterFocused) return;
  // Everything below acts on the selection (trash, open, navigation). The
  // selection outlives a click back into the terminal, so these only fire
  // while focus is actually inside FILES - otherwise Backspace typed at the
  // shell prompt would trash the still-selected file.
  if (!panel.contains(document.activeElement)) return;

  const paths = [...fileSelection];
  if (paths.length === 0) return;

  // Klawisze kontekstowe zaznaczenia działają wyłącznie bez modyfikatorów —
  // inaczej np. ⇧⌘Enter jednocześnie otwierałby zaznaczony plik i zoomował panel.
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    clearFileSelection();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const row = [...document.querySelectorAll('#fileList .file-row')].find((item) => item.dataset.path === paths[0]);
    openFileEntry(paths[0], row?.dataset.type);
  } else if (event.key === 'Backspace' || event.key === 'Delete') {
    event.preventDefault();
    trashSelection(paths);
  }
}

// Skróty panelu FILES w rejestrze akcji. Warunki `when` odtwarzają strażników
// dawnego handleFileBrowserKeydown: panel widoczny i bez otwartego popovera
// zmiany nazwy, a skróty na zaznaczeniu dodatkowo bez fokusu w polu filtra i
// z fokusem wewnątrz panelu - inaczej ⌘A/⌘C/⌘V zostają terminalowi.
function registerFileBrowserActions() {
  const { register } = window.actionsApi;
  const panelAvailable = () => !remoteAvailable && !document.getElementById('filesPanel').hidden
    && document.getElementById('fileRenamePopover').hidden;
  const focusInPanel = () => document.getElementById('filesPanel').contains(document.activeElement);
  const panelFocused = () => panelAvailable() && focusInPanel();
  const selectionContext = () => panelFocused()
    && document.activeElement !== document.getElementById('fileFilterInput');
  const withSelection = () => selectionContext() && fileSelection.size > 0;

  register({
    id: 'files.filter',
    title: 'FILES: filtruj',
    defaultKeys: ['Mod+KeyF'],
    when: panelFocused,
    run: openFileFilter
  });
  register({
    id: 'files.new-folder',
    title: 'FILES: nowy folder',
    defaultKeys: ['Mod+Shift+KeyN'],
    when: panelFocused,
    run: () => {
      const parent = currentDirectoryPath();
      if (parent) beginFileRename(parent, { create: true });
    }
  });
  register({
    id: 'files.select-all',
    title: 'FILES: zaznacz wszystko',
    defaultKeys: ['Mod+KeyA'],
    when: selectionContext,
    run: () => setFileSelection(selectableEntries().map((entry) => entry.fullPath))
  });
  register({
    id: 'files.copy-path',
    title: 'FILES: kopiuj ścieżkę',
    defaultKeys: ['Mod+Alt+KeyC'],
    when: withSelection,
    stopPropagation: false,
    run: () => copyPathsToClipboard([...fileSelection])
  });
  register({
    id: 'files.copy',
    title: 'FILES: kopiuj',
    defaultKeys: ['Mod+KeyC'],
    when: withSelection,
    stopPropagation: false,
    run: () => {
      fileClipboard = { mode: 'copy', paths: [...fileSelection] };
      document.getElementById('fileStatusOperation').textContent = '';
      updateFileStatusBar();
    }
  });
  register({
    id: 'files.paste',
    title: 'FILES: wklej',
    defaultKeys: ['Mod+KeyV'],
    when: () => selectionContext() && Boolean(fileClipboard),
    stopPropagation: false,
    run: () => {
      pasteFileClipboardHere();
    }
  });
  document.getElementById('filePasteHere').addEventListener('click', pasteFileClipboardHere);
  // ⌥⌘↑ należy do nawigacji paneów, więc samo ⌘↑ go nie przechwytuje
  // (dopasowanie modyfikatorów w rejestrze jest ścisłe).
  register({
    id: 'files.parent-directory',
    title: 'FILES: katalog nadrzędny',
    defaultKeys: ['Mod+ArrowUp'],
    when: selectionContext,
    stopPropagation: false,
    run: () => {
      const parentPath = lastFileBrowserResult?.parentPath;
      if (parentPath) {
        clearFileSelection();
        browseDirectory(parentPath);
      }
    }
  });
}

// Node-only export for unit tests (test/renderer/file-browser.test.js). This
// file stays a plain global-scope <script> in the browser — `module` is
// undefined there, so this block never runs and browser behavior is
// unchanged. Only the pure, DOM-free functions are exported. sortFileEntries
// and matchesFileFilter close over module-level sort/filter state that the
// browser UI mutates through click handlers (fileSortKey, fileSortAscending,
// fileFilterQuery); the two __set*ForTest helpers let tests drive that state
// without touching the DOM — they have no browser call site.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fileTypeMarker,
    isPreviewableImage,
    matchesFileFilter,
    sortFileEntries,
    __setFileFilterQueryForTest(query) {
      fileFilterQuery = query;
    },
    __setFileSortStateForTest(key, ascending) {
      fileSortKey = key;
      fileSortAscending = ascending;
    }
  };
}
