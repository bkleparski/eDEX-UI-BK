'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { CodexTransport, launchCodex } = require('./codex-transport');

const MAX_ROWS = 150;
const MAX_DETAIL = 12_000;
const approvalMethods = {
  'item/commandExecution/requestApproval': 'Polecenie',
  'item/fileChange/requestApproval': 'Zmiana plików',
  'item/permissions/requestApproval': 'Rozszerzenie uprawnień'
};

function itemRow(item) {
  const { type, id, text, status } = item;
  switch (type) {
    case 'agentMessage': return { id, label: 'Codex', text };
    // User messages are added locally on confirmed submit, with the exact image.
    case 'commandExecution': return { id, label: 'Polecenie', text: item.command, status };
    case 'fileChange': return { id, label: 'Zmiana plików', text: item.changes?.map(change => change.path).join('\n'), status };
    case 'mcpToolCall': return { id, label: 'Narzędzie', text: item.server + ' / ' + item.tool, status };
    case 'plan': return { id, label: 'Plan', text };
    case 'webSearch': return { id, label: 'Wyszukiwanie', text: item.query };
    default: return null;
  }
}

class CodexChat {
  constructor({ cwd, publish, launch = launchCodex, tempRoot, version }) {
    this.cwd = cwd;
    this.publish = publish;
    this.launch = launch;
    this.tempRoot = tempRoot;
    this.version = version;
    this.rows = new Map();
    this.approvals = new Map();
    this.state = 'disconnected';
    this.turn = null;
    this.attachment = null;
    this.disposed = false;
  }

  snapshot(includePreview = false) {
    const attachment = this.attachment;
    return {
      cwd: this.cwd, state: this.state, message: this.message || '', busy: Boolean(this.turn),
      cancelling: Boolean(this.turn?.cancelling), rows: [...this.rows.values()],
      approvals: [...this.approvals.values()].map(({ key, label, detail, canAccept, permission }) => ({ key, label, detail, canAccept, permission })),
      attachment: attachment && { id: attachment.id, url: attachment.url, ...(includePreview && { preview: attachment.preview }) }
    };
  }

