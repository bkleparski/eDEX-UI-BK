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
    '~/Projekty/aplikacja',
    '$ git status --short',
    ' M src/main.js',
    '0O1lI {}[]()<> ąćęłńóśżź'
  ].join('\n');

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

  // Custom themes (userData/themes/*.json) load over IPC and can arrive
  // after this script's first pass, so the swatch grids are rebuilt from
  // scratch rather than populated once — see themeApi.onCatalogChange below.
  function renderAccentSwatches() {
    elements.themeAccents.replaceChildren();
    for (const accent of themeApi.accents) {
      elements.themeAccents.append(swatchButton({
        id: accent.id, label: accent.label, color: accent.swatch
      }));
    }
  }

  function renderTerminalColorSwatches() {
    elements.themeTerminalColors.replaceChildren();
    for (const color of themeApi.terminalColors) {
      elements.themeTerminalColors.append(swatchButton({
        id: color.id, label: color.label, color: color.foreground
      }));
    }
  }

  renderAccentSwatches();
  renderTerminalColorSwatches();

  const signalFont = new Option('Geist Mono', 'signal');
  elements.themeFont.add(signalFont);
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

    const signal = theme.style === 'signal';
    elements.themeStyle.value = theme.style;
    elements.themeMode.value = theme.mode;
    elements.themeMode.disabled = !signal;
    elements.themeFont.disabled = signal;
    signalFont.hidden = !signal;
    elements.themeFont.value = signal ? signalFont.value : theme.terminalFont;

    elements.themePreview.style.backgroundColor = palette.background;
    elements.themePreviewText.textContent = PREVIEW_LINES;
    elements.themePreviewText.style.color = palette.foreground;
    elements.themePreviewText.style.fontFamily = appearance.fontFamily;
    elements.themePreviewText.style.fontSize = `${appearance.fontSize}px`;
    elements.themePreviewText.style.setProperty('--preview-cursor', palette.cursor);

    const font = themeApi.terminalFonts.find((item) => item.id === theme.terminalFont);
    elements.themeNote.textContent = signal ? '' : font?.note || '';
  }

  function handleGroupClick(container, key, cast = (value) => value) {
    function select(button) {
      themeApi.set({ [key]: cast(button.dataset.themeValue) });
    }
    container.addEventListener('click', (event) => {
      const button = event.target.closest('[data-theme-value]');
      if (button) select(button);
    });
    container.addEventListener('keydown', (event) => {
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
  handleGroupClick(elements.clipboardWriteGroup, 'clipboardWrite', (value) => value === 'on');

  for (const [select, key] of [[elements.themeStyle, 'style'], [elements.themeMode, 'mode']]) {
    select.addEventListener('change', () => themeApi.set({ [key]: select.value }));
  }

  elements.themeFont.addEventListener('change', () => {
    themeApi.set({ terminalFont: elements.themeFont.value });
  });

  elements.themeReset.addEventListener('click', () => {
    themeApi.reset();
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
