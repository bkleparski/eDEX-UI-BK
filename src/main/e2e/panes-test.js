'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { checkTerminalClipboard } = require('./clipboard-test');

function runPanesTest(window, terminalPids) {

    window.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          await checkTerminalClipboard(window);
          // Capture the first complete 2×2 before testing the next cycle.
          const screenshotPath = (async () => {
            for (let attempt = 0; attempt < 80; attempt += 1) {
              const ready = await window.webContents.executeJavaScript(
                "document.body.dataset.paneScreenshotReady === 'true'"
              );
              if (ready) {
                const target = path.join(os.tmpdir(), 'edex-ui-bk-split-panes.png');
                fs.writeFileSync(target, (await window.webContents.capturePage()).toPNG());
                return target;
              }
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
            return null;
          })();

          const report = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            const started = Date.now();
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const press = (code, modifiers = {}) => document.dispatchEvent(new KeyboardEvent('keydown', {
              code, metaKey: true, bubbles: true, cancelable: true, ...modifiers
            }));
            const view = () => document.querySelector('.terminal-tab-view:not([hidden])');
            const panes = () => [...view().querySelectorAll('.terminal-instance')];
            const tabs = () => [...document.querySelectorAll('#ttyTabs .tty-tab')];
            const activePane = () => document.body.dataset.activePaneId;
            const evidence = {};
            const step = async () => {
              evidence.startsWithOnePane = panes().length === 1 && tabs().length === 1;

              // 1. cmd+D splits the pane side by side inside the same tab
              press('KeyD');
              await wait(900);
              evidence.splitAddsPane = panes().length === 2 && tabs().length === 1;
              evidence.splitIsHorizontal = view().querySelector('.terminal-split')?.dataset.direction === 'row';
              evidence.splitHasSplitter = view().querySelectorAll('.terminal-splitter').length === 1;
              evidence.newPaneFocused = activePane() === panes()[1].dataset.sessionId;
              evidence.tabCountsPanes = tabs()[0].dataset.paneCount === '2';

              // Fill the two lower quadrants with the same shortcut.
              const first = panes()[0];
              const second = panes()[1];
              press('KeyD');
              await wait(900);
              evidence.stackAddsPane = panes().length === 3;
              evidence.nestedSplitIsVertical = Boolean(
                view().querySelector('.terminal-split[data-direction="row"] .terminal-split[data-direction="column"]')
              );
              const active = () => window.tabsApi.activeSession().container;
              const third = active();
              press('KeyD');
              const fourth = active();
              const near = (a, b) => Math.abs(a - b) < 2;
              const formsGrid = (tl, tr, br, bl) => {
                const [a, b, c, d] = [tl, tr, br, bl].map(pane => pane.getBoundingClientRect());
                return a.width > 0 && a.height > 0 && a.right <= b.left && a.bottom <= d.top
                  && b.bottom <= c.top && d.right <= c.left && near(a.top, b.top)
                  && near(a.left, d.left) && near(b.left, c.left) && near(c.top, d.top);
              };
              evidence.clockwiseGrid = panes().length === 4 && formsGrid(first, second, third, fourth);
              window.themeApi.set({ style: 'signal', mode: 'dark' });
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              document.body.dataset.paneScreenshotReady = 'true';
              await wait(500);
              const nested = [fourth];
              for (let i = 0; i < 3; i++) {
                press('KeyD');
                nested.push(active());
              }
              evidence.secondCycle = panes().length === 7 && formsGrid(...nested) && tabs().length === 1;
              for (const pane of nested.slice(1).reverse()) {
                closeTTYSession(pane.dataset.sessionId);
                for (let i = 0; pane.isConnected && i < 80; i++) await wait(50);
              }
              window.tabsApi.switchSession(fourth.dataset.sessionId);
              press('KeyW', { shiftKey: true });
              for (let i = 0; fourth.isConnected && i < 80; i++) await wait(50);
              window.tabsApi.switchSession(third.dataset.sessionId);

              // 2b. shift+cmd+enter zooms the focused (nested) pane — the split
              // tree must stay put, only visibility/fit changes — then zooms
              // back out again.
              const zoomedId = activePane();
              const siblings = () => panes().filter((pane) => pane.dataset.sessionId !== zoomedId);
              press('Enter', { shiftKey: true });
              await wait(300);
              evidence.zoomMarksTabView = view().classList.contains('is-zoomed');
              evidence.zoomHidesSiblings = siblings().every((pane) => pane.getBoundingClientRect().width === 0);
              const zoomedRect = document.querySelector(
                '.terminal-instance[data-session-id="' + zoomedId + '"]'
              ).getBoundingClientRect();
              evidence.zoomFillsTabView = Math.abs(zoomedRect.width - view().getBoundingClientRect().width) < 2;
              evidence.zoomChipMarked = Boolean(
                document.querySelector('.tty-pane-chip[data-session-id="' + zoomedId + '"]')?.classList.contains('is-zoomed')
              );
              press('Enter', { shiftKey: true });
              await wait(300);
              evidence.zoomExitClearsClass = !view().classList.contains('is-zoomed');
              evidence.zoomExitRestoresSiblings = siblings().every((pane) => pane.getBoundingClientRect().width > 0);
              evidence.zoomExitRefits = panes().every((pane) => {
                const screen = pane.querySelector('.xterm-screen');
                const paneRect = pane.getBoundingClientRect();
                return screen && Math.abs(screen.getBoundingClientRect().width - paneRect.width) < 20;
              });

              // Geometric nav is meaningless against zero-size hidden panes,
              // so ⌥⌘→ must drop the zoom before it walks the grid.
              press('Enter', { shiftKey: true });
              await wait(300);
              press('ArrowRight', { altKey: true });
              await wait(300);
              evidence.zoomExitsOnArrowNav = !view().classList.contains('is-zoomed');

              // 3. alt+cmd+arrows walk the pane grid
              const leftPaneId = panes()[0].dataset.sessionId;
              press('ArrowLeft', { altKey: true });
              await wait(200);
              evidence.navigatesLeft = activePane() === leftPaneId;
              press('ArrowRight', { altKey: true });
              await wait(200);
              evidence.navigatesBack = activePane() !== leftPaneId;

              // 4. dragging a splitter re-weights the pair
              const splitter = view().querySelector('.terminal-splitter[data-direction="row"]');
              const split = splitter.parentElement;
              const rect = split.getBoundingClientRect();
              const before = splitter.previousElementSibling;
              splitter.setPointerCapture = () => {};
              splitter.releasePointerCapture = () => {};
              splitter.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true, cancelable: true, pointerId: 1,
                clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
              }));
              splitter.dispatchEvent(new PointerEvent('pointermove', {
                bubbles: true, pointerId: 1,
                clientX: rect.left + rect.width * 0.3, clientY: rect.top + rect.height / 2
              }));
              splitter.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
              await wait(200);
              evidence.splitterResizes = Math.abs(Number.parseFloat(before.style.flex) - 0.3) < 0.06;
              evidence.splitterCounted = document.body.dataset.paneResizeCount === '1';

              // 5. every pane owns a chip in the bar, and its context menu
              //    closes that pane alone — not the whole tab
              const chips = () => [...document.querySelectorAll('.tty-tab-group .tty-pane-chip')];
              evidence.chipPerPane = chips().length === 3;
              evidence.chipsCarryNames = chips().every(
                (chip) => chip.querySelector('.tty-pane-name').textContent.trim().length > 0
              );
              evidence.tabKeepsOnlyNumber = document.querySelector('#ttyTabs .tty-tab .tty-context').hidden;
              const victim = chips().find((chip) => !chip.classList.contains('is-active'));
              const victimId = victim.dataset.sessionId;
              const frame = victim.closest('.tty-pane-group');
              const close = frame.querySelector('.tty-pane-close');
              const frameRect = frame.getBoundingClientRect();
              const closeRect = close.getBoundingClientRect();
              evidence.closeInsidePaneFrame = closeRect.width > 0
                && getComputedStyle(close).opacity === '1'
                && closeRect.left >= frameRect.left && closeRect.right <= frameRect.right
                && document.elementFromPoint(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2) === close;
              evidence.closeLabelNamesPane = close.getAttribute('aria-label').includes(victim.querySelector('.tty-pane-name').textContent);
              evidence.splitTabCloseHidden = document.querySelector('#ttyTabs .tty-tab-close').hidden;
              evidence.splitFrameRound = getComputedStyle(frame).borderRadius === '8px';
              evidence.splitNumberNeutral = getComputedStyle(document.querySelector('#ttyTabs .tty-tab')).color === 'rgb(150, 150, 162)';
              victim.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, cancelable: true, clientX: 300, clientY: 140
              }));
              evidence.chipMenuTargetsItsPane = document.body.dataset.ttyContextSessionId === victimId;
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
              evidence.menuCanceled = document.getElementById('ttyContextMenu').hidden;
              close.click();
              // PTY shutdown can take longer than the old fixed delay when
              // several shells are closing in quick succession. Wait for the
              // actual session disposal before checking the sibling topology.
              for (let i = 0; i < 100 && window.tabsApi.sessions.has(victimId); i++) await wait(50);
              evidence.chipCloseRemovesOnlyThatPane = panes().length === 2
                && !panes().some((pane) => pane.dataset.sessionId === victimId)
                && tabs().length === 1;
              if (!evidence.chipCloseRemovesOnlyThatPane) {
                evidence.chipCloseState = JSON.stringify({
                  victimId,
                  sessionExists: window.tabsApi.sessions.has(victimId),
                  paneIds: panes().map((pane) => pane.dataset.sessionId),
                  tabCount: tabs().length,
                  closeCount: document.body.dataset.ttyContextCloseCount,
                  exitCount: document.body.dataset.terminalExitCount
                });
              }

              // 6. shift+cmd+W closes the focused pane and the tree collapses
              press('KeyW', { shiftKey: true });
              await wait(1_400);
              evidence.closeRemovesPane = panes().length === 1 && tabs().length === 1;
              evidence.treeCollapsed = view().querySelectorAll('.terminal-split').length === 0;
              evidence.chipsGoneWhenUnsplit = chips().length === 0;
              evidence.focusMovedToSibling = Boolean(terminalPaneAlive(activePane()));

              // 7. cmd+T still opens a separate tab, hiding the split view
              press('KeyT');
              await wait(900);
              evidence.newTabOpens = tabs().length === 2 && panes().length === 1;
              evidence.previousTabHidden = document.querySelectorAll('.terminal-tab-view[hidden]').length === 1;

              // 8. a background command-completion notification (the real IPC
              // payload main.js would send once a 15s+ foreground process goes
              // back to idle — simulated directly here, since actually waiting
              // 15s for a real one is not worth the wall-clock cost) badges the
              // inactive tab, never the active one, and clears on switch.
              const hiddenPaneId = document.querySelector('.terminal-tab-view[hidden] .terminal-instance').dataset.sessionId;
              const hiddenTabButton = tabs().find((btn) => btn.dataset.sessionId === hiddenPaneId);
              const activeTabButton = tabs().find((btn) => btn.classList.contains('is-active'));
              const completedCommand = { name: 'sleep', durationMs: 20_000 };

              updateTerminalMetadata([{ sessionId: hiddenPaneId, completedCommand }]);
              await wait(100);
              evidence.notifiesInactiveTab = hiddenTabButton.classList.contains('has-notification');
              evidence.commandCompletedCounted = document.body.dataset.commandCompletedCount === '1';

              updateTerminalMetadata([{ sessionId: activePane(), completedCommand }]);
              await wait(100);
              evidence.noNotifyForActiveSession = !activeTabButton.classList.contains('has-notification')
                && document.body.dataset.commandCompletedCount === '1';

              hiddenTabButton.click();
              await wait(300);
              evidence.notificationClearsOnSwitch = !hiddenTabButton.classList.contains('has-notification');

              // 9. Context menus operate on the selected tab or on panes inside
              //    a split tab. Boundaries disable empty left/right actions.
              const waitFor = async (predicate, label, timeout = 8_000) => {
                const end = Date.now() + timeout;
                while (Date.now() < end) {
                  if (predicate()) return;
                  await wait(50);
                }
                throw Error('Timed out waiting for ' + label);
              };
              const openTabMenu = tab => {
                tab.dispatchEvent(new MouseEvent('contextmenu', {
                  bubbles: true, cancelable: true, clientX: 300, clientY: 140
                }));
                const menu = document.getElementById('ttyContextMenu');
                if (menu.hidden || menu.dataset.scope !== 'tab') throw Error('Tab context menu scope missing');
                return menu;
              };
              const openPaneMenu = chip => {
                chip.dispatchEvent(new MouseEvent('contextmenu', {
                  bubbles: true, cancelable: true, clientX: 300, clientY: 140
                }));
                const menu = document.getElementById('ttyContextMenu');
                if (menu.hidden || menu.dataset.scope !== 'pane') throw Error('Pane context menu scope missing');
                return menu;
              };
              const choose = (menu, action) => {
                const item = menu.querySelector('[data-action="' + action + '"]');
                if (!item || item.disabled || item.getAttribute('aria-disabled') === 'true') {
                  throw Error('Context action unavailable: ' + action);
                }
                item.click();
              };
              const waitTabGone = async id => waitFor(() => !window.tabsApi.tabs.has(id), 'tab ' + id + ' close', 25_000);
              const makeTab = async () => {
                const session = await createTerminalSession();
                if (!session?.online) throw Error('Could not start context-menu test PTY');
                return session;
              };
              const beforeMenuTabs = new Set(window.tabsApi.tabs.keys());
              const firstMenuSession = await makeTab();
              const middleMenuSession = await makeTab();
              const lastMenuSession = await makeTab();
              const firstMenuTab = window.tabsApi.tabs.get(firstMenuSession.tabId);
              const middleMenuTab = window.tabsApi.tabs.get(middleMenuSession.tabId);
              const lastMenuTab = window.tabsApi.tabs.get(lastMenuSession.tabId);
              const firstMenu = openTabMenu(tabs()[0]);
              const leftAtEdge = firstMenu.querySelector('[data-action="close-left"]');
              evidence.tabMenuFirstBoundaryDisabled = leftAtEdge.disabled || leftAtEdge.getAttribute('aria-disabled') === 'true';
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
              const lastMenu = openTabMenu(tabs().at(-1));
              const rightAtEdge = lastMenu.querySelector('[data-action="close-right"]');
              evidence.tabMenuLastBoundaryDisabled = rightAtEdge.disabled || rightAtEdge.getAttribute('aria-disabled') === 'true';
              choose(openTabMenu(tabs().find(button => button.dataset.tabId === middleMenuTab.id)), 'close-left');
              await waitFor(() => [...beforeMenuTabs].every(id => !window.tabsApi.tabs.has(id))
                && !window.tabsApi.tabs.has(firstMenuTab.id)
                && window.tabsApi.tabs.has(middleMenuTab.id) && window.tabsApi.tabs.has(lastMenuTab.id),
              'close-left preserves target and right cards', 25_000);
              evidence.closeLeftPreservesTargetAndRight = window.tabsApi.tabs.size === 2;
              const middleButton = tabs().find(button => button.dataset.tabId === middleMenuTab.id);
              choose(openTabMenu(middleButton), 'close-right');
              await waitTabGone(lastMenuTab.id);
              evidence.closeRightPreservesTarget = window.tabsApi.tabs.size === 1
                && window.tabsApi.tabs.has(middleMenuTab.id);

              const otherOne = await makeTab();
              const otherTwo = await makeTab();
              const otherOneTab = window.tabsApi.tabs.get(otherOne.tabId);
              const otherTwoTab = window.tabsApi.tabs.get(otherTwo.tabId);
              choose(openTabMenu(tabs().find(button => button.dataset.tabId === otherOneTab.id)), 'close-others');
              await waitFor(() => window.tabsApi.tabs.size === 1
                && window.tabsApi.tabs.has(otherOneTab.id), 'close-others keeps chosen card', 25_000);
              evidence.closeOthersPreservesTarget = !window.tabsApi.tabs.has(middleMenuTab.id)
                && !window.tabsApi.tabs.has(otherTwoTab.id)
                && window.tabsApi.tabs.has(otherOneTab.id);

              const dirtySession = await makeTab();
              const cleanSession = await makeTab();
              dirtySession.terminal.focus();
              dirtySession.terminal.input('echo dirty', true);
              dirtySession.terminal.input(String.fromCharCode(13), true);
              await waitFor(() => dirtySession.used === true, 'typed terminal marked modified');
              evidence.typedSessionMarkedModified = dirtySession.used === true;
              const dirtyTab = window.tabsApi.tabs.get(dirtySession.tabId);
              const cleanTab = window.tabsApi.tabs.get(cleanSession.tabId);
              choose(openTabMenu(tabs().find(button => button.dataset.tabId === dirtyTab.id)), 'close-unmodified');
              await waitTabGone(cleanTab.id);
              await waitFor(() => window.tabsApi.tabs.size === 1
                && window.tabsApi.tabs.has(dirtyTab.id), 'modified card remains', 25_000);
              evidence.closeUnmodifiedKeepsTypedSession = window.tabsApi.sessions.has(dirtySession.id)
                && window.tabsApi.tabs.has(dirtyTab.id);

              const paneBase = await makeTab();
              const paneRight = await createTerminalSession({ splitFrom: paneBase.id, direction: 'row' });
              const paneBottom = await createTerminalSession({ splitFrom: paneRight.id, direction: 'column' });
              if (!paneRight?.online || !paneBottom?.online) throw Error('Could not create pane-menu fixture');
              const baseChip = document.querySelector('.tty-pane-chip[data-session-id="' + paneBase.id + '"]');
              const paneMenu = openPaneMenu(baseChip);
              evidence.paneMenuScopedToOneTab = paneMenu.dataset.scope === 'pane';
              const closeLeftAtPaneEdge = paneMenu.querySelector('[data-action="close-left"]');
              evidence.paneMenuFirstBoundaryDisabled = closeLeftAtPaneEdge.disabled
                || closeLeftAtPaneEdge.getAttribute('aria-disabled') === 'true';
              choose(paneMenu, 'close-right');
              await waitFor(() => window.tabsApi.sessions.has(paneBase.id)
                && !window.tabsApi.sessions.has(paneRight.id) && !window.tabsApi.sessions.has(paneBottom.id),
              'pane close-right leaves base panel');
              evidence.paneCloseRightPreservesOtherTab = window.tabsApi.tabs.has(dirtyTab.id)
                && window.tabsApi.sessions.has(dirtySession.id)
                && window.tabsApi.tabSessions(paneBase.tabId).length === 1;
              const finalRight = await createTerminalSession({ splitFrom: paneBase.id, direction: 'row' });
              if (!finalRight?.online) throw Error('Could not recreate pane for close-all test');
              const baseChipAgain = document.querySelector('.tty-pane-chip[data-session-id="' + paneBase.id + '"]');
              const allPanesMenu = openPaneMenu(baseChipAgain);
              choose(allPanesMenu, 'close-all');
              await waitTabGone(paneBase.tabId);
              evidence.paneCloseAllKeepsOtherTab = window.tabsApi.tabs.size === 1
                && window.tabsApi.tabs.has(dirtyTab.id)
                && window.tabsApi.sessions.has(dirtySession.id);

              if (Date.now() - started > 35_000) throw new Error('panes test timed out');
              for (let count = window.tabsApi.sessions.size; count < 24; count += 1) {
                const session = await createTerminalSession();
                if (!session?.online) throw new Error('PTY startup failed at session ' + (count + 1));
              }
              evidence.online24 = window.tabsApi.sessions.size === 24
                && [...window.tabsApi.sessions.values()].every(session => session.online);
              const bar = document.getElementById('ttyTabs');
              bar.scrollLeft = bar.scrollWidth;
              evidence.lastTabReachable = bar.scrollLeft > 0
                && tabs().at(-1).getBoundingClientRect().right <= bar.getBoundingClientRect().right + 1;
              evidence.rejects25 = await createTerminalSession() === null && window.tabsApi.sessions.size === 24;
              const buffer = window.tabsApi.activeSession().terminal.buffer.active;
              for (let attempt = 0; attempt < 30 && !evidence.limitMessage; attempt += 1) {
                await wait(100);
                evidence.limitMessage = Array.from({ length: buffer.length }, (_, i) =>
                  buffer.getLine(i).translateToString(true)).join('').includes('[TTY LIMIT: 24]');
              }
              resolve(evidence);
            };
            function terminalPaneAlive(id) {
              return id && document.querySelector('.terminal-instance[data-session-id="' + id + '"].is-active-pane');
            }
            step().catch(reject);
          })`);
          console.log(`Split panes diagnostics: ${JSON.stringify(report)}`);
          const failures = Object.entries(report).filter(([, value]) => value !== true).map(([key]) => key);
          if (failures.length) throw new Error(`failed checks: ${failures.join(', ')}`);
          const runAction = (id, name) => window.webContents.executeJavaScript(`(async () => {
            if (!window.actionsApi.run(${JSON.stringify(id)})) throw Error('Workspace action disabled');
            const dialog = document.getElementById('workspaceDialog');
            if (dialog.open) {
              document.getElementById('workspaceName').value = ${JSON.stringify(name || '')};
              dialog.close('ok');
            }
            for (let i = 0; i < 400; i++) {
              await new Promise(resolve => setTimeout(resolve, 50));
              if (dialog.open) dialog.close('ok');
              if (!window.tabsApi.switching && window.actionsApi.list().find(a => a.id === 'workspace.rename').enabled) return;
            }
            throw Error('Workspace transition timeout');
          })()`);
          await window.webContents.executeJavaScript(`(async () => {
            const ids = [...window.tabsApi.sessions.keys()];
            for (const id of ids.slice(-3)) closeTTYSession(id);
            for (let n = 0; window.tabsApi.sessions.size > 21 && n < 100; n++) await new Promise(r => setTimeout(r, 50));
            const right = await createTerminalSession({ splitFrom: ids[0], direction: 'row', manualName: 'TR' });
            await createTerminalSession({ splitFrom: right.id, direction: 'column', manualName: 'BR' });
            await createTerminalSession({ splitFrom: ids[0], direction: 'column', manualName: 'BL' });
          })()`);
          await runAction('workspace.save', 'Laboratorium');
          const oldPids = terminalPids();
          const alive = () => {
            if (process.platform === 'win32') return;
            for (const pid of oldPids) {
              try { process.kill(pid, 0); } catch (error) {
                if (error.code !== 'ESRCH') throw error;
                throw Error('Stashed PTY was killed', { cause: error });
              }
            }
          };
          if (process.platform !== 'win32') {
            await window.webContents.executeJavaScript(`(async () => {
              const session = window.tabsApi.activeSession();
              window.terminalApi.write(session.id, 'sleep 60' + String.fromCharCode(13));
              // zsh swiezej sesji przy 24 shellach startuje >10 s; wejscie czeka w buforze PTY.
              for (let n = 0; !session.foregroundBusy && n < 400; n++) await new Promise(r => setTimeout(r, 100));
              if (!session.foregroundBusy) throw Error('Foreground metadata missing');
              window.__sleepSessionId = session.id;
            })()`);
            // Przełączanie nie może pytać o zabicie procesu ani zabijać PTY:
            // obszar jest odkładany z żywym 'sleep 60'.
            await runAction('workspace.switch.default');
            const switched = await window.webContents.executeJavaScript(`({
              active: window.tabsApi.library.state.activeId,
              dialog: document.getElementById('workspaceDialog').open,
              live: window.tabsApi.liveSessionCount,
              stashed: Boolean(window.tabsApi.getSession(window.__sleepSessionId)),
              detached: !window.tabsApi.sessions.has(window.__sleepSessionId)
            })`);
            if (switched.active !== 'default') throw Error('Switch did not reach default');
            if (switched.dialog) throw Error('Switching asked to kill a running process');
            if (switched.live < 24 || !switched.stashed || !switched.detached) throw Error('Stashed terminals disappeared');
            alive();
          }
          const layout = () => window.webContents.executeJavaScript(
            `Array.from(window.tabsApi.tabs.values(), tab => {
              const describe = node => node.classList.contains('terminal-split')
                ? [node.dataset.direction, describe(node.firstElementChild), describe(node.lastElementChild)]
                : window.tabsApi.sessions.get(node.dataset.sessionId).manualName;
              return [describe(tab.view.firstElementChild), window.tabsApi.sessions.get(tab.activePaneId).manualName];
            })`
          );
          const expected = await layout();
          await runAction('workspace.new', 'Konsola');
          const fresh = await window.webContents.executeJavaScript(`({
            panes: window.tabsApi.sessions.size, live: window.tabsApi.liveSessionCount
          })`);
          if (fresh.panes !== 1) throw Error('New workspace must open one terminal');
          alive();
          await runAction('workspace.switch.ws-1');
          const restored = await window.webContents.executeJavaScript(`({
            panes: window.tabsApi.sessions.size, live: window.tabsApi.liveSessionCount
          })`);
          if (restored.panes !== 24 || JSON.stringify(await layout()) !== JSON.stringify(expected)) throw Error('Restore mismatch');
          alive();
          const persisted = await window.webContents.executeJavaScript(
            "JSON.parse(localStorage.getItem('edex-ui-bk.workspaceSession.v2'))"
          );
          if (persisted.activeId !== 'ws-1' || persisted.workspaces.length !== 3) throw Error('Workspace persistence mismatch');
          await window.webContents.executeJavaScript(`(async () => {
            const api = window.tabsApi;
            const tabs = [...api.tabs.keys()];
            const split = tabs.find(id => api.tabSessions(id).length > 1);
            if (!split) throw Error('Missing split tab');
            for (const id of [tabs[0], tabs.at(-1), tabs[Math.floor(tabs.length / 2)], split]) {
              api.switchSession(api.tabSessions(id)[0].id);
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
              const visible = api.visibleSessions();
              const active = [...api.sessions.values()].filter(s => s.webglAddon);
              if (active.length > 8 || active.some(s => !visible.includes(s))) {
                throw Error('WebGL sessions: ' + active.length + ', visible: ' + visible.length);
              }
              for (const s of visible) {
                window.terminalApi.write(s.id, 'echo ' + s.id + String.fromCharCode(13));
                const b = s.terminal.buffer.active;
                const hasText = () => Array.from({length: s.terminal.rows}, (_, i) =>
                  b.getLine(b.viewportY + i)?.translateToString(true)).join(' ').includes(s.id);
                for (let n = 0; !hasText() && n < 100; n++) await new Promise(r => setTimeout(r, 50));
                const gl = s.webglContext;
                const rendered = s.webglAddon ? gl && !gl.isContextLost()
                  : s.container.querySelector('.xterm-rows')?.textContent.trim();
                if (s.webglContextLost || !rendered || !hasText()) {
                  throw Error('Empty or lost terminal ' + s.id);
                }
              }
            }
          })()`);
          const output = path.join(os.tmpdir(), 'edex-webgl-fix');
          fs.mkdirSync(output, { recursive: true });
          for (const style of ['tron', 'signal']) {
            await window.webContents.executeJavaScript(`window.themeApi.set({style: '${style}'}); document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`);
            const rects = await window.webContents.executeJavaScript(`window.tabsApi.visibleSessions().map(s => {
              const {x, y, width, height} = s.container.getBoundingClientRect();
              return {x: Math.ceil(x), y: Math.ceil(y), width: Math.floor(width), height: Math.floor(height)};
            })`);
            for (const rect of rects) {
              const pixels = (await window.webContents.capturePage(rect)).toBitmap();
              let white = 0;
              for (let i = 0; i < pixels.length; i += 4) {
                if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 220) white++;
              }
              if (!pixels.length || white > 0.9 * pixels.length / 4) throw Error('Blank ' + style + ' pane');
            }
            const png = (await window.webContents.capturePage()).toPNG();
            fs.writeFileSync(path.join(output, style + '-24.png'), png);
            const workspaceOutput = path.join(os.tmpdir(), 'edex-workspaces');
            fs.mkdirSync(workspaceOutput, { recursive: true });
            fs.writeFileSync(path.join(workspaceOutput, style + '.png'), png);
          }
          const capturedPath = await screenshotPath;
          if (capturedPath) console.log(`Split panes screenshot: ${capturedPath}`);
          // Live pane move: the same xterm container (and PTY) must land in the
          // other tab, with both tab layouts and the active pane updated.
          const moveReport = await window.webContents.executeJavaScript(`(() => {
            const api = window.tabsApi;
            const sourceTab = api.activeTabId;
            const targetTab = [...api.tabs.keys()].find(id => id !== sourceTab);
            const session = api.activeSession();
            if (!targetTab || !session) return { ok: false, reason: 'brak karty lub sesji' };
            const srcBefore = api.tabSessions(sourceTab).length;
            const dstBefore = api.tabSessions(targetTab).length;
            const moved = api.moveSessionToTab(session.id, targetTab);
            const srcAfter = api.tabs.has(sourceTab) ? api.tabSessions(sourceTab).length : 0;
            const dstAfter = api.tabSessions(targetTab).length;
            return {
              ok: moved === true && session.tabId === targetTab && api.sessions.has(session.id)
                && session.container.isConnected && dstAfter === dstBefore + 1
                && srcAfter === srcBefore - 1 && api.activeSessionId === session.id
                && api.tabs.get(targetTab).activePaneId === session.id,
              srcBefore, dstBefore, srcAfter, dstAfter
            };
          })()`);
          if (!moveReport.ok) throw Error('Przenoszenie panelu: ' + JSON.stringify(moveReport));
          console.log('Split panes test passed: split, stack, navigate, resize, close, move and tabs all work.');
          process.exitCode = 0;
        } catch (error) {
          console.error(`Split panes test failed: ${error.message}`);
          process.exitCode = 1;
        }
        app.quit();
      }, 3_500);
    });
}

module.exports = { runPanesTest };
