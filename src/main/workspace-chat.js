'use strict';

const { randomUUID } = require('node:crypto');

const MAX_ROWS = 150;
const MAX_DETAIL = 12_000;

class WorkspaceChat {
  constructor({ cwd, publish, chatId = 'default', providerId, model = null }) {
    Object.assign(this, { cwd, publish, chatId, providerId, model });
    this.rows = new Map();
    this.previousRows = [];
    this.approvals = new Map();
    this.state = 'disconnected';
    this.turn = null;
    this.attachment = null;
    this.disposed = false;
  }

  transcript() {
    const rows = [...this.rows.values()];
    return this.previousRows.concat(this.rowPrefix
      ? rows.map(row => ({ ...row, id: this.rowPrefix + row.id }))
      : rows).slice(-MAX_ROWS);
  }

  inheritTranscript(previous) {
    this.previousRows = previous.transcript();
    // Provider item IDs are scoped to a session and may be reused after a switch.
    this.rowPrefix = randomUUID() + ':';
    if (this.previousRows.length) this.message = 'Kolejna wiadomość rozpocznie nową sesję modelu.';
  }

  snapshot(includePreview = false) {
    const attachment = this.attachment;
    return {
      chatId: this.chatId, providerId: this.providerId, model: this.model,
      cwd: this.cwd, conversationId: this.conversationId || this.threadId || null,
      state: this.state, message: this.message || '', busy: Boolean(this.turn),
      cancelling: Boolean(this.turn?.cancelling), rows: this.transcript(),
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
    this.rows.set(row.id, { ...row, text: typeof row.text === 'string' ? row.text.slice(0, MAX_DETAIL) : '' });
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

  attach({ png, url, preview }) {
    if (this.disposed) throw Error('Czat został zamknięty.');
    this.attachment = { id: randomUUID(), png, url, preview };
    this.emit();
  }

  removeAttachment(id) {
    if (this.attachment?.id === id) this.attachment = null;
    this.emit();
  }

  validateSubmit(text, attachmentId = null) {
    if (this.disposed || this.state !== 'ready' || this.turn) throw Error('Czat jest zajęty lub rozłączony.');
    if (typeof text !== 'string' || text.length > MAX_DETAIL || (!text.trim() && !attachmentId)) {
      throw Error('Wpisz wiadomość (maks. 12 000 znaków) lub dołącz zrzut.');
    }
    if ((this.attachment?.id || null) !== attachmentId) throw Error('Załącznik uległ zmianie. Sprawdź podgląd.');
  }

  startTurn(text, attachment) {
    this.turn = { userRowId: randomUUID(), responseId: randomUUID(), cancelling: false };
    this.addRow({ id: this.turn.userRowId, label: 'Ty', text, attachmentId: attachment?.id, url: attachment?.url });
    this.message = '';
    this.turn.timeout = setTimeout(() => this.transport.close('Przekroczono czas oczekiwania na odpowiedź.'), 600_000);
    return this.turn;
  }

  promptContent(text, attachment) {
    return attachment
      ? { text: text + '\n\nAdres widoczny na zrzucie: ' + attachment.url, image: attachment.png.toString('base64') }
      : { text };
  }

  appendResponse(label, chunk) {
    if (typeof chunk !== 'string') return;
    const id = this.turn.responseId;
    this.addRow({ id, label, text: (this.rows.get(id)?.text || '') + chunk });
  }

  finishTurn() {
    clearTimeout(this.turn?.timeout);
    this.turn = null;
    this.approvals.clear();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.publishTimer);
    this.finishTurn();
    this.attachment = null;
    this.transport?.close();
  }
}

module.exports = { WorkspaceChat, MAX_DETAIL };
