'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentTracker } = require('../../src/renderer/agent-status');

test('agent titles and shell restoration', () => {
  const update = createAgentTracker();
  for (const [title, state] of [
    ['working directory', null], ['Claude Code', 'idle'], ['✳ Analyze', 'working'],
    ['Codex: approval', 'waiting'], ['Codex: completed', 'done'],
    ['Codex: failed', 'error'], ['zsh', null]
  ]) assert.equal(update('title', title), state);
});

test('progress and project status only accept known values', () => {
  const update = createAgentTracker();
  for (const [value, expected] of [['1;50', 'working'], ['2;10', 'error'], ['3', 'working'],
    ['4;25', 'waiting'], ['1;101', 'waiting'], ['0', null]]) {
    assert.equal(update(9, '4;' + value), expected);
  }
  assert.equal(update(7501, 'done;<img>'), 'done');
  for (const invalid of ['constructor', 'error;\u202e', 'error;' + 'x'.repeat(512)]) {
    assert.equal(update(7501, invalid), 'done');
  }
  assert.equal(update('title', 'zsh'), 'done');
});

test('notifications share a per-session rate limit', () => {
  let time = 0;
  const update = createAgentTracker(() => time);
  assert.equal(update(777, 'wrong;title;text'), null);
  assert.equal(update(777, 'notify;Codex;Approval required'), 'waiting');
  time = 999;
  assert.equal(update(9, 'finished'), 'waiting');
  assert.equal(createAgentTracker(() => time)(9, 'finished'), 'done');
  time++;
  assert.equal(update(9, 'finished'), 'done');
});

test('foreground agents and bounded title fallbacks', () => {
  const { processAgent, titleAgent } = require('../../src/renderer/agent-names');
  for (const name of ['Claude', 'Codex', 'Agy', 'Pi', 'OpenCode', 'Gemini', 'Aider', 'Cursor',
    'Copilot', 'Kimi', 'Qwen', 'Goose', 'Amp']) {
    assert.equal(processAgent('/bin/' + name.toLowerCase()), name);
    assert.equal(titleAgent(name + ': waiting'), name);
  }
  assert.equal(processAgent('/home/user/.local/share/claude/versions/2.1.336'), 'Claude');
  assert.equal(processAgent('node /lib/@anthropic-ai/claude-code/cli.js'), 'Claude');
  assert.equal(processAgent('echo claude'), null);
  assert.equal(titleAgent('Claude ' + 'x'.repeat(512)), null);
});

test('recognizes observed macOS foreground commands', () => {
  const { processAgent } = require('../../src/renderer/agent-names');
  for (const [command, agent] of [
    ['/bin/sh /usr/bin/command codex', 'Codex'],
    ['/Users/bartek/.local/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex', 'Codex'],
    ['/opt/Python /Users/test/.codex/skills/context/scripts/terminal.py /Users/test/.local/bin/codex --no-daemon', 'Codex'],
    ['python /tmp/example.py codex', null],
    ['python /Users/test/.codex/skills/context/scripts/terminal.py echo codex', null],
    ['claude', 'Claude'], ['agy', 'Agy'], ['pi', 'Pi'], ['opencode', 'OpenCode'],
    ['node /Users/bartek/.local/bin/gemini', 'Gemini'],
    ['/bin/sh /usr/bin/command echo codex', null]
  ]) assert.equal(processAgent(command), agent);
});
