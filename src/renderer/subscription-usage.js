/* global document, window */
'use strict';

(() => {
  const api = window.subscriptionUsageApi;
  const dialog = document.getElementById('subscriptionUsage');
  const title = document.getElementById('subscriptionTitle');
  const content = document.getElementById('subscriptionLimits');
  const status = document.getElementById('subscriptionStatus');
  const closeButton = document.getElementById('subscriptionClose');
  const badges = [...document.querySelectorAll('[data-usage-provider]')];
  const providers = { codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode Go' };
  const accountMessages = {
    unconfigured: 'Nie skonfigurowano klucza OpenCode Go.',
    'invalid-key': 'OpenCode odrzucił klucz konta.',
    'no-entitlement': 'Ten klucz nie ma dostępu do subskrypcji Go.'
  };
  const labels = { 'Gemini Models': 'Gemini', 'Claude and GPT models': 'Claude i GPT' };
  const date = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
  const snapshots = new Map();
  const pending = new Set();
  let selected = null;

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }

  function percent(limit) {
    return Number.isFinite(limit?.remaining) ? `${Math.round(limit.remaining)}%` : '—';
  }

  function updateBadge(button) {
    const provider = button.dataset.usageProvider;
    const snapshot = snapshots.get(provider);
    const group = snapshot?.groups.find(group => provider !== 'agy' || group.gemini);
    const amount = percent(group?.weekly);
    const name = providers[provider] + (provider === 'agy' ? ' · Gemini' : '');
    const reading = accountMessages[group?.account] || (amount === '—' ? 'brak danych' : amount);
    const stale = snapshot?.stale ? ` · Ostatni odczyt: ${date.format(snapshot.readAt)}` : '';
    const label = `${name} · Pozostały limit tygodniowy: ${reading}${stale}`;
    button.querySelector('span').textContent = amount;
    button.dataset.stale = String(Boolean(snapshot?.stale && amount !== '—'));
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  function quotaRow(label, limit, groupName) {
    const row = element('div', 'subscription-limit');
    const heading = element('div', 'subscription-limit__heading');
    const value = limit?.disabled ? 'Nieaktywny' : percent(limit);
    heading.append(element('span', null, label), element('strong', null, value));
    row.append(heading);
    if (Number.isFinite(limit?.remaining)) {
      const bar = element('progress');
      bar.max = 100;
      bar.value = limit.remaining;
      bar.setAttribute('aria-label', `${groupName} · ${label}`);
      bar.setAttribute('aria-valuetext', value);
      row.append(bar);
    }
    const reset = limit?.resetsAt ? date.format(limit.resetsAt) : '—';
    row.append(element('small', 'subscription-limit__reset', `Odnowienie: ${reset}`));
    return row;
  }

  function renderDialog() {
    if (!selected) return;
    const provider = selected.dataset.usageProvider;
    const snapshot = snapshots.get(provider);
    const heading = provider === 'agy' ? 'Antigravity · limity Gemini i pozostałych grup' : providers[provider] + ' · limity subskrypcji';
    title.textContent = heading;
    content.replaceChildren();
    for (const group of snapshot?.groups ?? []) {
      if (group.account && accountMessages[group.account]) {
        content.append(element('p', 'subscription-group', accountMessages[group.account]));
        continue;
      }
      const name = Object.hasOwn(labels, group.name) ? labels[group.name] : group.name;
      const section = element('section', 'subscription-group');
      section.append(
        element('h3', null, provider === 'agy' && group.gemini ? `${name} · wskaźnik HUD` : name),
        quotaRow('Pozostało w tygodniu', group.weekly, name),
        quotaRow('Pozostało w oknie 5 h', group.fiveHour, name)
      );
      if (provider === 'opencode') section.append(quotaRow('Pozostało w miesiącu', group.monthly, name));
      content.append(section);
    }
    if (snapshot) {
      const prefix = snapshot.stale ? 'Ostatni dostępny odczyt' : 'Odczyt';
      status.textContent = `${prefix}: ${date.format(snapshot.readAt)}`;
    } else {
      status.textContent = pending.has(provider) ? 'Odczytywanie limitów…' : 'Limity niedostępne.';
    }
  }

  function positionDialog() {
    if (!selected) return;
    const rect = selected.getBoundingClientRect();
    const right = Math.max(12, Math.min(window.innerWidth - 12, window.innerWidth - rect.right));
    dialog.style.setProperty('--subscription-top', `${Math.round(rect.bottom + 8)}px`);
    dialog.style.setProperty('--subscription-right', `${right}px`);
  }

  function closeDialog(restoreFocus) {
    if (!selected) return;
    const button = selected;
    selected = null;
    button.setAttribute('aria-expanded', 'false');
    dialog.close();
    if (restoreFocus) button.focus();
  }

  async function refresh(button) {
    const provider = button.dataset.usageProvider;
    if (!api || document.hidden || pending.has(provider)) return;
    pending.add(provider);
    if (button === selected && !snapshots.has(provider)) renderDialog();
    try {
      snapshots.set(provider, await api.read(provider));
    } catch {
      const snapshot = snapshots.get(provider);
      if (snapshot) snapshots.set(provider, { ...snapshot, stale: true });
    } finally {
      pending.delete(provider);
    }
    updateBadge(button);
    if (button === selected) renderDialog();
  }

  for (const button of badges) {
    updateBadge(button);
    button.addEventListener('click', () => {
      if (button === selected) return closeDialog(true);
      selected?.setAttribute('aria-expanded', 'false');
      selected = button;
      selected.setAttribute('aria-expanded', 'true');
      positionDialog();
      renderDialog();
      if (!dialog.open) dialog.show();
      closeButton.focus();
      refresh(button);
    });
  }

  closeButton.addEventListener('click', () => closeDialog(true));
  document.addEventListener('keydown', event => {
    if (dialog.open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDialog(true);
    }
  }, true);
  function closeOutside(event) {
    if (dialog.open && !dialog.contains(event.target) && !badges.some(button => button.contains(event.target))) {
      closeDialog(false);
    }
  }
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('focusin', closeOutside);
  window.addEventListener('resize', positionDialog);
  if (api) {
    const refreshVisible = () => badges.forEach(refresh);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('focus', refreshVisible);
    window.setInterval(refreshVisible, 60_000);
    refreshVisible();
  }
})();
