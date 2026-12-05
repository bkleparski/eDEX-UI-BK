'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  LIMITS, createProjectSearch, validateQuery, rgArgs, gitGrepArgs, parseRgJson, parseGitGrep,
  createMatcher, clipLine, collect, safeRelative
} = require('../src/main/project-search');

const hasRg = (() => {
  try { execFileSync('rg', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('validates query length and control characters', () => {
  assert.equal(validateQuery('-n'), null);
  assert.equal(validateQuery('x'.repeat(LIMITS.queryLength)), null);
  for (const bad of ['', 'x'.repeat(LIMITS.queryLength + 1), 'a\nb', 'a\u0007', 'a\u0085', null, 42]) {
    assert.ok(validateQuery(bad), JSON.stringify(bad));
  }
});

test('builds rg arguments: literal by default, query only after -e', () => {
  const literal = rgArgs('--files', {});
  assert.ok(literal.includes('--fixed-strings'));
  assert.ok(literal.includes('--ignore-case'));
  assert.ok(!literal.includes('--word-regexp'));
  assert.deepEqual(literal.slice(-4), ['-e', '--files', '--', '.']);
  assert.equal(literal.indexOf('--files'), literal.indexOf('-e') + 1);
  for (const flag of ['--json', '--max-columns', '--max-count', '--max-filesize', '--no-config']) assert.ok(literal.includes(flag), flag);

  const regex = rgArgs('a.c', { regex: true, caseSensitive: true, wholeWord: true });
  assert.ok(!regex.includes('--fixed-strings'));
  assert.ok(regex.includes('--case-sensitive'));
  assert.ok(regex.includes('--word-regexp'));
  assert.ok(rgArgs('x', { regex: 'yes', caseSensitive: 1 }).includes('--fixed-strings'), 'only boolean true enables options');
});

test('builds git grep arguments with -F/-E, -i, -w and query after -e', () => {
  const literal = gitGrepArgs('-v', {});
  assert.ok(literal.includes('-F') && literal.includes('-i') && !literal.includes('-w') && !literal.includes('-E'));
  assert.deepEqual(literal.slice(-3), ['-e', '-v', '--']);
  for (const flag of ['grep', '-n', '-I', '--no-color', '-z']) assert.ok(literal.includes(flag), flag);
  const regex = gitGrepArgs('x+', { regex: true, caseSensitive: true, wholeWord: true });
  assert.ok(regex.includes('-E') && regex.includes('-w') && !regex.includes('-i') && !regex.includes('-F'));
});

test('parses rg --json: byte offsets to characters, bytes paths, junk lines', () => {
  const encoded = Buffer.from('dir/plik.txt').toString('base64');
  const output = [
    '{"type":"begin","data":{"path":{"text":"./a.js"}}}',
    JSON.stringify({ type: 'match', data: { path: { text: './a.js' }, lines: { text: 'zażółć foo foo\n' }, line_number: 7,
      submatches: [{ match: { text: 'foo' }, start: 11, end: 14 }, { match: { text: 'foo' }, start: 15, end: 18 }] } }),
    JSON.stringify({ type: 'match', data: { path: { bytes: encoded }, lines: { text: 'foo\r\n' }, line_number: 1,
      submatches: [{ start: 0, end: 3 }] } }),
    'not json',
    '{"type":"match","data":{"path":{"text":"broken"}',
    '{"type":"summary","data":{}}'
  ].join('\n');
  const records = [...parseRgJson(output)];
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], { file: './a.js', line: 7, text: 'zażółć foo foo', ranges: [[7, 10], [11, 14]] });
  assert.equal(records[0].text.slice(7, 10), 'foo');
  assert.deepEqual(records[1], { file: 'dir/plik.txt', line: 1, text: 'foo', ranges: [[0, 3]] });
});

test('parses git grep -z output and ignores the incomplete last record', () => {
  const matcher = createMatcher('Foo', {});
  const output = 'a:b.txt\u00003\u0000x foo FOO\nnew\nline.txt\u000012\u0000foo\r\nbad\u0000x\u0000foo\ncut\u00001\u0000fo';
  const records = [...parseGitGrep(output, matcher)];
  assert.deepEqual(records, [
    { file: 'a:b.txt', line: 3, text: 'x foo FOO', ranges: [[2, 5], [6, 9]] },
    { file: 'new\nline.txt', line: 12, text: 'foo', ranges: [[0, 3]] }
  ]);
});

test('matcher: literal special characters, whole word, invalid regex', () => {
  assert.deepEqual([...'a.b axb a.b'.matchAll(createMatcher('a.b', { caseSensitive: true }))].map(m => m.index), [0, 8]);
  const word = createMatcher('foo', { wholeWord: true });
  assert.deepEqual([...'foo foobar żfoo foo_ Foo'.matchAll(word)].map(m => m.index), [0, 21]);
  assert.doesNotThrow(() => createMatcher('(', { regex: true }));
  assert.equal(createMatcher('(', { regex: true }), null);
  assert.ok(createMatcher('a\\-b', { regex: true }), 'ERE escapes fall back to non-unicode RegExp');
});

test('collect enforces match, file and per-file limits and drops paths outside root', () => {
  const root = path.resolve('/repo');
  const many = function* () {
    yield { file: '../etc/passwd', line: 1, text: 'x', ranges: [] };
    yield { file: '/etc/passwd', line: 1, text: 'x', ranges: [] };
    for (let i = 0; i < 60; i++) yield { file: './big.txt', line: i + 1, text: 'x', ranges: [[0, 1]] };
    for (let i = 0; i < 300; i++) yield { file: `f${String(i).padStart(3, '0')}.txt`, line: 1, text: 'x', ranges: [] };
  };
  const result = collect(many(), root);
  assert.equal(result.fileCount, LIMITS.files);
  assert.equal(result.total, LIMITS.perFile + LIMITS.files - 1);
  assert.equal(result.truncated, true);
  const big = result.files.find(file => file.path === 'big.txt');
  assert.equal(big.matches.length, LIMITS.perFile);
  assert.equal(big.limited, true);
  assert.equal(big.absolutePath, path.join(root, 'big.txt'));
  assert.ok(result.files.every(file => !file.path.includes('..') && !path.isAbsolute(file.path)));

  const flood = function* () {
    for (let i = 0; i < 20; i++) for (let line = 1; line <= 40; line++) yield { file: `d/${i}.js`, line, text: 'y', ranges: [] };
  };
  const capped = collect(flood(), root);
  assert.equal(capped.total, LIMITS.matches);
  assert.equal(capped.truncated, true);
  assert.equal(collect([{ file: 'a', line: 1, text: 'x', ranges: [] }], root).truncated, false);
});

test('safeRelative and clipLine', () => {
  assert.equal(safeRelative('/repo', './src/a.js'), path.join('src', 'a.js'));
  assert.equal(safeRelative('/repo', '--name'), '--name');
  for (const bad of ['../x', '/repo/a', 'a/../../x', '', '.', 'a\0b']) assert.equal(safeRelative('/repo', bad), null, bad);
  const long = 'a'.repeat(1000) + 'NEEDLE' + 'b'.repeat(1000);
  const clipped = clipLine(long, [[1000, 1006]]);
  assert.ok(clipped.text.length <= LIMITS.columns + 2);
  const [[start, end]] = clipped.ranges;
  assert.equal(clipped.text.slice(start, end), 'NEEDLE');
  assert.ok(clipped.text.startsWith('…') && clipped.text.endsWith('…'));
  assert.deepEqual(clipLine('short', [[0, 5]]), { text: 'short', ranges: [[0, 5]] });
});

function makeRepo(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-search-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git('init', '-q');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src', 'app.js'), 'const needle = 1;\nneedles();\nNEEDLE\n-n flag\nq.z\nqaz\n');
  fs.writeFileSync(path.join(cwd, 'notes [x].md'), 'needle w notatce\n');
  fs.writeFileSync(path.join(cwd, 'ignored.log'), 'needle ignored\n');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '*.log\n');
  git('add', '-A');
  return cwd;
}

async function exerciseEngine(searcher, cwd, engine) {
  const sub = path.join(cwd, 'src');
  const literal = await searcher.search(sub, 'needle', {});
  assert.equal(literal.status, 'ok');
  assert.equal(literal.engine, engine);
  assert.equal(fs.realpathSync(literal.root), fs.realpathSync(cwd), 'katalog = git toplevel, nie cwd sesji');
  assert.deepEqual(literal.files.map(file => file.path), ['notes [x].md', path.join('src', 'app.js')]);
  assert.equal(literal.total, 4);
  const app = literal.files[1];
  assert.deepEqual(app.matches.map(match => match.line), [1, 2, 3]);
  assert.deepEqual(app.matches[0].ranges, [[6, 12]]);
  assert.equal(app.absolutePath, path.join(literal.root, 'src', 'app.js'));

  assert.deepEqual((await searcher.search(cwd, 'needle', { caseSensitive: true, wholeWord: true })).files
    .flatMap(file => file.matches.map(match => `${file.path}:${match.line}`)), ['notes [x].md:1', `${path.join('src', 'app.js')}:1`]);
  const dash = await searcher.search(cwd, '-n', { caseSensitive: true });
  assert.equal(dash.status, 'ok');
  assert.deepEqual(dash.files[0].matches.map(match => match.line), [4], 'zapytanie z "-" nie jest opcją');
  assert.equal((await searcher.search(cwd, 'q.z', {})).total, 1, 'domyślnie literal');
  assert.equal((await searcher.search(cwd, 'q.z', { regex: true })).total, 2);
  const bad = await searcher.search(cwd, '(', { regex: true });
  assert.equal(bad.status, 'error');
  assert.ok(bad.message);
  assert.equal((await searcher.search(cwd, 'brak-takiego-tekstu', {})).total, 0);
}

test('integration: rg in a temporary repository', { skip: !hasRg && 'rg nie jest zainstalowany' }, async t => {
  const cwd = makeRepo(t);
  await exerciseEngine(createProjectSearch(), cwd, 'rg');
});

test('integration: forced git grep fallback and missing rg outside repo', async t => {
  const cwd = makeRepo(t);
  const searcher = createProjectSearch({ rgCommand: 'edex-missing-rg-binary' });
  await exerciseEngine(searcher, cwd, 'git grep');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'edex-search-plain-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const result = await searcher.search(outside, 'x', {});
  assert.equal(result.status, 'unavailable');
  assert.match(result.message, /rg/);
  assert.equal((await searcher.search(path.join(outside, 'nope'), 'x', {})).status, 'error');
  assert.equal((await searcher.search(cwd, '', {})).status, 'invalid');
});

test('a new search cancels the previous one', async t => {
  const cwd = makeRepo(t);
  const searcher = createProjectSearch(hasRg ? {} : { rgCommand: 'edex-missing-rg-binary' });
  const first = searcher.search(cwd, 'needle', {});
  const second = searcher.search(cwd, 'needle', {});
  assert.equal((await first).status, 'cancelled');
  assert.equal((await second).status, 'ok');
  const third = searcher.search(cwd, 'needle', {});
  searcher.cancel();
  assert.equal((await third).status, 'cancelled');
});

test('cancel kills the running search process', { skip: process.platform === 'win32' && 'skrypt sh' }, async t => {
  const cwd = makeRepo(t);
  const slow = path.join(cwd, 'slow-rg.sh');
  const marker = path.join(cwd, 'finished');
  fs.writeFileSync(slow, `#!/bin/sh\nsleep 3\ntouch '${marker}'\n`, { mode: 0o755 });
  const searcher = createProjectSearch({ rgCommand: slow });
  const started = Date.now();
  const pending = searcher.search(cwd, 'needle', {});
  await new Promise(resolve => setTimeout(resolve, 300));
  searcher.cancel();
  assert.equal((await pending).status, 'cancelled');
  assert.ok(Date.now() - started < 2000, 'anulowanie nie czeka na koniec procesu');
  await new Promise(resolve => setTimeout(resolve, 3200));
  assert.equal(fs.existsSync(marker), false, 'proces został zabity');
});

test('defaultRgCommand: PATH, potem typowe lokalizacje (start z Findera)', () => {
  const { defaultRgCommand } = require('../src/main/project-search');
  const has = (set) => (file) => set.has(file);
  assert.equal(defaultRgCommand({ env: { PATH: '/usr/bin:/opt/homebrew/bin' }, platform: 'darwin', exists: has(new Set(['/opt/homebrew/bin/rg'])) }), 'rg');
  assert.equal(defaultRgCommand({ env: { PATH: '/usr/bin:/bin' }, platform: 'darwin', exists: has(new Set(['/opt/homebrew/bin/rg'])) }), '/opt/homebrew/bin/rg');
  assert.equal(defaultRgCommand({ env: { PATH: '/usr/bin' }, platform: 'darwin', exists: () => false }), 'rg');
  assert.equal(defaultRgCommand({ env: {}, platform: 'win32', exists: () => true }), 'rg');
});

test('preview is scoped to the latest result set, session and physical project root', async t => {
  const cwd = makeRepo(t);
  const other = makeRepo(t);
  const searcher = createProjectSearch({ rgCommand: 'edex-missing-rg-binary' });
  const result = await searcher.search(cwd, 'needle', {}, 'tty-01');
  const open = (file, id = result.id, session = 'tty-01', root = cwd) => searcher.preview(root, session, id, file);
  const file = path.join('src', 'app.js');
  assert.match((await open(file, result.id, 'tty-01', path.join(cwd, 'src'))).text, /needles\(\)/);
  assert.equal((await open(file, result.id, 'tty-02')).status, 'stale');
  assert.equal((await open(file, 'invalid')).status, 'stale');
  assert.equal((await open('.gitignore')).status, 'stale');
  assert.equal((await open(file, result.id, 'tty-01', other)).status, 'stale');

  fs.unlinkSync(path.join(cwd, file));
  assert.equal((await open(file)).status, 'stale');
  const next = await searcher.search(cwd, 'needle', {}, 'tty-01');
  assert.equal((await open('notes [x].md')).status, 'stale');
  assert.equal((await open('notes [x].md', next.id)).status, 'ok');
  searcher.cancel();
  assert.equal((await open('notes [x].md', next.id)).status, 'stale');
});

test('preview rejects a replaced root at the same path', async t => {
  const cwd = makeRepo(t);
  const searcher = createProjectSearch({ rgCommand: 'edex-missing-rg-binary' });
  const result = await searcher.search(cwd, 'needle', {}, 'tty-01');
  const previous = cwd + '-previous';
  fs.renameSync(cwd, previous);
  t.after(() => fs.rmSync(previous, { recursive: true, force: true }));
  fs.cpSync(previous, cwd, { recursive: true });
  assert.equal((await searcher.preview(cwd, 'tty-01', result.id, 'notes [x].md')).status, 'stale');
});

test('search parsers drop non-UTF-8 paths rather than changing the file name', () => {
  const name = Buffer.from([0x61, 0xff]);
  const rg = JSON.stringify({ type: 'match', data: {
    path: { bytes: name.toString('base64') }, lines: { text: 'needle\n' }, line_number: 1
  } });
  const git = Buffer.concat([name, Buffer.from('\u00001\u0000needle\n')]);
  assert.deepEqual([...parseRgJson(rg)], []);
  assert.deepEqual([...parseGitGrep(git, createMatcher('needle', {}))], []);
});
