'use strict';

// Menu aplikacji macOS — jedyne miejsce, które „posiada" akceleratory okna.
// Domyślne menu Electrona ma „Close Window" (⌘W) i „Quit" (⌘Q), które zamykają
// całe okno; tu oba klawisze idą dalej:
//   ⌘W → IPC „app:close-terminal": renderer zamyka pojedynczy terminal
//        (z ostrzeżeniem przy pracującym agencie), a okno tylko się ukrywa
//        czerwonym krzyżykiem;
//   ⌘Q przechwytuje lokalny monitor AppKit w native/quit-hold.
// Pozycja 1 podmenu aplikacji jest celowo pusta: installMicrophoneMenu
// wstawia tam „Dostęp do mikrofonu…" (src/main/microphone-access.js).
function installApplicationMenu({ Menu }, { onQuit, onCloseTerminal }) {
  if (process.platform !== 'darwin') return;
  if (typeof onQuit !== 'function' || typeof onCloseTerminal !== 'function') {
    throw new TypeError('installApplicationMenu wymaga onQuit i onCloseTerminal');
  }
  const template = [
    {
      label: 'EBARTNET-UI',
      submenu: [
        { label: 'O EBARTNET-UI', role: 'about' },
        { type: 'separator' },
        { label: 'Usługi', role: 'services' },
        { type: 'separator' },
        { label: 'Ukryj EBARTNET-UI', role: 'hide' },
        { label: 'Ukryj inne', role: 'hideOthers' },
        { label: 'Pokaż wszystkie', role: 'unhide' },
        { type: 'separator' },
        { label: 'Zakończ EBARTNET-UI', click: () => onQuit() }
      ]
    },
    {
      label: 'Plik',
      submenu: [
        // ⌘W jedzie do renderera przez IPC — w menu Electrona nie może być
        // roli 'close', bo domyślnie zamyka całe okno.
        { label: 'Zamknij terminal', accelerator: 'CommandOrCtrl+W', click: () => onCloseTerminal() }
      ]
    },
    {
      label: 'Edycja',
      submenu: [
        { label: 'Cofnij', role: 'undo' },
        { label: 'Ponów', role: 'redo' },
        { type: 'separator' },
        { label: 'Wytnij', role: 'cut' },
        { label: 'Kopiuj', role: 'copy' },
        { label: 'Wklej', role: 'paste' },
        { label: 'Wklej i dopasuj styl', role: 'pasteAndMatchStyle' },
        { label: 'Usuń', role: 'delete' },
        { label: 'Zaznacz wszystko', role: 'selectAll' }
      ]
    },
    {
      label: 'Widok',
      submenu: [
        { label: 'Przeładuj', role: 'reload' },
        { label: 'Wymuś przeładowanie', role: 'forceReload' },
        { label: 'Narzędzia deweloperskie', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Rozmiar rzeczywisty', role: 'resetZoom' },
        { label: 'Powiększ', role: 'zoomIn' },
        { label: 'Pomniejsz', role: 'zoomOut' },
        { type: 'separator' },
        { label: 'Pełny ekran', role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Okno',
      submenu: [
        { label: 'Minimalizuj', role: 'minimize' },
        { label: 'Powiększ', role: 'zoom' },
        { type: 'separator' },
        { label: 'Przenieś wszystko na pierwszy plan', role: 'front' }
      ]
    }
  ];
  // Świadomie bez pozycji „Zamknij okno" — ⌘W należy do zamykania terminala.
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { installApplicationMenu };
