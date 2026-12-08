'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { registerTerminal, unregisterTerminal, bindVisibleBrowser, forgetBrowser, browserCommand } = require('../src/main/browser-grants');

test('existing and new terminals see only the visible page of their own window', async () => {
  const first = registerTerminal(45);
  const other = registerTerminal(46);
  const browser = { visible: true, contents: {
    getURL: () => 'https://example.test', executeJavaScriptInIsolatedWorld: async () => 'fixture'
  } };
  bindVisibleBrowser(45, browser);
  const second = registerTerminal(45);
  try {
    for (const token of [first, second]) assert.equal(await browserCommand(token, ['read']), 'fixture');
    await assert.rejects(browserCommand(other, ['read']));
    unregisterTerminal(first);
    await assert.rejects(browserCommand(first, ['read']));
    forgetBrowser(45, browser);
    await assert.rejects(browserCommand(second, ['read']));
    browser.visible = false;
    assert.equal(bindVisibleBrowser(45, browser), false);
    await assert.rejects(browserCommand(second, ['read']));
  } finally {
    for (const token of [first, second, other]) unregisterTerminal(token);
    forgetBrowser(45, browser);
  }
});
