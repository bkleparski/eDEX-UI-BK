'use strict';

// Small glue between ConfigStore and ProviderRegistry: register the
// cloud providers with whatever API key the store currently holds, and
// check required credentials before the settings UI queries a provider.
// Shared by Electron and web mode.

const { PROVIDER_IDS } = require('./contracts');
const { OpenCodeGoProvider } = require('./opencode-go-provider');
const { HermesProvider } = require('./hermes-provider');
const { OpenRouterProvider } = require('./openrouter-provider');

function configureCloudProviders(configStore, providerRegistry) {
  const config = configStore.get();
  providerRegistry.register(new OpenRouterProvider({ apiKey: config.secrets.openRouterApiKey }));
  providerRegistry.register(new OpenCodeGoProvider({ apiKey: config.secrets.openCodeGoApiKey }));
  providerRegistry.register(new HermesProvider({ hermesUrl: config.endpoints?.hermesUrl || '', apiKey: config.secrets.hermesApiKey }));
  return config;
}

function requireConfiguredCloudProvider(provider, config) {
  if (provider === PROVIDER_IDS.HERMES && (!config.endpoints?.hermesUrl || !config.secrets.hermesApiKey)) {
    throw new Error('Hermes URL and API key are required.');
  }
  if (provider === PROVIDER_IDS.OPENROUTER && !config.secrets.openRouterApiKey) {
    throw new Error('OpenRouter API key is not configured.');
  }
  if (provider === PROVIDER_IDS.OPENCODE_GO && !config.secrets.openCodeGoApiKey) {
    throw new Error('OpenCode Go API key is not configured.');
  }
}

module.exports = { configureCloudProviders, requireConfiguredCloudProvider };
