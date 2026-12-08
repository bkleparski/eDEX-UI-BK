'use strict';

// Native consent also supports audio tools launched inside our terminal.
// This does not grant media access to the renderer or start a recording.
function installMicrophoneMenu({ Menu, MenuItem, systemPreferences, dialog, shell }) {
  if (process.platform !== 'darwin') return;
  const menu = Menu.getApplicationMenu();
  const appMenu = menu?.items[0]?.submenu;
  if (!appMenu) return;
  let pending = false;
  appMenu.insert(1, new MenuItem({
    label: 'Dostęp do mikrofonu…',
    click: async () => {
      if (pending) return;
      pending = true;
      try {
        let status = systemPreferences.getMediaAccessStatus('microphone');
        if (status === 'not-determined') {
          await systemPreferences.askForMediaAccess('microphone');
          status = systemPreferences.getMediaAccessStatus('microphone');
        }
        if (status === 'granted') {
          await dialog.showMessageBox({ type: 'info', message: 'Mikrofon jest dostępny.',
            detail: 'Uruchom ponownie funkcję głosową w programie korzystającym z mikrofonu. Sama zgoda nie uruchamia nagrywania.' });
        } else {
          const { response } = await dialog.showMessageBox({ type: 'info',
            message: 'Dostęp do mikrofonu nie został przyznany.',
            detail: 'Sprawdź EBARTNET-UI w Ustawieniach systemowych → Prywatność i ochrona → Mikrofon. Po zmianie zgody może być wymagane ponowne uruchomienie aplikacji.',
            buttons: ['Otwórz ustawienia', 'Zamknij'], cancelId: 1 });
          if (response === 0) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
        }
      } catch {
        dialog.showErrorBox('Dostęp do mikrofonu', 'Nie udało się sprawdzić lub uzyskać zgody macOS. Sprawdź ustawienia prywatności systemu.');
      } finally {
        pending = false;
      }
    }
  }));
  Menu.setApplicationMenu(menu);
}

module.exports = { installMicrophoneMenu };
