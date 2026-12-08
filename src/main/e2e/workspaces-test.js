'use strict';

// E2E launchera „Obszary robocze”. Sprawdza realny DOM okna po starcie:
// położenie panelu w siatce, menu „+”, dialog Nowy projekt, przełączanie ⌘2
// bez zmiany stanu SYSTEM i układ z HERDR. Nie tworzy folderów ani repo —
// dialog jest tylko otwierany i zamykany. userData jest izolowany w main.js.

const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

function isRendererError(level) {
  // Electron 43: details.level to 'error' | 'warning' | 'info' | 'verbose'.
  return level === 'error' || level === 3 || level === '3';
}

function runWorkspacesTest(window) {
  const interactive = process.env.EDEX_WORKSPACES_TEST_INTERACTIVE === '1';
  // Zamknięcie okna przed ukończeniem scenariusza oznacza błąd także w gotowym pakiecie.
  process.exitCode = 1;
  let testStarted = false;
  const testWatchdog = setTimeout(() => {
    console.error('Workspaces UI test failed: did-finish-load was not received within 30 seconds.');
    process.exitCode = 1;
    app.quit();
  }, 30_000);
  const consoleErrors = [];
  // Electron 43: jedyny argument to Event<WebContentsConsoleMessageEventParams>.
  // Listener z dodatkowymi parametrami dostaje deprecated, pozycyjne argumenty.
  window.webContents.on('console-message', (details) => {
    if (!isRendererError(details?.level)) return;
    consoleErrors.push(`${details.message || ''} (${details.sourceId || ''}:${details.lineNumber ?? '?'})`);
  });

  window.webContents.once('did-finish-load', () => {
    if (testStarted) return;
    testStarted = true;
    clearTimeout(testWatchdog);
    if (interactive) window.show();
    setTimeout(async () => {
      try {
        const root = fs.realpathSync(app.getPath('userData'));
        const project = fs.mkdtempSync(path.join(root, 'cwd-'));
        const assignmentRoot = fs.mkdtempSync(path.join(root, 'workspace-assignment-'));
        const originalShowOpenDialog = dialog.showOpenDialog;
        dialog.showOpenDialog = async (windowOrOptions, maybeOptions) => {
          const options = maybeOptions || windowOrOptions;
          if (options?.title === 'Wybierz folder obszaru roboczego') {
            return { canceled: false, filePaths: [assignmentRoot] };
          }
          return originalShowOpenDialog.call(dialog, windowOrOptions, maybeOptions);
        };
        let report;
        try {
          report = await window.webContents.executeJavaScript(`(async () => {
          const panel = document.getElementById('workspacesPanel');
          const workspace = document.querySelector('.workspace');
          const chip = document.getElementById('workspacesToggle');
          const addMenu = document.getElementById('workspacesAddMenu');
          const dialog = document.getElementById('workspacesDialog');
          const herdr = document.getElementById('herdrSessionsPanel');
          const tracks = () => getComputedStyle(workspace).gridTemplateColumns.trim().split(/\\s+/).length;
          const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          const result = {};

          result.panelInGrid = Boolean(panel && panel.parentElement === workspace);
          result.panelVisible = !panel.hidden && panel.getBoundingClientRect().width > 0;
          result.chipOn = chip.getAttribute('aria-pressed') === 'true';
          result.threeColumns = tracks() === 3;
          result.uiReady = typeof window.workspacesUi?.state === 'function';
          result.defaultOpen = window.workspacesUi.state().isOpen === true;
          result.filesRemoved = document.getElementById('filesGroupToggle').hidden === true
            && document.getElementById('filesPanel').hidden === true;
          result.shortcutAction = window.actionsApi.list().some((action) => action.id === 'view.toggle-workspaces');
          result.defaultWorkspaces = document.querySelectorAll('#workspacesList .wsx-row').length >= 1;

          document.getElementById('workspacesAdd').click();
          result.menuOpens = addMenu.hidden === false && addMenu.querySelectorAll('[data-wsx-mode]').length === 4;

          addMenu.querySelector('[data-wsx-mode="new"]').click();
          result.menuCloses = addMenu.hidden === true;
          result.dialogOpens = dialog.open === true
            && document.getElementById('workspacesDialogTitle').textContent === 'Nowy projekt'
            && document.getElementById('workspacesValueLabel').textContent === 'Nazwa projektu'
            && document.getElementById('workspacesLocationChange').hidden === false;

          for (let i = 0; i < 40 && document.getElementById('workspacesLocation').textContent === '…'; i++) {
            await sleep(100);
          }
          result.locationLoaded = document.getElementById('workspacesLocation').textContent.length > 1;
          document.getElementById('workspacesDialogCancel').click();
          result.dialogCloses = dialog.open === false;

          const systemBefore = document.body.classList.contains('system-group-hidden');
          window.workspacesUi.toggle();
          result.toggleHides = panel.hidden === true && chip.getAttribute('aria-pressed') === 'false' && tracks() === 2;
          result.toggleKeepsSystem = document.body.classList.contains('system-group-hidden') === systemBefore;
          window.workspacesUi.toggle();
          result.toggleShows = panel.hidden === false && tracks() === 3;

          herdr.hidden = false;
          result.herdrFourColumns = tracks() === 4;
          herdr.hidden = true;
          result.herdrRestored = tracks() === 3;
          const tabs = window.tabsApi;
          const original = tabs.library.active();
          const item = tabs.library.add('Test menu', false);
          window.workspacesUi.render();
          const row = () => document.querySelector('.wsx-row[data-workspace-id="' + item.id + '"]');
          const dragHandle = row().parentElement.querySelector('.wsx-drag-handle');
          const initialTarget = document.querySelector('.wsx-item');
          const transfer = new DataTransfer();
          dragHandle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
          const targetBounds = initialTarget.getBoundingClientRect();
          initialTarget.dispatchEvent(new DragEvent('dragover', {
            bubbles: true, cancelable: true, clientY: targetBounds.top, dataTransfer: transfer
          }));
          initialTarget.dispatchEvent(new DragEvent('drop', {
            bubbles: true, cancelable: true, clientY: targetBounds.top, dataTransfer: transfer
          }));
          dragHandle.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer }));
          result.dragOrderChanged = tabs.library.state.workspaces[0]?.id === item.id;
          const storedOrder = JSON.parse(localStorage.getItem('edex-ui-bk.workspaceSession.v2') || 'null');
          result.dragOrderPersisted = JSON.parse(JSON.stringify(tabs.library.state)).workspaces[0]?.id === item.id
            && storedOrder?.workspaces?.[0]?.id === item.id;
          const option = (index) => {
            row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            row().parentElement.querySelectorAll('.wsx-options button')[index].click();
          };
          const confirm = () => document.querySelector('#workspaceDialog [value="ok"]').click();
          let card = row().parentElement;
          let trigger = card.querySelector('.wsx-more');
          let menu = card.querySelector('.wsx-options');
          row().dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: 220, clientY: 180
          }));
          result.contextMenuOpens = menu.matches(':popover-open');
          result.contextMenuLabel = [...menu.querySelectorAll('.wsx-option')].some(option => option.textContent === 'Przypisz katalog…');
          window.workspacesUi.render();
          window.dispatchEvent(new CustomEvent('workspaces:changed'));
          await sleep(120);
          result.contextMenuSurvivesRefresh = menu.isConnected && menu.matches(':popover-open');
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          await sleep(0);
          card = row().parentElement;
          trigger = card.querySelector('.wsx-more');
          menu = card.querySelector('.wsx-options');
          const cardBounds = card.getBoundingClientRect();
          const triggerBounds = trigger.getBoundingClientRect();
          result.triggerInside = triggerBounds.left >= cardBounds.left && triggerBounds.right <= cardBounds.right;
          trigger.click();
          result.floatingMenu = card.querySelector('.wsx-options').matches(':popover-open') &&
            card.getBoundingClientRect().height === cardBounds.height;
          const popup = card.querySelector('.wsx-options');
          const bounds = popup.getBoundingClientRect();
          result.menuFits = bounds.left >= 0 && bounds.right <= innerWidth &&
            popup.scrollWidth === popup.clientWidth && [...popup.children].every(button => {
              const range = document.createRange();
              range.selectNodeContents(button);
              return range.getClientRects().length === 1;
            });
          trigger.click();
          option(0);
          document.getElementById('workspaceName').value = 'Po zmianie';
          confirm();
          await sleep(80);
          result.renamed = row().textContent.includes('Po zmianie') && tabs.library.active() === original;
          option(1);
          confirm();
          await sleep(80);
          result.removed = !row() && tabs.library.active() === original;
          const assignmentRoot = ${JSON.stringify(assignmentRoot)};
          const workspacesBeforeAssignment = tabs.library.state.workspaces.length;
          const menuTarget = tabs.library.add('Folder z menu', false);
          const menuTargetId = menuTarget.id;
          result.menuTargetSwitched = await tabs.changeWorkspace(menuTargetId);
          for (let i = 0; i < 100 && !tabs.activeSession()?.online; i++) await sleep(50);
          tabs.saveNow();
          const menuSession = JSON.stringify(menuTarget.session);
          const menuRow = () => document.querySelector('.wsx-row[data-workspace-id="' + menuTargetId + '"]');
          menuRow().parentElement.querySelector('.wsx-more').click();
          const menuAssign = [...menuRow().parentElement.querySelectorAll('.wsx-option')]
            .find(option => option.textContent === 'Przypisz katalog…');
          menuAssign?.click();
          for (let i = 0; i < 100 && menuTarget.root !== assignmentRoot; i++) await sleep(50);
          const menuStored = JSON.parse(localStorage.getItem('edex-ui-bk.workspaceSession.v2') || 'null');
          const menuReadback = menuStored?.workspaces?.find(workspace => workspace.id === menuTargetId);
          result.menuAssignmentPreservedIdentity = menuTarget.id === menuTargetId
            && menuTarget.name === 'Folder z menu'
            && tabs.library.state.workspaces.length === workspacesBeforeAssignment + 1;
          result.menuAssignmentPreservedSession = JSON.stringify(menuTarget.session) === menuSession;
          result.menuAssignmentPersisted = menuTarget.root === assignmentRoot
            && menuTarget.source === 'local' && menuReadback?.root === assignmentRoot
            && menuReadback?.name === menuTarget.name && JSON.stringify(menuReadback?.session) === menuSession;

          result.paletteAssignmentActionAvailable = window.actionsApi.list()
            .some(action => action.id === 'workspaces.assign-directory');
          result.paletteCreateActionRan = window.actionsApi.run('workspace.new');
          for (let i = 0; i < 100 && !document.getElementById('workspaceDialog').open; i++) await sleep(20);
          document.getElementById('workspaceName').value = 'Folder z palety';
          confirm();
          for (let i = 0; i < 100 && tabs.library.active()?.name !== 'Folder z palety'; i++) await sleep(50);
          const paletteTarget = tabs.library.active();
          const paletteTargetId = paletteTarget.id;
          tabs.saveNow();
          const paletteSession = JSON.stringify(paletteTarget.session);
          const paletteWorkspaceCount = tabs.library.state.workspaces.length;
          window.workspacesUi.close();
          const palettePanelWasClosed = document.getElementById('workspacesPanel').hidden;
          result.paletteAssignmentActionRan = window.actionsApi.run('workspaces.assign-directory');
          for (let i = 0; i < 100 && paletteTarget.root !== assignmentRoot; i++) await sleep(50);
          const paletteStored = JSON.parse(localStorage.getItem('edex-ui-bk.workspaceSession.v2') || 'null');
          const paletteReadback = paletteStored?.workspaces?.find(workspace => workspace.id === paletteTargetId);
          result.paletteAssignmentPreservedIdentity = palettePanelWasClosed
            && paletteTarget.id === paletteTargetId && paletteTarget.name === 'Folder z palety'
            && tabs.library.state.activeId === paletteTargetId
            && tabs.library.state.workspaces.length === paletteWorkspaceCount;
          result.paletteAssignmentPreservedSession = JSON.stringify(paletteTarget.session) === paletteSession;
          result.paletteAssignmentPersisted = paletteTarget.root === assignmentRoot
            && paletteTarget.source === 'local' && paletteReadback?.root === assignmentRoot
            && paletteReadback?.name === paletteTarget.name
            && JSON.stringify(paletteReadback?.session) === paletteSession;
          await tabs.changeWorkspace(menuTargetId, true);
          await tabs.changeWorkspace(original.id, true);
          window.workspacesUi.open();
          const root = ${JSON.stringify(root)};
          tabs.library.setRoot(root);
          const old = tabs.activeSession();
          window.terminalApi.write(old.id, 'cd / && exit\\n');
          for (let i = 0; i < 100 && (!tabs.activeSession()?.online || tabs.activeSession() === old); i++) await sleep(100);
          const replacement = tabs.activeSession();
          result.respawnWorkspaceRoot = replacement !== old && await checkRoot(replacement);
          const fresh = await createTerminalSession();
          result.newTabWorkspaceRoot = await checkRoot(fresh);
          async function checkRoot(session) {
            window.terminalApi.write(session.id, 'pwd\\n');
            const buffer = session.terminal.buffer.active;
            for (let i = 0; i < 100; i++) {
              if (Array.from({ length: buffer.length }, (_, n) =>
                buffer.getLine(n).translateToString(true)).join('').includes(root)) return true;
              await sleep(100);
            }
            return false;
          }
          window.terminalApi.write(fresh.id, 'exit\\n');
          for (let i = 0; i < 100 && tabs.sessions.has(fresh.id); i++) await sleep(100);
          const columns = [replacement];
          async function split(anchor, direction) {
            return createTerminalSession({ splitFrom: anchor.id, direction });
          }
          const project = ${JSON.stringify(project)};
          window.terminalApi.write(columns[0].id, 'cd ' + JSON.stringify(project) + '\\n');
          for (let i = 0; i < 100 && columns[0].lastCwd !== project; i++) await sleep(100);
          // Leave a gap in global PTY numbers, as when another workspace used one.
          tabs.allocateSessionNumber();
          columns.push(await splitActivePane('cycle'));
          window.terminalApi.write(columns[1].id, 'printf "cwd-test=%s" "$PWD"\\n');
          const buffer = columns[1].terminal.buffer.active;
          const output = () => Array.from({ length: buffer.length }, (_, i) =>
            buffer.getLine(i).translateToString(true)).join('');
          for (let i = 0; i < 100 && !output().includes('cwd-test=' + project); i++) await sleep(100);
          result.splitProjectDirectory = output().includes('cwd-test=' + project);
          for (let i = 2; i < 4; i++) columns.push(await split(columns[i - 1], 'row'));
          result.fifthColumnBlocked = await split(columns[3], 'row') === null;
          for (const column of columns) {
            const middle = await split(column, 'column');
            const bottom = await split(middle, 'column');
            if (await split(bottom, 'column')) throw new Error('Fourth row allowed');
          }
          result.twelveTerminals = tabs.sessions.size === 12 &&
            document.querySelector('.wsx-row.is-active .wsx-row-meta').textContent.includes('12 terminali');
          const terminals = [...document.querySelectorAll('.wsx-terminals .wsx-terminal')];
          result.sidebarListsAll = terminals.length === 12 && terminals.every((entry, index) => entry.textContent === 'Terminal ' + (index + 1));
          terminals[0].click();
          result.sidebarFocus = tabs.activeSessionId === terminals[0].dataset.sessionId &&
            document.querySelector('.wsx-terminal[aria-current="true"]').dataset.sessionId === tabs.activeSessionId;
          await window.workbenchUi.openBrowser();
          document.getElementById('workspaceNewPage').click();
          for (let i = 0; i < 50 && document.querySelectorAll('.wsx-browser').length !== 2; i++) await sleep(50);
          result.twoBrowsers = document.querySelectorAll('.wsx-browser').length === 2;
          document.querySelector('.wsx-browser').click();
          for (let i = 0; i < 50 && !window.workbenchUi.browserEntries(original.id)[0]?.selected; i++) await sleep(50);
          result.firstBrowserSelected = window.workbenchUi.browserEntries(original.id)[0]?.selected === true;
          const sidebarBrowser = document.querySelector('.wsx-browser');
          sidebarBrowser.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: 220, clientY: 180
          }));
          const sidebarBrowserMenu = document.getElementById('workspaceBrowserContextMenu');
          result.sidebarBrowserRightClickMenu = !sidebarBrowserMenu.hidden
            && [...sidebarBrowserMenu.querySelectorAll('[role="menuitem"]')]
              .some(option => option.textContent.trim() === 'Zamknij');
          sidebarBrowserMenu.querySelector('[data-action="close"]').click();
          for (let i = 0; i < 100 && window.workbenchUi.browserEntries(original.id).length !== 1; i++) await sleep(50);
          result.sidebarBrowserRightClickClose = window.workbenchUi.browserEntries(original.id).length === 1
            && !document.getElementById('workspaceBrowser').hidden;
          const lastSidebarBrowser = document.querySelector('.wsx-browser');
          lastSidebarBrowser.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: 220, clientY: 180
          }));
          document.getElementById('workspaceBrowserContextMenu').querySelector('[data-action="close"]').click();
          for (let i = 0; i < 100 && !document.getElementById('workspaceBrowser').hidden; i++) await sleep(50);
          result.sidebarBrowserLastRightClickClose = document.getElementById('workspaceBrowser').hidden
            && window.workbenchUi.browserEntries(original.id).length === 0;
          document.querySelector('.wsx-terminal[data-session-id]').click();
          await sleep(100);
          result.backToTerminal = !!document.querySelector('.wsx-terminal[data-session-id][aria-current]');
          const sidebarTerminal = [...document.querySelectorAll('.wsx-terminal[data-session-id]')].at(-1);
          const sidebarTerminalId = sidebarTerminal?.dataset.sessionId;
          sidebarTerminal?.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: 220, clientY: 180
          }));
          const sidebarTerminalMenu = document.getElementById('ttyContextMenu');
          result.sidebarTerminalRightClickMenu = !sidebarTerminalMenu.hidden
            && sidebarTerminalMenu.dataset.scope === 'pane'
            && !sidebarTerminalMenu.querySelector('[data-action="close"]').disabled;
          sidebarTerminalMenu.querySelector('[data-action="close"]').click();
          for (let i = 0; i < 100 && tabs.sessions.has(sidebarTerminalId); i++) await sleep(50);
          result.sidebarTerminalRightClickClose = !!sidebarTerminalId
            && !tabs.sessions.has(sidebarTerminalId)
            && document.querySelectorAll('.wsx-terminal[data-session-id]').length === 11;
          window.themeApi.set({ style: 'signal', mode: 'dark' });
          await tabs.changeWorkspace(tabs.library.add('Test kart', false).id);
          const selected = () => [...document.querySelectorAll('.tty-strip .tty-tab.is-active')];
          const only = kind => selected().length === 1 && (selected()[0].dataset.kind || 'terminal') === kind;
          result.onlyTerminal = only('terminal');
          document.getElementById('workspaceAddChat').click();
          result.onlyChat = only('chat');
          await window.workbenchUi.openBrowser();
          document.querySelector('#workspaceTabs [data-kind="browser"]').click();
          result.onlyBrowser = only('browser');
          const topBrowser = document.querySelector('#workspaceTabs .workspace-tab-group[data-key="browser"] .workspace-tab');
          topBrowser.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: 220, clientY: 180
          }));
          const topBrowserMenu = document.getElementById('workspaceBrowserContextMenu');
          const terminalMenu = document.getElementById('ttyContextMenu');
          const itemStyle = menu => getComputedStyle(menu.querySelector('[data-action="close"]'));
          result.contextMenuStylesMatch = ['width', 'borderRadius', 'padding'].every(prop =>
            getComputedStyle(topBrowserMenu)[prop] === getComputedStyle(terminalMenu)[prop])
            && ['fontFamily', 'fontSize', 'lineHeight', 'padding'].every(prop =>
              itemStyle(topBrowserMenu)[prop] === itemStyle(terminalMenu)[prop]);
          result.topBrowserRightClickMenu = !topBrowserMenu.hidden
            && [...topBrowserMenu.querySelectorAll('[role="menuitem"]')]
              .some(option => option.textContent.trim() === 'Zamknij');
          topBrowserMenu.querySelector('[data-action="close"]').click();
          for (let i = 0; i < 100 && !document.getElementById('workspaceBrowser').hidden; i++) await sleep(50);
          result.topBrowserRightClickClose = document.getElementById('workspaceBrowser').hidden
            && window.workbenchUi.browserEntries(tabs.library.state.activeId).length === 0;
          await window.workbenchUi.openBrowser();
          const topBrowserClose = document.querySelector('#workspaceTabs .workspace-tab-group[data-key="browser"] .workspace-tab-close');
          topBrowserClose?.click();
          for (let i = 0; i < 100 && !document.getElementById('workspaceBrowser').hidden; i++) await sleep(50);
          result.topBrowserCloseButton = !!topBrowserClose
            && document.getElementById('workspaceBrowser').hidden
            && window.workbenchUi.browserEntries(tabs.library.state.activeId).length === 0;
          document.querySelector('#workspaceTabs [data-kind="chat"]').click();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          result.chatAgain = only('chat');
          return result;
        })()`);
        } finally {
          dialog.showOpenDialog = originalShowOpenDialog;
        }

        if (app.isPackaged && process.platform === 'darwin') {
          const expected = require('node:child_process').execFileSync('/usr/bin/plutil',
            ['-extract', 'CFBundleVersion', 'raw', '-o', '-', path.join(process.resourcesPath, '..', 'Info.plist')],
            { encoding: 'utf8' }).trim();
          const label = await window.webContents.executeJavaScript("document.getElementById('appVersion').innerText");
          if (label !== 'v' + expected) throw Error('Niepoprawna wersja w nagłówku: ' + label);
          console.log('Wersja w nagłówku: ' + label);
        }
        if (process.env.EDEX_TABS_SCREENSHOT) {
          const bounds = await window.webContents.executeJavaScript(`(() => {
            const { x, y, width, height } = document.querySelector('.tty-strip').getBoundingClientRect();
            return { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height) };
          })()`);
          const capture = await window.webContents.capturePage(bounds);
          require('node:fs').writeFileSync(process.env.EDEX_TABS_SCREENSHOT, capture.toPNG());
        }
        console.log(`Workspaces UI diagnostics: ${JSON.stringify(report)}`);
        if (consoleErrors.length) console.warn(`Renderer console errors: ${JSON.stringify(consoleErrors)}`);
        const requiredChecks = [
          'panelInGrid', 'panelVisible', 'chipOn', 'threeColumns', 'uiReady', 'defaultOpen',
          'filesRemoved', 'shortcutAction', 'defaultWorkspaces', 'menuOpens', 'menuCloses',
          'dialogOpens', 'locationLoaded', 'dialogCloses', 'toggleHides', 'toggleKeepsSystem',
          'toggleShows', 'herdrFourColumns', 'herdrRestored', 'triggerInside', 'floatingMenu',
          'menuFits', 'renamed', 'removed', 'respawnWorkspaceRoot', 'newTabWorkspaceRoot',
          'menuTargetSwitched', 'menuAssignmentPreservedIdentity', 'menuAssignmentPreservedSession',
          'menuAssignmentPersisted', 'paletteAssignmentActionAvailable', 'paletteCreateActionRan',
          'paletteAssignmentActionRan', 'paletteAssignmentPreservedIdentity',
          'paletteAssignmentPreservedSession', 'paletteAssignmentPersisted',
          'dragOrderChanged', 'dragOrderPersisted', 'contextMenuOpens', 'contextMenuLabel',
          'contextMenuSurvivesRefresh',
          'splitProjectDirectory', 'fifthColumnBlocked', 'twelveTerminals', 'sidebarListsAll',
          'sidebarFocus', 'twoBrowsers', 'firstBrowserSelected', 'backToTerminal',
          'sidebarBrowserRightClickMenu', 'sidebarBrowserRightClickClose', 'sidebarBrowserLastRightClickClose',
          'sidebarTerminalRightClickMenu', 'sidebarTerminalRightClickClose',
          'contextMenuStylesMatch', 'topBrowserRightClickMenu', 'topBrowserRightClickClose', 'topBrowserCloseButton',
          'onlyTerminal', 'onlyChat', 'onlyBrowser', 'chatAgain'
        ];
        const missing = requiredChecks.filter((key) => !Object.hasOwn(report, key));
        if (missing.length) throw new Error(`missing checks: ${missing.join(', ')}`);
        const failures = requiredChecks.filter((key) => report[key] !== true);
        if (failures.length) throw new Error(`failed checks: ${failures.join(', ')}`);
        console.log(`WORKSPACES_E2E_PASS ${requiredChecks.length}`);
        console.log('Workspaces UI test passed: panel, + menu, dialog, toggle, grid and terminal behavior all work.');
        process.exitCode = 0;
      } catch (error) {
        console.error(`Workspaces UI test failed: ${error.stack || error.message}`);
        process.exitCode = 1;
      }
      if (!interactive) app.quit();
    }, 3_000);
  });
  window.webContents.once('did-fail-load', (_event, errorCode, errorDescription) => {
    if (testStarted) return;
    clearTimeout(testWatchdog);
    console.error(`Workspaces UI test failed: page load failed (${errorCode}: ${errorDescription}).`);
    process.exitCode = 1;
    app.quit();
  });
}

module.exports = { runWorkspacesTest };
