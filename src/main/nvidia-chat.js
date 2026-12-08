'use strict';

const { WorkspaceChat } = require('./workspace-chat');

const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NVIDIA_MODEL = 'moonshotai/kimi-k3.1-pro';
const MAX_HISTORY_MESSAGES = 40;

const FEATURED_NVIDIA_MODELS = Object.freeze([
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro' },
  { id: 'moonshotai/kimi-k2-thinking', name: 'Kimi K2 Thinking' },
  { id: 'moonshotai/kimi-k2-instruct', name: 'Kimi K2 Instruct' },
  { id: 'deepseek-ai/deepseek-r1', name: 'DeepSeek R1' },
  { id: 'nvidia/llama-3.3-nemotron-super-49b-v1', name: 'Llama 3.3 Nemotron Super 49B' },
  { id: 'meta/llama-3.3-70b-instruct', name: 'Llama 3.3 70B Instruct' }
]);

function httpErrorMessage(status) {
  if (status === 401 || status === 403) return 'Nieprawidłowy klucz API NVIDIA. Sprawdź go w Ustawieniach.';
  if (status === 404) return 'Wybrany model nie jest dostępny w NVIDIA Build.';
  if (status === 429) return 'Przekroczono limit zapytań NVIDIA API. Spróbuj ponownie za chwilę.';
  if (status >= 500) return `NVIDIA API jest chwilowo niedostępne (HTTP ${status}).`;
  return `Błąd NVIDIA API (HTTP ${status}).`;
}

function buildUserContent(text, images) {
  if (!images.length) return text;
  const parts = [];
  if (text.trim()) parts.push({ type: 'text', text });
  for (const image of images) {
    parts.push({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.data}` } });
  }
  return parts;
}

class NvidiaChat extends WorkspaceChat {
  constructor({
    getApiKey, fetchImpl = globalThis.fetch, baseUrl = NVIDIA_BASE_URL, model = null, ...options
  }) {
    super({ ...options, providerId: 'nvidia', model: model || DEFAULT_NVIDIA_MODEL });
    this.getApiKey = typeof getApiKey === 'function' ? getApiKey : () => '';
    this.fetchImpl = fetchImpl;
    this.baseUrl = String(baseUrl || NVIDIA_BASE_URL).replace(/\/+$/, '');
    this.messages = [];
  }

  apiKey() {
    const value = this.getApiKey();
    return typeof value === 'string' ? value.trim() : '';
  }

  async initialize() {
    if (!this.apiKey()) {
      this.state = 'error';
      this.message = 'Dodaj klucz API NVIDIA w Ustawieniach.';
      this.emit();
      throw Error(this.message);
    }
    this.state = 'ready';
    this.message = '';
    this.emit();
  }

  submit(text, attachmentId = null, effort = null) {
    this.validateSubmit(text, attachmentId, effort);
    const key = this.apiKey();
    if (!key) throw Error('Dodaj klucz API NVIDIA w Ustawieniach.');
    const attachment = this.attachment;
    this.attachment = null;
    const { text: promptText, images } = this.promptContent(text, attachment);
    const userMessage = { role: 'user', content: buildUserContent(promptText, images) };
    const turn = this.startTurn(text, attachment);
    const controller = new AbortController();
    this.transport = {
      close: reason => {
        if (controller.signal.aborted) return;
        turn.abortReason = reason || '';
        controller.abort();
      }
    };
    this.emit();
    this.streamTurn(turn, userMessage, key, controller).catch(() => {});
  }

  async streamTurn(turn, userMessage, apiKey, controller) {
    const reasoningId = turn.responseId + ':reasoning';
    let reasoningText = '';
    let replyText = '';
    try {
      const payload = {
        model: this.model || DEFAULT_NVIDIA_MODEL,
        messages: [...this.messages, userMessage],
        stream: true
      };
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      if (!response.ok) {
        this.message = httpErrorMessage(response.status);
        return;
      }

      const contentType = response.headers?.get?.('content-type') || '';
      if (contentType.includes('application/json') || !response.body?.getReader) {
        const data = await response.json();
        const message = data?.choices?.[0]?.message;
        if (typeof message?.reasoning_content === 'string' && message.reasoning_content) {
          this.addRow({
            id: reasoningId, role: 'activity', label: 'Rozumowanie', status: 'completed', text: message.reasoning_content
          });
        }
        if (typeof message?.content === 'string' && message.content) {
          replyText = message.content;
          this.appendResponse('NVIDIA', replyText);
        }
      } else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        const handleLine = rawLine => {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) return false;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') return data === '[DONE]';
          let parsed;
          try { parsed = JSON.parse(data); } catch { return false; }
          const delta = parsed?.choices?.[0]?.delta;
          if (!delta || typeof delta !== 'object') return false;
          if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
            reasoningText += delta.reasoning_content;
            this.addRow({
              id: reasoningId, role: 'activity', label: 'Rozumowanie', status: 'inProgress', text: reasoningText
            });
            this.emit();
          }
          if (typeof delta.content === 'string' && delta.content) {
            if (reasoningText && this.rows.get(reasoningId)?.status === 'inProgress') {
              this.addRow({
                id: reasoningId, role: 'activity', label: 'Rozumowanie', status: 'completed', text: reasoningText
              });
            }
            replyText += delta.content;
            this.appendResponse('NVIDIA', delta.content);
            this.emit();
          }
          return false;
        };

        let doneReading = false;
        while (!doneReading) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            if (handleLine(line)) { doneReading = true; break; }
          }
        }
        if (!doneReading && buffer.trim()) handleLine(buffer);
      }

      if (reasoningText && this.rows.get(reasoningId)?.status === 'inProgress') {
        this.addRow({
          id: reasoningId, role: 'activity', label: 'Rozumowanie', status: 'completed', text: reasoningText
        });
      }
      if (!replyText && !this.message) {
        this.message = 'Model nie zwrócił odpowiedzi.';
      } else if (replyText) {
        this.messages.push(userMessage, { role: 'assistant', content: replyText });
        if (this.messages.length > MAX_HISTORY_MESSAGES) {
          this.messages = this.messages.slice(-MAX_HISTORY_MESSAGES);
        }
      }
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        this.message = turn.abortReason || 'Wypowiedź została zatrzymana.';
      } else {
        this.message = 'Nie udało się połączyć z NVIDIA API.';
      }
      if (reasoningText && this.rows.get(reasoningId)?.status === 'inProgress') {
        this.addRow({
          id: reasoningId, role: 'activity', label: 'Rozumowanie', status: 'interrupted', text: reasoningText
        });
      }
    } finally {
      if (this.turn === turn) {
        this.transport = null;
        this.finishTurn();
        this.emit();
      }
    }
  }

  cancel() {
    if (!this.turn) return;
    this.turn.cancelling = true;
    this.transport?.close('Wypowiedź została zatrzymana.');
    this.emit();
  }

  decide() {
    // NVIDIA HTTP API nie używa lokalnych zatwierdzeń narzędzi.
  }
}

module.exports = {
  NvidiaChat,
  NVIDIA_BASE_URL,
  DEFAULT_NVIDIA_MODEL,
  FEATURED_NVIDIA_MODELS
};
