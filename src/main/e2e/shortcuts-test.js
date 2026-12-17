'use strict';

// E2E skrótów klawiszowych (EDEX_SHORTCUTS_TEST=1). Panes/visual pokrywają
// ⌘D ⇧⌘D ⇧⌘↵ ⌥⌘strzałki ⇧⌘W ⌘T ⌘1 ⌘2 ⇧⌘L ⇧⌘S ⇧⌘.; ten test dokłada resztę:
// ⌘K ⌘F (terminal) ⇧⌘H ⇧⌘F (szukaj w projekcie) oraz skróty panelu FILES (⌘F ⇧⌘N ⌘A ⌘C ⌘↑)
// i wspólne klawisze ⌘F (pierwszeństwo FILES, gdy fokus jest w panelu).
// Zdarzenia idą na `document` jak w pozostałych testach e2e - bez ruchu myszą.

const { app, shell } = require('electron');

function runShortcutsTest(window) {
  const hideWorkspaces = () => window.webContents.executeJavaScript(
    "(() => { const p = document.getElementById('workspacesPanel'); if (p) p.hidden = true; })()"
  ).catch(() => {});
  window.webContents.on('did-finish-load', hideWorkspaces);
  window.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      const openExternal = shell.openExternal;
      const openPath = shell.openPath;
      const openedPaths = [];
      shell.openPath = async (target) => { openedPaths.push(target); return ''; };
      const openedLinks = [];
      shell.openExternal = async (url) => { openedLinks.push(url); };
      try {
        const report = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
          const started = Date.now();
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const isMac = window.edexCapabilities?.platform === 'darwin';
          const mod = isMac ? { metaKey: true } : { ctrlKey: true };
          const press = (code, modifiers = {}) => document.dispatchEvent(new KeyboardEvent('keydown', {
            code, ...mod, bubbles: true, cancelable: true, ...modifiers
          }));
          const pressKey = (target, key) => target.dispatchEvent(new KeyboardEvent('keydown', {
            key, code: key, bubbles: true, cancelable: true
          }));
          const waitUntil = async (condition, label, timeoutMs = 15_000) => {
            const deadline = Date.now() + timeoutMs;
            while (!condition()) {
              if (Date.now() > deadline) throw new Error('timeout: ' + label);
              await wait(100);
            }
          };
          const evidence = {};
          let clears = 0;
          const originalClear = Terminal.prototype.clear;
          Terminal.prototype.clear = function patchedClear(...args) {
            clears += 1;
            return originalClear.apply(this, args);
          };
          const visible = (id) => !document.getElementById(id).hidden;
          const rows = () => [...document.querySelectorAll('#fileList .file-row')];

          const step = async () => {
            await waitUntil(() => document.body.classList.contains('boot-complete')
              && document.getElementById('shellStatus').dataset.state === 'online', 'LINK ONLINE');

            // --- ⌘K clears active pane scrollback
            document.body.focus();
            press('KeyK');
            evidence.cmdKClearsScrollback = clears === 1;
            const foreign = document.createElement('input');
            document.body.append(foreign);
            foreign.focus();
            press('KeyK');
            evidence.cmdKIgnoredInForeignInput = clears === 1;
            foreign.remove();
            await wait(300);

            if (isMac) {
              const workspace = window.tabsApi.library.active();
              const previous = workspace.root;
              workspace.root = '/tmp/finder-shortcut-test';
              const library = window.tabsApi.library;
              const other = library.add('Finder menu test', false, { root: '/tmp/finder-menu-test' });
              try {
                press('KeyF');
                window.workspacesUi.render();
                const option = [...document.querySelectorAll('.wsx-option')].find(button =>
                  button.textContent === 'Otwórz katalog w Finderze' &&
                  button.closest('.wsx-card').textContent.includes(other.name));
                option.click();
                evidence.finderMenuKeepsActiveWorkspace = library.active().id === workspace.id;
              } finally {
                workspace.root = previous;
                library.remove(other.id);
                window.workspacesUi.render();
              }
            }
            window.actionsApi.run('terminal.search');
            evidence.paletteOpensTerminalSearch = visible('terminalSearchBar');
            pressKey(document.getElementById('terminalSearchInput'), 'Escape');
            evidence.escClosesTerminalSearch = !visible('terminalSearchBar');
            const foreignF = document.createElement('input');
            document.body.append(foreignF);
            foreignF.focus();
            press('KeyF');
            evidence.cmdFIgnoredInForeignInput = !visible('terminalSearchBar');
            foreignF.remove();

            evidence.assistantUiAbsent = !document.querySelector('#assistantToggle, #assistantPanel')
              && !window.actionsApi.list().some((action) => action.id === 'view.toggle-assistant');
            if (window.herdrSessions) {
              const initial = visible('herdrSessionsPanel');
              for (const open of [!initial, initial]) {
                press('Digit3');
                await waitUntil(() => visible('herdrSessionsPanel') === open, 'panel Herdr');
                const mode = open ? 'herdr' : 'direct';
                evidence['cmd3Sets' + mode] = (await window.settingsApi.get()).agentEnvironment === mode
                  && document.getElementById('agentEnvironment').value === mode;
              }
            }

            const settingsToggle = document.getElementById('settingsToggle');
            settingsToggle.focus();
            settingsToggle.click();
            const style = document.getElementById('themeStyle');
            const mode = document.getElementById('themeMode');
            evidence.settingsOpens = visible('settingsDialog') && document.activeElement === style;
            evidence.legacySettingsAbsent = !document.querySelector('#localProvider, #settingsSave, #braveApiKey, [data-test-provider]');
            const config = await window.settingsApi.get();
            style.value = 'signal';
            style.dispatchEvent(new Event('change'));
            const accent = document.querySelector('#themeAccents [data-theme-value="violet"]');
            const color = document.querySelector('#themeTerminalColors [data-theme-value="amber"]');
            const terminal = () => window.tabsApi.activeSession().terminal.options;
            for (const value of ['light', 'dark']) {
              mode.value = value;
              mode.dispatchEvent(new Event('change'));
              const focusBefore = getComputedStyle(document.documentElement).getPropertyValue('--s-focus').trim();
              const foregroundBefore = terminal().theme.foreground;
              accent.click();
              color.click();
              const preview = document.getElementById('themePreviewText');
              const cssColor = hex => {
                const span = document.createElement('span');
                span.style.color = hex;
                return span.style.color;
              };
              const focus = getComputedStyle(document.documentElement).getPropertyValue('--s-focus').trim();
              const accentColor = getComputedStyle(accent.firstElementChild).backgroundColor;
              evidence['signalSwatches_' + value] = focus !== focusBefore
                && cssColor(focus) === accentColor && foregroundBefore !== terminal().theme.foreground
                && accent.getAttribute('aria-checked') === 'true' && color.getAttribute('aria-checked') === 'true';
              evidence['signalPreview_' + value] = getComputedStyle(preview).color === cssColor(terminal().theme.foreground)
                && getComputedStyle(preview.parentElement).backgroundColor === cssColor(terminal().theme.background)
                && getComputedStyle(preview).getPropertyValue('--preview-cursor') === terminal().theme.cursor
                && getComputedStyle(preview).fontFamily === terminal().fontFamily;
              accent.focus();
              pressKey(accent, 'ArrowLeft');
              evidence['signalKeyboard_' + value] = document.activeElement === accent.previousElementSibling
                && accent.previousElementSibling.getAttribute('aria-checked') === 'true';
              document.querySelector('#themeTerminalColors [data-theme-value="cyan"]').click();
            }
            const stored = JSON.parse(localStorage.getItem('edex-ui-bk.theme.v1'));
            evidence.settingsAutosave = stored.style === 'signal' && stored.accent === 'amber';
            evidence.legacyConfigPreserved = JSON.stringify((await window.settingsApi.get()).selection) === JSON.stringify(config.selection);
            document.getElementById('themeReset').click();
            pressKey(style, 'Escape');
            evidence.settingsCloses = !visible('settingsDialog') && document.activeElement === settingsToggle;
            evidence.terminalOpensHttps = (await window.terminalApi.openLink('https://example.test/terminal')).opened === true;
            evidence.terminalRejectsUnsupportedLink = await window.terminalApi.openLink('file:///tmp/test').then(
              () => false, (error) => error.message.includes('Unsupported terminal link URL.')
            );

            // --- ⇧⌘H launcher SSH
            press('KeyH', { shiftKey: true });
            evidence.shiftCmdHOpensSsh = visible('sshDialog');
            press('KeyH', { shiftKey: true });
            evidence.shiftCmdHClosesSsh = !visible('sshDialog');

            // --- ⇧⌘F panel "Szukaj w projekcie": tworzony dopiero po otwarciu, Esc usuwa z DOM
            evidence.searchPanelAbsentAtStart = !document.querySelector('.search-panel');
            press('KeyF', { shiftKey: true });
            const searchInput = document.querySelector('.search-panel__input');
            evidence.shiftCmdFOpensProjectSearch = Boolean(searchInput) && document.activeElement === searchInput
              && !visible('terminalSearchBar');
            press('KeyF', { shiftKey: true });
            evidence.shiftCmdFKeepsSinglePanel = document.querySelectorAll('.search-panel').length === 1;
            evidence.projectSearchCloseInPalette = window.actionsApi.list()
              .some((action) => action.id === 'search.project-close' && action.enabled);
            pressKey(searchInput, 'Escape');
            evidence.escClosesProjectSearch = !document.querySelector('.search-panel');

            // --- panel FILES: otwarcie i skróty z fokusem w panelu
            // ⌘2 przełącza OBSZARY; FILES otwiera ukryty przełącznik testowy.
            if (!visible('filesPanel')) document.getElementById('filesGroupToggle').click();
            await waitUntil(() => visible('filesPanel') && rows().length > 0, 'wiersze FILES');
            document.getElementById('fileList').focus();
            evidence.fileListFocused = document.activeElement === document.getElementById('fileList');

            document.getElementById('fileFilterToggle').click();
            evidence.buttonOpensFilter = visible('fileFilterBar') && !visible('terminalSearchBar');
            pressKey(document.getElementById('fileFilterInput'), 'Escape');
            evidence.escClosesFilter = !visible('fileFilterBar');
            document.getElementById('fileList').focus();

            press('KeyN', { shiftKey: true });
            evidence.shiftCmdNOpensNewFolder = visible('fileRenamePopover');
            pressKey(document.getElementById('fileRenameInput'), 'Escape');
            evidence.escClosesNewFolder = !visible('fileRenamePopover');
            await wait(200);
            document.getElementById('fileList').focus();

            press('KeyA');
            const selectedCount = document.querySelectorAll('#fileList .file-row.is-selected').length;
            evidence.cmdASelectsAll = selectedCount > 0 && selectedCount === selectableEntries().length;
            press('KeyC');
            evidence.cmdCFillsFileClipboard = document.getElementById('fileStatusClipboard').textContent.trim() !== '';

            // ⌥⌘C (files.copy-path) kopiuje ścieżki zaznaczonych pozycji do schowka systemowego
            press('KeyC', { altKey: true });
            // The operation status lives in its own span since the FILES
            // status bar was split into selection / clipboard / operation.
            await waitUntil(() => /SKOPIOWANO .*ŚCIEŻ/.test(document.getElementById('fileStatusOperation').textContent), '⌥⌘C kopiowanie ścieżki', 5_000);
            evidence.altCmdCCopiesPath = /SKOPIOWANO .*ŚCIEŻ/.test(document.getElementById('fileStatusOperation').textContent);

            // ⌘V (files.paste) uruchamia operację wklejania ze schowka FILES (przechwycone bez zapisu na dysk)
            let pasteTriggered = false;
            const originalRunFileOperation = window.runFileOperation;
            window.runFileOperation = (label, task) => {
              // Paste now reports the item count in the operation label.
              if (/^WKLEJANIE(?: .*)?…$/.test(label)) {
                pasteTriggered = true;
                return Promise.resolve();
              }
              return originalRunFileOperation(label, task);
            };
            press('KeyV');
            window.runFileOperation = originalRunFileOperation;
            evidence.cmdVTriggersFilePaste = pasteTriggered;

            // ⌘A/⌘C nie działają, gdy fokus jest poza panelem FILES (zostają terminalowi)
            document.querySelectorAll('#fileList .file-row.is-selected').forEach((row) => row.classList.remove('is-selected'));
            document.getElementById('fileList').blur();
            document.body.focus();
            const beforeOutside = document.getElementById('fileStatusSelection').textContent;
            press('KeyA');
            evidence.cmdAIgnoredOutsideFiles = document.getElementById('fileStatusSelection').textContent === beforeOutside
              && document.querySelectorAll('#fileList .file-row.is-selected').length === 0;
            document.getElementById('fileList').focus();

            const modeBefore = document.body.dataset.fileBrowserMode;
            press('ArrowUp');
            await waitUntil(() => document.body.dataset.fileBrowserMode === 'browsing', 'przejście do katalogu nadrzędnego');
            evidence.cmdUpBrowsesParent = modeBefore === 'live' && document.body.dataset.fileBrowserMode === 'browsing';

            // ⇧⌘. przełącza ukryte pliki (panel FILES otwarty)
            const dotsBefore = document.body.dataset.dotfilesVisible;
            press('Period', { shiftKey: true });
            evidence.shiftCmdDotTogglesDotfiles = document.body.dataset.dotfilesVisible !== dotsBefore;
            press('Period', { shiftKey: true });
            evidence.shiftCmdDotRestores = document.body.dataset.dotfilesVisible === dotsBefore;

            press('KeyP', { shiftKey: true });
            evidence.paletteOpened = document.activeElement.matches('.command-palette__filter');
            press('KeyP', { shiftKey: true });
            evidence.paletteClosed = !document.querySelector('.command-palette');

            if (Date.now() - started > 55_000) throw new Error('shortcuts test timed out');
            resolve(evidence);
          };
          step().catch(reject);
        })`);
        if (process.platform === 'darwin') {
          report.menuOpensClickedRoot = openedPaths.includes('/tmp/finder-menu-test');
          report.cmdFOpensActiveRoot = openedPaths.includes('/tmp/finder-shortcut-test');
        }
        report.httpsLinkReachesSystemBrowser = openedLinks.length === 1 && openedLinks[0] === 'https://example.test/terminal';
        console.log(`Shortcuts diagnostics: ${JSON.stringify(report)}`);
        const failures = Object.entries(report).filter(([, value]) => value !== true).map(([key]) => key);
        if (failures.length) throw new Error(`failed checks: ${failures.join(', ')}`);
        console.log('Shortcuts test passed: terminal, FILES and global shortcuts behave as specified.');
        process.exitCode = 0;
      } catch (error) {
        console.error(`Shortcuts test failed: ${error.message}`);
        process.exitCode = 1;
      } finally {
        shell.openPath = openPath;
        shell.openExternal = openExternal;
      }
      app.quit();
    }, 3_500);
  });
}

module.exports = { runShortcutsTest };
