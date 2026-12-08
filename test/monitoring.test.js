'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { selectPrimaryDisk, diskMetric } = require('../src/main/monitoring');

test('primary disk is the writable volume, not the read-only system snapshot', () => {
  const fileSystems = [
    { mount: '/', size: 994610155520, used: 13759938560, available: 100144312320, use: 12.08 },
    { mount: '/System/Volumes/Data', size: 994610155520, used: 867236515840, available: 100144312320, use: 89.65 }
  ];
  const expected = process.platform === 'darwin' ? '/System/Volumes/Data' : '/';
  assert.equal(selectPrimaryDisk(fileSystems).mount, expected);
  if (process.platform === 'darwin') assert.equal(selectPrimaryDisk([{ mount: '/' }]).mount, '/');
  assert.equal(selectPrimaryDisk([]), null);
  assert.equal(selectPrimaryDisk(null), null);
});

test('disk metric derives used and percent from total and available bytes', () => {
  const metric = diskMetric('/System/Volumes/Data', 994610155520, 404894020021);
  assert.equal(metric.mount, '/System/Volumes/Data');
  assert.equal(metric.totalBytes, 994610155520);
  assert.equal(metric.availableBytes, 404894020021);
  assert.equal(metric.usedBytes, 589716135499);
  assert.ok(Math.abs(metric.usePercent - 59.29) < 0.01);
});

test('disk metric never reports more free than total and survives junk input', () => {
  const overflow = diskMetric('/System/Volumes/Data', 1000, 4000);
  assert.equal(overflow.availableBytes, 1000);
  assert.equal(overflow.usedBytes, 0);
  assert.equal(overflow.usePercent, 0);

  const empty = diskMetric('/System/Volumes/Data', 0, 0);
  assert.equal(empty.usePercent, null);

  const negative = diskMetric('/System/Volumes/Data', 1000, -50);
  assert.equal(negative.availableBytes, 0);
  assert.equal(negative.usedBytes, 1000);
  assert.equal(negative.usePercent, 100);

  assert.equal(diskMetric('  ', Number.NaN, undefined).mount, 'N/A');
  assert.equal(diskMetric('/a\u0000b', 100, 50).mount, '/ab');
});
