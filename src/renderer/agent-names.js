'use strict';

const agents = [
  ['Claude', ['claude', 'claude-code'], '@anthropic-ai/claude-code'],
  ['Codex', ['codex'], '@openai/codex'],
  ['Agy', ['agy', 'antigravity']], ['Pi', ['pi'], 'pi-coding-agent'],
  ['OpenCode', ['opencode'], 'opencode-ai'], ['Gemini', ['gemini'], '@google/gemini-cli'],
  ['Aider', ['aider']], ['Cursor', ['cursor-agent', 'cursor']],
  ['Copilot', ['copilot'], '@github/copilot'], ['Kimi', ['kimi']],
  ['Qwen', ['qwen'], '@qwen-code/qwen-code'], ['Goose', ['goose']], ['Amp', ['amp'], '@sourcegraph/amp']
];

function processAgent(command) {
  let [exe, script = '', target = ''] = String(command).trim().replaceAll('\\', '/').split(/\s+/);
  // macOS /usr/bin/command is a shell script. Its first operand is the executable.
  if (exe === '/bin/sh' && script === '/usr/bin/command') exe = target;
  const base = (value) => value.split('/').pop().toLowerCase().replace(/\.(exe|cmd|[cm]?js)$/, '');
  if (/\/claude\/versions\/\d+\.\d+\.\d+[^/]*$/.test(exe)) return 'Claude';
  const hosted = ['node', 'bun', 'python', 'python3'].includes(base(exe));
  return agents.find(([, aliases, pkg]) => aliases.includes(base(hosted ? script : exe))
    || (hosted && pkg && script.includes('/' + pkg + '/')))?.[0] || null;
}

function titleAgent(title) {
  if (typeof title !== 'string' || title.length > 512 || /[\p{Cc}\p{Cf}]/u.test(title)) return null;
  const prefix = title.trim().toLowerCase().split(/[\s:·|]/)[0];
  return agents.find(([, aliases]) => aliases.includes(prefix))?.[0] || null;
}

if (typeof window !== 'undefined') window.titleAgent = titleAgent;
if (typeof module !== 'undefined') module.exports = { processAgent, titleAgent };
