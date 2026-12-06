'use strict';
/* global location, document, HTMLTextAreaElement, HTMLInputElement */

const { randomUUID } = require('node:crypto');
const terminals = new Map();

function registerTerminal(owner, id) {
  const token = randomUUID();
  terminals.set(token, { owner, id, grant: null });
  return token;
}

function unregisterTerminal(token) {
  const browser = terminals.get(token)?.grant?.browser;
  terminals.delete(token);
  if (browser && !browser.contents.isDestroyed()) browser.update();
}

function setBrowserGrant(owner, id, browser, expectedOrigin, expectedGrantedTerminal = '') {
  const terminal = [...terminals.values()].find(item => item.owner === owner && item.id === id);
  if (!terminal) throw Error('Wybierz aktywny terminal CLI.');
  if (typeof expectedOrigin !== 'string' || !expectedOrigin) throw Error('Brak potwierdzonego origin strony.');
  const url = new URL(browser.contents.getURL());
  if (url.origin !== expectedOrigin) throw Error('Strona zmieniła origin. Potwierdź dostęp ponownie.');
  const currentGrantId = grantedTerminal(browser);
  if (expectedGrantedTerminal) {
    if (currentGrantId !== expectedGrantedTerminal || id !== expectedGrantedTerminal) {
      throw Error('Stan udostępnienia zmienił się. Odśwież widok i spróbuj ponownie.');
    }
    revokeBrowser(browser);
    browser.update();
    return { granted: false, terminal: id, origin: url.origin };
  }
  if (currentGrantId) throw Error('Stan udostępnienia zmienił się. Odśwież widok i spróbuj ponownie.');
  if (!browser.visible || url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw Error('Najpierw otwórz stronę HTTPS i zaloguj się ręcznie.');
  }
  const previous = terminal.grant;
  terminal.grant = { browser, origin: url.origin };
  previous?.browser.update();
  browser.update();
  return { granted: true, terminal: id, origin: url.origin };
}

function revokeBrowser(browser) {
  for (const terminal of terminals.values()) {
    if (terminal.grant?.browser === browser) terminal.grant = null;
  }
}

function grantedTerminal(browser) {
  return [...terminals.values()].find(item => item.grant?.browser === browser)?.id || '';
}

// This function runs in a separate JavaScript world in the top-level document.
function pageAction(origin, action, selector, value) {
  if (location.origin !== origin) throw Error('Zmieniono stronę.');
  if (document.querySelector('input[type=password],input[autocomplete=one-time-code]')) {
    throw Error('Logowanie i MFA wykonuje operator.');
  }
  const controls = 'a,button,input,textarea,select,[role=button],[role=link]';
  const visible = el => el.getClientRects().length > 0;
  const label = el => (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.name || '').trim().slice(0, 100);
  if (action === 'read') {
    return { title: document.title, text: document.body.innerText.slice(0, 32000),
      controls: [...document.querySelectorAll(controls)].filter(visible).slice(0, 200).map(el => ({
        tag: el.localName, id: el.id, name: el.getAttribute('name'), label: label(el)
      })) };
  }
  const matches = [...document.querySelectorAll(selector)].filter(visible);
  if (matches.length !== 1) throw Error('Selektor musi wskazywać jeden widoczny element.');
  const el = matches[0];
  if (action === 'click') { el.click(); return 'OK'; }
  if (action === 'fill' && el.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=email]')) {
    const proto = el.localName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'OK';
  }
  throw Error('Nieobsługiwana operacja lub pole.');
}

async function browserCommand(token, args) {
  const terminal = terminals.get(token);
  const grant = terminal?.grant;
  if (!grant || !grant.browser.visible) throw Error('Brak dostępu. W widocznej przeglądarce wybierz Udostępnij CLI.');
  const [action, selector, value] = args;
  if (!['read', 'click', 'fill'].includes(action) || args.some(arg => typeof arg !== 'string')) throw Error('Nieprawidłowe polecenie.');
  const parameters = [grant.origin, action, selector || '', value || ''].map(arg => JSON.stringify(arg)).join(',');
  const result = await grant.browser.contents.executeJavaScriptInIsolatedWorld(1001, [{
    code: '(' + pageAction.toString() + ')(' + parameters + ')'
  }]);
  if (terminal.grant !== grant) throw Error('Dostęp cofnięty.');
  return result;
}

module.exports = { registerTerminal, unregisterTerminal, setBrowserGrant, revokeBrowser, grantedTerminal, browserCommand };
