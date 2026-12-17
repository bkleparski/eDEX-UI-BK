'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFileSync } = require('node:child_process');

const bootstrap = path.resolve(__dirname, '../resources/shell-integration/zsh/.zshenv');
const legacyBin = '/Applications/EBARTNET-UI.app/Contents/Resources/bin';

function runShell(t, { legacy = true, inherited, customStartup, app = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-next-zsh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, 'Desktop Next with spaces.app', 'Contents', 'Resources');
  const bin = path.join(resources, 'bin');
  const zsh = path.join(resources, 'shell-integration', 'zsh');
  fs.mkdirSync(zsh, { recursive: true });
  fs.mkdirSync(bin);
  fs.copyFileSync(bootstrap, path.join(zsh, '.zshenv'));
  fs.writeFileSync(path.join(bin, 'open'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'eb-open'), '#!/bin/sh\nprintf "%s\\n" "$1"\n', { mode: 0o700 });
  fs.writeFileSync(path.join(root, '.zshrc'), [
    'PS1=',
    'RPROMPT=',
    legacy ? `path=("${legacyBin}" "${'$'}{(@)path:#${legacyBin}}")
export BROWSER=eb-open` : 'export BROWSER=eb-open',
    'print -r -- "$path[1]" >> "$TRACE"'
  ].join('\n'));
  if (customStartup) {
    fs.writeFileSync(path.join(root, '.zlogin'), 'export BROWSER="$FIXTURE_BROWSER"\n');
  }
  const trace = path.join(root, 'trace');
  const commands = [
    'print -r -- "$(command -v open)" >> "$TRACE"',
    'print -r -- "$(command -v eb-open)" >> "$TRACE"',
    'print -r -- "${BROWSER-<unset>}" >> "$TRACE"',
    'if [[ $(command -v eb-open) == "$FIXTURE_BIN/eb-open" ]]; then eb-open fixture >> "$TRACE"; else print -r -- skipped >> "$TRACE"; fi',
    'print -r -- "${(j.:.)path}" >> "$TRACE"',
    'path=(/late "$path[@]"); export BROWSER=after-first-prompt',
    'print -r -- "$path[1]|$BROWSER" >> "$TRACE"',
    'exit 0'
  ];
  execFileSync('/bin/zsh', ['-il'], {
    input: commands.join('\n') + '\n',
    timeout: 5000,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      HOME: root, ZDOTDIR: zsh, EB_FILES_ZDOTDIR: root, PATH: bin + ':/usr/bin:/bin',
      ...(app ? { EB_FILES_SOCKET: path.join(root, 'socket') } : {}),
      EDEX_BROWSER_SESSION: 'fixture', TRACE: trace, TERM: 'dumb', FIXTURE_BIN: bin,
      ...(inherited !== undefined ? { BROWSER: inherited } : {}),
      ...(customStartup ? { FIXTURE_BROWSER: customStartup } : {})
    }
  });
  return { bin, output: fs.readFileSync(trace, 'utf8').trimEnd().split('\n') };
}

test('first Desktop Next prompt repairs the legacy startup override once', {
  skip: process.platform !== 'darwin'
}, t => {
  const { bin, output } = runShell(t);
  assert.deepEqual(output.slice(0, 5), [
    legacyBin, path.join(bin, 'open'), path.join(bin, 'eb-open'), '<unset>', 'fixture'
  ]);
  assert.equal(output[5].split(':')[0], bin);
  assert.equal(output[5].split(':').filter(entry => entry === bin).length, 1);
  assert.equal(output[6], '/late|after-first-prompt');
});

test('zsh preserves inherited and later browser preferences and explicit eb-open', {
  skip: process.platform !== 'darwin'
}, t => {
  for (const [options, expected] of [
    [{ inherited: '/inherited browser' }, '/inherited browser'],
    [{ inherited: '' }, ''],
    [{ inherited: 'eb-open' }, 'eb-open'],
    [{ customStartup: '/configured browser' }, '/configured browser'],
    [{ legacy: false }, 'eb-open'],
    [{ app: false }, 'eb-open']
  ]) {
    const { output, bin } = runShell(t, options);
    assert.equal(output[3], expected);
    assert.equal(output[5]?.split(':')[0], options.app === false ? legacyBin : bin);
  }
});
