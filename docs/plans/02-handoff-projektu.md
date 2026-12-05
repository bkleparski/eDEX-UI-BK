# Handoff projektu EBARTNET-UI (stan 2026-12-05)

Repo: `/Users/bartek/Projekty/4-app/eDEX-UI-BK` (remote `origin` = `bkleparski/eDEX-UI-BK`, v0.4.1). Docelowo praca przenosi się na `win11-cti` (patrz `03-przenosiny-win11-cti.md`). Plan: `01-plan-modernizacji.md`.

## Gałęzie
- `feat/fala-2` HEAD `95c5343` (+ commit z tymi dokumentami): Fala 2.0-2.4, NIE zmergowana.
- `feat/hermes-poc` `9b57181` = Fala 0+1 (fast-forward), 26 commitów przed `origin`, nie wypchnięte.
- `feat/modernizacja` `9b57181` (to samo co hermes-poc).
- Merge `feat/fala-2` -> `feat/hermes-poc` czeka na zgodę Bartka (po przeglądzie Fali 2 w apce).

## Czym jest
Electron 43 + node-pty + xterm.js (WebGL), vanilla JS bez bundlera, osobny tryb web (`src/server/index.js`, WebSocket). Tron/GRID HUD + nowy motyw Signal.

## Bramki (uruchamiać z katalogu repo)
```
TMPDIR=/tmp npm run lint                       # oczekiwane 0
TMPDIR=/tmp npm test                           # lint + unit, oczekiwane 220/220
env -u ELECTRON_RUN_AS_NODE TMPDIR=/tmp npm run test:tron-golden   # PASS, bez :update
env -u ELECTRON_RUN_AS_NODE TMPDIR=/tmp npm run test:smoke
env -u ELECTRON_RUN_AS_NODE TMPDIR=/tmp npm run test:panes
env -u ELECTRON_RUN_AS_NODE TMPDIR=/tmp npm run test:shortcuts
```
`env -u ELECTRON_RUN_AS_NODE` i `TMPDIR=/tmp` dotyczą środowiska T3 na macOS (długi TMPDIR psuje gniazda). Na Windows pomijać. Stan po `95c5343`: wszystko zielone.

## Zasady pracy (Bartek)
- Odpowiedzi po polsku, zwięźle. Commity po polsku, bez atrybucji AI. Nigdy nie commitować `graphify-out/`.
- Nie zmieniać wyglądu Trona. `test:tron-golden:update` tylko po decyzji Bartka.
- Nie używać modeli Fable (brak licencji).
- Operacje mutujące (merge, push, zmiany na serwerach) wymagają potwierdzenia.
- Nowe ficzery jako izolowane IIFE `window.<feature>Api`; logika w `src/main/*` jako czysty Node; nowe IPC odbić w `preload.js`, `web-preload.js`, `server/index.js`.

## Mapa kodu Fali 2
- Workspaces: `src/renderer/workspace-session.js`, `tabs.js`, akcje w `command-palette.js`/`actions.js`.
- Limit PTY 24: stała w `src/main.js`, `src/server/index.js`, `src/renderer/tabs.js`, `src/renderer/workspace-session.js` (test pilnuje równości).
- Source Control: `src/main/git-status.js`, `src/renderer/source-control.js`, IPC `git:status`, `git:diff`.
- Scheduler metadanych: `src/main/metadata-scheduler.js`.
- Szukanie: `src/main/project-search.js` (`defaultRgCommand`, rg `--json`, fallback `git grep`), `src/renderer/project-search.js`, ⇧⌘F, IPC `search:project`, `search:cancel`.
- Statusy/nazwy agentów: `src/renderer/agent-status.js`, `agent-names.js`.
- Motyw: `theme-tokens.css`, `theme-signal.css`, `theme.js`.

## Lekcje i pułapki
- Białe panele z "sad face" przy 24 sesjach = utrata kontekstów WebGL (fix `ef3e327`).
- Flaky `test:panes` = wolny start `zsh -l` przy 24 powłokach (2,8 s); test czeka do 40 s. Nie obchodzić pustym `ZDOTDIR`.
- Żółty na białym w Signal light pochodzi z 256-color/truecolor, nie z palety ANSI; stąd `minimumContrastRatio` 4.5 tylko dla Signal.
- Nazwa karty Codex: funkcja `codex()` w `.zshrc` Bartka robi `sh /usr/bin/command`; rozpoznawanie przez `/usr/bin/command` w `9b57181`.
- Hook blokuje `curl | python`; nie obchodzić, użyć innego narzędzia.
- Delegacje T3: `delegate_task` bez `projectId` (pracuje w repo, jeden piszący agent naraz). Opus bywa faktycznie uruchamiany jako Sonnet. Limity: antigravity carbon do ~2026-12-08, codex astra reset 2026-12-04 23:33 (już po resecie, sprawdzić).

## Otwarte sprawy
1. Decyzja o 2.5 (CodeMirror + esbuild), patrz plan.
2. Merge `feat/fala-2` do `feat/hermes-poc` po przeglądzie.
3. Usunięcie działu AI z UI (dopisane 2026-12-05).
4. Do zgłoszenia: Windows nie persystuje cwd; ścisłe modyfikatory skrótów (warianty typu ⇧⌘F nie działają już "przypadkiem"); notatki w `wiedza/` wskazują stary katalog `4-web` (jest `4-app`); wzorce agentów poza Claude/Codex/Agy/Pi tylko w testach.
5. Fala 3 (MCP, WebContentsView) tylko po osobnej akceptacji.
6. Przenosiny na win11-cti: Node 22 brak, patrz `03-przenosiny-win11-cti.md`.

## Wznowienie w nowej sesji
`cd eDEX-UI-BK && git checkout feat/fala-2 && git log --oneline -5`, przeczytaj ten plik i `01-plan-modernizacji.md`, uruchom bramki, zapytaj Bartka o punkt 1 z "Otwarte sprawy".
