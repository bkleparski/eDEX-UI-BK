'use strict';

// Palette actions for moving the active terminal pane into another tab.
// The layout/PTY logic lives in tabs.js; this file only publishes one action
// per target tab and keeps the list in sync with the tab registry.
(() => {
  const tabs = window.tabsApi;
  const registry = window.actionsApi;
  if (!tabs || !registry) return;
  let dynamicIds = [];

  function refresh() {
    for (const id of dynamicIds) registry.unregister(id);
    dynamicIds = [];
    const active = tabs.activeSession();
    if (!active || tabs.tabs.size < 2) return;
    for (const tab of tabs.tabs.values()) {
      if (tab.id === active.tabId) continue;
      const id = 'pane.move.' + tab.id;
      dynamicIds.push(id);
      registry.register({
        id,
        title: `Przenieś panel do karty ${String(tab.number).padStart(2, '0')}`,
        when: () => {
          const session = tabs.activeSession();
          return Boolean(session) && tabs.tabs.has(tab.id) && session.tabId !== tab.id;
        },
        run: () => {
          const session = tabs.activeSession();
          return session ? tabs.moveSessionToTab(session.id, tab.id) : false;
        }
      });
    }
  }

  window.paneMoveApi = Object.freeze({ refresh, listTargets: () => [...dynamicIds] });
  tabs.onChange(refresh);
  refresh();
})();
