'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPTS = 200;
const TRANSCRIPT_HEAD_BYTES = 16 * 1024;
const TRANSCRIPT_TAIL_BYTES = 128 * 1024;
const MAX_RECORDS_PER_SESSION = 96;
const MAX_CONVERSATION_ROWS = 150;

function validateClaudeConversationId(id) {
  return typeof id === 'string' && SESSION_ID.test(id);
}

function previewOf(message) {
  const content = message?.content;
  if (typeof content === 'string') return content.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function textOf(message) {
  if (typeof message?.content === 'string') return message.content.trim().slice(0, 12_000);
  if (!Array.isArray(message?.content)) return '';
  return message.content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n').trim().slice(0, 12_000);
}

async function readClaudeConversationRows(cwd, conversationId, { projectsDirectory } = {}) {
  if (!validateClaudeConversationId(conversationId)) return [];
  const resolvedCwd = path.resolve(cwd);
  const file = path.join(claudeProjectDirectory(resolvedCwd, projectsDirectory), conversationId + '.jsonl');
  let stat;
  try { stat = await fs.stat(file); } catch { return []; }
  if (!stat.isFile()) return [];
  let handle;
  let lines;
  try {
    handle = await fs.open(file, 'r');
    const length = Math.min(stat.size, TRANSCRIPT_TAIL_BYTES);
    const tail = Buffer.alloc(length);
    await handle.read(tail, 0, length, Math.max(0, stat.size - length));
    const text = tail.toString('utf8');
    lines = (stat.size > length ? text.slice(text.indexOf('\n') + 1) : text).split(/\r?\n/).slice(-MAX_CONVERSATION_ROWS * 3);
  } catch { return []; }
  finally { await handle?.close(); }
  const rows = [];
  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record.cwd !== resolvedCwd || record.sessionId !== conversationId || record.isSidechain
        || !['user', 'assistant'].includes(record.type) || record.message?.role !== record.type) continue;
    const content = textOf(record.message);
    if (!content) continue;
    const id = typeof record.uuid === 'string' && record.uuid.length <= 100 ? record.uuid : null;
    if (!id) continue;
    rows.push({ id, label: record.type === 'user' ? 'Ty' : 'Claude Code', text: content });
  }
  return rows.slice(-MAX_CONVERSATION_ROWS);
}

async function readConversation(file, cwd) {
  const state = { cwd, id: path.basename(file, '.jsonl'), firstPrompt: '', preview: '', name: '', updatedAt: 0 };
  if (!validateClaudeConversationId(state.id)) return null;
  let stat;
  try { stat = await fs.stat(file); } catch { return null; }
  if (!stat.isFile()) return null;
  let lines;
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const head = Buffer.alloc(Math.min(stat.size, TRANSCRIPT_HEAD_BYTES));
    await handle.read(head, 0, head.length, 0);
    const tailLength = Math.min(stat.size, TRANSCRIPT_TAIL_BYTES);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tail.length, Math.max(0, stat.size - tailLength));
    lines = [...new Set([
      ...head.toString('utf8').split(/\r?\n/).slice(0, MAX_RECORDS_PER_SESSION),
      ...tail.toString('utf8').split(/\r?\n/).slice(-MAX_RECORDS_PER_SESSION)
    ])].filter(Boolean);
  } catch { return null; }
  finally { await handle?.close(); }
  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record.sessionId !== state.id) continue;
    if (record.type === 'custom-title') {
      if (typeof record.customTitle === 'string') state.name = record.customTitle.slice(0, 100);
      continue;
    }
    if (record.cwd !== cwd || record.isSidechain) continue;
    const timestamp = Date.parse(record.timestamp);
    if (Number.isFinite(timestamp)) state.updatedAt = Math.max(state.updatedAt, timestamp);
    if (record.type === 'user') {
      const prompt = previewOf(record.message);
      if (prompt) {
        state.firstPrompt ||= prompt;
        state.preview = prompt;
      }
    }
  }
  if (!state.updatedAt) return null;
  return { id: state.id, name: state.name || state.firstPrompt.slice(0, 80) || 'Rozmowa Claude',
    preview: state.preview, cwd, updatedAt: state.updatedAt, source: 'claude' };
}

function claudeProjectDirectory(cwd, projectsDirectory = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')) {
  return path.join(projectsDirectory, path.resolve(cwd).replace(/[\\/]/g, '-').replace(/-+$/g, ''));
}

async function listClaudeConversations(cwd, { projectsDirectory, limit = 100 } = {}) {
  const resolvedCwd = path.resolve(cwd);
  const directory = claudeProjectDirectory(resolvedCwd, projectsDirectory);
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch { return []; }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const file = path.join(directory, entry.name);
    try {
      const stat = await fs.stat(file);
      files.push({ file, modified: stat.mtimeMs });
    } catch { /* A transcript can disappear while the list is read. */ }
  }
  files.sort((left, right) => right.modified - left.modified);
  const results = [];
  for (const { file } of files.slice(0, MAX_TRANSCRIPTS)) {
    const conversation = await readConversation(file, resolvedCwd);
    if (conversation) results.push(conversation);
  }
  return results.sort((left, right) => right.updatedAt - left.updatedAt).slice(0, Math.max(1, Math.min(100, limit)));
}

function claudeResumeCommand(conversationId) {
  if (!validateClaudeConversationId(conversationId)) throw Error('Nieprawidłowy identyfikator rozmowy Claude.');
  return { executable: 'claude', args: ['--resume', conversationId] };
}

module.exports = {
  claudeProjectDirectory, claudeResumeCommand, listClaudeConversations, previewOf,
  readClaudeConversationRows, readConversation, textOf, validateClaudeConversationId
};
