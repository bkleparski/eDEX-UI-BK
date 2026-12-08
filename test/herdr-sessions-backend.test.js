'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  HERDR_LIST_TIMEOUT_MS, HERDR_LIST_MAX_BUFFER, MAX_AGENTS, UNAVAILABLE, READ_FAILED,
  parseHerdrAgentList, createHerdrSessionsReader
} = require('../src/main/herdr-sessions');

const PROFILE = 'ebartnet-ui-0123456789ab';
const EXECUTABLE = '/opt/homebrew/bin/herdr';
const ROW_KEYS = ['agent', 'cwd', 'name', 'paneId', 'status', 'workspaceId'];

function agent(overrides = {}) {
  return {
    agent: 'codex',
    agent_status: 'working',
    cwd: '/Users/test/Projekty',
    foreground_cwd: '/Users/test/Projekty',
    focused: false,
    name: 'worker-5',
    pane_id: 'w5:p1',
    tab_id: 'w5:t1',
    terminal_id: 'term_66209314b73927',
    terminal_title: 'private terminal title',
    workspace_id: 'w5',
    ...overrides
  };
}

function listPayload(agents, type = 'agent_list') {
  return JSON.stringify({ id: 'cli:agent:list', result: { agents, type } });
}

function cliFailure({ stdout = '', stderr = '', code = 1, killed = false, signal = null } = {}) {
  const error = new Error('Command failed');
  error.stdout = stdout;
  error.stderr = stderr;
  error.code = code;
  error.killed = killed;
  error.signal = signal;
  return error;
}

function serverNotRunning(stream = 'stderr') {
  const payload = JSON.stringify({
    id: 'cli:agent:list',
    error: { code: 'server_not_running', message: `no herdr server is running at /Users/test/.config/herdr/sessions/${PROFILE}/herdr.sock` }
  });
  return cliFailure(stream === 'stderr' ? { stderr: payload } : { stdout: payload });
}

function readerFor(behaviour, options = {}) {
  const calls = [];
  const run = async (executable, args, runOptions) => {
    calls.push({ executable, args, options: runOptions });
    return behaviour();
  };
  return {
    calls,
    reader: createHerdrSessionsReader({
      profile: PROFILE,
      resolveExecutable: () => EXECUTABLE,
      run,
      ...options
    })
  };
}

function rejectsWith(code) {
  return error => {
    assert.equal(error.code, code);
    // Electron drops custom properties across IPC — the code has to survive
    // in the message for the renderer to tell the two failures apart.
    assert.match(error.message, new RegExp(`^${code}: \\S`));
    return true;
  };
}

test('agent list rows expose only the six sidebar fields', () => {
  const [row] = parseHerdrAgentList(listPayload([agent()]));
  assert.deepEqual(Object.keys(row).sort(), ROW_KEYS);
  assert.deepEqual(row, {
    name: 'worker-5',
    agent: 'codex',
    status: 'working',
    cwd: '/Users/test/Projekty',
    paneId: 'w5:p1',
    workspaceId: 'w5'
  });
});

test('unnamed agents keep their pane identity with a null name', () => {
  const rows = parseHerdrAgentList(listPayload([
    agent({ name: null, agent: 'agy', agent_status: 'done', pane_id: 'w3:p1', workspace_id: 'w3' }),
    agent({ name: undefined, agent: null, cwd: null, pane_id: 'w5:p3' })
  ]));
  assert.deepEqual(rows, [
    { name: null, agent: 'agy', status: 'done', cwd: '/Users/test/Projekty', paneId: 'w3:p1', workspaceId: 'w3' },
    { name: null, agent: null, status: 'working', cwd: null, paneId: 'w5:p3', workspaceId: 'w5' }
  ]);
});

test('an answered server with no agents is an empty list, not a failure', () => {
  assert.deepEqual(parseHerdrAgentList(listPayload([])), []);
  assert.deepEqual(parseHerdrAgentList('{"agents":[]}'), []);
});

test('a banner printed before the JSON line does not break the read', () => {
  const text = `herdr 0.9.5\nupdate available\n${listPayload([agent({ name: 'worker-1' })])}`;
  assert.deepEqual(parseHerdrAgentList(text).map(row => row.name), ['worker-1']);
});

test('unknown statuses fall back to unknown and unusable strings become null', () => {
  const [row] = parseHerdrAgentList(listPayload([agent({
    agent_status: 'hallucinated',
    name: 'worker-5\u0000; rm -rf /',
    agent: 'x'.repeat(65),
    cwd: '/Users/test/\u001b[31mProjekty'
  })]));
  assert.equal(row.status, 'unknown');
  assert.equal(row.name, null);
  assert.equal(row.agent, null);
  assert.equal(row.cwd, null);
});

test('rows without a usable pane or workspace identity are dropped', () => {
  const rows = parseHerdrAgentList(listPayload([
    agent({ pane_id: 'w5:p1; rm -rf /' }),
    agent({ workspace_id: '../w5' }),
    agent({ pane_id: 5 }),
    agent({ workspace_id: undefined }),
    null,
    'worker-5',
    agent({ name: 'worker-9', pane_id: 'w9:p1', workspace_id: 'w9' })
  ]));
  assert.deepEqual(rows.map(row => row.paneId), ['w9:p1']);
});

