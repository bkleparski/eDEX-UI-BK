'use strict';

// Czysta matematyka podziału "terminal/czat | przeglądarka": granice szerokości
// przeglądarki, domyślna szerokość i krok klawiatury. Bez DOM, żeby dało się
// ją testować w Node i dzielić z workspace-tools.js.
const browserSplit = (() => {
  const DIVIDER = 10;
  const MIN_BROWSER = 280;
  const MIN_OTHER = 280;
  const STEP = 16;
  const STEP_LARGE = 48;

  function bounds(total, preferredBrowser = MIN_BROWSER) {
    const available = Math.max(0, Math.floor(Number(total) || 0) - DIVIDER);
    const max = Math.max(0, available - MIN_OTHER);
    const min = Math.max(0, Math.min(Number(preferredBrowser) || 0, max));
    return { min, max };
  }

  function clamp(width, total, preferredBrowser = MIN_BROWSER) {
    const { min, max } = bounds(total, preferredBrowser);
    const value = Number.isFinite(Number(width)) ? Number(width) : min;
    return Math.round(Math.min(max, Math.max(min, value)));
  }

  function defaultWidth(total, preferredBrowser = MIN_BROWSER) {
    return clamp((Math.max(0, Number(total) || 0) - DIVIDER) / 2, total, preferredBrowser);
  }

  // ArrowLeft poszerza przeglądarkę (dzielnik jedzie w lewo), ArrowRight zwęża.
  function keyboardWidth(current, key, shift, total, preferredBrowser = MIN_BROWSER) {
    const step = shift ? STEP_LARGE : STEP;
    const { min, max } = bounds(total, preferredBrowser);
    if (key === 'ArrowLeft') return clamp(current + step, total, preferredBrowser);
    if (key === 'ArrowRight') return clamp(current - step, total, preferredBrowser);
    if (key === 'Home') return min;
    if (key === 'End') return max;
    return null;
  }

  return Object.freeze({ DIVIDER, MIN_BROWSER, MIN_OTHER, bounds, clamp, defaultWidth, keyboardWidth });
})();

if (typeof window !== 'undefined') window.browserSplit = browserSplit;
if (typeof module !== 'undefined' && module.exports) module.exports = { browserSplit };
