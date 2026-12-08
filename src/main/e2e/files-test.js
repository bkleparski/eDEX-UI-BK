'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { defaultShell } = require('../terminal-metadata');

function setupFixtures(context) {
  const { filesTestRoot } = context;
  fs.rmSync(filesTestRoot, { recursive: true, force: true });
  fs.mkdirSync(filesTestRoot, { recursive: true });
  fs.writeFileSync(path.join(filesTestRoot, 'alpha.txt'), 'alpha fixture\n');
  fs.writeFileSync(path.join(filesTestRoot, 'beta.txt'), 'beta fixture\n');
  fs.writeFileSync(path.join(filesTestRoot, 'gamma.log'), 'gamma fixture\n');
  fs.mkdirSync(path.join(filesTestRoot, "folder O'Brien"), { recursive: true });
}

function runFilesTest(window, context) {
  const { filesTestRoot } = context;

  // Testy file-browser.js nadal działają, ale panel OBSZARY nie może dokładać
  // trzeciej kolumny do ich dwukolumnowego układu.
  const hideWorkspaces = () => window.webContents.executeJavaScript(
    "(() => { const p = document.getElementById('workspacesPanel'); if (p) p.hidden = true; })()"
  ).catch(() => {});
  window.webContents.on('did-finish-load', hideWorkspaces);

    window.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const report = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            const started = Date.now();
            const root = ${JSON.stringify(filesTestRoot)};
            const rows = () => [...document.querySelectorAll('#fileList .file-row')];
            const rowFor = (name) => rows().find((row) => row.dataset.name === name);
            const click = (row, init = {}) => {
              if (!row) throw new Error('file row missing for click: ' + rows().map(item => item.dataset.name).join(', '));
              return row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
            };
            const evidence = {};
            const step = async () => {
              const files = document.getElementById('filesPanel');
              const system = document.getElementById('telemetryPanel');
              const terminal = document.querySelector('.terminal-panel');
              const toggle = (id) => document.getElementById(id).click();
              toggle('filesGroupToggle');
              evidence.filesOnLeft = files.getBoundingClientRect().right <= terminal.getBoundingClientRect().left
                && files.offsetWidth > 0 && system.offsetWidth === 0;
              toggle('systemGroupToggle');
              evidence.systemReplacesFiles = files.hidden && system.offsetWidth > 0;
              toggle('systemGroupToggle');
              evidence.bothClosed = files.hidden && system.offsetWidth === 0;
              toggle('filesGroupToggle');
              await new Promise((r) => setTimeout(r, 400));
              window.__edexBrowse(root);
              await new Promise((r) => setTimeout(r, 700));
              if (!rowFor('alpha.txt')) throw new Error('fixture not listed');

              // 1. single click selects instead of navigating
              click(rowFor('alpha.txt'));
              evidence.singleSelect = document.body.dataset.fileSelectionCount === '1';
              evidence.stillInRoot = document.getElementById('fileBrowserCwd').title === root;

              // 2. cmd+click extends the selection
              click(rowFor('beta.txt'), { metaKey: true });
              evidence.metaSelect = document.body.dataset.fileSelectionCount === '2';

              // 3. context menu opens for the selection
              if (!rowFor('beta.txt')) throw new Error('beta fixture missing before context menu: ' + rows().map(row => row.dataset.name).join(', '));
              rowFor('beta.txt').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
              evidence.menuOpen = document.body.dataset.fileContextMenuOpen === 'true';
              evidence.menuHidesRename = document.querySelector('#fileContextMenu [data-file-action="rename"]').hidden;
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
              evidence.menuClosed = document.body.dataset.fileContextMenuOpen === 'false';

              // 4. rename through the popover
              click(rowFor('alpha.txt'));
              if (!rowFor('alpha.txt')) throw new Error('alpha fixture missing before rename: ' + rows().map(row => row.dataset.name).join(', '));
              rowFor('alpha.txt').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
              document.querySelector('#fileContextMenu [data-file-action="rename"]').click();
              const input = document.getElementById('fileRenameInput');
              input.value = 'renamed.txt';
              input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
              await new Promise((r) => setTimeout(r, 900));
              evidence.renamed = Boolean(rowFor('renamed.txt')) && !rowFor('alpha.txt');

              // 5. new folder
              window.__edexNewFolder('created-dir');
              await new Promise((r) => setTimeout(r, 900));
              evidence.folderCreated = Boolean(rowFor('created-dir'));

              // 5b. copy through the app clipboard and paste from the destination toolbar.
              const pasteSource = rows().find(row => row.dataset.type === 'file');
              if (!pasteSource) throw new Error('no source file for paste fixture: ' + rows().map(row => row.dataset.name).join(', '));
              const pasteSourceName = pasteSource.dataset.name;
              click(pasteSource);
              pasteSource.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
              document.querySelector('#fileContextMenu [data-file-action="copy"]').click();
              evidence.pasteHereAvailable = !document.getElementById('filePasteHere').hidden
                && document.getElementById('filePasteHere').textContent.includes('(1)');
              window.__edexBrowse(root + '/created-dir');
              await new Promise((r) => setTimeout(r, 700));
              evidence.pasteHereDestination = document.getElementById('filePasteHere').title.includes(root + '/created-dir');
              document.getElementById('filePasteHere').click();
              await new Promise((r) => setTimeout(r, 1000));
              evidence.pasteHereCopied = Boolean(rowFor(pasteSourceName))
                && document.getElementById('fileStatusOperation').textContent === 'WKLEJONO 1 ELEMENT';
              window.__edexBrowse(root);
              await new Promise((r) => setTimeout(r, 700));

              // 6. sorting toggles direction
              document.querySelector('.file-sort-btn[data-sort-key="name"]').click();
              document.querySelector('.file-sort-btn[data-sort-key="name"]').click();
              evidence.sortActive = document.querySelector('.file-sort-btn[data-sort-key="name"]').classList.contains('is-active');

              // 7. filter narrows the listing
              document.getElementById('fileFilterToggle').click();
              const filter = document.getElementById('fileFilterInput');
              filter.value = 'beta';
              filter.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 200));
              evidence.filtered = rows().length === 1 && Boolean(rowFor('beta.txt'));
              filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
              await new Promise((r) => setTimeout(r, 200));
              evidence.filterCleared = rows().length > 1;

              // 7b. selection shortcuts only fire while FILES has focus: Backspace
              // typed into the terminal must not trash the still-selected file,
              // the same key with focus in the list must.
              const pressBackspace = (target) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
              click(rowFor('gamma.log'));
              const terminalInput = document.querySelector('.xterm-helper-textarea');
              terminalInput.focus();
              const keyboardTrashBefore = Number(document.body.dataset.fileTrashCount) || 0;
              pressBackspace(terminalInput);
              await new Promise((r) => setTimeout(r, 600));
              evidence.backspaceInTerminalKeepsFile = (Number(document.body.dataset.fileTrashCount) || 0) === keyboardTrashBefore
                && Boolean(rowFor('gamma.log'));
              const fileList = document.getElementById('fileList');
              fileList.focus();
              pressBackspace(fileList);
              await new Promise((r) => setTimeout(r, 900));
              window.__edexBrowse(root);
              await new Promise((r) => setTimeout(r, 900));
              evidence.backspaceInFilesTrashes = !rowFor('gamma.log');

              // 8. trash removes the selection
              click(rowFor('beta.txt'));
              await window.filesApi.trash([root + '/beta.txt']);
              window.__edexBrowse(root);
              await new Promise((r) => setTimeout(r, 900));
              evidence.trashed = !rowFor('beta.txt');

              // 9. motyw: akcent przemalowuje tokeny HUD, kroj/rozmiar ida do xterm
              const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
              window.themeApi.set({ accent: 'amber', terminalColor: 'mint', terminalFont: 'jetbrains', terminalFontSize: 14 });
              await new Promise((r) => setTimeout(r, 250));
              evidence.accentToken = cssVar('--cyan-rgb') === '255 176 60';
              evidence.accentOnBody = document.body.dataset.themeAccent === 'amber';
              const opts = window.__edexTerminalOptions();
              evidence.xtermFont = String(opts.fontFamily).includes('JetBrains Mono');
              evidence.xtermSize = opts.fontSize === 14;
              evidence.xtermColor = String(opts.foreground).toLowerCase() === '#9fe8c4';
              evidence.themePersisted = JSON.parse(localStorage.getItem('edex-ui-bk.theme.v1')).accent === 'amber';
              window.themeApi.reset();
              await new Promise((r) => setTimeout(r, 200));
              evidence.themeReset = cssVar('--cyan-rgb') === '0 229 255';

              if (${JSON.stringify(path.basename(defaultShell()) === 'zsh')}) {
                // Observe shell output from the actual PTY, independent of the FILES label.
                const sid = window.tabsApi.activeSessionId;
                let output = '';
                const unsubscribe = window.terminalApi.onData(event => {
                  if (event.sessionId === sid) output += event.data;
                });
                const waitFor = async (probe, label) => {
                  for (let i = 0; i < 100; i++) {
                    if (probe()) return;
                    await new Promise(r => setTimeout(r, 50));
                  }
                  throw Error(label);
                };
                const send = text => window.terminalApi.write(sid, text);
                const enter = String.fromCharCode(13);
                const folder = "folder O'Brien";
                const openRow = row => row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                const at = path => document.getElementById('fileBrowserCwd').title === path;
                const checkPwd = async (label, expected, prefix = true) => {
                  if (prefix) send('printf ');
                  send("'FILES_%s=<%s>\\\\n' " + label + ' "$(pwd -P)"' + enter);
                  const marker = 'FILES_' + label + '=<' + expected + '>';
                  await waitFor(() => output.includes(marker), label);
                  await waitFor(() => output.slice(output.indexOf(marker)).includes('FILES_PROMPT'), label + ' prompt');
                };
                try {
                  send("function _files_test_ready { print -nr -- FILES_''PROMPT >/dev/tty }; " +
                    "autoload -Uz add-zle-hook-widget; add-zle-hook-widget line-init _files_test_ready; cd -- " + root + enter);
                  await waitFor(() => output.includes('FILES_PROMPT'), 'first prompt');
                  click(rowFor(folder));
                  await checkPwd('SELECT', root);
                  send('printf ');
                  openRow(rowFor(folder));
                  await waitFor(() => at(root + '/' + folder), 'folder listing');
                  await checkPwd('TYPED_LINE', root + '/' + folder, false);
                  openRow(rowFor('..'));
                  await waitFor(() => at(root), 'parent listing');
                  await checkPwd('PARENT', root);
                  openRow(rowFor(folder));
                  await waitFor(() => at(root + '/' + folder), 'shortcut setup');
                  document.getElementById('fileList').focus();
                  if (!window.actionsApi.run('files.parent-directory')) throw Error('parent shortcut disabled');
                  await waitFor(() => at(root), 'shortcut listing');
                  await checkPwd('SHORTCUT', root);

                  send("sh -c 'printf FILES_%s READY; read -r line; echo RECEIVED=$line'" + enter);
                  await waitFor(() => output.includes('FILES_READY'), 'foreground program startup');
                  openRow(rowFor(folder));
                  await waitFor(() => at(root + '/' + folder), 'browse during program');
                  send('sample' + enter);
                  await waitFor(() => output.includes('RECEIVED=sample'), 'foreground stdin');
                  await checkPwd('AFTER_PROGRAM', root);
                  await refreshFileBrowser();
                  await checkPwd('AFTER_REFRESH', root);
                  evidence.shellNavigation = true;
                } finally {
                  unsubscribe();
                }
              }
              if (Date.now() - started > 45_000) throw new Error('files test timed out');
              resolve(evidence);
            };
            step().catch(error => reject(new Error(error.message + ' | ' + JSON.stringify(evidence))));
          })`);
          console.log(`File manager diagnostics: ${JSON.stringify(report)}`);
          const failures = Object.entries(report).filter(([, value]) => value !== true).map(([key]) => key);
          if (failures.length) throw new Error(`failed checks: ${failures.join(', ')}`);
          const contents = window.webContents;
          for (const [action, files, system, mode] of [
            ['[data-view-mode="detailed"]', true, false, 'detailed'],
            ['#systemGroupToggle', false, true, 'detailed'],
            ['#systemGroupToggle', false, false, 'detailed'],
            ['#filesGroupToggle', true, false, 'detailed'],
            ['[data-view-mode="compact"]', true, false, 'compact'],
            ['[data-view-mode="tiles"]', true, false, 'tiles']
          ]) {
            await contents.executeJavaScript(`document.querySelector(${JSON.stringify(action)}).click()`);
            const loaded = new Promise(resolve => contents.once('did-finish-load', resolve));
            contents.reload();
            await loaded;
            await hideWorkspaces();
            const restored = await contents.executeJavaScript(`[
              !document.getElementById('filesPanel').hidden,
              !document.body.classList.contains('system-group-hidden'),
              document.body.dataset.fileViewMode
            ]`);
            require('node:assert/strict').deepEqual(restored, [files, system, mode]);
          }
          console.log('File manager test passed: selection, context menu, rename, mkdir, sort, filter and trash all work.');
          process.exitCode = 0;
        } catch (error) {
          console.error(`File manager test failed: ${error.stack || error.message}`);
          process.exitCode = 1;
        }
        app.quit();
      }, 3_500);
    });
}

module.exports = { setupFixtures, runFilesTest };
