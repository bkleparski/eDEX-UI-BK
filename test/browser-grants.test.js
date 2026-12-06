'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { registerTerminal, unregisterTerminal, setBrowserGrant, grantedTerminal } = require('../src/main/browser-grants');

test('browser grant is bound to the confirmed origin and terminal, and stale confirmation cannot toggle it', () => {
  const owner = 42;
  const terminalId = 'tty-fixture';
  const token = registerTerminal(owner, terminalId);
  let url = 'https://admin.example.test/users';
  let updates = 0;
  const browser = {
    visible: true,
    contents: { getURL: () => url, isDestroyed: () => false },
    update: () => { updates += 1; }
  };
  try {
    assert.deepEqual(setBrowserGrant(owner, terminalId, browser, 'https://admin.example.test'), {
      granted: true, terminal: terminalId, origin: 'https://admin.example.test'
    });
    assert.equal(grantedTerminal(browser), terminalId);
    assert.throws(() => setBrowserGrant(owner, terminalId, browser, 'https://other.example.test'), /origin/);
    assert.throws(() => setBrowserGrant(owner, terminalId, browser, 'https://admin.example.test'), /stan udostępnienia/i);
    url = 'https://other.example.test/';
    assert.throws(() => setBrowserGrant(owner, terminalId, browser, 'https://admin.example.test', terminalId), /origin/);
    url = 'https://admin.example.test/';
    assert.deepEqual(setBrowserGrant(owner, terminalId, browser, 'https://admin.example.test', terminalId), {
      granted: false, terminal: terminalId, origin: 'https://admin.example.test'
    });
    assert.equal(grantedTerminal(browser), '');
    assert.equal(updates, 2);
  } finally {
    unregisterTerminal(token);
  }
});

test('grant cannot be moved to another terminal by a stale confirmation', () => {
  const owner = 43;
  const first = registerTerminal(owner, 'tty-one');
  const second = registerTerminal(owner, 'tty-two');
  const browser = {
    visible: true,
    contents: { getURL: () => 'https://admin.example.test/', isDestroyed: () => false },
    update() {}
  };
  try {
    setBrowserGrant(owner, 'tty-one', browser, 'https://admin.example.test');
    assert.throws(() => setBrowserGrant(owner, 'tty-two', browser, 'https://admin.example.test'), /stan udostępnienia/i);
    assert.equal(grantedTerminal(browser), 'tty-one');
  } finally {
    unregisterTerminal(first);
    unregisterTerminal(second);
  }
});
