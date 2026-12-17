'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createUsageReader, parseAgyUsage, parseClaudeUsage, parseCodexUsage, parseOpenCodeUsage } = require('../src/main/subscription-usage');

test('Codex uses window durations, prioritizes its own bucket and converts used to remaining', () => {
  const resetsAt = 1_800_000_000;
  const weekly = { usedPercent: 0, windowDurationMins: 10_080, resetsAt };
  const short = { usedPercent: 100, windowDurationMins: 300, resetsAt };
  assert.deepEqual(parseCodexUsage({
    rateLimits: { primary: { ...weekly, usedPercent: 99 } },
    rateLimitsByLimitId: { codex: { primary: short, secondary: weekly } }
  }), [{
    name: 'Codex',
    weekly: { remaining: 100, resetsAt: resetsAt * 1000 },
    fiveHour: { remaining: 0, resetsAt: resetsAt * 1000 }
  }]);
  assert.deepEqual(parseCodexUsage({ rateLimits: { primary: weekly, secondary: null } }), [
    { name: 'Codex', weekly: { remaining: 100, resetsAt: resetsAt * 1000 } }
  ]);
  assert.deepEqual(parseCodexUsage({
    rateLimits: { primary: { usedPercent: 20, windowDurationMins: 1440 }, secondary: { ...weekly, usedPercent: null } }
  }), []);
});

test('Antigravity normalizes structured usage with independent groups and disabled windows', () => {
  const resetsAt = '2026-07-14T08:45:00Z';
  assert.deepEqual(parseAgyUsage({
    status: 'SUCCESS',
    command: { data: { groups: [
      { name: 'Gemini Models', buckets: [
        { window: 'weekly', remaining_fraction: 0, reset_time: resetsAt },
        { window: '5h', remaining_fraction: 1, disabled: true }
      ] },
      { name: 'Claude and GPT models', buckets: [
        { window: 'weekly', remaining_fraction: 0.21, reset_time: resetsAt },
        { window: '5h', remaining_fraction: 0.50 }
      ] },
      { name: 'Other', buckets: [
        { window: 'weekly', remaining_fraction: 0.7 }
      ] }
    ] } },
    response: 'Gemini Models\tWeekly Limit Remaining\t99%\t'
  }), [
    { name: 'Gemini Models', gemini: true,
      weekly: { remaining: 0, resetsAt: Date.parse(resetsAt) }, fiveHour: { disabled: true, resetsAt: null } },
    { name: 'Claude and GPT models', gemini: false,
      weekly: { remaining: 21, resetsAt: Date.parse(resetsAt) }, fiveHour: { remaining: 50, resetsAt: null } },
    { name: 'Other', gemini: false, weekly: { remaining: 70, resetsAt: null } }
  ]);
});

test('Antigravity accepts TSV fallback and does not infer unavailable percentages', () => {
  const response = [
    'Gemini Models\tWeekly Limit Remaining\t—\t',
    'Gemini Models\tFive Hour Limit Remaining\tdisabled\t',
    'Claude and GPT models\tWeekly Limit Remaining\t12.5%\tbad-date',
    'Claude and GPT models\tFive Hour Limit Remaining\t102%\t'
  ].join('\r\n');
  assert.deepEqual(parseAgyUsage({ response }), [
    { name: 'Gemini Models', gemini: true, fiveHour: { disabled: true, resetsAt: null } },
    { name: 'Claude and GPT models', gemini: false, weekly: { remaining: 12.5, resetsAt: null } }
  ]);
  assert.deepEqual(parseAgyUsage({ status: 'ERROR', response }), []);
  assert.deepEqual(parseAgyUsage(undefined), []);
});

