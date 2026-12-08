'use strict';

const { randomUUID } = require('node:crypto');
const { CodexTransport } = require('./codex-transport');
const { WorkspaceChat } = require('./workspace-chat');
const { launchCli } = require('./local-agent-process');
const {
  claudeResumeCommand, listClaudeConversations, readClaudeConversationRows, validateClaudeConversationId
} = require('./claude-conversations');

function openClaude(cwd, model, onEvent, onClose, launch = launchCli, conversationId = randomUUID(), resuming = false) {
  // Start without a prompt. The initialize control request exposes CLI model
  // labels without a turn. In-app conversations allow text and images only.
  const args = [
    '--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--include-partial-messages',
    '--safe-mode', '--restricted', '--strict-mcp-config', '--disable-slash-commands',
    '--no-chrome', '--tools', '', '--permission-mode', 'dontAsk', '--permission-prompts', 'none'
  ];
  if (!validateClaudeConversationId(conversationId)) throw Error('Nieprawidłowy identyfikator rozmowy Claude.');
  args.push(resuming ? '--resume' : '--session-id', conversationId);
  if (model && model !== 'default') args.push('--model', model);
  return new CodexTransport(launch('claude', args, cwd), ({ params }) => onEvent(params), onClose, {
    label: 'Claude Code',
    envelope: (id, method, params) => ({
      type: 'control_request', request_id: String(id), request: { subtype: method, ...params }
    }),
    decode: event => event.type === 'control_response' ? {
      id: Number(event.response?.request_id),
      result: event.response?.response,
      error: event.response?.subtype !== 'success'
    } : { method: 'claude/event', params: event }
  });
}

function initializeClaude(transport) {
  return transport.request('initialize', { hooks: null }, 8_000);
}

class ClaudeChat extends WorkspaceChat {
  constructor({ launch, conversationId, ...options }) {
    super({ ...options, providerId: 'claude' });
    this.launch = launch;
    this.conversationId = conversationId || randomUUID();
    this.resumeConversation = Boolean(conversationId);
    this.requestedModel = this.model;
  }

  async initialize() {
    this.suspended = false;
    try {
      const transport = openClaude(this.cwd, this.requestedModel, event => this.receive(event), reason => {
        if (this.disposed || this.suspended) return;
        const cancelling = this.turn?.cancelling;
        this.finishTurn();
        this.state = 'disconnected';
        this.message = cancelling ? 'Odpowiedź zatrzymana. Kolejna wiadomość rozpocznie nową rozmowę.' : reason;
        this.emit();
      }, this.launch, this.conversationId, this.resumeConversation);
      this.transport = transport;
      const init = await initializeClaude(transport);
      if (transport.closed) throw Error('Połączenie z Claude Code zostało zamknięte.');
      const entry = Array.isArray(init?.models)
        ? init.models.find(item => item?.value === (this.requestedModel || 'default'))
        : null;
      this.model = typeof entry?.resolvedModel === 'string' ? entry.resolvedModel : this.requestedModel;
      if (this.resumeConversation) {
        this.rows.clear();
        for (const row of await readClaudeConversationRows(this.cwd, this.conversationId)) this.addRow(row);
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

  submit(text, attachmentId) {
    this.validateSubmit(text, attachmentId);
    const attachment = this.attachment;
    const turn = this.startTurn(text, attachment);
    const content = this.promptContent(text, attachment);
    const blocks = [{ type: 'text', text: content.text }];
    if (content.image) blocks.push({
      type: 'image', source: { type: 'base64', media_type: 'image/png', data: content.image }
    });
    try {
      this.transport.write({
        type: 'user', session_id: this.conversationId, parent_tool_use_id: null,
        message: { role: 'user', content: blocks }
      });
      this.resumeConversation = true;
      this.attachment = null;
    } catch (error) {
      this.rows.delete(turn.userRowId);
      this.finishTurn();
      this.transport.close();
      throw error;
    } finally { this.emit(); }
  }

  receive(event) {
    if (!this.turn) return;
    if (event.type === 'system' && event.subtype === 'init') {
      if (typeof event.model === 'string') this.model = event.model;
    } else if (event.type === 'stream_event' && event.event?.type === 'content_block_delta') {
      if (event.event.delta?.type === 'text_delta') this.appendResponse('Claude Code', event.event.delta.text);
    } else if (event.type === 'result') {
      if (this.turn.cancelling) {
        this.message = 'Odpowiedź zatrzymana.';
      } else if (event.is_error || event.subtype !== 'success') {
        this.message = 'Claude Code nie ukończył odpowiedzi. Sprawdź konto, model i połączenie.';
      } else if (typeof event.result === 'string') {
        this.addRow({ id: this.turn.responseId, label: 'Claude Code', text: event.result });
      }
      this.finishTurn();
    }
    this.emit();
  }

  cancel() {
    const turn = this.turn;
    if (!turn || turn.cancelling) return;
    turn.cancelling = true;
    clearTimeout(turn.timeout);
    const transport = this.transport;
    turn.timeout = setTimeout(() => transport.close('Claude Code nie potwierdził zatrzymania tury.'), 10_000);
    transport.request('interrupt', {}, 10_000).catch(() => {
      if (this.turn === turn) transport.close();
    });
    this.emit();
  }

  suspend() {
    if (this.turn) throw Error('Czekaj na zakończenie odpowiedzi Claude przed wznowieniem w terminalu.');
    if (!this.resumeConversation) throw Error('Wyślij pierwszą wiadomość, aby zapisać tę rozmowę przed wznowieniem.');
    this.suspended = true;
    this.resumeConversation = true;
    this.state = 'suspended';
    this.transport?.close();
    this.transport = null;
    this.emit();
    return { conversationId: this.conversationId, cwd: this.cwd };
  }

  decide() {
    throw Error('Claude Code w tym czacie działa bez narzędzi.');
  }
}

module.exports = {
  ClaudeChat, openClaude, initializeClaude,
  listConversations: listClaudeConversations,
  resumeCommand: claudeResumeCommand,
  validateConversationId: validateClaudeConversationId
};
