# Przenosiny projektu na win11-cti

Cel: pracować nad EBARTNET-UI na zdalnym Windows 11 (`win11-cti`). Stan sprawdzony 2026-12-05 przez `ssh win11-cti`.

## Co jest na win11-cti
- SSH działa (BatchMode OK), Windows 11 10.0.26300.
- git 2.56.1: jest. ripgrep 16.0.0 (winget): jest. Python 3.12: jest.
- **Node.js: brak** (`node` not recognized). Wymagane `>=22`.
- Nie sprawdzono: Visual Studio Build Tools (kompilacja node-pty), miejsce na dysku, GUI/sesja interaktywna (Electron wymaga pulpitu; przez czyste SSH zadziała tylko tryb web i testy unit).

## Plan (kroki, każdy osobno do potwierdzenia przez Bartka)
1. Kod: `git bundle` zamiast pushu na GitHub (nic nie wychodzi na zewnątrz).
   - Mac: `cd ~/Projekty/4-app/eDEX-UI-BK && git bundle create /tmp/edex.bundle --all`
   - `scp /tmp/edex.bundle win11-cti:C:/Users/<user>/edex.bundle`
   - win11-cti: `git clone edex.bundle eDEX-UI-BK && cd eDEX-UI-BK && git checkout feat/fala-2`
   - Alternatywa: push `feat/fala-2` do GitHub (`bkleparski/eDEX-UI-BK`) - wymaga zgody, bo to publikacja.
2. Node 22 LTS: `winget install OpenJS.NodeJS.LTS` (sprawdź `node -v` >= 22).
3. Toolchain natywny: `winget install Microsoft.VisualStudio.2022.BuildTools` z workloadem C++ (tylko jeśli `node-pty` nie ma prebuildu dla Electron 43).
4. `npm ci` (postinstall robi `electron install.js` + `electron-builder install-app-deps`).
5. Bramki bez GUI: `npm run lint`, `npm run test:unit` (oczekiwane lint 0, unit 220/220; część testów zakłada macOS/zsh, awarie na Windows to osobny temat, nie regresja).
6. GUI (jeśli jest pulpit): `npm start`, potem `test:tron-golden`, `test:smoke`, `test:panes`, `test:shortcuts`. Golden Trona był generowany na macOS: różnice w renderze fontów na Windows mogą dać FAIL, nie robić `:update` bez decyzji Bartka.
7. Tryb web (działa przez SSH): `npm run web` i dostęp z Maca przez tunel `ssh -L`. Ten tryb ma auth, patrz `src/server/index.js`.

## Znane różnice Windows
- cwd sesji nie jest persystowany (świadomy kompromis; ConPTY nie ma socketu Unix dla OSC 7).
- Powiadomienie "komenda skończona" bez dźwięku na Windows.
- `rg` znajdowany po PATH; fallbacki ścieżek w `project-search.js` są pod macOS/Linux (`/opt/homebrew/bin/rg` itd.), na Windows ratuje PATH (rg z winget jest w PATH).
- Skróty: `Ctrl` zamiast `⌘`.
- Test `panes-test` zakłada powłokę z `sleep`; na Windows zweryfikować osobno.

## Uwagi organizacyjne
- `~/Projekty` synchronizuje się Syncthingiem z `coding` bez `.git`. Repo ma `.git` lokalnie na Macu; nie liczyć na sync `.git`. Na win11-cti repo ma być osobnym klonem; źródłem prawdy gałęzi jest bundle/GitHub, nie Syncthing.
- Nie przenosić: `node_modules` (487 MB), `dist` (1,3 GB), `graphify-out/`, `session-logs/` (ignorowane przez git; handoffy są w Hubie).
- Sekrety: nic nie ma w repo. Klucze providerów asystenta są w config store aplikacji na Macu, nie przenosimy ich bez decyzji Bartka (`bws`).
- Delegacje agentów (T3) na win11-cti: tylko jeśli tam jest T3/Claude Code; reguły routingu w globalnym `CLAUDE.md` bez zmian.
