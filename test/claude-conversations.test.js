'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  claudeProjectDirectory, claudeResumeCommand, listClaudeConversations, validateClaudeConversationId
} = require('../src/main/claude-conversations');

const ID = 'd7942d11-a8de-4e16-8205-05ea162aa2d1';

test('Claude lists only valid conversations in the matching project and resumes with argv', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-conversations-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'workspace');
  const projects = path.join(root, 'projects');
  const directory = claudeProjectDirectory(cwd, projects);
  await fs.mkdir(directory, { recursive: true });
  const transcript = [
    { type: 'user', sessionId: ID, cwd, timestamp: '2026-12-01T10:00:00Z', message: { content: [{ type: 'text', text: 'Pierwsze pytanie' }] } },
    { type: 'custom-title', sessionId: ID, customTitle: 'Test rozmowy' },
    { type: 'user', sessionId: ID, cwd, timestamp: '2026-12-02T10:00:00Z', message: { content: [{ type: 'text', text: 'Ostatnie pytanie' }] } },
    { type: 'user', sessionId: ID, cwd: root, timestamp: '2026-12-03T10:00:00Z', message: { content: 'Obcy cwd' } }
  ].map(record => JSON.stringify(record)).join('\n');
  await fs.writeFile(path.join(directory, ID + '.jsonl'), transcript);
  await fs.writeFile(path.join(directory, 'invalid.jsonl'), transcript);
  const sessions = await listClaudeConversations(cwd, { projectsDirectory: projects });
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0], {
    id: ID, name: 'Test rozmowy', preview: 'Ostatnie pytanie', cwd, updatedAt: Date.parse('2026-12-02T10:00:00Z'), source: 'claude'
  });
  assert.deepEqual(claudeResumeCommand(ID), { executable: 'claude', args: ['--resume', ID] });
  assert.throws(() => claudeResumeCommand('$(touch /tmp/unwanted)'), /Nieprawidłowy identyfikator/);
  assert.equal(validateClaudeConversationId(ID), true);
  assert.equal((await listClaudeConversations(path.join(root, 'other'), { projectsDirectory: projects })).length, 0);
});

test('Claude keeps large project sessions listable by reading only bounded ends', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-large-conversation-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'workspace');
  const projects = path.join(root, 'projects');
  const directory = claudeProjectDirectory(cwd, projects);
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, ID + '.jsonl');
  const head = JSON.stringify({ type: 'user', sessionId: ID, cwd, timestamp: '2026-12-01T10:00:00Z', message: { content: 'Start' } }) + '\n';
  const tail = '\n' + JSON.stringify({ type: 'user', sessionId: ID, cwd, timestamp: '2026-12-02T10:00:00Z', message: { content: 'Newest message' } }) + '\n';
  await fs.writeFile(file, head + ('x'.repeat(1024) + '\n').repeat(2300) + tail);
  assert((await fs.stat(file)).size > 2 * 1024 * 1024);
  const [conversation] = await listClaudeConversations(cwd, { projectsDirectory: projects });
  assert.equal(conversation.id, ID);
  assert.equal(conversation.preview, 'Newest message');
});
