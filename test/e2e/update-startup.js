'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, dialog } = require('electron');
if (process.platform !== 'darwin') {
  console.log('Skipped: the local update channel is macOS-only.');
  process.exit(0);
}
const appRoot = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const updates = require(path.join(appRoot, 'src/main/release-updates'));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ebartnet-update-start-'));
const profile = path.join(root, 'profile');
fs.mkdirSync(profile);
app.setPath('appData', root);
app.setPath('userData', profile);
app.commandLine.appendSwitch('use-mock-keychain');
const seedProfile = path.join(root, 'seed-profile.js');
fs.writeFileSync(seedProfile, `if (location.protocol === 'file:') {
  localStorage.setItem('edex-ui-bk.theme.v1', JSON.stringify({ style: 'signal', mode: 'dark' }));
  localStorage.setItem('edex-ui-bk.keyboard', 'true');
}`);
const deadline = setTimeout(() => finish(Error('Startup notice timed out')), 30_000);
let done = false;
function finish(error) {
  if (done) return;
  done = true;
  clearTimeout(deadline);
  if (error) console.error(error);
  else console.log('PASS: slow first launch showed the rendered HUD before the update notice.');
  process.exitCode = error ? 1 : 0;
  app.quit();
}
app.once('quit', () => fs.rmSync(root, { recursive: true, force: true }));

const directory = path.join(root, 'EBARTNET-UI', 'updates');
const marker = path.join(directory, 'update-installed-version.txt');
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(marker, app.getVersion());

app.once('browser-window-created', (_event, window) => {
  // A cold renderer can take longer than the old one-second dialog timer.
  const session = window.webContents.session;
  session.registerPreloadScript({ type: 'frame', filePath: seedProfile });
  session.webRequest.onBeforeRequest((request, callback) => {
    if (request.resourceType !== 'mainFrame') return callback({});
    setTimeout(() => {
      try {
        assert.equal(window.isVisible(), false, 'empty window exposed during load');
        assert.equal(fs.existsSync(marker), true, 'notice consumed before HUD loaded');
        callback({});
      } catch (error) { callback({ cancel: true }); finish(error); }
    }, 1800);
  });
});

// Exercise the production window and release controller in an isolated profile.
// Only the install-location check and the native modal are replaced.
const createController = updates.createReleaseUpdateController;
updates.createReleaseUpdateController = options => createController({ ...options, installedPackage: true });
dialog.showMessageBox = async (window, options) => {
  try {
    assert.equal(options.message, 'Zainstalowano EBARTNET-UI ' + app.getVersion() + '.');
    assert.equal(window.isVisible(), true);
    assert.equal(await window.webContents.executeJavaScript(
      `document.body.classList.contains('boot-complete') && document.documentElement.dataset.themeStyle === 'signal'
       && !!document.querySelector('#appShell .top-hud') && !document.getElementById('onscreenKeyboard')
       && localStorage.getItem('edex-ui-bk.keyboard') === null`
    ), true, 'dialog opened before HUD completed startup');
    const picture = await window.webContents.capturePage();
    const pixels = picture.toBitmap();
    let bright = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 120) bright++;
    }
    assert(bright > 500, 'first window contains only the background');
    finish();
  } catch (error) { finish(error); }
  return { response: 0 };
};
require(path.join(appRoot, 'src/main.js'));
