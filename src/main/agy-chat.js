'use strict';

const { randomUUID } = require('node:crypto');
const { CodexTransport } = require('./codex-transport');
const { WorkspaceChat, MAX_DETAIL } = require('./workspace-chat');
const { launchCli } = require('./local-agent-process');
const { validateAgyConversationId } = require('./agy-conversations');

function openAgy(cwd, onMessage, onClose, launch = launchCli) {
  return new CodexTransport(launch('agy', [
    'acp', '--stdio', '--sandbox', '--disable-telemetry', '--include-default-customizations=false'
  ], cwd), onMessage, onClose, {
    label: 'Antigravity CLI',
    envelope: (id, method, params) => ({ jsonrpc: '2.0', id, method, params })
  });
}

class AgyChat extends WorkspaceChat {
  constructor({ launch, conversationId = null, providerId = 'agy', agentName = 'Antigravity', ...options }) {
    super({ ...options, providerId });
    this.agentName = agentName;
    this.launch = launch;
    this.requestedModel = this.model;
    this.sessionId = conversationId ? validateAgyConversationId(conversationId) : null;
    this.loadingHistory = false;
    this.historyAssistantRowId = null;
  }

  // Transport ACP; podklasy (OpenCode) zmieniają polecenie CLI i etykiety.
  openTransport(onMessage, onClose) {
    return openAgy(this.cwd, onMessage, onClose, this.launch);
  }

  async configureSession() {
    await this.transport.request('session/set_mode', { sessionId: this.sessionId, modeId: 'plan' });
    if (this.requestedModel) await this.setModel(this.requestedModel);
  }

  async setModel(modelId) {
    await this.transport.request('session/set_model', { sessionId: this.sessionId, modelId });
  }

  async applyEffort(effort) {
    const variant = this.model?.match(/^(.*)-(low|medium|high|xhigh|max|minimal)$/);
    if (!effort || !variant) return;
    const target = variant[1] + '-' + effort;
    if (target !== (this.activeVariant || this.model)) {
      await this.setModel(target);
      this.activeVariant = target;
    }
  }

  async initialize() {
    this.activeVariant = null;
    this.suspended = false;
    const previousRows = this.rows;
    try {
      const transport = this.openTransport(message => this.receive(message), reason => {
        if (this.disposed || this.suspended) return;
        this.finishTurn();
        this.state = 'disconnected';
        this.message = reason;
        this.emit();
      });
      this.transport = transport;
      const init = await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      if (init?.protocolVersion !== 1) throw Error(`${this.agentName} nie potwierdził protokołu ACP.`);
      this.acceptsImages = init.agentCapabilities?.promptCapabilities?.image === true;
      let session;
      if (this.sessionId) {
        this.rows = new Map();
        this.historyAssistantRowId = null;
        this.loadingHistory = true;
        session = await transport.request('session/load', { sessionId: this.sessionId, cwd: this.cwd, mcpServers: [] });
      } else {
        session = await transport.request('session/new', { cwd: this.cwd, mcpServers: [] });
        if (typeof session?.sessionId !== 'string' || !session.sessionId.trim()) {
          throw Error(`${this.agentName} nie zwrócił identyfikatora rozmowy.`);
        }
        this.sessionId = session.sessionId;
      }
      if (session?.sessionId && session.sessionId !== this.sessionId) {
        throw Error(`${this.agentName} wznowił inną rozmowę niż wybrana.`);
      }
      await this.configureSession(session);
      if (transport.closed) throw Error(`Połączenie z ${this.agentName} zostało zamknięte.`);
      this.model = this.requestedModel || session.models?.currentModelId || null;
      this.loadingHistory = false;
      this.historyAssistantRowId = null;
      this.state = 'ready';
      this.emit();
    } catch (error) {
      this.loadingHistory = false;
      this.historyAssistantRowId = null;
      if (this.sessionId && previousRows.size) this.rows = previousRows;
      this.transport?.close();
      this.state = 'disconnected';
      this.message = error.code === -32000
        ? `Zaloguj się do lokalnego CLI ${this.agentName} i ponów połączenie.` : error.message;
      this.emit();
      throw error;
    }
  }

  submit(text, attachmentId, effort = null) {
    this.validateSubmit(text, attachmentId, effort);
    const attachment = this.attachment;
    if (attachment?.kind === 'image' && !this.acceptsImages) {
      throw Error(`Ta wersja ${this.agentName} nie przyjmuje obrazów.`);
    }
    const turn = this.startTurn(text, attachment);
    const content = this.promptContent(text, attachment);
    const prompt = [{ type: 'text', text: content.text }];
    for (const image of content.images) prompt.push({ type: 'image', mimeType: image.mimeType, data: image.data });
    this.attachment = null;
    this.emit();
    this.runPrompt(turn, prompt, attachment, effort);
  }

