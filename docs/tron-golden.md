# Tron golden (computed style)

`npm run test:tron-golden` porównuje `getComputedStyle` ~50 selektorów HUD i tokeny `:root` z `test/fixtures/tron-computed-style.golden.json`. Dowolna różnica = kod wyjścia 1.

1. Zmiana CSS jest niezamierzona: popraw CSS, nie golden.
2. Zmiana jest świadoma (np. nowy motyw zmienia Trona): `npm run test:tron-golden:update`.
3. Przejrzyj `git diff test/fixtures/` - każda linia to realna zmiana wyglądu - i zacommituj golden razem ze zmianą CSS.
4. Golden zakłada okno 1440x900 (domyślne; nie ustawiaj `EDEX_VISUAL_WIDTH/HEIGHT`) i świeży profil - test sam ustawia tymczasowy `userData`.
5. PNG pominięty celowo: zegar, telemetria, prompt i kursor zmieniają piksele bez zmian w CSS.
