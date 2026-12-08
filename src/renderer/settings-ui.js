'use strict';

(() => {
  const toggle = document.getElementById('settingsToggle');
  const dialog = document.getElementById('settingsDialog');
  const close = document.getElementById('settingsClose');
  const shell = document.getElementById('appShell');
  const nav = dialog.querySelector('.preferences-nav');
  const pages = [...nav.querySelectorAll('button')];
  function selectPage(selected) {
    for (const page of pages) {
      if (page === selected) page.setAttribute('aria-current', 'page');
      else page.removeAttribute('aria-current');
    }
    for (const section of dialog.querySelectorAll('[data-category]')) {
      section.classList.toggle('preferences-inactive', section.dataset.category !== selected.dataset.page);
    }
    document.getElementById('preferencesTitle').textContent = selected.textContent;
    dialog.querySelector('.settings-body').scrollTop = 0;
  }
  for (const page of pages) page.addEventListener('click', () => selectPage(page));
  selectPage(pages[0]);
  let returnFocus;

  function openSettings() {
    if (!dialog.hidden) return;
    returnFocus = document.activeElement;
    dialog.hidden = false;
    dialog.setAttribute('aria-hidden', 'false');
    toggle.setAttribute('aria-expanded', 'true');
    nav.querySelector('[aria-current]').focus();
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
