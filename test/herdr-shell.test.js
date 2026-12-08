'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('interactive zsh routes starts and resumes, preserves argv and switches existing shells back', {
  skip: process.platform !== 'darwin'
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-agent-shell-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'herdr');
  fs.writeFileSync(bin, '#!/bin/sh\nprintf "<%s>" "$@" >> "$TRACE"\nprintf "\\n" >> "$TRACE"\n', { mode: 0o700 });
  const modeFile = path.join(root, 'mode');
  fs.writeFileSync(modeFile, 'herdr');
  const trace = path.join(root, 'trace');
  const bootstrap = path.resolve(__dirname, '../resources/shell-integration/zsh/.zshenv');
  const script = [
    'source "$BOOTSTRAP"',
    'codex() { print -r -- "direct:$*" >> "$TRACE"; }',
    '_eb_agent_init',
    'codex resume abc',
    'codex --no-daemon resume "with space"',
    'codex --version',
    'print -n direct > "$_eb_agent_mode_file"',
    'codex resume abc'
  ].join('\n');
  execFileSync('/usr/bin/script', ['-q', '/dev/null', '/bin/zsh', '-fic', script], {
    timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: root, EB_FILES_ZDOTDIR: root, PATH: root + ':/usr/bin:/bin',
      EB_AGENT_MODE_FILE: modeFile, EB_AGENT_LAUNCHER: bin, BOOTSTRAP: bootstrap, TRACE: trace }
  });
  assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n'), [
    '<codex><--no-daemon><resume><abc>', '<codex><--no-daemon><resume><with space>',
    'direct:--version', 'direct:resume abc'
  ]);
});

test('yolo permissions add the full-access flag only where the CLI accepts it', {
  skip: process.platform !== 'darwin'
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-agent-yolo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'herdr');
  fs.writeFileSync(bin, '#!/bin/sh\nprintf "<%s>" "$@" >> "$TRACE"\nprintf "\\n" >> "$TRACE"\n', { mode: 0o700 });
  const modeFile = path.join(root, 'mode');
  fs.writeFileSync(modeFile, 'herdr');
  const permissionsFile = path.join(root, 'permissions');
  fs.writeFileSync(permissionsFile, 'yolo');
  const trace = path.join(root, 'trace');
  const bootstrap = path.resolve(__dirname, '../resources/shell-integration/zsh/.zshenv');
  const script = [
    'source "$BOOTSTRAP"',
    'codex() { print -r -- "direct:$*" >> "$TRACE"; }',
    'agy() { print -r -- "direct:$*" >> "$TRACE"; }',
    'opencode() { print -r -- "direct:$*" >> "$TRACE"; }',
    'pi() { print -r -- "direct:$*" >> "$TRACE"; }',
    'claude() { print -r -- "direct:$*" >> "$TRACE"; }',
    'gemini() { print -r -- "direct:$*" >> "$TRACE"; }',
    '_eb_agent_init',
    'codex resume abc',
    'codex -a on-request resume abc',
    'codex -s read-only resume abc',
    'codex -sread-only resume abc',
    'codex -s=read-only resume abc',
    'codex --sandbox=read-only resume abc',
    'codex -m gpt-6 resume abc',
    'codex --no-daemon app-server',
    'codex exec "x"',
    'codex --version',
    'agy --version',
    'gemini --version',
    'opencode --version',
    'codex ""',
    'codex "a b"',
    'codex "*"',
    'pi',
    'pi install src',
    'claude "prompt"',
    'claude --resume abc',
    'gemini "zapytanie"',
    'gemini -m model-x',
    'gemini mcp list',
    'gemini --prompt=tekst',
    'gemini --prompt-interactive tekst',
    'gemini -i tekst',
    'gemini --delete-session 1',
    'claude --system-prompt x',
    'codex resume abc "run"',
    'pi --mode rpc',
    'agy --conversation abc',
    'agy --model x',
    'agy models',
    'opencode',
    'opencode run x',
    'codex resume abc < /dev/null',
    'codex resume abc > /dev/null',
    'print -n direct > "$_eb_agent_mode_file"',
    'codex resume abc',
    'print -n root > "$_eb_agent_permissions_file"',
    'codex resume abc',
    'rm -f "$_eb_agent_permissions_file"',
    'codex resume abc'
  ].join('\n');
  execFileSync('/usr/bin/script', ['-q', '/dev/null', '/bin/zsh', '-fic', script], {
    timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: root, EB_FILES_ZDOTDIR: root, PATH: root + ':/usr/bin:/bin',
      EB_AGENT_MODE_FILE: modeFile, EB_AGENT_LAUNCHER: bin, EB_AGENT_PERMISSIONS_FILE: permissionsFile,
      BOOTSTRAP: bootstrap, TRACE: trace }
  });
  assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n'), [
    '<codex><--no-daemon><--dangerously-bypass-approvals-and-sandbox><resume><abc>',
    '<codex><--no-daemon><-a><on-request><resume><abc>',
    '<codex><--no-daemon><-s><read-only><resume><abc>',
    '<codex><--no-daemon><-sread-only><resume><abc>',
    '<codex><--no-daemon><-s=read-only><resume><abc>',
    '<codex><--no-daemon><--sandbox=read-only><resume><abc>',
    '<codex><--no-daemon><--dangerously-bypass-approvals-and-sandbox><-m><gpt-6><resume><abc>',
    'direct:--no-daemon app-server',
    'direct:exec x',
    'direct:--version',
    'direct:--version',
    'direct:--version',
    'direct:--version',
    '<codex><--no-daemon><>',
    '<codex><--no-daemon><a b>',
    '<codex><--no-daemon><*>',
    '<pi><--approve>',
    '<pi><install><src>',
    '<claude><prompt>',
    '<claude><--dangerously-skip-permissions><--resume><abc>',
    '<gemini><zapytanie>',
    '<gemini><--yolo><-m><model-x>',
    'direct:mcp list',
    'direct:--prompt=tekst',
    '<gemini><--yolo><--prompt-interactive><tekst>',
    '<gemini><--yolo><-i><tekst>',
    'direct:--delete-session 1',
    '<claude><--dangerously-skip-permissions><--system-prompt><x>',
    '<codex><--no-daemon><--dangerously-bypass-approvals-and-sandbox><resume><abc><run>',
    'direct:--mode rpc',
    '<agy><--dangerously-skip-permissions><--conversation><abc>',
    '<agy><--dangerously-skip-permissions><--model><x>',
    'direct:models',
    '<opencode><--auto>',
    'direct:run x',
    'direct:resume abc',
    'direct:resume abc',
    'direct:--dangerously-bypass-approvals-and-sandbox resume abc',
    'direct:resume abc',
    'direct:resume abc'
  ]);
});
