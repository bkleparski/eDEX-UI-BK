'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { layoutOpenBot, disposeOpenBot, allowed } = require('../src/main/openbot-panel');

test('OpenBot accepts only HTTPS at the official origin', () => {
  assert.ok(allowed('https://openbot.run/app'));
  for (const url of ['https://openbot.run.other/app', 'https://x@openbot.run/', 'file:///tmp/', 'http://openbot.run', 'https://openbot.run:444', 'invalid']) assert.equal(allowed(url), false);
});

test('one view survives project changes, hiding and resizing until window disposal', () => {
  let loads = 0, closed = 0, removed = 0;
  const view = {
    setVisible(v) { this.visible = v; }, setBounds(v) { this.bounds = v; },
    startOpenBot() { loads++; },
    webContents: { isDestroyed: () => false, close: () => closed++ }
  };
  const host = { getContentBounds: () => ({width: 900, height: 600}), isDestroyed: () => false,
    contentView: { removeChildView: () => removed++ } };
  const owner = { openBot: view, active: 'A' };
  const rect = { x: 400, y: 80, width: 500, height: 520 };
  layoutOpenBot(owner, host, rect);
  owner.active = 'B';
  layoutOpenBot(owner, host, null);
  assert.equal(view.visible, false);
  layoutOpenBot(owner, host, rect);
  assert.equal(view.visible, true);
  assert.deepEqual(view.bounds, rect);
  assert.equal(loads, 0);
  layoutOpenBot(owner, host, {...rect, x: -1});
  assert.equal(view.visible, false);
  layoutOpenBot(owner, host, rect, true);
  assert.equal(loads, 1);
  disposeOpenBot(owner, host);
  disposeOpenBot(owner, host);
  assert.equal(closed, 1);
  assert.equal(removed, 1);
});
