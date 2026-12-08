'use strict';

const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { createClient } = require('./client');
const { FINAL_STATES, MAX_SCRIPT_BYTES, TARGET, executableFor } = require('./store');
const { openShell } = require('./ssh');

const HELP = `eb-task run --engine powershell|pwsh (--file PATH | --stdin | --script TEXT)
eb-task list
eb-task show ID
eb-task wait ID
eb-task ack ID
eb-task shell --engine powershell|pwsh

run zapisuje zadanie do kolejki na win11-cti i wypisuje ID. Zadanie działa po zamknięciu terminala lub aplikacji.
list pokazuje ostatnich 40 zadań. show i wait zwracają pełne dane JSON, w tym stdout, stderr i kod wyjścia.
wait zwraca kod zadania w zakresie 0–255, a przy braku kodu lub większej wartości zwraca 1.
ack oznacza wynik jako odebrany w terminalu i aplikacji.
shell otwiera osobną interaktywną sesję SSH, bez zapisu zadania do historii.
`;

function readScript(file) {
  const fd = file === null ? 0 : fs.openSync(file, 'r');
  try {
    const data = Buffer.alloc(MAX_SCRIPT_BYTES + 1);
    let offset = 0;
    while (offset < data.length) {
      const read = fs.readSync(fd, data, offset, data.length - offset, null);
      if (read === 0) break;
      offset += read;
    }
    if (offset > MAX_SCRIPT_BYTES) throw new Error('Limit skryptu to 64 KiB.');
    const bytes = data.subarray(0, offset);
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(utf16, { fatal: true }).decode(bytes);
  } finally {
    if (fd !== 0) fs.closeSync(fd);
  }
}

function engineOption(args) {
  if (args[0] !== '--engine') throw new Error('Wymagana opcja --engine powershell|pwsh.');
  executableFor(args[1]);
  return args[1];
}

async function runCli(args, client = createClient()) {
  const [command, ...options] = args;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === 'run') {
    const engine = engineOption(options);
    const [, , source, value] = options;
    let script;
    if (source === '--stdin' && options.length === 3) script = readScript(null);
    else if (source === '--file' && options.length === 4) script = readScript(value);
    else if (source === '--script' && options.length === 4) script = value;
    else throw new Error('Podaj jedno źródło skryptu: --file PATH, --stdin albo --script TEXT.');
    const task = await client.create({ targetId: TARGET.id, engine, script });
    process.stdout.write(task.id + '\n');
    return 0;
  }
  if (command === 'shell' && options.length === 2) {
    return openShell(engineOption(options));
  }
  if (command === 'list' && options.length === 0) {
    for (const task of await client.list()) {
      process.stdout.write([task.id, task.status, task.engine, task.createdAt,
        task.acknowledgedAt ? 'odebrane' : ''].filter(Boolean).join('\t') + '\n');
    }
    return 0;
  }
  if (options.length === 1 && ['show', 'wait', 'ack'].includes(command)) {
    const [id] = options;
    let task = command === 'ack' ? await client.acknowledge(id) : await client.get(id);
    if (command === 'wait') {
      while (!FINAL_STATES.has(task.status)) {
        await delay(500);
        task = await client.get(id);
      }
    }
    process.stdout.write(JSON.stringify(task, null, 2) + '\n');
    if (command === 'wait') {
      return Number.isInteger(task.exitCode) && task.exitCode >= 0 && task.exitCode <= 255 ? task.exitCode : 1;
    }
    return 0;
  }
  throw new Error('Nieprawidłowe wywołanie. Użyj eb-task --help.');
}

if (require.main === module) {
  process.stdout.on('error', error => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });
  runCli(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write('eb-task: ' + error.message + '\n');
    process.exitCode = 1;
  });
}

module.exports = { runCli };
