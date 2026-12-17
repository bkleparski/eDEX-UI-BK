'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  formatBadgeState,
  formatPercent
} = require('../../src/renderer/subscription-usage.js');

test('formatPercent rounds finite percentages and returns em-dash for missing or disabled limits', () => {
  assert.equal(formatPercent({ remaining: 0 }), '0%');
  assert.equal(formatPercent({ remaining: 58.4 }), '58%');
  assert.equal(formatPercent({ remaining: 31.6 }), '32%');
  assert.equal(formatPercent({ disabled: true }), '—');
  assert.equal(formatPercent(undefined), '—');
});

test('All providers format weekly on top and 5h on bottom uniformly when both limits exist', () => {
  const formatDate = () => '15 gru 2026, 09:00';

  assert.deepEqual(
    formatBadgeState({
      provider: 'codex',
      snapshot: {
        groups: [{ name: 'Codex', weekly: { remaining: 58.2 }, fiveHour: { remaining: 31.8 } }],
        readAt: 1_700_000_000_000,
        stale: false
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '58%', text: 'T- 58%' },
      fiveHour: { label: '5h-', value: '32%', text: '5h- 32%' },
      tone: 'neutral',
      ariaLabel: 'Codex · Pozostały limit tygodniowy: 58% · Pozostały limit w oknie 5 h: 32%',
      stale: false
    }
  );

  assert.deepEqual(
    formatBadgeState({
      provider: 'agy',
      snapshot: {
        groups: [
          { name: 'Claude and GPT models', weekly: { remaining: 10 }, fiveHour: { remaining: 20 } },
          { name: 'Gemini Models', gemini: true, weekly: { remaining: 58 }, fiveHour: { remaining: 32 } }
        ],
        readAt: 1_700_000_000_000,
        stale: false
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '58%', text: 'T- 58%' },
      fiveHour: { label: '5h-', value: '32%', text: '5h- 32%' },
      tone: 'neutral',
      ariaLabel: 'Antigravity · Gemini · Pozostały limit tygodniowy: 58% · Pozostały limit w oknie 5 h: 32%',
      stale: false
    }
  );

  assert.deepEqual(
    formatBadgeState({
      provider: 'claude',
      snapshot: {
        groups: [{ name: 'Claude', weekly: { remaining: 32.2 }, fiveHour: { remaining: 97.5 } }],
        readAt: 1_700_000_000_000,
        stale: false
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '32%', text: 'T- 32%' },
      fiveHour: { label: '5h-', value: '98%', text: '5h- 98%' },
      tone: 'blue',
      ariaLabel: 'Claude · Pozostały limit tygodniowy: 32% · Pozostały limit w oknie 5 h: 98%',
      stale: false
    }
  );

  assert.deepEqual(
    formatBadgeState({
      provider: 'opencode',
      snapshot: {
        groups: [{ name: 'OpenCode Go', weekly: { remaining: 100 }, fiveHour: { remaining: 64 } }],
        readAt: 1_700_000_000_000,
        stale: false
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '100%', text: 'T- 100%' },
      fiveHour: { label: '5h-', value: '64%', text: '5h- 64%' },
      tone: 'neutral',
      ariaLabel: 'OpenCode Go · Pozostały limit tygodniowy: 100% · Pozostały limit w oknie 5 h: 64%',
      stale: false
    }
  );
});

test('5h row is hidden when missing or disabled (e.g. Codex weekly-only or disabled Gemini 5h)', () => {
  const formatDate = () => '15 gru 2026, 09:00';

  assert.deepEqual(
    formatBadgeState({
      provider: 'codex',
      snapshot: {
        groups: [{ name: 'Codex', weekly: { remaining: 94 } }],
        readAt: 1_700_000_000_000,
        stale: true
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '94%', text: 'T- 94%' },
      fiveHour: null,
      tone: 'neutral',
      ariaLabel: 'Codex · Pozostały limit tygodniowy: 94% · Ostatni odczyt: 15 gru 2026, 09:00',
      stale: true
    }
  );

  assert.deepEqual(
    formatBadgeState({
      provider: 'agy',
      snapshot: {
        groups: [{ name: 'Gemini Models', gemini: true, weekly: { remaining: 0 }, fiveHour: { disabled: true } }],
        readAt: 1_700_000_000_000,
        stale: false
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '0%', text: 'T- 0%' },
      fiveHour: null,
      tone: 'red',
      ariaLabel: 'Antigravity · Gemini · Pozostały limit tygodniowy: 0%',
      stale: false
    }
  );
});

test('Only-5h, empty snapshots, and account errors keep weekly placeholder and accurate stale state', () => {
  const formatDate = () => '15 gru 2026, 09:00';

  assert.deepEqual(
    formatBadgeState({
      provider: 'codex',
      snapshot: {
        groups: [{ name: 'Codex', fiveHour: { remaining: 55 } }],
        readAt: 1_700_000_000_000,
        stale: true
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '—', text: 'T- —' },
      fiveHour: { label: '5h-', value: '55%', text: '5h- 55%' },
      tone: 'neutral',
      ariaLabel: 'Codex · Pozostały limit tygodniowy: brak danych · Pozostały limit w oknie 5 h: 55% · Ostatni odczyt: 15 gru 2026, 09:00',
      stale: true
    }
  );

  assert.deepEqual(
    formatBadgeState({
      provider: 'codex',
      snapshot: null,
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '—', text: 'T- —' },
      fiveHour: null,
      tone: 'neutral',
      ariaLabel: 'Codex · Pozostały limit tygodniowy: brak danych',
      stale: false
    }
  );

  assert.deepEqual(
    formatBadgeState({
      provider: 'opencode',
      snapshot: {
        groups: [{ name: 'OpenCode Go', account: 'unconfigured' }],
        readAt: 1_700_000_000_000,
        stale: true
      },
      formatDate
    }),
    {
      weekly: { label: 'T-', value: '—', text: 'T- —' },
      fiveHour: null,
      tone: 'neutral',
      ariaLabel: 'OpenCode Go · Pozostały limit tygodniowy: Nie skonfigurowano klucza OpenCode Go. · Ostatni odczyt: 15 gru 2026, 09:00',
      stale: false
    }
  );
});

test('Weekly usage sets the border tone before the displayed percentage is rounded', () => {
  const cases = [
    [50.01, 'neutral'], [50, 'blue'],
    [15, 'blue'], [14.99, 'yellow'],
    [5.01, 'yellow'], [5, 'red'], [0, 'red']
  ];
  for (const [remaining, tone] of cases) {
    const snapshot = { groups: [{ weekly: { remaining } }] };
    for (const provider of ['codex', 'claude', 'opencode', 'grok']) {
      assert.equal(formatBadgeState({ provider, snapshot }).tone, tone, `${provider}: ${remaining}% remaining`);
    }
  }
});

test('The five badges use weekly usage from their main group', () => {
  const providers = ['codex', 'agy', 'claude', 'opencode', 'grok'];
  const remaining = [39, 0, 100, 82, 86];
  const tones = providers.map((provider, index) => formatBadgeState({
    provider,
    snapshot: {
      groups: [
        { weekly: { remaining: remaining[index] }, gemini: provider === 'agy' },
        { weekly: { remaining: 5 } }
      ]
    }
  }).tone);
  assert.deepEqual(tones, ['blue', 'red', 'neutral', 'neutral', 'neutral']);
});

test('Monthly, five-hour, disabled and invalid weekly readings leave the border neutral', () => {
  const groups = [
    { monthly: { remaining: 0 } },
    { fiveHour: { remaining: 0 } },
    { weekly: { remaining: 0, disabled: true } },
    { weekly: { remaining: NaN } },
    { weekly: { remaining: '0' } }
  ];
  for (const group of groups) {
    for (const provider of ['codex', 'grok']) {
      assert.equal(formatBadgeState({ provider, snapshot: { groups: [group] } }).tone, 'neutral');
    }
  }
});
