'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const { createUsageReader, parseGrokUsage, readGrokUsage } = require('../src/main/subscription-usage');
const { formatBadgeState } = require('../src/renderer/subscription-usage');

test('Grok uses the declared period, plan, and public ISO reset', () => {
  const resetsAt = '2027-01-03T12:00:00Z';
  const base = { status: 'ok', plan: 'Plus', usedPercent: 14.13, resetsAt, partialFailure: null };
  for (const [period, prefix] of [['weekly', 'T-'], ['monthly', 'M-']]) {
    const groups = parseGrokUsage({ ...base, period, payAsYouGo: { usedCents: 500 } });
    assert.deepEqual(groups, [{
      name: 'Grok', plan: 'Plus', [period]: { remaining: 85.87, resetsAt: Date.parse(resetsAt) }
    }]);
    const badge = formatBadgeState({ provider: 'grok', snapshot: { groups } });
    assert.equal(badge.weekly.text, prefix + ' 86%');
    assert.equal(badge.fiveHour, null);
  }
  assert.deepEqual(parseGrokUsage({ status: 'ok', period: 'weekly', usedPercent: 100 }),
    [{ name: 'Grok', weekly: { remaining: 0 } }]);
});

test('Grok suppresses unknown windows, invalid values, internal fields, and private payloads', () => {
  assert.deepEqual(parseGrokUsage({
    status: 'ok', plan: 'someone@example.test', period: '5h', usedPercent: 20,
    resetsAtMs: 1_800_000_000_000, partialFailure: 'opaque upstream diagnostic', accountId: 'private'
  }), [{ name: 'Grok', partial: true }]);
  assert.deepEqual(parseGrokUsage({ status: 'ok', period: 'monthly', usedPercent: '20', resetsAt: 'tomorrow' }),
    [{ name: 'Grok' }]);
  assert.deepEqual(parseGrokUsage({ status: 'ok', period: 'weekly', usedPercent: 101 }),
    [{ name: 'Grok' }]);
  assert.deepEqual(parseGrokUsage({ status: 'unproven', usedPercent: 20 }), []);
  assert.equal(formatBadgeState({ provider: 'grok', snapshot: { groups: [{ name: 'Grok' }] } }).weekly.value, '—');
});

test('Grok maps account variants without displaying raw account data', () => {
  for (const [status, suffix] of [
    ['managedByTeam', 'team'], ['apiKey', 'api-key'], ['modelEndpoint', 'endpoint'],
    ['selfMetered', 'self-metered'], ['noBillingData', 'no-billing']
  ]) {
    assert.deepEqual(parseGrokUsage({ status, secret: 'private', usedPercent: 42 }),
      [{ name: 'Grok', account: 'grok-' + suffix }]);
  }
});

test('Grok runs a bounded plan-only command and classifies authentic diagnostics', async () => {
  const run = async (file, args, options) => {
    assert.equal(file, path.join(os.homedir(), '.local', 'bin', 'grok'));
    assert.deepEqual(args, ['usage', '--json']);
    assert.equal(options.timeout, 10_000);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.equal(options.maxBuffer, 128 * 1024);
    return { stdout: '{"status":"ok","period":"weekly","usedPercent":20}' };
  };
  assert.deepEqual(await readGrokUsage(run), [{ name: 'Grok', weekly: { remaining: 80 } }]);
  assert.deepEqual(await readGrokUsage(async () => ({ stdout: 'Usage limits are managed by your team.\n' })),
    [{ name: 'Grok', account: 'grok-team' }]);
  for (const [stderr, account] of [
    ['Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code', 'grok-signed-out'],
    ['Not signed in. Run `grok login` to authenticate', 'grok-signed-out'],
    ["Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead.", 'grok-shell-route'],
    ["Error: Grok's background service can't report usage yet.", 'grok-old-service']
  ]) {
    assert.deepEqual(await readGrokUsage(async () => { throw { code: 1, stderr }; }), [{ name: 'Grok', account }]);
  }
  assert.deepEqual(await readGrokUsage(async () => { throw { code: 'ENOENT' }; }),
    [{ name: 'Grok', account: 'grok-not-installed' }]);
  assert.deepEqual(await readGrokUsage(async () => { throw { signal: 'SIGKILL', stderr: 'private' }; }), []);
  assert.deepEqual(await readGrokUsage(async () => ({ stdout: 'invalid JSON' })), []);
});

test('Grok does not show cached quota after a confirmed logout', async () => {
  let now = 0;
  let calls = 0;
  const read = createUsageReader(() => ++calls === 1
    ? [{ name: 'Grok', weekly: { remaining: 40 } }]
    : [{ name: 'Grok', account: 'grok-signed-out' }], () => now);
  assert.equal(await read(false), null);
  await Promise.all([read(true), read(true)]);
  assert.equal(calls, 1);
  now += 5 * 60_000;
  const snapshot = await read(true);
  assert.equal(calls, 2);
  assert.equal(snapshot.groups[0].weekly, undefined);
  const badge = formatBadgeState({ provider: 'grok', snapshot });
  assert.equal(badge.weekly.value, 'Wylog.');
  assert.match(badge.ariaLabel, /grok login/);
  assert.doesNotMatch(badge.ariaLabel, /%/);
});
