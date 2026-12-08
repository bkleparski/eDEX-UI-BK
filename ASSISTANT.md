# Polecenia AI w terminalu EBARTNET-UI

Modele dla poleceń terminalowych wybierasz w SETTINGS.

## Terminal

```text
ai <prompt>             Ollama
ai --lms <prompt>       LM Studio
search <query>          Brave Search + Ollama
search --lms <query>    Brave Search + LM Studio
```

Terminal nie ma dostępu do providerów chmurowych. Komendy komunikują się z main process przez chroniony Unix socket; odpowiedzi są oczyszczane z sekwencji ANSI i znaków sterujących.

## Testy

```text
npm run test:unit
npm run test:providers:local
npm run test:cli:local
npm run test:providers:cloud
npm run test:smoke
npm run test:visual
npm run dist
```

`test:providers:cloud` wymaga `OPENROUTER_API_KEY` i `OPENCODE_GO_API_KEY` wyłącznie w środowisku procesu. Żaden skrypt testowy nie zawiera ani nie zapisuje kluczy.
