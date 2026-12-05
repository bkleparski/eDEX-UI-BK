'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fmt = require('../../src/renderer/chat-format');

const inline = text => fmt.parseMarkdown(text)[0].children;

test('cleanUrl strips tracking params, keeps real ones and rejects unsafe schemes', () => {
  assert.equal(fmt.cleanUrl('https://example.com/a?utm_source=x&id=7&fbclid=z#'), 'https://example.com/a?id=7');
  assert.equal(fmt.cleanUrl('javascript:alert(1)'), null);
  assert.equal(fmt.cleanUrl('file:///etc/passwd'), null);
  assert.equal(fmt.cleanUrl('https://user:pw@example.com/'), null);
});

test('conciseUrl shows host and path without query, truncated', () => {
  assert.equal(fmt.conciseUrl('https://www.example.com/docs/page/?utm_medium=x&a=1#frag'), 'example.com/docs/page');
  const long = fmt.conciseUrl('https://example.com/' + 'a'.repeat(200));
  assert.equal(long.length, 52);
  assert(long.endsWith('…'));
});

test('markdown: blocks and inline formatting', () => {
  const blocks = fmt.parseMarkdown('## Tytuł\n\nTekst **grubo** i `kod` oraz *em*.\n\n- a\n- b\n\n1. x\n2. y\n\n> cytat\n\n```js\nconst a = 1;\n```');
  assert.deepEqual(blocks.map(block => block.type), ['heading', 'paragraph', 'list', 'list', 'quote', 'code']);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[3].ordered, true);
  assert.equal(blocks[5].lang, 'js');
  assert.equal(blocks[5].text, 'const a = 1;');
  assert.deepEqual(blocks[1].children.map(node => node.type), ['text', 'strong', 'text', 'code', 'text', 'em', 'text']);
});

test('markdown: HTML stays literal text and unclosed fence runs to the end', () => {
  const [paragraph] = fmt.parseMarkdown('<img src=x onerror=alert(1)> <script>x</script>');
  assert.deepEqual(paragraph.children, [{ type: 'text', text: '<img src=x onerror=alert(1)> <script>x</script>' }]);
  const [code] = fmt.parseMarkdown('```\nopen\nstill');
  assert.equal(code.text, 'open\nstill');
});

test('markdown: only http(s) links become links; label of unsafe link survives as text', () => {
  const [good] = inline('[doc](https://a.example/x?utm_campaign=1)');
  assert.equal(good.type, 'link');
  assert.equal(good.href, 'https://a.example/x');
  const [bad] = inline('[klik](javascript:alert(1))');
  assert.equal(bad.type, 'text');
  assert.equal(bad.text, 'klik');
});

test('markdown: bare URLs are autolinked without trailing punctuation or tracking', () => {
  const nodes = inline('Źródło: https://example.com/post?utm_source=a&x=1, koniec.');
  const link = nodes.find(node => node.type === 'link');
  assert.equal(link.href, 'https://example.com/post?x=1');
  assert.equal(link.auto, true);
  assert.equal(nodes.at(-1).text, ', koniec.');
});

test('markdown: snake_case is not italic', () => {
  assert.deepEqual(inline('plik snake_case_name.js'), [{ type: 'text', text: 'plik snake_case_name.js' }]);
});

test('rowRole classifies user, assistant and tool rows', () => {
  assert.equal(fmt.rowRole({ label: 'Ty', text: 'a' }), 'user');
  assert.equal(fmt.rowRole({ label: 'Codex', text: 'a' }), 'assistant');
  assert.equal(fmt.rowRole({ label: 'Claude', text: 'a' }), 'assistant');
  assert.equal(fmt.rowRole({ label: 'Polecenie', status: 'completed' }), 'activity');
  assert.equal(fmt.rowRole({ label: 'Zatwierdzono' }), 'activity');
  assert.equal(fmt.rowRole({ label: 'X', role: 'user' }), 'user');
});

test('titleFromText falls back and truncates', () => {
  assert.equal(fmt.titleFromText('  '), 'Nowy czat');
  assert.equal(fmt.titleFromText('x'.repeat(60)).length, 28);
});

const providers = [
  { id: 'codex', name: 'Codex', installed: true, enabled: true, status: 'ready', defaultModel: null, models: [{ id: 'm1', name: 'Model 1' }] },
  { id: 'claude', name: 'Claude', installed: true, enabled: false, status: 'ready', defaultModel: 'c1', models: [{ id: 'c1', name: 'C 1' }] },
  { id: 'agy', name: 'AGY', installed: false, enabled: false, status: 'missing', defaultModel: null, models: [] }
];

test('provider helpers: usable, candidates, defaults and honest model names', () => {
  assert.deepEqual(fmt.usableProviders(providers).map(p => p.id), ['codex']);
  assert.deepEqual(fmt.candidateProviders(providers).map(p => p.id), ['claude']);
  assert.deepEqual(fmt.defaultChoice(providers), { providerId: 'codex', model: null });
  assert.deepEqual(fmt.defaultChoice(providers, { providerId: 'codex', model: 'm1' }), { providerId: 'codex', model: 'm1' });
  assert.deepEqual(fmt.defaultChoice(providers, { providerId: 'codex', model: 'gone' }), { providerId: 'codex', model: null });
  assert.equal(fmt.defaultChoice([]), null);
  assert.equal(fmt.modelName(providers[0], null), '');
  assert.equal(fmt.modelName(providers[0], 'unknown-id'), 'unknown-id');
  assert.equal(fmt.statusLabel(providers[2]), 'Nie zainstalowano');
  assert.equal(fmt.usable({ installed: true, enabled: true, status: 'login-required' }), false);
});
