'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  createWorkspaceProjects, validProjectName, validProjectDirectory, validGitUrl, githubUrl
} = require('../src/main/workspace-projects');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ebartnet-workspaces-'));
  const calls = [];
  const projects = createWorkspaceProjects({
    homedir: () => root,
    run: async (file, args, options) => {
      calls.push({ file, args, cwd: options.cwd });
      return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
  });
  return { root, calls, projects, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('walidacja nazwy projektu odrzuca separatory ścieżek, sterujące i opcje git', () => {
  assert.equal(validProjectName('  my-app  '), 'my-app');
  assert.equal(validProjectName('Projekt Łódź 2026'), 'Projekt Łódź 2026');
  for (const value of ['', '..', '.', '../etc', 'a/b', 'a\\b', '-repo', 'a\x00b', 'a:b', 'x'.repeat(65)]) {
    assert.equal(validProjectName(value), null, JSON.stringify(value));
  }
  assert.equal(validProjectDirectory('/tmp/projekty'), path.resolve('/tmp/projekty'));
  assert.equal(validProjectDirectory('Projekty'), null);
  assert.equal(validProjectDirectory('/tmp/a\x1fb'), null);
});

test('URL Git: tylko http(s)/ssh/scp, bez wstrzykiwania opcji i transport helperów', () => {
  assert.match(validGitUrl('https://github.com/owner/repo.git'), /github\.com\/owner\/repo\.git/);
  assert.match(validGitUrl('ssh://git@host/repo.git'), /^ssh:\/\//);
  assert.equal(validGitUrl('git@github.com:owner/repo.git'), 'git@github.com:owner/repo.git');
  assert.equal(githubUrl('bkleparski/eDEX-UI-BK'), 'https://github.com/bkleparski/eDEX-UI-BK.git');
  assert.equal(githubUrl('bkleparski/eDEX-UI-BK.git'), 'https://github.com/bkleparski/eDEX-UI-BK.git');
  for (const value of ['ext::sh -c id', 'file:///etc/passwd', '-u', 'https://host/repo --upload-pack=id',
    'https://host/repo with space', '/tmp/repo', 'git@github.com:owner/repo.git;id']) {
    assert.equal(validGitUrl(value), null, value);
  }
  assert.equal(githubUrl('../inne'), null);
  assert.equal(githubUrl('owner/repo extra'), null);
});

test('nowy projekt tworzy folder w wybranej lokalizacji i inicjuje Git', async () => {
  const { root, calls, projects, cleanup } = fixture();
  try {
    const location = path.join(root, 'Projekty');
    fs.mkdirSync(location);
    assert.deepEqual(await projects.defaultLocation(), { location });

    const created = await projects.create({ parent: location, name: 'my-app', gitInit: true });
    assert.equal(created.root, path.join(location, 'my-app'));
    assert.equal(created.name, 'my-app');
    assert.equal(created.gitInitialized, true);
    assert.equal(created.warning, undefined);
    assert.equal(fs.statSync(created.root).isDirectory(), true);
    assert.deepEqual(calls[0].args, ['init', '--quiet']);
    assert.equal(calls[0].cwd, created.root);

    await assert.rejects(projects.create({ parent: location, name: 'my-app' }), /już istnieje/);
    await assert.rejects(projects.create({ parent: path.join(root, 'brak'), name: 'x' }), /Lokalizacja/);
    await assert.rejects(projects.create({ parent: location, name: '../x' }), /Niepoprawna nazwa/);
  } finally { cleanup(); }
});

test('brak git init nie blokuje utworzenia projektu, ale zgłasza ostrzeżenie', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ebartnet-workspaces-'));
  try {
    const projects = createWorkspaceProjects({ homedir: () => root, run: async () => { throw new Error('brak git'); } });
    const created = await projects.create({ parent: root, name: 'bez-gita' });
    assert.equal(created.gitInitialized, false);
    assert.match(created.warning, /git init/);
    assert.equal(fs.statSync(created.root).isDirectory(), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('inspect liczy repozytoria w bezpośrednich podfolderach wskazanego katalogu', async () => {
  const { root, projects, cleanup } = fixture();
  try {
    fs.mkdirSync(path.join(root, 'app-a', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'app-b', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'zwykly'));
    fs.writeFileSync(path.join(root, 'notatka.md'), 'x');
    const info = await projects.inspect(root);
    assert.equal(info.name, path.basename(root));
    assert.equal(info.repositories, 2);
    await assert.rejects(projects.inspect(path.join(root, 'brak')), /nie istnieje/);
  } finally { cleanup(); }
});

test('klonowanie wywiera git clone z -- i bezpieczną nazwą katalogu', async () => {
  const { root, calls, projects, cleanup } = fixture();
  try {
    const cloned = await projects.clone({ parent: root, github: 'wlasciciel/moje-repo' });
    assert.equal(cloned.name, 'moje-repo');
    assert.equal(cloned.root, path.join(root, 'moje-repo'));
    assert.deepEqual(calls[0].args, ['clone', '--', 'https://github.com/wlasciciel/moje-repo.git', cloned.root]);

    await assert.rejects(projects.clone({ parent: root, url: 'ext::sh -c id' }), /Niepoprawny adres/);
    fs.mkdirSync(path.join(root, 'zajete'));
    await assert.rejects(projects.clone({ parent: root, url: 'https://host/zajete.git' }), /już istnieje/);
  } finally { cleanup(); }
});
