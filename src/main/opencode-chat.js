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

  async configureSession() {
    if (this.requestedModel) await this.setModel(this.requestedModel);
  }

  async setModel(modelId) {
    await this.transport.request('session/set_config_option', {
      sessionId: this.sessionId, configId: 'model', value: modelId
    });
  }
}

module.exports = { OpenCodeChat, openOpenCode };
