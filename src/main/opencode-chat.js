'use strict';

const { CodexTransport } = require('./codex-transport');
const { AgyChat } = require('./agy-chat');
const { launchCli } = require('./local-agent-process');

function openOpenCode(cwd, onMessage, onClose, launch = launchCli) {
  return new CodexTransport(launch('opencode', ['acp'], cwd), onMessage, onClose, {
    label: 'OpenCode CLI',
    envelope: (id, method, params) => ({ jsonrpc: '2.0', id, method, params })
  });
}

// Czat OpenCode przez ACP (opencode acp): ten sam protokół co Antigravity,
// inna konfiguracja sesji — model ustawiany przez session/set_config_option,
// bez sztywnego trybu plan.
class OpenCodeChat extends AgyChat {
  constructor(options) {
    super({ ...options, providerId: 'opencode', agentName: 'OpenCode' });
  }

  openTransport(onMessage, onClose) {
    return openOpenCode(this.cwd, onMessage, onClose, this.launch);
  }

  async configureSession(session) {
    this.readEffort(session);
    if (this.requestedModel) await this.setModel(this.requestedModel);
  }

  async setModel(modelId) {
    const result = await this.transport.request('session/set_config_option', {
      sessionId: this.sessionId, configId: 'model', value: modelId
    });
    this.readEffort(result);
  }

  readEffort(result) {
    const field = result?.configOptions?.find(item => item.category === 'thought_level' || item.id === 'effort');
    this.effortField = field?.type === 'select' ? field : null;
    this.efforts = (this.effortField?.options || []).flatMap(group => group.options || group)
      .filter(option => typeof option.value === 'string').map(option => ({ id: option.value }));
    this.defaultEffort = this.efforts.some(item => item.id === 'default') ? 'default' : field?.currentValue;
    this.currentEffort = field?.currentValue;
  }

  snapshot(includePreview = false) {
    return { ...super.snapshot(includePreview), efforts: (this.efforts || []).filter(item => item.id !== 'default') };
  }

  async applyEffort(effort) {
    const value = effort || this.defaultEffort;
    if (!value || value === this.currentEffort) return;
    if (!this.efforts?.some(item => item.id === value)) throw Error('Ten model nie obsługuje wybranego poziomu rozumowania.');
    await this.transport.request('session/set_config_option', {
      sessionId: this.sessionId, configId: this.effortField.id, value
    });
    this.currentEffort = value;
  }
}

module.exports = { OpenCodeChat, openOpenCode };
