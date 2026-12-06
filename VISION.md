# EBARTNET-UI

EBARTNET-UI łączy rzeczywisty terminal PTY, menedżer plików i telemetrię w jednym oknie. Motyw Tron zachowuje wzorcowy wygląd projektu.

Aplikacja przywraca ostatni stan lewego panelu (FILES, SYS lub zamknięty) i tryb widoku plików.

Na MacBooku otwarcie katalogu w FILES zmienia katalog aktywnego zsh i zachowuje edytowane polecenie. Gdy w terminalu działa program, panel pozwala niezależnie przeglądać pliki.

W motywie Signal każdy panel terminala ma jednakową ramkę 1 px, również po zmianie fokusu.

Kolejne ⌘D otwierają terminal po prawej, na dole po prawej i na dole po lewej. Po zapełnieniu układu 2×2 cykl zaczyna się wewnątrz aktywnego panelu. ⇧⌘W zamyka aktywny panel.

Skrót ⇧⌘B otwiera przeglądarkę bieżącego workspace i ustawia fokus w pasku adresu. Stopka pozostawia miejsce na terminal również po migracji ze starszych wersji z klawiaturą ekranową.

Przeglądarka udostępnia lokalną listę stron startowych wspólną dla workspace’ów. Początkowa lista zawiera Microsoft 365 Admin, a użytkownik może dodawać i usuwać adresy.

Przeglądarka udostępnia pełny ekran z paska oraz z odtwarzacza HTML. Esc przywraca układ paneli. Każdy workspace ma własny trwały profil przeglądarki. Operator może zapisać poświadczenia strony HTTPS w zaszyfrowanym magazynie i uzupełnić je na żądanie. Terminal działa bez dźwięków klawiszy i zakończenia polecenia.

Nagłówek pokazuje pozostały limit tygodniowy OpenCode Go obok Codexa i Antigravity. Szczegóły Go obejmują okno pięciogodzinne, tydzień, miesiąc i terminy odnowienia.

Kontynuacja CLI ↔ czat zachowuje identyfikator rozmowy u dostawcy i jej historię. Lista rozmów dotyczy katalogu aktywnego terminala. Podczas pracy w terminalu czat czeka na zakończenie sesji CLI.

Prywatne wydania na MacBooka mają numer wersji i opis poprawek. Użytkownik wybiera moment instalacji. Instalator zachowuje kopię poprzedniego pakietu, a aplikacja po restarcie pokazuje zmiany jeden raz.

## Sposób pracy

Astra planuje, Sol wykonuje plan, a Astra sprawdza wynik.

## Zadania na Windows

Na MacBooku `eb-task` i widok „Zadania Windows” współdzielą identyfikator zadania, historię i wynik. Skrypt działa na `win11-cti` w Windows PowerShell 5.1 albo PowerShell 7 i może dokończyć pracę po zamknięciu aplikacji. Zadanie czeka na niedostępną VM. Utrata połączenia po wysłaniu skryptu pozostawia wynik do sprawdzenia przez użytkownika.

T3 Code pozostaje w użyciu. Aktywnymi dostawcami są Codex, Antigravity i OpenCode Go. Rozmowy między czatem workspace a terminalem obsługują Codex i Antigravity.

Numer wydania na MacBooka zmieniamy najwyżej raz na 24 godziny od nadania poprzedniego numeru. Poprawki w tym okresie zachowują numer publiczny i zwiększają wewnętrzny numer kompilacji macOS.
