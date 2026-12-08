'use strict';

/* exported osc94Progress */

// OSC 9;4 (ESC ] 9 ; 4 ; <state> [;<percent>] BEL-or-ST) is ConEmu's progress
// report, adopted by Windows Terminal, Ghostty, Konsole, mintty and WezTerm:
// tools announce "42% done" and the emulator surfaces it in the tab/taskbar.
// Here it feeds the tab label — the same idea as WezTerm's pane:get_progress():
// a state plus a percentage, captured per pane and mirrored onto the tab bar.
//
// States (per the ConEmu spec, see rockorager.dev/misc/osc-9-4-progress-bars/):
//   0 remove, 1 set percent, 2 error, 3 indeterminate, 4 paused.
// Percent is clamped to 0-100 — values outside the range are clamped by
// terminals (and ConEmu's legacy 101-200 "green" band folds into the clamp).
// Anything else after "9;" is ConEmu's desktop notification form and stays the
// agent tracker's business (see agent-status.js) — here it parses as null.
//
// Pure, DOM-free — see test/renderer/osc94-progress.test.js.

const MAX_PAYLOAD_LENGTH = 64;
const STATE_NAMES = Object.freeze(['none', 'normal', 'error', 'indeterminate', 'paused']);

// value is the OSC 9 payload: the text after "9;" (xterm's OSC handler split).
function parseOsc94(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PAYLOAD_LENGTH) return null;
  const match = /^4;([0-4])(?:;(\d{1,9}))?$/.exec(value);
  if (!match) return null;
  const percent = match[2] === undefined ? null : Math.min(100, Number(match[2]));
  return { state: STATE_NAMES[Number(match[1])], percent };
}

// Which pane's progress a tab mirrors: the pane the user is looking at wins
// whenever it reports anything; otherwise the freshest report from the tab's
// background panes — the whole point is seeing a task progress while working
// in another panel.
function pickTabProgress(entries, activePaneId) {
  let best = null;
  for (const entry of entries || []) {
    if (!entry?.progress) continue;
    if (entry.sessionId === activePaneId) return entry;
    if (!best || (entry.updatedAt || 0) > (best.updatedAt || 0)) best = entry;
  }
  return best;
}

// Only a state that carries a number earns a badge — indeterminate/error
// without a percent is already shown by the agent status dot.
function progressBadgeLabel(progress) {
  if (!progress || typeof progress.percent !== 'number') return null;
  return `${Math.round(progress.percent)}%`;
}

const osc94Progress = { parseOsc94, pickTabProgress, progressBadgeLabel };
if (typeof window !== 'undefined') window.osc94Progress = osc94Progress;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = osc94Progress;
}
