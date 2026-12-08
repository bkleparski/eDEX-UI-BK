'use strict';

// Czysta (bez DOM) logika widoku czatu: bezpieczny Markdown, skracanie adresów
// URL oraz pomocniki wyboru dostawcy/modelu. Renderowanie do DOM używa wyłącznie
// createElement + textContent (nigdy innerHTML), więc treść modelu nie może
// wstrzyknąć znaczników. Moduł działa w przeglądarce (window.chatFormat) i w
// node:test (module.exports).
(root => {
  const TRACKING = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|yclid|mc_cid|mc_eid|igshid|srsltid|_hsenc|_hsmi|mkt_tok|ref_src|ref_url|ocid|cmpid)$/i;
  const MAX_LABEL = 52;
  const LABELS = {
    ready: 'Gotowy',
    'login-required': 'Wymaga logowania',
    'api-key-required': 'Wymaga klucza API',
    missing: 'Nie zainstalowano',
    unavailable: 'Niedostępny'
  };
  const ACTIVITY = new Set([
    'Polecenie', 'Zmiana plików', 'Narzędzie', 'Plan', 'Wyszukiwanie', 'Zatwierdzono', 'Odmówiono', 'Dostęp do sieci'
  ]);

  // ---- adresy URL -------------------------------------------------------

  // Zwraca obiekt URL tylko dla http(s) bez poświadczeń; inaczej null.
  function safeUrl(value) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    let url;
    try { url = new URL(value.trim()); } catch { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url;
  }

  // Adres bez parametrów śledzących i pustego fragmentu (do otwarcia/kopiowania).
  function cleanUrl(value) {
    const url = safeUrl(value);
    if (!url) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING.test(key)) url.searchParams.delete(key);
    }
    const href = url.href;
    return href.endsWith('#') ? href.slice(0, -1) : href;
  }

  // Krótka etykieta: host (bez www) + ścieżka, bez query i fragmentu.
  function conciseUrl(value) {
    const url = safeUrl(value);
    if (!url) return '';
    const host = url.host.replace(/^www\./i, '');
    let path = url.pathname.replace(/\/+$/, '');
    try { path = decodeURI(path); } catch { /* zostaw surową ścieżkę */ }
    const label = host + path;
    return label.length > MAX_LABEL ? label.slice(0, MAX_LABEL - 1) + '…' : label;
  }

  // ---- Markdown ---------------------------------------------------------

  const BARE_URL = /^https?:\/\/[^\s<>()[\]]+/i;

  function textOf(nodes) {
    return nodes.map(node => node.text ?? textOf(node.children || [])).join('');
  }

  function parseInline(source, depth = 0) {
    const nodes = [];
    let buffer = '';
    const flush = () => {
      if (buffer) nodes.push({ type: 'text', text: buffer });
      buffer = '';
    };
    let index = 0;
    while (index < source.length) {
      const rest = source.slice(index);
      const char = source[index];
      let match;
      if (char === '\\' && /[\\`*_[\]()#>~-]/.test(source[index + 1] || '')) {
        buffer += source[index + 1];
        index += 2;
      } else if (char === '`' && (match = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.exec(rest))) {
        flush();
        nodes.push({ type: 'code', text: match[2].replace(/^ (.*) $/, '$1') });
        index += match[0].length;
      } else if (depth < 4 && (match = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest))
        && (char === '*' || !/\w/.test(source[index - 1] || ''))) {
        flush();
        nodes.push({ type: 'strong', children: parseInline(match[2], depth + 1) });
        index += match[0].length;
      } else if (depth < 4 && (match = /^\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/.exec(rest))) {
        flush();
        nodes.push({ type: 'em', children: parseInline(match[1], depth + 1) });
        index += match[0].length;
      } else if (depth < 4 && (match = /^_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/.exec(rest)) && !/\w/.test(source[index - 1] || '')) {
        flush();
        nodes.push({ type: 'em', children: parseInline(match[1], depth + 1) });
        index += match[0].length;
      } else if (char === '[' && (match = /^\[([^\]\n]{1,300})\]\(\s*<?([^\s<>)]+)>?(?:\s+"[^"\n]*")?\s*\)/.exec(rest))) {
        flush();
        const children = parseInline(match[1], depth + 1);
        const href = cleanUrl(match[2]);
        nodes.push(href ? { type: 'link', href, children } : { type: 'text', text: textOf(children) });
        index += match[0].length;
      } else if ((char === 'h' || char === 'H') && (match = BARE_URL.exec(rest)) && !/\w/.test(source[index - 1] || '')) {
        // Końcowa interpunkcja nie należy do adresu.
        const raw = match[0].replace(/[.,;:!?'"]+$/, '');
        const href = cleanUrl(raw);
        if (href) {
          flush();
          nodes.push({ type: 'link', href, auto: true, children: [{ type: 'text', text: raw }] });
          index += raw.length;
        } else {
          buffer += char;
          index += 1;
        }
      } else {
        buffer += char;
        index += 1;
      }
    }
    flush();
    return nodes;
  }

  const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

  function parseMarkdown(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      let match;
      if (!line.trim()) { index += 1; continue; }
      if ((match = FENCE.exec(line))) {
        const fence = match[1];
        const body = [];
        index += 1;
        while (index < lines.length && !new RegExp('^\\s{0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[index])) {
          body.push(lines[index]);
          index += 1;
        }
        index += 1;
        blocks.push({ type: 'code', lang: match[2], text: body.join('\n') });
      } else if ((match = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
        blocks.push({ type: 'heading', level: Math.min(match[1].length + 1, 5), children: parseInline(match[2]) });
        index += 1;
      } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        blocks.push({ type: 'rule' });
        index += 1;
      } else if (/^\s{0,3}>/.test(line)) {
        const body = [];
        while (index < lines.length && /^\s{0,3}>/.test(lines[index])) {
          body.push(lines[index].replace(/^\s{0,3}>\s?/, ''));
          index += 1;
        }
        blocks.push({ type: 'quote', children: parseMarkdown(body.join('\n')) });
      } else if ((match = LIST.exec(line))) {
        const ordered = /\d/.test(match[2]);
        const items = [];
        while (index < lines.length && (match = LIST.exec(lines[index])) && /\d/.test(match[2]) === ordered) {
          items.push(parseInline(match[3]));
          index += 1;
        }
        blocks.push({ type: 'list', ordered, items });
      } else {
        const body = [];
        while (index < lines.length && lines[index].trim() && !FENCE.test(lines[index])
          && !/^\s{0,3}(#{1,6}\s|>)/.test(lines[index]) && !LIST.test(lines[index])) {
          body.push(lines[index]);
          index += 1;
        }
        blocks.push({ type: 'paragraph', children: parseInline(body.join('\n')) });
      }
    }
    return blocks;
  }

  // ---- renderowanie do DOM ---------------------------------------------

  // hooks: { openUrl(url, event), doc }. Linki są zwykłymi <a href>, ale klik
  // jest przechwytywany: adres otwiera panel przeglądarki, nigdy nawigacja HUD.
  function renderInline(doc, nodes, hooks) {
    const fragment = doc.createDocumentFragment();
    for (const node of nodes) {
      if (node.type === 'text') {
        fragment.append(doc.createTextNode(node.text));
      } else if (node.type === 'code') {
        const code = doc.createElement('code');
        code.textContent = node.text;
        fragment.append(code);
      } else if (node.type === 'link') {
        fragment.append(linkNode(doc, node.href, node.auto ? conciseUrl(node.href) : '', hooks, node.auto ? null : node.children));
      } else {
        const element = doc.createElement(node.type);
        element.append(renderInline(doc, node.children, hooks));
        fragment.append(element);
      }
    }
    return fragment;
  }

  function linkNode(doc, href, label, hooks, children) {
    const link = doc.createElement('a');
    link.className = 'chat-link';
    link.href = href;
    link.rel = 'noopener noreferrer';
    link.title = href;
    if (children) link.append(renderInline(doc, children, hooks));
    else link.textContent = label;
    link.addEventListener('click', event => {
      event.preventDefault();
      hooks.openUrl?.(href, event);
    });
    return link;
  }

  function renderBlocks(doc, blocks, hooks) {
    const fragment = doc.createDocumentFragment();
    for (const block of blocks) {
      let element;
      if (block.type === 'code') {
        element = doc.createElement('pre');
        const code = doc.createElement('code');
        if (block.lang) element.dataset.lang = block.lang.slice(0, 20);
        code.textContent = block.text;
        element.append(code);
      } else if (block.type === 'heading') {
        element = doc.createElement('h' + block.level);
        element.append(renderInline(doc, block.children, hooks));
      } else if (block.type === 'rule') {
        element = doc.createElement('hr');
      } else if (block.type === 'quote') {
        element = doc.createElement('blockquote');
        element.append(renderBlocks(doc, block.children, hooks));
      } else if (block.type === 'list') {
        element = doc.createElement(block.ordered ? 'ol' : 'ul');
        for (const item of block.items) {
          const entry = doc.createElement('li');
          entry.append(renderInline(doc, item, hooks));
          element.append(entry);
        }
      } else {
        element = doc.createElement('p');
        element.append(renderInline(doc, block.children, hooks));
      }
      fragment.append(element);
    }
    return fragment;
  }

  function renderMarkdown(doc, text, hooks = {}) {
    const container = doc.createElement('div');
    container.className = 'chat-markdown';
    container.append(renderBlocks(doc, parseMarkdown(text), hooks));
    return container;
  }

  // Zwięzły chip źródła: klikalna etykieta + przycisk kopiowania pełnego,
  // oczyszczonego adresu.
  function renderSource(doc, url, hooks = {}) {
    const href = cleanUrl(url);
    if (!href) return null;
    const chip = doc.createElement('span');
    chip.className = 'chat-source';
    const link = linkNode(doc, href, conciseUrl(href), hooks);
    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.className = 'chat-source-copy';
    copy.textContent = 'Kopiuj';
    copy.title = 'Kopiuj adres: ' + href;
    copy.setAttribute('aria-label', 'Kopiuj adres ' + conciseUrl(href));
    copy.addEventListener('click', () => hooks.copy?.(href, copy));
    chip.append(link, copy);
    return chip;
  }

  // ---- wiersze i dostawcy ----------------------------------------------

  function rowRole(row) {
    if (row.role === 'user' || row.role === 'assistant' || row.role === 'activity') return row.role;
    if (row.label === 'Ty' || row.label === 'You') return 'user';
    if (row.status || ACTIVITY.has(row.label)) return 'activity';
    return 'assistant';
  }

  function titleFromText(text) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!flat) return 'Nowy czat';
    return flat.length > 28 ? flat.slice(0, 27).trimEnd() + '…' : flat;
  }

  function statusLabel(provider) {
    if (LABELS[provider?.status]) return LABELS[provider.status];
    if (provider?.status) return String(provider.status);
    return provider?.installed ? 'Wykryto' : 'Nie zainstalowano';
  }

  // Dostawca nadaje się do rozpoczęcia czatu: wykryty, włączony i gotowy.
  function usable(provider) {
    return Boolean(provider?.installed && provider.enabled && (!provider.status || provider.status === 'ready'));
  }

  const usableProviders = list => (Array.isArray(list) ? list : []).filter(usable);
  const candidateProviders = list => (Array.isArray(list) ? list : []).filter(p => (p.installed || p.requiresApiKey) && !p.enabled);

  function modelList(provider) {
    return (provider?.models || []).filter(model => model && typeof model.id === 'string' && model.id);
  }

  // Domyślny wybór: ostatnio użyty (jeśli nadal dostępny), potem pierwszy dostawca.
  function defaultChoice(list, last) {
    const providers = usableProviders(list);
    const provider = providers.find(item => item.id === last?.providerId) || providers[0];
    if (!provider) return null;
    const models = modelList(provider);
    const wanted = last?.providerId === provider.id ? last.model : provider.defaultModel;
    const model = models.some(item => item.id === wanted) ? wanted : provider.defaultModel;
    return { providerId: provider.id, model: models.some(item => item.id === model) ? model : null };
  }

  function modelName(provider, modelId) {
    if (!modelId) return '';
    return modelList(provider).find(model => model.id === modelId)?.name || modelId;
  }

  const api = {
    safeUrl, cleanUrl, conciseUrl, parseMarkdown, renderMarkdown, renderSource,
    rowRole, titleFromText, statusLabel, usable, usableProviders, candidateProviders,
    modelList, modelName, defaultChoice
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.chatFormat = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
