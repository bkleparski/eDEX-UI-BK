'use strict';

// Controls for the WYGLĄD section of the SETTINGS dialog. Every change applies
// immediately and is persisted, so the dialog acts as its own live preview.

(() => {
  const themeApi = window.themeApi;
  if (!themeApi) return;

  const elements = Object.fromEntries([
    'themeStyle', 'themeMode', 'themeAccents', 'themeTerminalColors', 'themeFont', 'themeFontSize',
    'themePreview', 'themePreviewText', 'themeNote', 'themeReset', 'scrollbackSize',
    'clipboardWriteGroup'
  ].map((id) => [id, document.getElementById(id)]));

  if (!elements.themeAccents) return;

  const PREVIEW_LINES = [
    'bartek at MacBook-Pro in ~/Projekty',
    '$ npm run test:files',
    'File manager test passed: 12/12 OK',
    '0O1lI {}[]()<> ąćęłńóśżź'
  ].join('\n');

  function swatchButton({ id, label, color, group }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-swatch';
    button.dataset.themeValue = id;
    button.dataset.themeGroup = group;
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

  // Custom themes (userData/themes/*.json) load over IPC and can arrive
  // after this script's first pass, so the swatch grids are rebuilt from
  // scratch rather than populated once — see themeApi.onCatalogChange below.
  function renderAccentSwatches() {
    elements.themeAccents.replaceChildren();
    for (const accent of themeApi.accents) {
      elements.themeAccents.append(swatchButton({
        id: accent.id, label: accent.label, color: accent.swatch, group: 'accent'
      }));
    }
  }

  function renderTerminalColorSwatches() {
    elements.themeTerminalColors.replaceChildren();
    for (const color of themeApi.terminalColors) {
      elements.themeTerminalColors.append(swatchButton({
        id: color.id, label: color.label, color: color.foreground, group: 'terminalColor'
      }));
    }
  }

  renderAccentSwatches();
  renderTerminalColorSwatches();

  for (const font of themeApi.terminalFonts) {
    elements.themeFont.add(new Option(font.label, font.id));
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

  function syncControls() {
    const theme = themeApi.get();
    const appearance = themeApi.appearance();

    for (const button of elements.themeAccents.querySelectorAll('.theme-swatch')) {
      button.setAttribute('aria-checked', String(button.dataset.themeValue === theme.accent));
    }
    for (const button of elements.themeTerminalColors.querySelectorAll('.theme-swatch')) {
      button.setAttribute('aria-checked', String(button.dataset.themeValue === theme.terminalColor));
    }
    for (const button of elements.themeFontSize.querySelectorAll('.theme-size')) {
      button.setAttribute('aria-checked', String(Number(button.dataset.themeValue) === theme.terminalFontSize));
    }
    for (const button of elements.scrollbackSize.querySelectorAll('.theme-size')) {
      button.setAttribute('aria-checked', String(Number(button.dataset.themeValue) === theme.terminalScrollback));
    }
    // Markup, not generated — two fixed states rather than a list from themeApi.
    for (const button of elements.clipboardWriteGroup.querySelectorAll('.theme-size')) {
      button.setAttribute('aria-checked', String((button.dataset.themeValue === 'on') === (theme.clipboardWrite !== false)));
    }
    const signal = theme.style === 'signal';
    elements.themeStyle.value = theme.style;
    elements.themeMode.value = theme.mode;
    elements.themeMode.disabled = !signal;
    elements.themeFont.disabled = signal;
    for (const group of [elements.themeAccents, elements.themeTerminalColors]) {
      for (const button of group.children) button.disabled = signal;
    }
    elements.themeFont.value = theme.terminalFont;

    elements.themePreviewText.textContent = PREVIEW_LINES;
    elements.themePreviewText.style.color = appearance.foreground;
    elements.themePreviewText.style.fontFamily = appearance.fontFamily;
    elements.themePreviewText.style.fontSize = `${appearance.fontSize}px`;

    const font = themeApi.terminalFonts.find((item) => item.id === theme.terminalFont);
    elements.themeNote.textContent = signal ? 'Signal · Geist Mono' : font?.note || '';
  }

  function handleGroupClick(container, key, cast = (value) => value) {
    container.addEventListener('click', (event) => {
      const button = event.target.closest('[data-theme-value]');
      if (!button) return;
      themeApi.set({ [key]: cast(button.dataset.themeValue) });
      syncControls();
    });
  }

  handleGroupClick(elements.themeAccents, 'accent');
  handleGroupClick(elements.themeTerminalColors, 'terminalColor');
  handleGroupClick(elements.themeFontSize, 'terminalFontSize', Number);
  handleGroupClick(elements.scrollbackSize, 'terminalScrollback', Number);
  handleGroupClick(elements.clipboardWriteGroup, 'clipboardWrite', (value) => value === 'on');

  for (const [select, key] of [[elements.themeStyle, 'style'], [elements.themeMode, 'mode']]) {
    select.addEventListener('change', () => themeApi.set({ [key]: select.value }));
  }

  elements.themeFont.addEventListener('change', () => {
    themeApi.set({ terminalFont: elements.themeFont.value });
    syncControls();
  });

  elements.themeReset.addEventListener('click', () => {
    themeApi.reset();
    syncControls();
  });

  // Keep the controls truthful when the theme is changed from anywhere else.
  themeApi.onChange(() => syncControls());

  // Custom themes finished loading (or a repaint happened because the
  // stored theme referenced one of them) — rebuild the swatch grids so they
  // show up, then re-sync so the right swatch is marked checked.
  themeApi.onCatalogChange(() => {
    renderAccentSwatches();
    renderTerminalColorSwatches();
    syncControls();
  });

  syncControls();
})();
