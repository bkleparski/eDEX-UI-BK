# Plan modernizacji EBARTNET-UI (wg Lomi)

Źródło: konsultacja (2026-12-03), inspiracja `~/Projekty/4-app/lomi` (Tauri/React, Apache-2.0). Decyzja bazowa: zostajemy przy Electron + vanilla JS, bez przepisywania na Tauri/React. Brany jest wzorzec, nie kod. Tron/GRID ma wyglądać 1:1 jak dotąd; nowy motyw to "Signal" (dark/light).

Status na 2026-12-05: Fala 0, 1 i 2.1-2.4 zrobione. Zostają 2.5 oraz Fala 3 (każda po osobnej akceptacji Bartka).

## Fala 0 - Bezpiecznik (ZROBIONA)
- Golden Trona: snapshot `getComputedStyle` 55 selektorów x 21 właściwości + opcje xterm (`src/main/e2e/tron-golden.js`, `test/fixtures/tron-computed-style.golden.json`, `docs/tron-golden.md`).
- Rejestr akcji i skrótów `actions.js`, store kart `tabs.js` (wydzielone z `renderer.js`).
- Poprawki: wyścig startu PTY, recykling numerów sesji 1..99, OSC 7 nie steruje persystowanym cwd (tylko cwd z procesu PTY).

## Fala 1 - Ergonomia, agenci, styl (ZROBIONA)
1. Paleta komend `⇧⌘P` (`⌘K` zajęty przez czyszczenie scrollbacku).
2. Statusy agentów CLI (OSC 9;4 / 9 / 777 / 7501 + tytuł), nazwy agentów na kartach (Claude, Codex, Agy, Pi, opencode) z procesu pierwszoplanowego; wrapper `/usr/bin/command` na macOS obsłużony.
3. Tokeny semantyczne CSS (27), motyw Signal dark/light (`theme-signal.css`, `data-theme-style`, `data-theme-mode`, `data-fx-*`), fonty Mona Sans + Geist Mono (OFL), `minimumContrastRatio` 4.5 tylko dla Signal, `backgroundColor` okna z zapisu.
4. Przycisk × na karcie, PTY env bez `npm_*`.

## Fala 2 - Workflow projektowy (branch `feat/fala-2`)
| Krok | Zakres | Status | Commity |
|---|---|---|---|
| 2.0 | Limit PTY 8 -> 24 (stała w `main.js`, `server/index.js`, `tabs.js`, `workspace-session.js` + test równości) | zrobione | `0b9d805` |
| 2.1 | Workspaces: model, migracja v1 -> v2, akcje w palecie, e2e; chip workspace tylko gdy >= 2 | zrobione | `d32d22a` `bb92ddf` `44a3c99` |
| 2.1b | WebGL tylko dla widocznych paneli (max 8) - naprawa białych paneli przy 24 sesjach | zrobione | `ef3e327` |
| 2.2 | Source Control read-only (status + diff, IPC `git:status`, `git:diff`) | zrobione | `2dfcf27` |
| 2.3 | Scheduler metadanych (aktywna sesja co tik, tło round-robin, batch 4, współbieżność 4, >= 3 s) | zrobione | `52cc141` |
| 2.4 | Szukanie w projekcie (rg `--json`, fallback `git grep`), panel `⇧⌘F`, Enter kopiuje `ścieżka:linia`; rg także poza PATH | zrobione | `15ca0e5` `dbe13c9` `95c5343` |
| 2.5 | Edytor plików CodeMirror 6 przez esbuild (1 bundle), podgląd Markdown/obrazu, skok do `plik:linia` z wyszukiwania | CZEKA NA DECYZJĘ | - |

### Decyzja do 2.5 (build step)
Aplikacja nie ma bundlera. CodeMirror 6 to ESM, więc potrzebny esbuild.
1. Bundel w repo (rekomendacja): esbuild jako devDependency, gotowy `editor.bundle.js` commitowany; `npm start` bez zmian.
2. Build w `prestart`: zawsze świeży bundel, ale każdy start i tryb web wymaga esbuilda.
3. Bez edytora na razie.
Dodatkowo do rozstrzygnięcia: zapis pliku czy tylko podgląd.

### Nie zweryfikowane w Fali 2
- interfejs web w przeglądarce (panele Source Control i wyszukiwania, handler działa po WebSocket),
- przerwanie wyszukiwania po 5 s,
- Windows i Linux (wszystko testowane na macOS),
- brak wpisu ⇧⌘F w legendzie skrótów (świadomie: zmieniłby golden Trona).

## Fala 3 - Opcjonalna (~24-34 h, osobna akceptacja)
- MCP server w `main` na bazie `LocalCliBridge` (AF_UNIX `0600`, na Windows loopback + losowy Bearer + `timingSafeEqual`), domyślnie read-only, modal zatwierdzania mutacji per sesja. MCP z zapisem do PTY to zdalne RCE, stąd rygor. (14-20 h)
- Panel przeglądarki na `WebContentsView` (Electron 43 nie ma `BrowserView`, `<webview>` zablokowany w `main.js`), izolowana partycja, detekcja lokalnych portów, tylko Electron (`edexCapabilities.browserPane`). (10-14 h)
- Ocena: wartość jest w Falach 1-2; Fala 3 ma sens tylko jeśli realnie chcesz sterować UI agentami.

## Dodatkowe pozycje (poza falami)
- [ ] Usunąć dział AI (asystent) z interfejsu EBARTNET-UI (dopisane 2026-12-05, jeszcze nie rozpoczęte; uwaga: `src/main/assistant/*` jest też bazą `LocalCliBridge` dla przyszłego MCP, więc usuwać UI, nie mostek).
- [ ] Pominięte z Lomi z dobrym zwrotem, do rozważenia później: Notification Inbox/toasty agentów, przenoszenie paneli między kartami + Terminal Overview (`Ctrl+Tab`).
- Pomijamy: ThemeEditor, Welcome/Onboarding, i18n, Android, Remote, STT, updater Lomi.

## Ryzyka (z konsultacji)
1. P0 regresja Trona: bramka `test:tron-golden`; nigdy `:update` bez decyzji Bartka.
2. P0 monolity globalnego scope (`renderer.js`, `file-browser.js`, ręczna lista globali w `eslint.config.js`): nowe ficzery jako izolowane IIFE `window.<feature>Api`.
3. P1 dryf trybu web: każde IPC odbić w `preload.js`, `web-preload.js`, `server/index.js`; logika jako czysty Node w `src/main/*`.
4. P1 bezpieczeństwo IPC/git: `execFile('git', args)`, walidacja ścieżek w obrębie workspace'u.
5. P2 limit WebGL: lazy addon na widocznych panelach (zrobione w `ef3e327`).

## Licencja
- Wzorce, architektura, pojedyncze hexy: bez obowiązków. Nie używać nazwy "Lomi" jako marki (motyw = `Signal`).
- Kopiowanie plików z Lomi (Apache-2.0) wymagałoby zachowania licencji i adnotacji zmian (`THIRD_PARTY_LICENSES.md`); dotąd nie kopiowano.
- Fonty Mona Sans i Geist Mono: SIL OFL 1.1, pliki `OFL-*.txt` w `src/renderer/assets/fonts/`.
