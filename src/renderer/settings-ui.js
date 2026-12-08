'use strict';

(() => {
  const toggle = document.getElementById('settingsToggle');
  const dialog = document.getElementById('settingsDialog');
  const close = document.getElementById('settingsClose');
  const shell = document.getElementById('appShell');
  let returnFocus;

  function openSettings() {
    if (!dialog.hidden) return;
    returnFocus = document.activeElement;
    dialog.hidden = false;
    dialog.setAttribute('aria-hidden', 'false');
    toggle.setAttribute('aria-expanded', 'true');
    document.getElementById('themeStyle').focus();
    shell.inert = true;
  }

  function closeSettings() {
    shell.inert = false;
    dialog.hidden = true;
    dialog.setAttribute('aria-hidden', 'true');
    toggle.setAttribute('aria-expanded', 'false');
    if (returnFocus?.isConnected && returnFocus !== document.body) returnFocus.focus();
    else toggle.focus();
  }

  toggle.addEventListener('click', openSettings);
  close.addEventListener('click', closeSettings);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeSettings();
  });
  document.addEventListener('keydown', (event) => {
    if (dialog.hidden || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSettings();
    }
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button, input, select')]
      .filter(control => control.tabIndex >= 0 && !control.disabled && control.getClientRects().length);
    const first = controls.at(0);
    const last = controls.at(-1);
    if (!dialog.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  });
})();