test('quota reader coalesces requests, throttles failures and serves timestamped stale data', async () => {
  let now = 100;
  let calls = 0;
  let fails = false;
  const groups = [{ name: 'Codex', weekly: { remaining: 60, resetsAt: null } }];
  const fetch = createUsageReader(async () => {
    calls++;
    return fails ? [] : groups;
  }, () => now);
  assert.equal(await fetch(false), null);
  const first = { groups, readAt: now, stale: false };
  assert.deepEqual(await Promise.all([fetch(true), fetch(true)]), [first, first]);
  assert.equal(calls, 1);
  now += 60_000;
  assert.deepEqual(await fetch(true), first);
  fails = true;
  now += 300_000;
  assert.deepEqual(await fetch(true), { ...first, stale: true });
  assert.deepEqual(await fetch(true), { ...first, stale: true });
  assert.equal(calls, 2);
  fails = false;
  now += 300_000;
  assert.deepEqual(await fetch(false), { ...first, stale: true });
  assert.deepEqual(await fetch(true), { ...first, readAt: now });
});

test('quota reader marks readings stale after the reported reset or after a hidden interval', async () => {
  let now = 20;
  const expires = createUsageReader(async () => [{ weekly: { resetsAt: 21 } }], () => now);
  const noReset = createUsageReader(async () => [{ weekly: { resetsAt: null } }], () => now);
  assert.equal((await expires(true)).stale, false);
  assert.equal((await noReset(true)).stale, false);
  now++;
  assert.equal((await expires(false)).stale, true);
  assert.equal((await noReset(false)).stale, false);
  now += 10 * 60_000;
  assert.equal((await noReset(false)).stale, true);
});

test('OpenCode reports remaining allowance for each valid meter including an exhausted window', () => {
  const resetsAt = '2026-12-07T10:00:00Z';
  const [group] = parseOpenCodeUsage({ usage: {
    weekly: { percent: 22, resetsAt }, rolling: { percent: 99, status: 'rate-limited' },
    monthly: { percent: 0 }
  } });
  assert.deepEqual(group.weekly, { remaining: 78, resetsAt: Date.parse(resetsAt) });
  assert.equal(group.fiveHour.remaining, 0);
  assert.equal(group.monthly.remaining, 100);
  assert.deepEqual(parseOpenCodeUsage({ usage: { weekly: { percent: -1 } } }), []);
});

test('OpenCode retries a rejected configured key with the CLI profile', async t => {
  const original = process.env.OPENCODE_AUTH_CONTENT;
  t.after(() => {
    if (original === undefined) delete process.env.OPENCODE_AUTH_CONTENT;
    else process.env.OPENCODE_AUTH_CONTENT = original;
  });
  process.env.OPENCODE_AUTH_CONTENT = JSON.stringify({ 'opencode-go': { type: 'api', key: 'fixture-cli' } });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls.push(options.headers.Authorization);
    return calls.length === 1 ? new Response(null, { status: 401 })
      : Response.json({ usage: { weekly: { percent: 7 } } });
  });
  const [result] = await require('../src/main/subscription-usage').readOpenCodeUsage('fixture-old');
  assert.equal(result.weekly.remaining, 93);
  assert.deepEqual(calls, ['Bearer fixture-old', 'Bearer fixture-cli']);
});

test('Claude converts utilization to remaining, prefers precise values and includes scoped pools', () => {
  const weekReset = '2026-12-17T09:59:59.853070+00:00';
  const shortReset = '2026-12-15T12:59:59.853018+00:00';
  assert.deepEqual(parseClaudeUsage({
    rate_limits_available: true,
    rate_limits: {
      seven_day: { utilization: 68, utilization_precise: 67.5, resets_at: weekReset },
      five_hour: { utilization: 3, resets_at: shortReset },
      seven_day_sonnet: { utilization: 10, resets_at: weekReset },
      seven_day_opus: null
    }
  }), [
    {
      name: 'Claude',
      weekly: { remaining: 32.5, resetsAt: Date.parse(weekReset) },
      fiveHour: { remaining: 97, resetsAt: Date.parse(shortReset) }
    },
    {
      name: 'Sonnet',
      weekly: { remaining: 90, resetsAt: Date.parse(weekReset) }
    }
  ]);
  assert.deepEqual(parseClaudeUsage({ rate_limits_available: false, rate_limits: { seven_day: { utilization: 10 } } }), []);
  assert.deepEqual(parseClaudeUsage({ rate_limits: { seven_day: { utilization: 105 } } }), []);
  assert.deepEqual(parseClaudeUsage(null), []);
});
