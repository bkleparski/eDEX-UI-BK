'use strict';

// Ikony dostawców czatu / agentów (inline SVG, stroke=currentColor).
// Używane w kompozytorze czatu i w Ustawieniach -> Dostawcy.
(() => {
  const svg = (body, size = 16) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" `
    + `stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" `
    + `aria-hidden="true" focusable="false">${body}</svg>`;

  const SHAPES = {
    codex: '<path fill="currentColor" stroke="none" d="M7 3h7a5 5 0 0 1 4.8 3.5A5.4 5.4 0 0 1 21 16a5.5 5.5 0 0 1-5.5 4.5H8A6 6 0 0 1 2.5 15 5.3 5.3 0 0 1 3 6.7 4.5 4.5 0 0 1 7 3Z"/>'
      + '<path stroke="var(--surface-elevated)" d="m7 9 2.5 3L7 15m5.5 0h4"/>',
    agy: '<path d="M2 21 8.6 5q3.4-7 6.8 0L22 21l-4.2-2-5.9-10.4-5.6 10.3Z" fill="#528cf5" stroke="none"/>'
      + '<path d="m8.6 5 3.3 3.6-5.6 10.3L2 21Z" fill="#47bb9e" stroke="none"/>'
      + '<path d="M8.6 5q3.4-7 6.8 0l1 2.6-4.5 1Z" fill="#ed956e" stroke="none"/>',
    // Pi: litera π.
    pi: '<path d="M6.5 7.2h11"/>'
      + '<path d="M12 7.2v10.4"/>'
      + '<path d="M12 7.2c1.7-1 3.4-1.2 5-.6"/>'
      + '<path d="M8.4 17.6c1.5.6 2.6.4 3.6-.8"/>',
    opencode: '<path fill="currentColor" fill-rule="evenodd" stroke="none" d="M4 3h16v18H4z M8 7v10h8V7z"/>'
      + '<path fill="currentColor" opacity=".45" stroke="none" d="M8 11h8v6H8z"/>',
    claude: '<path fill="#de8866" stroke="none" fill-rule="evenodd" d="M5 5h14v5h3v5h-3v3h-2v3h-2v-3h-2v3h-2v-3H9v3H7v-3H5v-3H2v-5h3z M8 8v3h2V8z M15 8v3h2V8z"/>',
    gemini: '<path d="M12 3.2c.7 4.6 4.2 8.1 8.8 8.8-4.6.7-8.1 4.2-8.8 8.8-.7-4.6-4.2-8.1-8.8-8.8 4.6-.7 8.1-4.2 8.8-8.8z"/>',
    nvidia: '<path fill="#76b900" stroke="none" fill-rule="evenodd" d="M3 12c2.2-3.7 5.5-5.8 9-5.8 3.9 0 7.1 2.2 9 5.8-1.9 3.6-5.1 5.8-9 5.8-3.5 0-6.8-2.1-9-5.8Zm9-3.2a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z"/>'
      + '<circle cx="12" cy="12" r="1.4" fill="#76b900" stroke="none"/>',
    // Zapasowa: punkt w okręgu.
    default: '<circle cx="12" cy="12" r="8.2"/>'
      + '<circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none"/>',
    // Wysiłek rozumowania: prędkościomierz.
    effort: '<path d="M4.2 16.4a8.6 8.6 0 1 1 15.6 0"/>'
      + '<path d="M12 16.2 16 10.6"/>'
      + '<circle cx="12" cy="16.4" r="1.3" fill="currentColor" stroke="none"/>'
      + '<path d="M4.6 12.4h1.8M12 7.8V6M19.4 12.4h-1.8"/>',
    // Spinacz (załączniki).
    paperclip: '<path d="M21.2 11.3 12 20.5a5.4 5.4 0 0 1-7.6-7.6l9.2-9.2a3.6 3.6 0 0 1 5.1 5.1l-9.2 9.2a1.8 1.8 0 0 1-2.5-2.5l8.5-8.5"/>'
  };

  function svgFor(name, size) {
    return svg(SHAPES[name] || SHAPES.default, size);
  }

  // Klucz ikony dla identyfikatora dostawcy czatu.
  function forProvider(providerId) {
    const id = String(providerId || '').toLowerCase();
    if (id.includes('codex') || id.includes('openai')) return 'codex';
    if (id === 'agy' || id.includes('antigravity')) return 'agy';
    if (id === 'pi') return 'pi';
    if (id.includes('opencode')) return 'opencode';
    if (id.includes('claude') || id.includes('anthropic')) return 'claude';
    if (id.includes('gemini')) return 'gemini';
    if (id.includes('nvidia')) return 'nvidia';
    return 'default';
  }

  const api = { SHAPES, svg: svgFor, forProvider };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (typeof window !== 'undefined' ? window : globalThis).agentIcons = Object.freeze(api);
})();
