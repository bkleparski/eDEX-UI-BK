'use strict';

const { app } = require('electron');

const SMOKE_TIMEOUT_MS = 15_000;

function scheduleSmokeTimeout() {
  return setTimeout(() => {
    console.error(`PTY smoke test timed out after ${SMOKE_TIMEOUT_MS}ms.`);
    process.exitCode = 1;
    app.quit();
  }, SMOKE_TIMEOUT_MS);
}

module.exports = { SMOKE_TIMEOUT_MS, scheduleSmokeTimeout };