  async runPrompt(turn, prompt, attachment, effort) {
    try {
      if (effort || (this.currentEffort && this.currentEffort !== this.defaultEffort)) {
        await this.applyEffort(effort);
      }
      if (this.turn !== turn || turn.cancelling) return;
      const result = await this.transport.request('session/prompt', { sessionId: this.sessionId, prompt }, 600_000);
      if (this.turn !== turn) return;
      if (turn.cancelling || result?.stopReason === 'cancelled') this.message = 'Odpowiedź zatrzymana.';
      else if (result?.stopReason !== 'end_turn') this.message = `${this.agentName} zatrzymał odpowiedź przed ukończeniem.`;
    } catch (error) {
      if (this.turn !== turn) return;
      if (!this.attachment) this.attachment = attachment;
      this.message = error.message;
    } finally {
      if (this.turn === turn) {
        this.finishTurn();
        this.emit();
      }
    }
  }

  snapshot(includePreview = false) {
    return { ...super.snapshot(includePreview), conversationId: this.sessionId };
  }

  receive({ id, method, params }) {
    if (id !== undefined) {
      if (method === 'session/request_permission') this.receivePermission(id, params);
      else this.transport.write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported client request' } });
    } else if (method === 'session/update' && params?.sessionId === this.sessionId) {
      const update = params.update;
      if (this.loadingHistory && update?.content?.type === 'text') {
        if (update.sessionUpdate === 'user_message_chunk') {
          this.historyAssistantRowId = null;
          this.addRow({ id: randomUUID(), label: 'Ty', text: update.content.text });
        } else if (update.sessionUpdate === 'agent_message_chunk') {
          if (!this.historyAssistantRowId) this.historyAssistantRowId = randomUUID();
          const previous = this.rows.get(this.historyAssistantRowId)?.text || '';
          this.addRow({ id: this.historyAssistantRowId, label: this.agentName, text: previous + update.content.text });
        }
      } else if (this.turn && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        this.appendResponse(this.agentName, update.content.text);
        this.emit();
      }
    }
  }

  receivePermission(id, params) {
    if (params?.sessionId !== this.sessionId || !this.turn || this.turn.cancelling) {
      this.permissionResult(id);
      return;
    }
    const options = Array.isArray(params.options) ? params.options : [];
    const detail = [
      params.toolCall?.title,
      params.toolCall?.rawInput && JSON.stringify(params.toolCall.rawInput, null, 2)
    ].filter(Boolean).join('\n');
    const accept = options.find(option => option?.kind === 'allow_once' && typeof option.optionId === 'string')?.optionId;
    const decline = options.find(option => option?.kind === 'reject_once' && typeof option.optionId === 'string')?.optionId;
    this.approvals.set(id, {
      key: randomUUID(), label: `Narzędzie ${this.agentName}`, detail: detail.slice(0, MAX_DETAIL),
      canAccept: Boolean(params.toolCall?.rawInput && accept) && detail.length <= MAX_DETAIL,
      accept, decline
    });
    this.emit();
  }

  permissionResult(id, optionId) {
    this.transport.write({
      jsonrpc: '2.0', id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
    });
  }

  decide(key, allow) {
    if (this.turn?.cancelling) throw Error('Odpowiedź jest zatrzymywana.');
    const entry = [...this.approvals].find(([, approval]) => approval.key === key);
    if (!entry || typeof allow !== 'boolean') throw Error('Ta prośba o zgodę jest już nieaktualna.');
    const [id, approval] = entry;
    if (allow && !approval.canAccept) throw Error('Tej czynności nie można zatwierdzić.');
    this.permissionResult(id, allow ? approval.accept : approval.decline);
    this.approvals.delete(id);
    this.emit();
  }

  cancel() {
    const turn = this.turn;
    if (!turn || turn.cancelling) return;
    turn.cancelling = true;
    try {
      for (const id of this.approvals.keys()) this.permissionResult(id);
      this.approvals.clear();
      this.transport.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
      clearTimeout(turn.timeout);
      turn.timeout = setTimeout(() => this.transport.close(`${this.agentName} nie potwierdził zatrzymania tury.`), 10_000);
    } catch { this.transport.close(); }
    this.emit();
  }

  suspend() {
    if (this.turn) throw Error(`Czekaj na zakończenie odpowiedzi ${this.agentName} przed wznowieniem w terminalu.`);
    if (!this.sessionId) throw Error('Utwórz rozmowę przed wznowieniem jej w terminalu.');
    this.suspended = true;
    this.state = 'suspended';
    this.transport?.close();
    this.transport = null;
    this.emit();
    return { conversationId: this.sessionId, cwd: this.cwd };
  }
}

module.exports = { AgyChat, openAgy };