  emit() {
    if (this.disposed || this.publishTimer) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = null;
      this.publish(this.snapshot());
    }, 40);
  }

  addRow(row) {
    this.rows.set(row.id, { ...row, text: row.text?.slice(0, MAX_DETAIL) || '' });
    if (this.rows.size > MAX_ROWS) this.rows.delete(this.rows.keys().next().value);
  }

  async connect() {
    if (this.disposed) throw Error('Czat został zamknięty.');
    if (this.state === 'ready') return;
    if (this.connecting) return this.connecting;
    this.state = 'connecting';
    this.message = '';
    this.connecting = this.initialize().finally(() => { this.connecting = null; });
    this.emit();
    return this.connecting;
  }

  async initialize() {
    try {
      const transport = new CodexTransport(this.launch(this.cwd), message => this.receive(message), reason => {
        if (this.threadId && !this.disposed) {
          this.addRow({ id: randomUUID(), label: 'Codex', text: 'Po rozłączeniu kolejna wiadomość rozpocznie nową rozmowę.' });
        }
        this.threadId = null;
        this.finishTurn();
        this.state = 'disconnected';
        this.message = reason;
        this.emit();
      });
      this.transport = transport;
      const init = await transport.request('initialize', {
        clientInfo: { name: 'ebartnet_ui', title: 'EBARTNET-UI', version: this.version },
        capabilities: { experimentalApi: true, requiredHumanApproval: true, requestAttestation: false }
      });
      if (typeof init?.userAgent !== 'string') throw Error('Codex CLI nie potwierdził protokołu app-server.');
      transport.write({ method: 'initialized' });
      const account = await transport.request('account/read', { refreshToken: false });
      if (!account?.account) {
        throw Error('Zaloguj się do lokalnego Codex CLI poleceniem codex login i ponów połączenie.');
      }
      this.state = 'ready';
      this.emit();
    } catch (error) {
      this.transport?.close();
      this.state = 'disconnected';
      this.message = error.message;
      this.emit();
      throw error;
    }
  }

  attach({ png, url, preview }) {
    if (this.disposed) throw Error('Czat został zamknięty.');
    this.attachment = { id: randomUUID(), png, url, preview };
    this.emit();
  }

  removeAttachment(id) {
    if (this.attachment?.id === id) this.attachment = null;
    this.emit();
  }

  async submit(text, attachmentId) {
    if (this.disposed || this.state !== 'ready' || this.turn) throw Error('Czat jest zajęty lub rozłączony.');
    if (typeof text !== 'string' || text.length > MAX_DETAIL || (!text.trim() && !attachmentId)) {
      throw Error('Wpisz wiadomość do Codexa (maks. 12 000 znaków) lub dołącz zrzut.');
    }
    if ((this.attachment?.id || null) !== attachmentId) throw Error('Załącznik uległ zmianie. Sprawdź podgląd.');
    const attachment = this.attachment;
    const turn = { id: null, cancelling: false, userRowId: randomUUID(), submitted: false };
    this.turn = turn;
    this.message = '';
    this.emit();

    try {
      if (!this.threadId) {
        const { thread } = await this.transport.request('thread/start', {
          cwd: this.cwd, sandbox: 'workspace-write', approvalPolicy: 'untrusted', approvalsReviewer: 'user'
        });
        if (typeof thread?.id !== 'string') throw Error('Codex CLI nie zwrócił identyfikatora rozmowy.');
        this.threadId = thread.id;
      }
      if (this.turn !== turn || turn.cancelling) throw Error('Anulowano wysłanie wiadomości.');
      const input = [{ type: 'text', text: attachment ? text + '\n\nAdres widoczny na zrzucie: ' + attachment.url : text, text_elements: [] }];
      if (attachment) {
        turn.tempDirectory = fs.mkdtempSync(path.join(this.tempRoot, 'edex-codex-image-'));
        const imagePath = path.join(turn.tempDirectory, 'browser.png');
        fs.writeFileSync(imagePath, attachment.png, { mode: 0o600, flag: 'wx' });
        input.push({ type: 'localImage', path: imagePath });
      }
      this.addRow({ id: turn.userRowId, label: 'Ty', text, attachmentId: attachment?.id, url: attachment?.url });
      turn.submitted = true;
      const result = await this.transport.request('turn/start', {
        threadId: this.threadId, input, cwd: this.cwd,
        approvalPolicy: 'untrusted', approvalsReviewer: 'user',
        sandboxPolicy: {
          type: 'workspaceWrite', writableRoots: [this.cwd], networkAccess: false,
          excludeTmpdirEnvVar: true, excludeSlashTmp: true
        }
      });
      if (typeof result?.turn?.id !== 'string') throw Error('Codex CLI nie potwierdził rozpoczęcia odpowiedzi.');
      if (this.attachment === attachment) this.attachment = null;
      if (this.turn === turn) {
        turn.id = result.turn.id;
        if (result.turn.status && result.turn.status !== 'inProgress') this.completeTurn(result.turn);
        else if (turn.cancelling) this.interrupt(turn);
      }
    } catch (error) {
      if (this.turn === turn) {
        this.rows.delete(turn.userRowId);
        this.finishTurn();
      }
      this.message = error.message;
      throw error;
    } finally { this.emit(); }
  }

  cancel() {
    const turn = this.turn;
    if (!turn || turn.cancelling) return;
    turn.cancelling = true;
    this.emit();
    if (turn.id) this.interrupt(turn);
  }

  interrupt(turn) {
    if (turn.interruptSent) return;
    turn.interruptSent = true;
    turn.interruptTimeout = setTimeout(() => {
      if (this.turn === turn) this.transport.close('Codex CLI nie potwierdził zatrzymania tury.');
    }, 10_000);
    this.transport.request('turn/interrupt', { threadId: this.threadId, turnId: turn.id }).catch(() => {
      if (this.turn !== turn) return;
      this.transport.close('Nie udało się przerwać tury. Połączenie z Codex CLI zamknięto.');
    });
  }

  finishTurn() {
    clearTimeout(this.turn?.interruptTimeout);
    if (this.turn?.tempDirectory) {
      try { fs.rmSync(this.turn.tempDirectory, { recursive: true, force: true, maxRetries: 2 }); }
      catch { this.message = 'Nie udało się usunąć tymczasowego zrzutu.'; }
    }
    this.turn = null;
    this.approvals.clear();
  }

  completeTurn(turn) {
    for (const item of turn.items || []) {
      const row = itemRow(item);
      if (row) this.addRow(row);
    }
    this.finishTurn();
    if (turn.status === 'interrupted') this.message = 'Odpowiedź zatrzymana.';
    if (turn.status === 'failed') this.message = 'Codex nie ukończył odpowiedzi. Sprawdź konto, model i połączenie.';
  }

  receive({ id, method, params = {} }) {
    if (id !== undefined) {
      this.receiveRequest(id, method, params);
      return;
    }
    if (params.threadId !== this.threadId || !this.turn?.submitted) return;
    if (method === 'serverRequest/resolved') {
      this.approvals.delete(params.requestId);
    } else if (method === 'turn/started' && !this.turn.id) {
      this.turn.id = params.turn.id;
      if (this.turn.cancelling) this.interrupt(this.turn);
    } else if (this.turn.id && this.turn.id !== (params.turnId || params.turn?.id)) {
      return;
    } else if (method === 'turn/completed') {
      this.completeTurn(params.turn);
    } else if (method === 'item/started' || method === 'item/completed') {
      if (params.item.type === 'fileChange' && method === 'item/started') {
        this.turn.changes ||= new Map();
        this.turn.changes.set(params.item.id, params.item.changes);
      }
      const row = itemRow(params.item);
      if (row) this.addRow(row);
    } else if (method === 'item/agentMessage/delta') {
      const previous = this.rows.get(params.itemId)?.text || '';
      this.addRow({ id: params.itemId, label: 'Codex', text: previous + params.delta });
    } else { return; }
    this.emit();
  }

  receiveRequest(id, method, params) {
    const label = Object.hasOwn(approvalMethods, method) && approvalMethods[method];
    if (!label || params.threadId !== this.threadId || !this.turn?.submitted
      || (this.turn.id && params.turnId !== this.turn.id)) {
      this.transport.write({ id, error: { code: -32601, message: 'Unsupported client request' } });
      if (params.threadId === this.threadId) {
        this.addRow({ id: randomUUID(), label: 'Codex', text: 'Odrzucono nieobsługiwane żądanie: ' + method });
        this.emit();
      }
      return;
    }
    const network = params.networkApprovalContext;
    const changes = this.turn.changes?.get(params.itemId);
    const action = network ? [network.protocol, network.host].filter(Boolean).join(' ')
      : params.command || changes?.map(change => change.path + '\n' + change.diff).join('\n')
        || (params.permissions && JSON.stringify(params.permissions, null, 2));
    const detail = [params.reason, params.cwd, params.grantRoot, action].filter(Boolean).join('\n');
    // Never approve a request with an obscured action or a standing grant.
    this.approvals.set(id, {
      key: randomUUID(), label: network ? 'Dostęp do sieci' : label,
      detail: detail.length > MAX_DETAIL ? detail.slice(0, MAX_DETAIL) + '\n[Podgląd skrócony]' : detail,
      permissions: params.permissions, permission: method === 'item/permissions/requestApproval',
      canAccept: Boolean(action) && !params.grantRoot && detail.length <= MAX_DETAIL
    });
    this.emit();
  }

  decide(key, allow) {
    if (this.turn?.cancelling) throw Error('Odpowiedź jest zatrzymywana.');
    const entry = [...this.approvals].find(([, approval]) => approval.key === key);
    if (!entry || typeof allow !== 'boolean') throw Error('Ta prośba o zgodę jest już nieaktualna.');
    const [id, approval] = entry;
    if (allow && !approval.canAccept) throw Error('Tej czynności nie można zatwierdzić.');
    const result = approval.permission
      ? { permissions: allow ? approval.permissions : {}, scope: 'turn' }
      : { decision: allow ? 'accept' : 'decline' };
    this.transport.write({ id, result });
    this.approvals.delete(id);
    this.addRow({ id: randomUUID(), label: allow ? 'Zatwierdzono' : 'Odmówiono', text: approval.label + '\n' + approval.detail });
    this.emit();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.publishTimer);
    this.finishTurn();
    this.attachment = null;
    this.transport?.close();
  }
}

module.exports = { CodexChat };
