'use strict';

(() => {
  const FILES_OPEN_KEY = 'edex.sidebar.filesOpen.v1';
  const FILES_WIDTH_KEY = 'edex.files.width.v1';
  const FILES_DEFAULT_WIDTH = 390;
  const FILES_MIN_WIDTH = 300;
  const TERMINAL_MIN_WIDTH = 430;
  const FILE_VIEW_MODE_KEY = 'edex.files.viewMode.v1';
  const VIEW_MODES = ['compact', 'detailed', 'tiles'];

  const filesTestMode = new URLSearchParams(window.location.search).get('test') === 'visual';
  if (filesTestMode) {
    try {
      if (window.sessionStorage.getItem('edex.files.width-test-reset') !== '1') {
        window.localStorage.removeItem(FILES_WIDTH_KEY);
        window.sessionStorage.setItem('edex.files.width-test-reset', '1');
      }
    } catch {
      // The visual test will report unavailable storage through its assertions.
    }
  }

  const elements = Object.fromEntries([
    'filesGroupToggle', 'filesGroupState', 'filesPanel', 'filesClose', 'filesResizer',
    'fileList', 'fileListColumns', 'fileViewSwitch'
  ].map((id) => [id, document.getElementById(id)]));

  if (!elements.filesPanel || !elements.filesResizer) return;

  const filesResizer = createPanelResizer({
    storageKey: FILES_WIDTH_KEY,
    defaultWidth: FILES_DEFAULT_WIDTH,
    minWidth: FILES_MIN_WIDTH,
    terminalMinWidth: TERMINAL_MIN_WIDTH,
    cssVariable: '--files-panel-width',
    resizingBodyClass: 'files-resizing',
    datasetWidthKey: 'filesPanelWidth',
    panel: elements.filesPanel,
    resizer: elements.filesResizer,
    workspace: document.querySelector('.workspace'),
    skipResizeWhenHidden: true
  });

  function openFilesPanel() {
    if (!document.body.classList.contains('system-group-hidden')) setSystemGroupVisible(false);
    filesResizer.applyPreferredWidth();
    elements.filesPanel.hidden = false;
    elements.filesGroupToggle.setAttribute('aria-expanded', 'true');
    elements.filesGroupToggle.setAttribute('aria-pressed', 'true');
    elements.filesGroupToggle.classList.add('is-on');
    elements.filesGroupState.textContent = 'ON';
    writeSetting(FILES_OPEN_KEY, true);
    document.body.dataset.filesPanelOpen = 'true';
    document.body.dataset.filesToggleCount = String((Number(document.body.dataset.filesToggleCount) || 0) + 1);
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    window.refreshFileBrowser?.();
  }

  function closeFilesPanel() {
    if (elements.filesPanel.hidden) return;
    elements.filesPanel.hidden = true;
    elements.filesGroupToggle.setAttribute('aria-expanded', 'false');
    elements.filesGroupToggle.setAttribute('aria-pressed', 'false');
    elements.filesGroupToggle.classList.remove('is-on');
    elements.filesGroupState.textContent = 'OFF';
    writeSetting(FILES_OPEN_KEY, false);
    document.body.dataset.filesPanelOpen = 'false';
    document.body.dataset.filesToggleCount = String((Number(document.body.dataset.filesToggleCount) || 0) + 1);
    // No point holding an fs.watch open on a directory nobody's looking at.
    stopFileBrowserWatching();
    window.dispatchEvent(new Event('resize'));
  }

  function toggleFilesPanel() {
    if (elements.filesPanel.hidden) openFilesPanel(); else closeFilesPanel();
  }

  elements.filesGroupToggle.addEventListener('click', toggleFilesPanel);
  elements.filesClose?.addEventListener('click', closeFilesPanel);

  function readViewMode() {
    try {
      const stored = window.localStorage.getItem(FILE_VIEW_MODE_KEY);
      return VIEW_MODES.includes(stored) ? stored : 'compact';
    } catch {
      return 'compact';
    }
  }

  function applyViewMode(mode) {
    const nextMode = VIEW_MODES.includes(mode) ? mode : 'compact';
    document.body.dataset.fileViewMode = nextMode;
    for (const button of elements.fileViewSwitch.querySelectorAll('[data-view-mode]')) {
      const isOn = button.dataset.viewMode === nextMode;
      button.classList.toggle('is-on', isOn);
      button.setAttribute('aria-pressed', String(isOn));
    }
    try {
      window.localStorage.setItem(FILE_VIEW_MODE_KEY, nextMode);
    } catch {
      // View mode persistence is optional when storage is unavailable.
    }
    window.renderCurrentFileBrowserResult?.();
  }

  if (elements.fileViewSwitch) {
    for (const button of elements.fileViewSwitch.querySelectorAll('[data-view-mode]')) {
      button.addEventListener('click', () => applyViewMode(button.dataset.viewMode));
    }
  }

  applyViewMode(readViewMode());
  filesResizer.initialize();
  // FILES nie jest już widokiem użytkownika (wariant A): zapisany stan
  // otwartego panelu przywracamy wyłącznie w trybach e2e, które nadal
  // testują file-browser.js. Na starcie zwykłej aplikacji panel zostaje
  // ukryty, a ⌘2 przełącza OBSZARY.
  const isAutomatedTest = new URLSearchParams(window.location.search).has('test');
  if (isAutomatedTest && readSetting(FILES_OPEN_KEY)) openFilesPanel();
  else if (readSetting('edex.sidebar.systemHidden.v1')) setSystemGroupVisible(false);
})();
