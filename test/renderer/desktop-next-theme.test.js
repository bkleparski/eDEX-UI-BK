'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { normalizeAppearance, validateThemeFile } = require('../../src/main/theme-file-validator');

const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/theme.js'), 'utf8');

function startTheme(profile, { load, protocol = 'file:', customPreset } = {}) {
  const timers = new Map();
  let nextTimer = 0;
  let writes = 0;
  const root = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const window = {
    location: { protocol },
    localStorage: {
      getItem: () => profile.cached ?? null,
      setItem: (_, value) => { profile.cached = value; }
    },
    settingsApi: {
      get: load || (async () => ({ appearance: profile.appearance })),
      async update({ appearance, windowTheme }) {
        writes += 1;
        profile.appearance = normalizeAppearance(appearance);
        profile.windowTheme = windowTheme;
      }
    },
    themesApi: { listCustom: async () => customPreset ? [customPreset] : [] },
    setTimeout: callback => {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout: id => timers.delete(id)
  };
  vm.runInNewContext(source, {
    window, document: { documentElement: root, body: { dataset: {} } }, console
  }, { filename: 'theme.js' });
  return {
    api: window.themeApi,
    dataset: root.dataset,
    writes: () => writes,
    async finish() {
      await new Promise(resolve => setImmediate(resolve));
      for (const callback of timers.values()) await callback();
      timers.clear();
    }
  };
}

test('Desktop Next activates once even when a previous appearance is on disk', async () => {
  const profile = {
    cached: '{"style":"tron"}',
    appearance: { style: 'signal', mode: 'light', terminalScrollback: 50_000, accent: 'mint' }
  };
  const first = startTheme(profile);
  await first.finish();
  assert.equal(first.api.get().style, 'next');
  assert.equal(first.api.get().panelRadius, 12);
  assert.equal(first.api.get().accent, 'mint');
  assert.equal(first.api.get().terminalScrollback, 50_000);
  assert.equal(first.dataset.themeStyle, 'signal');
  assert.equal(first.dataset.desktopNext, '');
  assert.equal(first.api.appearance().signalMode, 'light');
  assert.equal(profile.windowTheme, 'light');
  assert.equal(profile.appearance.desktopNextIntroduced, true);
  assert.equal(first.writes(), 1);

  for (const style of ['signal', 'next']) {
    first.api.set({ style });
    await first.finish();
    const restarted = startTheme(profile);
    await restarted.finish();
    assert.equal(restarted.api.get().style, style);
    assert.equal(Object.hasOwn(restarted.dataset, 'desktopNext'), style === 'next');
    assert.equal(restarted.writes(), 0);
  }
  assert.equal(profile.appearance.style, 'next');
  assert.equal(JSON.parse(profile.cached).style, 'next');
});

test('Fresh Desktop profiles select Next, while the web keeps its saved style', async () => {
  const desktop = startTheme({ appearance: null });
  const web = startTheme({ appearance: { style: 'signal' } }, { protocol: 'https:' });
  await desktop.finish();
  await web.finish();
  assert.equal(desktop.api.get().style, 'next');
  assert.equal(web.api.get().style, 'signal');
  assert.equal(web.writes(), 0);
});

test('Desktop Next does not replace a choice made while settings are loading', async () => {
  const profile = {};
  let resolveSettings;
  const load = () => new Promise(resolve => { resolveSettings = resolve; });
  const theme = startTheme(profile, { load });
  theme.api.set({ style: 'signal' });
  resolveSettings({ appearance: { style: 'tron' } });
  await theme.finish();
  assert.equal(theme.api.get().style, 'signal');
  assert.equal(profile.appearance.style, 'signal');
  assert.equal(profile.appearance.desktopNextIntroduced, true);
  assert.equal(theme.writes(), 1);
});

test('A validated custom preset uses Next defaults and cannot import the profile marker', async () => {
  const preset = validateThemeFile({
    name: 'Next Light',
    accent: { cyan: [20, 120, 110], cyanBright: [80, 190, 160], cyanDim: [10, 70, 60] },
    appearance: { style: 'next', mode: 'light', controlHeight: 32, desktopNextIntroduced: true }
  });
  assert.deepEqual(preset.appearance, { style: 'next', mode: 'light', controlHeight: 32 });
  assert.deepEqual(normalizeAppearance({ style: 'unknown', desktopNextIntroduced: 'true' }), {});

  const profile = { appearance: { style: 'tron', desktopNextIntroduced: true } };
  const customPreset = { ...preset, id: 'CUSTOM:next-light' };
  const theme = startTheme(profile, { customPreset });
  await theme.finish();
  theme.api.applyPreset(customPreset.id);
  await theme.finish();
  assert.equal(theme.api.get().style, 'next');
  assert.equal(theme.api.get().controlHeight, 32);
  assert.equal(theme.api.get().panelRadius, 12);
  assert.equal(theme.api.get().accent, customPreset.id);
  assert.equal(profile.windowTheme, 'light');
});
