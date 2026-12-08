'use strict';

// Title conventions are heuristics. Require an agent prefix for words that
// also appear in ordinary shell titles. Claude's leading spinner is optional.
const agentTitleRules = {
  spinner: /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✢✳✶✻✽]\s/u,
  prefix: /^(?:claude code|codex)\b/i,
  states: [
    ['error', /\b(error|failed)\b/i],
    ['waiting', /\b(waiting|approval|needs input)\b/i],
    ['done', /\b(done|completed|finished)\b/i],
    ['working', /\b(working|thinking|running)\b/i]
  ]
};
const agentLabels = Object.freeze({
  idle: 'Gotowy', working: 'Pracuje', waiting: 'Czeka na użytkownika',
  done: 'Zakończono', error: 'Błąd'
});

// OSC 9;4 progress parser is shared with the tab progress badge
// (osc94-progress.js, loaded before this file — see index.html).
const osc94 = (typeof window !== 'undefined' && window.osc94Progress) || require('./osc94-progress.js');
const progressAgentStates = Object.freeze({
  none: null, normal: 'working', error: 'error', indeterminate: 'working', paused: 'waiting'
});

// Czy terminal ma „żywą" pracę: proces na pierwszym planie albo agent, który
// zgłasza pracę/czekanie (OSC 9;4, 7501, tytuł). Stany 'done'/'error'/'idle'
// nie blokują zamykania — to wyłącznie domknięcie.
function isSessionBusy(session) {
  if (!session) return false;
  return Boolean(session.foregroundBusy)
    || session.agentState === 'working'
    || session.agentState === 'waiting';
}

function createAgentTracker(now = () => performance.now()) {
  let lastNotification = -Infinity;
  let source = null;
  let state = null;
  return function update(channel, payload) {
    if (typeof payload !== 'string' || payload.length > 512) return state;
    // Never render terminal text. Reject controls and bidi overrides.
    if (/[\p{Cc}\p{Cf}]/u.test(payload)) return state;
    const value = payload.trim();
    let next;
    if (channel === 'title') {
      if (agentTitleRules.spinner.test(value)) next = 'working';
      else if (agentTitleRules.prefix.test(value)) {
        next = agentTitleRules.states.find(([, rule]) => rule.test(value))?.[0] || 'idle';
      } else if (source === channel) next = null;
    } else if (channel === 9 && /^4(?:;|$)/.test(value)) {
      const progress = osc94.parseOsc94(value);
      if (progress) next = progressAgentStates[progress.state];
    } else if (channel === 7501) {
      // Project convention: OSC 7501;state[;description]. Ignore description.
      const token = value.split(';', 1)[0];
      if (Object.hasOwn(agentLabels, token)) next = token;
    } else if (channel === 777 || channel === 9) {
      if (!value || (channel === 777 && !/^notify;[^;]+;.+/.test(value))) return state;
      const timestamp = now();
      if (timestamp - lastNotification < 1000) return state;
      lastNotification = timestamp;
      next = /\b(waiting|approval|permission|input|confirm)\b|\?$/i.test(value) ? 'waiting' : 'done';
    }
    if (next !== undefined) {
      source = channel;
      state = next;
    }
    return state;
  };
}

const agentStatusApi = { createAgentTracker, isSessionBusy, labels: agentLabels };
if (typeof window !== 'undefined') window.agentStatusApi = agentStatusApi;
if (typeof module !== 'undefined') module.exports = agentStatusApi;
