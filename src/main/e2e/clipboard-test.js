'use strict';

const assert = require('node:assert/strict');
const { clipboard } = require('electron');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkTerminalClipboard(window) {
  // Keep every native format, not just text: the user's clipboard may be an image.
  const backup = clipboard.availableFormats().map((format) => [format, clipboard.readBuffer(format)]);
  const evaluate = (code) => window.webContents.executeJavaScript(code);
  const rightClick = async (position) => {
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'right', clickCount: 1, ...position });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'right', clickCount: 1, ...position });
    await wait(200);
  };
  try {
    await evaluate(`(async () => {
      const original = window.tabsApi.activeSession();
      const other = await createTerminalSession({ splitFrom: original.id });
      window.__clipboardTest = { original, other, data: [], osc52: window.themeApi.get().clipboardWrite };
      window.themeApi.set({ clipboardWrite: false });
    })()`);
    await wait(500);
    const position = await evaluate(String.raw`(async () => {
      const state = window.__clipboardTest;
      const terminal = state.original.terminal;
      // Enable application mouse reporting, then select text in the inactive pane.
      await new Promise((resolve) => terminal.write('\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[HZażółć 🐈\r\n  drugi wiersz  ', resolve));

      state.subscription = terminal.onData((data) => state.data.push(data));
      const rect = state.original.container.querySelector('.xterm-screen').getBoundingClientRect();
      const cellWidth = rect.width / terminal.cols;
      const cellHeight = rect.height / terminal.rows;
      return { x: Math.round(rect.left + 1), y: Math.round(rect.top + cellHeight / 2),
        endX: Math.round(rect.left + 16 * cellWidth), endY: Math.round(rect.top + 1.5 * cellHeight) };
    })()`);
    const modifiers = [process.platform === 'darwin' ? 'alt' : 'shift'];
    const { x, y, endX, endY } = position;
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x, y, modifiers });
    window.webContents.sendInputEvent({ type: 'mouseMove', x: endX, y: endY, modifiers: [...modifiers, 'leftButtonDown'] });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', x: endX, y: endY, modifiers });
    await wait(100);
    const selection = await evaluate('window.__clipboardTest.original.terminal.getSelection()');
    assert.equal(selection, 'Zażółć 🐈\n  drugi wiersz  ', 'fixture selection before click');
    clipboard.writeText('EDEX_CLIPBOARD_UNCHANGED');
    await rightClick({ x, y });
    assert.equal(clipboard.readText(), selection, 'native right-click must copy the clicked pane');
    assert.equal(await evaluate('window.__clipboardTest.original.terminal.getSelection()'), selection, 'selection after click');
    assert.equal(await evaluate('window.__clipboardTest.data.length'), 0, 'copy must not send mouse input to PTY');
    assert.match(await evaluate("document.getElementById('clipboardToast').textContent"), /SKOPIOWANO DO SCHOWKA/);

    await evaluate('window.__clipboardTest.original.terminal.clearSelection()');
    clipboard.writeText('EDEX_CLIPBOARD_UNCHANGED');
    await rightClick({ x, y });
    assert.equal(clipboard.readText(), 'EDEX_CLIPBOARD_UNCHANGED', 'empty selection must preserve clipboard');
    assert.ok(await evaluate('window.__clipboardTest.data.length > 0'), 'normal mouse reporting must still work');
    console.log('Clipboard test passed: native right-click, inactive split pane, Unicode, whitespace, multiline, OSC 52 disabled, PTY isolation and empty selection.');
  } finally {
    clipboard.clear();
    for (const [format, buffer] of backup) clipboard.writeBuffer(format, buffer);
    await evaluate(String.raw`(async () => {
      const state = window.__clipboardTest;
      if (!state) return;
      state.subscription?.dispose();
      state.original.terminal.clearSelection();
      await new Promise((resolve) => state.original.terminal.write('\x1b[?1000l\x1b[?1006l', resolve));
      window.themeApi.set({ clipboardWrite: state.osc52 });
      closeTTYSession(state.other.id);
      delete window.__clipboardTest;
    })()`);
    await wait(500);
  }
}

module.exports = { checkTerminalClipboard };
