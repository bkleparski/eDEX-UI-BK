'use strict';

// Wspólne okno potwierdzenia destrukcyjnych akcji — wzór ostrzeżenia
// „Zamknąć działające procesy?": pytanie + „Anuluj" / „Zamknij mimo to".
// Używane przez terminal-panes.js (zamykanie terminala). Zwraca Promise<true> tylko dla świadomej zgody.
(() => {
  function show({ title, message, confirmLabel = 'Zamknij mimo to' } = {}) {
    const dialog = document.getElementById('confirmDialog');
    const confirmButton = dialog.querySelector('.confirm-dialog-danger');
    dialog.querySelector('.confirm-dialog-title').textContent = title || 'Potwierdź';
    dialog.querySelector('.confirm-dialog-message').textContent = message || '';
    confirmButton.textContent = confirmLabel;
    dialog.returnValue = 'cancel';
    dialog.showModal();
    confirmButton.focus();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    });
  }

  window.confirmDialogApi = Object.freeze({ show });
})();