test('an oversized agent list is rejected instead of silently truncated', () => {
  const agents = Array.from({ length: MAX_AGENTS + 1 }, (_value, index) => agent({
    name: `worker-${index}`, pane_id: `w${index}:p1`, workspace_id: `w${index}`
  }));
  assert.throws(() => parseHerdrAgentList(listPayload(agents)), rejectsWith(READ_FAILED));
});

test('payloads that are not an agent list are read failures', () => {
  for (const text of [
    '',
    'herdr: command not found',
    '[1,2,3]',
    JSON.stringify({ result: { type: 'agent_list' } }),
    listPayload([agent()], 'workspace_list'),
    JSON.stringify({ result: { agents: 'worker-5' } })
  ]) {
    assert.throws(() => parseHerdrAgentList(text), rejectsWith(READ_FAILED), text);
  }
});

test('a structured Herdr error without a transport code is a read failure', () => {
  const text = JSON.stringify({ id: 'cli:agent:list', error: { code: 'internal_error', message: 'boom' } });
  assert.throws(() => parseHerdrAgentList(text), rejectsWith(READ_FAILED));
});

test('the reader runs only the read-only agent list of the current profile', async () => {
  const { calls, reader } = readerFor(async () => ({ stdout: listPayload([agent()]), stderr: '' }));
  const rows = await reader.list();
  assert.equal(rows.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].executable, EXECUTABLE);
  // No server, attach, start or workspace command may ever be spawned here.
  assert.deepEqual(calls[0].args, ['--session', PROFILE, 'agent', 'list']);
  assert.equal(calls[0].options.timeout, HERDR_LIST_TIMEOUT_MS);
  assert.equal(calls[0].options.maxBuffer, HERDR_LIST_MAX_BUFFER);
  assert.equal(calls[0].options.killSignal, 'SIGKILL');
});

test('the profile is resolved per read and never taken from the caller', async () => {
  let current = 'ebartnet-ui-aaaaaaaaaaaa';
  const { calls, reader } = readerFor(async () => ({ stdout: listPayload([]) }), { profile: () => current });
  await reader.list();
  current = 'ebartnet-ui-bbbbbbbbbbbb';
  await reader.list();
  assert.deepEqual(calls.map(call => call.args[1]), ['ebartnet-ui-aaaaaaaaaaaa', 'ebartnet-ui-bbbbbbbbbbbb']);
});

test('a profile that is not a Herdr session name is refused without spawning anything', async () => {
  for (const profile of ['../default', 'ebartnet-ui profile', '', null, 42]) {
    const { calls, reader } = readerFor(async () => ({ stdout: listPayload([]) }), { profile });
    await assert.rejects(reader.list(), rejectsWith(UNAVAILABLE));
    assert.equal(calls.length, 0);
  }
});

test('a profile resolver that throws is reported as unavailable', async () => {
  const { calls, reader } = readerFor(async () => ({ stdout: listPayload([]) }), {
    profile: () => { throw new Error('userData unavailable'); }
  });
  await assert.rejects(reader.list(), rejectsWith(UNAVAILABLE));
  assert.equal(calls.length, 0);
});

test('a missing herdr binary is unavailable and nothing is spawned', async () => {
  const { calls, reader } = readerFor(async () => ({ stdout: listPayload([]) }), { resolveExecutable: () => null });
  await assert.rejects(reader.list(), rejectsWith(UNAVAILABLE));
  assert.equal(calls.length, 0);
});

test('a server that is not running is an error, not an empty list', async () => {
  for (const stream of ['stderr', 'stdout']) {
    const { reader } = readerFor(async () => { throw serverNotRunning(stream); });
    await assert.rejects(reader.list(), rejectsWith(UNAVAILABLE));
  }
});

test('a missing binary, a hung server and an unreadable server are unavailable', async () => {
  const failures = [
    { ...cliFailure(), code: 'ENOENT' },
    cliFailure({ killed: true, signal: 'SIGKILL', code: null }),
    { ...cliFailure(), code: 'ETIMEDOUT' },
    cliFailure({ stderr: 'herdr: failed to connect to socket' }),
    cliFailure({ stdout: '', stderr: '' })
  ];
  for (const failure of failures) {
    const { reader } = readerFor(async () => { throw failure; });
    await assert.rejects(reader.list(), rejectsWith(UNAVAILABLE));
  }
});

test('output that blew the size limit is a read failure', async () => {
  const { reader } = readerFor(async () => { throw cliFailure({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: '{"result":{"agents":[' }); });
  await assert.rejects(reader.list(), rejectsWith(READ_FAILED));
});

test('concurrent polls share one read and a failed read does not poison later ones', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let behaviour = async () => { await gate; return { stdout: listPayload([]) }; };
  const { calls, reader } = readerFor(() => behaviour());
  const first = reader.list();
  const second = reader.list();
  release();
  assert.deepEqual(await first, []);
  assert.deepEqual(await second, []);
  assert.equal(calls.length, 1);

  behaviour = async () => { throw serverNotRunning(); };
  await assert.rejects(reader.list(), rejectsWith(UNAVAILABLE));
  assert.equal(calls.length, 2);

  behaviour = async () => ({ stdout: listPayload([agent()]) });
  assert.equal((await reader.list()).length, 1);
  assert.equal(calls.length, 3);
});
