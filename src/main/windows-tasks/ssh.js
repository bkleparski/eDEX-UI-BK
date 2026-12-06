'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { stripVTControlCharacters } = require('node:util');
const { TARGET, MAX_OUTPUT_BYTES, executableFor } = require('./store');

const SSH_PATH = '/usr/bin/ssh';
const SSH_OPTIONS = [
  'BatchMode=yes', 'StrictHostKeyChecking=yes', 'PreferredAuthentications=publickey',
  'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no',
  'ConnectTimeout=5', 'ConnectionAttempts=1', 'ServerAliveInterval=10', 'ServerAliveCountMax=2',
  'ControlMaster=no', 'ControlPath=none', 'ClearAllForwardings=yes',
  'ForwardAgent=no', 'ForwardX11=no', 'PermitLocalCommand=no'
].flatMap(option => ['-o', option]);

function encodedCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function sshArguments(terminal, remote) {
  return [terminal ? '-t' : '-T', ...SSH_OPTIONS, '--', TARGET.id, ...remote];
}

function remoteCommand(wrapper) {
  return sshArguments(false, [
    'powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand(wrapper)
  ]);
}

// Maintain the prefix shown in task history and an independent suffix for the
// exit frame, which can arrive after an arbitrarily large amount of output.
class BoundedOutput {
  #prefix = Buffer.alloc(MAX_OUTPUT_BYTES + 128);
  #suffix = Buffer.alloc(0);
  #length = 0;

  append(chunk) {
    if (this.#length < this.#prefix.length) chunk.copy(this.#prefix, this.#length);
    this.#length += chunk.length;
    this.#suffix = Buffer.concat([this.#suffix, chunk.subarray(-128)]).subarray(-128);
  }

  get tail() {
    return this.#suffix.toString('utf8');
  }

  text(frameBytes = 0) {
    const length = this.#length - frameBytes;
    const prefix = this.#prefix.subarray(0, Math.min(length, MAX_OUTPUT_BYTES));
    if (length <= MAX_OUTPUT_BYTES) return prefix.toString('utf8');
    return new StringDecoder('utf8').write(prefix) + '\n[… dalsze wyjście pominięte …]';
  }
}

function cleanError(text) {
  // Windows PowerShell places progress records in CLIXML even when stderr is
  // otherwise plain text. Keep plain diagnostics and remove progress framing.
  return stripVTControlCharacters(text)
    .replace(/^#< CLIXML\r?\n/gm, '')
    .replace(/<Objs\b[^>]*><Obj S="progress".*?<\/Objs>/gs, '');
}

function runProcess(launch, args, input, onOutput, timeout) {
  const stdout = new BoundedOutput();
  const stderr = new BoundedOutput();
  return new Promise(resolve => {
    let child;
    let launchError = null;
    let timedOut = false;
    try {
      child = launch(SSH_PATH, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ stdout, stderr, launchError: error, code: null, timedOut });
      return;
    }
    const timer = timeout && setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.once('error', error => { launchError = error; });
    child.stdout.on('data', chunk => { stdout.append(chunk); onOutput?.(stdout, stderr); });
    child.stderr.on('data', chunk => { stderr.append(chunk); onOutput?.(stdout, stderr); });
    child.stdin.on('error', () => { /* Close and exit frame establish the outcome. */ });
    child.once('close', code => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, launchError, timedOut });
    });
    child.stdin.end(input);
  });
}

function createSshTransport(launch = spawn) {
  return {
    async probe(engine = null) {
      const tag = 'EBTASK_' + randomBytes(16).toString('hex') + '_';
      const wrapper = engine
        ? `
$ProgressPreference = 'SilentlyContinue'
try {
  $bin = (Get-Command '${executableFor(engine)}' -CommandType Application -ErrorAction Stop).Source
  $version = & $bin -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encodedCommand('$PSVersionTable.PSVersion.ToString()')}
  if ($LASTEXITCODE -ne 0) { throw 'Nie udało się odczytać wersji PowerShell.' }
  [Console]::WriteLine(('${tag}{0}|{1}' -f $env:COMPUTERNAME, $version))
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`
        : `[Console]::WriteLine(('${tag}{0}|' -f $env:COMPUTERNAME))`;
      const result = await runProcess(launch, remoteCommand(wrapper), undefined, undefined, 9000);
      const match = result.stdout.tail.match(new RegExp(tag + '([a-z0-9._-]{1,63})\\|([0-9.]*)(?:\\r?\\n|$)', 'i'));
      if (result.code === 0 && match && (!engine || /^\d+(?:\.\d+){1,3}$/.test(match[2]))) {
        return { state: 'online', host: match[1], engineVersion: match[2] || null };
      }
      const stderr = cleanError(result.stderr.text()).trim();
      const offline = result.timedOut || (result.code === 255 &&
        /connection (?:timed out|refused|reset|closed)|no route to host|network is unreachable|operation timed out|host is down/i.test(stderr));
      return {
        state: offline ? 'offline' : 'error',
        error: stderr.slice(0, 1000) || result.launchError?.message || 'Brak odpowiedzi sondy PowerShell.'
      };
    },

    async execute(task, onOutput) {
      const tag = 'EBTASK_EXIT_' + randomBytes(16).toString('hex') + '_';
      const wrapper = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$null = & (Join-Path $env:SystemRoot 'System32/chcp.com') 65001
$file = Join-Path ([IO.Path]::GetTempPath()) ('eb-task-' + [Guid]::NewGuid().ToString() + '.ps1')
try {
  $bin = (Get-Command '${executableFor(task.engine)}' -CommandType Application -ErrorAction Stop).Source
  [IO.File]::WriteAllText($file, [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())), [Text.UTF8Encoding]::new($true))
  & $bin -NoLogo -NoProfile -NonInteractive -File $file
  $code = $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  $code = 1
} finally {
  Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
}
[Console]::Write(('${tag}{0}' -f $code))
`;
      const input = Buffer.from(task.script, 'utf8').toString('base64') + '\n';
      const result = await runProcess(launch, remoteCommand(wrapper), input,
        (stdout, stderr) => onOutput?.(stdout.text(), cleanError(stderr.text())));
      const frame = result.stdout.tail.match(new RegExp(tag + '(-?\\d+)[\\r\\n]*$'));
      const stderr = cleanError(result.stderr.text());
      const stdout = result.stdout.text(frame?.[0].length || 0);
      if (result.code === 0 && frame) {
        const exitCode = Number(frame[1]);
        return { stdout, stderr, exitCode, status: exitCode === 0 ? 'succeeded' : 'failed' };
      }
      if (result.launchError) {
        return { stdout, stderr, status: 'failed', error: 'Nie udało się uruchomić SSH.' };
      }
      return { stdout, stderr, status: 'interrupted', error: 'Brak potwierdzenia zakończenia skryptu przez SSH.' };
    }
  };
}

function openShell(engine) {
  if (process.platform !== 'darwin') throw new Error('Zadania Windows są dostępne z EBARTNET-UI na MacBooku.');
  const args = sshArguments(true, [executableFor(engine), '-NoLogo', '-NoProfile']);
  return new Promise((resolve, reject) => {
    const child = spawn(SSH_PATH, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', code => resolve(code ?? 1));
  });
}

module.exports = { createSshTransport, openShell };
