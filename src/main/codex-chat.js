'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { CodexTransport, launchCodex } = require('./codex-transport');
const { WorkspaceChat, MAX_DETAIL } = require('./workspace-chat');

const approvalMethods = {
  'item/commandExecution/requestApproval': 'Polecenie',
  'item/fileChange/requestApproval': 'Zmiana plików',
  'item/permissions/requestApproval': 'Rozszerzenie uprawnień'
};

const CODEX_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateCodexConversationId(id) {
  if (typeof id !== 'string' || !CODEX_CONVERSATION_ID.test(id)) throw Error('Nieprawidłowy identyfikator rozmowy Codex.');
  return id;
}

function codexResumeCommand(id) {
  return { executable: 'codex', args: ['resume', validateCodexConversationId(id)] };
}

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

function historyRow(item) {
  if (item.type === 'userMessage') {
    const text = (item.content || []).filter(part => part.type === 'text').map(part => part.text).join('');
    return text ? { id: item.id, label: 'Ty', text } : null;
  }
  return itemRow(item);
}

async function initializeCodex(transport, version) {
  const init = await transport.request('initialize', {
    clientInfo: { name: 'ebartnet_ui', title: 'EBARTNET-UI', version },
    capabilities: { experimentalApi: true, requiredHumanApproval: true, requestAttestation: false }
  });
  if (typeof init?.userAgent !== 'string') throw Error('Codex CLI nie potwierdził protokołu app-server.');
  transport.write({ method: 'initialized' });
  return transport.request('account/read', { refreshToken: false });
}

async function listCodexConversations(cwd, launch = launchCodex, version = '0.0.0') {
  let transport;
  try {
    transport = new CodexTransport(launch(cwd), () => {}, () => {});
    const account = await initializeCodex(transport, version);
    if (!account?.account) throw Error('Zaloguj się do lokalnego Codex CLI.');
    const result = await transport.request('thread/list', {
      cwd, limit: 50, sortKey: 'updated_at', sortDirection: 'desc', useStateDbOnly: true
    });
    return (result?.data || []).filter(thread => thread.cwd === cwd && !thread.ephemeral)
      .filter(thread => ['idle', 'notLoaded'].includes(thread.status?.type))
      .map(thread => ({
        id: thread.id, name: thread.name || '', preview: thread.preview || '',
        cwd: thread.cwd, updatedAt: Number.isFinite(thread.updatedAt) ? thread.updatedAt * 1000 : null,
        source: thread.source || '', status: thread.status?.type || 'unknown'
      }));
  } finally { transport?.close(); }
}

class CodexChat extends WorkspaceChat {
  constructor({ launch = launchCodex, tempRoot, version, conversationId = null, threadId = conversationId, ...options }) {
    super({ ...options, providerId: 'codex' });
    Object.assign(this, { launch, tempRoot, version });
    this.threadId = threadId;
    this.requestedModel = this.model;
  }

  async initialize() {
    try {
      const transport = new CodexTransport(this.launch(this.cwd), message => this.receive(message), reason => {
        if (this.suspending) {
          this.transport = null;
          this.state = 'suspended';
          this.message = 'Rozmowa jest aktywna w terminalu.';
          this.emit();
          return;
        }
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
      const account = await initializeCodex(transport, this.version);
      if (!account?.account) {
        throw Error('Zaloguj się do lokalnego Codex CLI poleceniem codex login i ponów połączenie.');
      }
      if (this.threadId) {
        this.rows.clear();
        const resumed = await this.transport.request('thread/resume', {
          threadId: this.threadId, cwd: this.cwd,
          approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write'
        });
        if (resumed?.thread?.id !== this.threadId) throw Error('Codex CLI nie wznowił wybranej rozmowy.');
        this.model = this.requestedModel || resumed.model || this.model;
        for (const turn of resumed.thread.turns || []) {
          for (const item of turn.items || []) {
            const row = historyRow(item);
            if (row) this.addRow(row);
          }
        }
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

  suspend() {
    if (this.turn || this.connecting || this.disposed || !this.threadId) {
      throw Error('Zakończ bieżącą turę Codex przed przejściem do terminala.');
    }
    this.suspending = true;
    this.transport?.close('Przekazano rozmowę do terminala.');
    this.transport = null;
    this.state = 'suspended';
    this.message = 'Rozmowa jest aktywna w terminalu.';
    this.suspending = false;
    this.emit();
  }

  async submit(text, attachmentId, effort = null) {
    this.validateSubmit(text, attachmentId, effort);
    const attachment = this.attachment;
    const turn = { id: null, cancelling: false, userRowId: randomUUID(), submitted: false };
    this.turn = turn;
    this.message = '';
    this.emit();

    try {
      if (!this.threadId) {
        const { thread, model } = await this.transport.request('thread/start', {
          cwd: this.cwd, ...(this.requestedModel && { model: this.requestedModel }),
          sandbox: 'workspace-write', approvalPolicy: 'untrusted', approvalsReviewer: 'user'
        });
        if (typeof thread?.id !== 'string') throw Error('Codex CLI nie zwrócił identyfikatora rozmowy.');
        this.threadId = thread.id;
        if (typeof model === 'string') this.model = model;
      }
      if (this.turn !== turn || turn.cancelling) throw Error('Anulowano wysłanie wiadomości.');
      const input = [{ type: 'text', text: text + this.attachmentText(attachment), text_elements: [] }];
      if (attachment?.kind === 'image') {
        turn.tempDirectory = fs.mkdtempSync(path.join(this.tempRoot, 'edex-codex-image-'));
        const imagePath = path.join(turn.tempDirectory, attachment.name);
        fs.writeFileSync(imagePath, attachment.data, { mode: 0o600, flag: 'wx' });
        input.push({ type: 'localImage', path: imagePath });
      }
      this.addRow({ id: turn.userRowId, label: 'Ty', text, attachmentId: attachment?.id,
        attachmentName: attachment?.kind === 'text' ? attachment.name : null, url: attachment?.url });
      turn.submitted = true;
      const result = await this.transport.request('turn/start', {
        threadId: this.threadId, input, cwd: this.cwd,
        ...(effort && { effort }),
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

}

module.exports = {
  CodexChat, initializeCodex, listCodexConversations,
  validateCodexConversationId, codexResumeCommand
};
