# Plan modernizacji EBARTNET-UI (wg Lomi)

Źródło: konsultacja (2026-12-03), inspiracja `~/Projekty/4-app/lomi` (Tauri/React, Apache-2.0). Decyzja bazowa: zostajemy przy Electron + vanilla JS, bez przepisywania na Tauri/React. Brany jest wzorzec, nie kod. Tron/GRID ma wyglądać 1:1 jak dotąd; nowy motyw to "Signal" (dark/light).

Status na 2026-12-05: Fala 0, 1 i 2.1-2.4 zrobione. Etap 2.5 zaimplementowany. Fala 3 czeka na decyzję Bartka.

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
| 2.5 | Podgląd tekstu tylko do odczytu w CodeMirror 6. Kliknięcie i Enter otwierają trafienie obok terminala. Osobny przycisk kopiuje ścieżkę z numerem linii. | zrobione | `npm run test:project-preview` |

### Build podglądu
`npm run build:editor` generuje `src/renderer/editor.bundle.js`. Bundle jest w repo i ładuje się dopiero po otwarciu podglądu. Electron i web korzystają z tego samego pliku. Podgląd obsługuje zwykłe pliki UTF-8 do 1 MiB. Na Windows katalog wyszukiwania pochodzi z chwili uruchomienia sesji PTY.

### Nie zweryfikowane w Fali 2
- panel Source Control w przeglądarce,
- przerwanie wyszukiwania po 5 s,
- Windows i Linux (wszystko testowane na macOS),
- brak wpisu ⇧⌘F w legendzie skrótów (świadomie: zmieniłby golden Trona).

## Fala 3 - Opcjonalna (~24-34 h, osobna akceptacja)
- MCP server w `main` na bazie `LocalCliBridge` (AF_UNIX `0600`, na Windows loopback + losowy Bearer + `timingSafeEqual`), domyślnie read-only, modal zatwierdzania mutacji per sesja. MCP z zapisem do PTY to zdalne RCE, stąd rygor. (14-20 h)
- Panel przeglądarki na `WebContentsView` (Electron 43 nie ma `BrowserView`, `<webview>` zablokowany w `main.js`), izolowana partycja, detekcja lokalnych portów, tylko Electron (`edexCapabilities.browserPane`). (10-14 h)
- Pierwszy zakres przeglądarki dla Bartka: ręczny podgląd obok terminala, otwarcie adresu z terminala, pole adresu, wstecz/dalej i odświeżanie. Sprawdzić fokus terminala i paletę poleceń nad widokiem strony. Strona ma osobną sesję i nie ma dostępu do IPC aplikacji. Sterowanie przeglądarką przez agenta to osobna decyzja.
- Ocena: wartość jest w Falach 1-2; Fala 3 ma sens tylko jeśli realnie chcesz sterować UI agentami.

### Kierunek do decyzji — czat agentowy i przeglądarka
W menu dodawania karty workspace’u osobne akcje „Nowy czat” i „Nowa przeglądarka”. Proponowany pierwszy scenariusz: rozpocząć rozmowę z lokalnym Codexem w katalogu projektu, zobaczyć jego czynności i prośby o zgodę, otworzyć podgląd aplikacji obok czatu, wrócić do tej samej rozmowy po zmianie karty. Kolejny krok: akcja użytkownika „Udostępnij widok agentowi” dla konkretnej karty. Zakres dostępu i sterowanie stroną wymagają decyzji.

## Dodatkowe pozycje (poza falami)
- [ ] Usunąć dział AI (asystent) z interfejsu EBARTNET-UI (dopisane 2026-12-05, jeszcze nie rozpoczęte; uwaga: `src/main/assistant/*` jest też bazą `LocalCliBridge` dla przyszłego MCP, więc usuwać UI, nie mostek).
  - Usunąć panel, przycisk AI, skrót Mod+3 i akcję z palety. Wydzielić obsługę SETTINGS współdzieloną dziś z panelem. Zachować konfigurację modeli dla terminalowych poleceń `ai` i `search --lms`.
  - Odbiór: sprawdzić w Electronie i trybie web otwieranie FILES, SETTINGS oraz linku HTTPS z terminala; sprawdzić nazwy i statusy agentów PTY. Dostosować testy skrótów i akcji. Golden Trona obejmuje sześć selektorów panelu; uzgodnić ich usunięcie ze wzorca i porównać pozostałe selektory z dotychczasową bazą.
- [ ] Pominięte z Lomi z dobrym zwrotem, do rozważenia później: Notification Inbox/toasty agentów, przenoszenie paneli między kartami + Terminal Overview (`Ctrl+Tab`).
- [ ] Próba lokalnego dyktowania na MacBooku: osobny proces transkrypcji (kandydat do implementacji w Rust), próbki polskich wypowiedzi z terminologią IT, pomiar czasu do wyniku i liczby poprawek. Po ocenie jakości: skrót nagrywania i wstawienie jednoliniowego tekstu do sesji, z której rozpoczęto dyktowanie. Polecenie zatwierdza użytkownik.
- Pomijamy: ThemeEditor, Welcome/Onboarding, i18n, Android, Remote, updater Lomi.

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
