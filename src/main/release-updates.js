'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

function versionParts(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+){1,3}$/.test(value)) return null;
  return value.split('.').map(Number);
}

function isNewerVersion(candidate, current) {
  const left = versionParts(candidate);
  const right = versionParts(current);
  if (!left || !right) return false;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] || 0) - (right[index] || 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

function readAvailableUpdate({ currentVersion, updatesDirectory, appName = 'EBARTNET-UI.app' }) {
  const appPath = path.join(updatesDirectory, 'pending', appName);
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) return null;
  const plist = execFileSync('/usr/libexec/PlistBuddy', [
    '-c', 'Print :CFBundleShortVersionString', plistPath
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let build = plist;
  if (plist === currentVersion) {
    const readBuild = file => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleVersion', file], { encoding: 'utf8' }).trim();
    build = readBuild(plistPath);
    if (!isNewerVersion(build, readBuild('/Applications/EBARTNET-UI.app/Contents/Info.plist'))) return null;
  } else if (!isNewerVersion(plist, currentVersion)) return null;
  const notesPath = path.join(updatesDirectory, 'pending', 'release-notes.txt');
  const notes = fs.existsSync(notesPath) ? fs.readFileSync(notesPath, 'utf8').trim() : '';
  return { version: plist, build, appPath, notes };
}

function installedVersionMarker(updatesDirectory) {
  const markerPath = path.join(updatesDirectory, 'update-installed-version.txt');
  try {
    return fs.readFileSync(markerPath, 'utf8').trim();
  } catch {
    return null;
  }
}

function consumeInstalledVersionMarker(updatesDirectory, currentVersion) {
  const marker = installedVersionMarker(updatesDirectory);
  if (marker === null) return null;
  fs.rmSync(path.join(updatesDirectory, 'update-installed-version.txt'), { force: true });
  return marker === currentVersion ? marker : null;
}

function updatesDirectoryFor(app) {
  return path.join(app.getPath('appData'), 'EBARTNET-UI', 'updates');
}

function hasInstalledUpdateNotice(app) {
  return process.platform === 'darwin' && installedVersionMarker(updatesDirectoryFor(app)) === app.getVersion();
}

function createReleaseUpdateController({ app, dialog, spawn, openApplication = '/usr/bin/open', resourcesPath = process.resourcesPath || '', isAutomatedTest = false, installedPackage = null, browserWindow = null, platform = process.platform }) {
  const executablePath = app.getPath('exe');
  const isInstalled = installedPackage ?? (app.isPackaged
    && executablePath.startsWith('/Applications/EBARTNET-UI.app/Contents/MacOS/'));
  if (isAutomatedTest || platform !== 'darwin' || !isInstalled) return;
  const currentVersion = app.getVersion();
  const updatesDirectory = updatesDirectoryFor(app);
  const mainWindow = () => browserWindow || require('electron').BrowserWindow.getAllWindows()[0] || null;
  let dialogOpen = false;
  let dismissedVersion = null;
  let installing = false;

  const showInstalledNotice = () => {
    let notes = '';
    try {
      notes = fs.readFileSync(path.join(updatesDirectory, 'installed-release-notes.txt'), 'utf8').trim();
    } catch { /* The version notice remains useful without release notes. */ }
    dialogOpen = true;
    dialog.showMessageBox(mainWindow(), {
      type: 'info', title: `EBARTNET-UI ${currentVersion}`,
      message: `Zainstalowano EBARTNET-UI ${currentVersion}.`,
      detail: notes || 'Aktualizacja została zainstalowana poprawnie.', buttons: ['OK']
    }).finally(() => { dialogOpen = false; });
  };

  const launchInstaller = (update) => {
    let wrapperDirectory;
    let failureReported = false;
    const reportFailure = (error) => {
      if (failureReported) return;
      failureReported = true;
      installing = false;
      dismissedVersion = update.build;
      dialogOpen = true;
      showLaunchFailure(dialog, mainWindow, error).finally(() => { dialogOpen = false; });
    };
    try {
      wrapperDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ebartnet-ui-update-'));
      fs.chmodSync(wrapperDirectory, 0o700);
      const wrapperPath = path.join(wrapperDirectory, 'Install EBARTNET-UI.command');
      const trustedInstaller = path.join(resourcesPath, 'update-macos.sh');
      const command = `/bin/bash ${shellQuote(trustedInstaller)} --install-candidate ${shellQuote(update.appPath)} ${shellQuote(path.join(updatesDirectory, 'pending', 'release-notes.txt'))} ${shellQuote(update.version)}`;
      const script = `#!/bin/bash\nwrapper_dir=${shellQuote(wrapperDirectory)}\ntrap '/bin/rm -rf "$wrapper_dir"' EXIT\n${command}\n`;
      fs.writeFileSync(wrapperPath, script, { mode: 0o700, flag: 'wx' });
      fs.chmodSync(wrapperPath, 0o700);
      const child = spawn(openApplication, ['-a', '/System/Applications/Utilities/Terminal.app', wrapperPath], { detached: true, stdio: 'ignore' });
      child.once('error', (error) => {
        fs.rmSync(wrapperDirectory, { recursive: true, force: true });
        reportFailure(error);
      });
      child.once('exit', (code) => {
        if (code !== 0) {
          fs.rmSync(wrapperDirectory, { recursive: true, force: true });
          reportFailure(new Error('Terminal.app could not open the installer.'));
        }
      });
      child.unref();
    } catch (error) {
      if (wrapperDirectory) fs.rmSync(wrapperDirectory, { recursive: true, force: true });
      reportFailure(error);
    }
  };

  const checkForUpdate = async () => {
    if (dialogOpen || installing) return;
    const announcedVersion = consumeInstalledVersionMarker(updatesDirectory, currentVersion);
    if (announcedVersion) {
      showInstalledNotice();
      return;
    }
    let update;
    try {
      update = readAvailableUpdate({ currentVersion, updatesDirectory });
    } catch (error) {
      console.warn(`Nie udało się odczytać lokalnej aktualizacji EBARTNET-UI: ${error.message}`);
      return;
    }
    if (!update || update.build === dismissedVersion) return;
    dialogOpen = true;
    try {
      const { response } = await dialog.showMessageBox(mainWindow(), {
        type: 'info', title: 'Dostępna aktualizacja EBARTNET-UI',
        message: `Dostępna jest wersja ${update.version}.`,
        detail: `${update.notes || 'Możesz zainstalować aktualizację teraz.'}\n\nAktualizacja zamknie otwarte terminale i uruchomione w nich programy.`,
        buttons: ['Zaktualizuj', 'Później'], defaultId: 0, cancelId: 1
      });
      if (response === 0) {
        installing = true;
        launchInstaller(update);
      } else {
        dismissedVersion = update.build;
      }
    } catch (error) {
      console.warn(`Nie udało się wyświetlić aktualizacji EBARTNET-UI: ${error.message}`);
    } finally {
      dialogOpen = false;
    }
  };

  checkForUpdate();
  const timer = setInterval(checkForUpdate, 10 * 60 * 1000);
  timer.unref?.();
  app.on?.('browser-window-focus', checkForUpdate);
  return () => {
    clearInterval(timer);
    app.removeListener?.('browser-window-focus', checkForUpdate);
  };
}

function showLaunchFailure(dialog, mainWindow, error) {
  return dialog.showMessageBox(mainWindow(), {
    type: 'error', title: 'Nie uruchomiono aktualizacji EBARTNET-UI',
    message: 'Terminal.app nie uruchomił instalatora.',
    detail: error.message,
    buttons: ['OK']
  });
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

module.exports = { isNewerVersion, readAvailableUpdate, hasInstalledUpdateNotice, consumeInstalledVersionMarker, createReleaseUpdateController };
