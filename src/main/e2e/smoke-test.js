'use strict';

const assert = require('node:assert/strict');
const { ConfigStore } = require('../config-store');
const { app } = require('electron');

const SMOKE_TIMEOUT_MS = 15_000;

function prepareLightStartup() {
  const store = new ConfigStore(app.getPath('userData'));
  store.update({ windowTheme: 'light' });
}

function verifyLightStartup(window) {
  const background = window.getBackgroundColor().toLowerCase();
  console.log(`Signal light: tło pierwszego okna ${background}`);
  assert.equal(background, '#f2f2f5');
}

function scheduleSmokeTimeout() {
  return setTimeout(() => {
    console.error(`PTY smoke test timed out after ${SMOKE_TIMEOUT_MS}ms.`);
    process.exitCode = 1;
    app.quit();
  }, SMOKE_TIMEOUT_MS);
}

module.exports = { prepareLightStartup, verifyLightStartup, SMOKE_TIMEOUT_MS, scheduleSmokeTimeout };
