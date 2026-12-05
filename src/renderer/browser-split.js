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

  function bounds(total) {
    const available = Math.max(0, Math.floor(Number(total) || 0) - DIVIDER);
    const max = Math.max(MIN_BROWSER, available - MIN_OTHER);
    return { min: Math.min(MIN_BROWSER, max), max };
  }

  function clamp(width, total) {
    const { min, max } = bounds(total);
    const value = Number.isFinite(Number(width)) ? Number(width) : min;
    return Math.round(Math.min(max, Math.max(min, value)));
  }

  function defaultWidth(total) {
    return clamp((Math.max(0, Number(total) || 0) - DIVIDER) / 2, total);
  }

  // ArrowLeft poszerza przeglądarkę (dzielnik jedzie w lewo), ArrowRight zwęża.
  function keyboardWidth(current, key, shift, total) {
    const step = shift ? STEP_LARGE : STEP;
    const { min, max } = bounds(total);
    if (key === 'ArrowLeft') return clamp(current + step, total);
    if (key === 'ArrowRight') return clamp(current - step, total);
    if (key === 'Home') return min;
    if (key === 'End') return max;
    return null;
  }

  return Object.freeze({ DIVIDER, MIN_BROWSER, MIN_OTHER, bounds, clamp, defaultWidth, keyboardWidth });
})();

if (typeof window !== 'undefined') window.browserSplit = browserSplit;
if (typeof module !== 'undefined' && module.exports) module.exports = { browserSplit };
