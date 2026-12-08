'use strict';

// SETTINGS / Wygląd. Every control writes the same JSON object through themeApi;
// theme.js updates CSS/xterm immediately and persists config.json in the background.
(() => {
  const themeApi = window.themeApi;
  if (!themeApi) return;

  const ids = [
    'themePresetRow', 'themePreset', 'themeStyle', 'themeMode', 'themeAccents', 'themeTerminalColors',
    'themeUiFont', 'themeProseFont', 'themeDisplayFont', 'themeCodeFont', 'themeFont',
    'themeUiFontSize', 'themeUiFontWeight', 'themeFontSize', 'themePanelRadius', 'themeControlRadius',
    'themeControlHeight', 'themePanelOpacity', 'themeBorderOpacity', 'themeGlowStrength', 'themeDensity',
    'themeShellPadding', 'themeWorkspaceGap', 'themeLabelSpacing', 'themeTitleSpacing', 'themeLabelCase',
    'themeGrid', 'themeBrackets', 'themeVignette', 'themeScanlines', 'themePreview', 'themePreviewText',
    'themeNote', 'themeReset', 'scrollbackSize', 'clipboardWriteGroup'
  ];
  const elements = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (!elements.themeAccents) return;

  const PREVIEW_LINES = [
    '~/Projekty/aplikacja',
    '$ git status --short',
    ' M src/main.js',
    '0O1lI {}[]()<> ąćęłńóśżź'
  ].join('\n');
  const RANGES = {
    themeUiFontSize: ['uiFontSize', value => `${value} px`],
    themePanelRadius: ['panelRadius', value => `${value} px`],
    themeControlRadius: ['controlRadius', value => `${value} px`],
    themeControlHeight: ['controlHeight', value => `${value} px`],
    themePanelOpacity: ['panelOpacity', value => `${value}%`],
    themeBorderOpacity: ['borderOpacity', value => `${value}%`],
    themeGlowStrength: ['glowStrength', value => `${value}%`],
    themeShellPadding: ['shellPadding', value => `${value} px`],
    themeWorkspaceGap: ['workspaceGap', value => `${value} px`],
    themeLabelSpacing: ['labelSpacing', value => `${(value / 100).toFixed(2)} em`],
    themeTitleSpacing: ['titleSpacing', value => `${(value / 100).toFixed(2)} em`]
  };
  for (const button of document.querySelectorAll('.mode-gallery button')) {
    button.addEventListener('click', () => themeApi.set({ mode: button.dataset.mode }));
  }
  const SELECTS = {
    themeStyle: 'style', themeMode: 'mode', themeUiFont: 'uiFont', themeProseFont: 'proseFont',
    themeDisplayFont: 'displayFont', themeCodeFont: 'codeFont', themeFont: 'terminalFont',
    themeUiFontWeight: 'uiFontWeight', themeDensity: 'density', themeLabelCase: 'labelCase'
  };
  const TOGGLES = {
    themeGrid: 'grid', themeBrackets: 'brackets', themeVignette: 'vignette', themeScanlines: 'scanlines'
  };

  function swatchButton({ id, label, color }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-swatch';
    button.dataset.themeValue = id;
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', 'false');
    button.title = label;
    button.setAttribute('aria-label', label);
    const dot = document.createElement('span');
    dot.className = 'theme-swatch__dot';
    dot.style.background = color;
    button.append(dot);
    return button;
  }

  function renderAccentSwatches() {
    elements.themeAccents.replaceChildren();
    for (const accent of themeApi.accents) {
      elements.themeAccents.append(swatchButton({ id: accent.id, label: accent.label, color: accent.swatch }));
    }
  }
  function renderTerminalColorSwatches() {
    elements.themeTerminalColors.replaceChildren();
    for (const color of themeApi.terminalColors) {
      elements.themeTerminalColors.append(swatchButton({ id: color.id, label: color.label, color: color.foreground }));
    }
  }
  function renderPresets() {
    const selected = elements.themePreset.value;
    elements.themePreset.replaceChildren(new Option('Wybierz preset…', ''));
    for (const preset of themeApi.presets) elements.themePreset.add(new Option(preset.name, preset.id));
    elements.themePresetRow.hidden = themeApi.presets.length === 0;
    elements.themePreset.value = selected;
  }

  renderAccentSwatches();
  renderTerminalColorSwatches();
  renderPresets();
  for (const font of themeApi.terminalFonts) {
    elements.themeFont.add(new Option(font.label, font.id));
    elements.themeCodeFont.add(new Option(font.label, font.id));
  }
  for (const size of themeApi.fontSizes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-size';
    button.dataset.themeValue = String(size);
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', 'false');
    button.textContent = String(size);
    elements.themeFontSize.append(button);
  }
  for (const size of themeApi.scrollbackSizes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-size';
    button.dataset.themeValue = String(size);
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', 'false');
    button.textContent = size >= 1_000 ? `${size / 1_000}K` : String(size);
    elements.scrollbackSize.append(button);
  }

  function syncGroup(container, selectedValue) {
    const buttons = [...container.children];
    const selected = buttons.find(button => button.dataset.themeValue === String(selectedValue));
    for (const button of buttons) {
      button.setAttribute('aria-checked', String(button === selected));
      button.tabIndex = button === (selected || buttons[0]) ? 0 : -1;
    }
  }

  function syncControls() {
    const theme = themeApi.get();
    const appearance = themeApi.appearance();
    const palette = themedTerminalPalette(appearance);
    syncGroup(elements.themeAccents, theme.accent);
    syncGroup(elements.themeTerminalColors, theme.terminalColor);
    syncGroup(elements.themeFontSize, theme.terminalFontSize);
    syncGroup(elements.scrollbackSize, theme.terminalScrollback);
    syncGroup(elements.clipboardWriteGroup, theme.clipboardWrite ? 'on' : 'off');

    for (const [index, accent] of themeApi.accents.entries()) {
      elements.themeAccents.children[index].firstElementChild.style.background = themeApi.accentColor(accent, theme);
    }
    for (const [index, color] of themeApi.terminalColors.entries()) {
      elements.themeTerminalColors.children[index].firstElementChild.style.background =
        themeApi.appearance({ ...theme, terminalColor: color.id }).foreground;
    }
    for (const [id, key] of Object.entries(SELECTS)) elements[id].value = String(theme[key]);
    for (const [id, key] of Object.entries(TOGGLES)) elements[id].checked = theme[key];
    for (const [id, [key, format]] of Object.entries(RANGES)) {
      elements[id].value = String(theme[key]);
      document.getElementById(`${id}Value`).textContent = format(theme[key]);
    }
    elements.themeMode.disabled = theme.style !== 'signal';
    for (const button of document.querySelectorAll('.mode-gallery button')) {
      button.disabled = elements.themeMode.disabled;
      button.setAttribute('aria-pressed', String(button.dataset.mode === (button.disabled ? 'dark' : theme.mode)));
    }
    if (themeApi.presets.some(preset => preset.id === theme.accent)) elements.themePreset.value = theme.accent;
    else elements.themePreset.value = '';

    elements.themePreview.style.backgroundColor = palette.background;
    elements.themePreviewText.textContent = PREVIEW_LINES;
    elements.themePreviewText.style.color = palette.foreground;
    elements.themePreviewText.style.fontFamily = appearance.fontFamily;
    elements.themePreviewText.style.fontSize = `${appearance.fontSize}px`;
    elements.themePreviewText.style.setProperty('--preview-cursor', palette.cursor);
    const font = themeApi.terminalFonts.find(item => item.id === theme.terminalFont);
    elements.themeNote.textContent = font?.note || '';
  }

  function handleGroupClick(container, key, cast = value => value) {
    const select = button => themeApi.set({ [key]: cast(button.dataset.themeValue) });
    container.addEventListener('click', event => {
      const button = event.target.closest('[data-theme-value]');
      if (button) select(button);
    });
    container.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
      const buttons = [...container.children];
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
      const next = buttons[(index + direction + buttons.length) % buttons.length];
      select(next);
      next.focus();
    });
  }

  handleGroupClick(elements.themeAccents, 'accent');
  handleGroupClick(elements.themeTerminalColors, 'terminalColor');
  handleGroupClick(elements.themeFontSize, 'terminalFontSize', Number);
  handleGroupClick(elements.scrollbackSize, 'terminalScrollback', Number);
  handleGroupClick(elements.clipboardWriteGroup, 'clipboardWrite', value => value === 'on');

  for (const [id, key] of Object.entries(SELECTS)) {
    elements[id].addEventListener('change', () => {
      themeApi.set({ [key]: id === 'themeUiFontWeight' ? Number(elements[id].value) : elements[id].value });
    });
  }
  for (const [id, key] of Object.entries(TOGGLES)) {
    elements[id].addEventListener('change', () => themeApi.set({ [key]: elements[id].checked }));
  }
  for (const [id, [key]] of Object.entries(RANGES)) {
    elements[id].addEventListener('input', () => themeApi.set({ [key]: Number(elements[id].value) }));
  }
  elements.themePreset.addEventListener('change', () => {
    if (elements.themePreset.value) themeApi.applyPreset(elements.themePreset.value);
  });
  elements.themeReset.addEventListener('click', () => themeApi.reset());
  themeApi.onChange(syncControls);
  themeApi.onCatalogChange(() => {
    renderAccentSwatches();
    renderTerminalColorSwatches();
    renderPresets();
    syncControls();
  });
  syncControls();
})();
