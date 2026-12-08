'use strict';
/* global location, document, HTMLTextAreaElement, HTMLInputElement, HTMLSelectElement */

const { randomUUID } = require('node:crypto');
const { webUrl } = require('./browser-address');
const terminals = new Map();

const activeBrowsers = new Map();

function registerTerminal(owner, openUrl) {
  const token = randomUUID();
  terminals.set(token, { owner, openUrl });
  return token;
}

function unregisterTerminal(token) {
  terminals.delete(token);
}

function bindVisibleBrowser(owner, browser) {
  const previous = activeBrowsers.get(owner);
  const url = URL.parse(browser.contents.getURL());
  if (!browser.visible || !url || !(url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    if (previous?.browser === browser) activeBrowsers.delete(owner);
    return false;
  }
  if (previous?.browser !== browser || previous.origin !== url.origin) {
    activeBrowsers.set(owner, { browser, origin: url.origin });
  }
  return true;
}

function forgetBrowser(owner, browser) {
  if (activeBrowsers.get(owner)?.browser === browser) activeBrowsers.delete(owner);
}

// This function runs in a separate JavaScript world in the top-level document.
function pageAction(origin, action, selector, value) {
  if (location.origin !== origin) throw Error('Zmieniono stronę.');
  if (document.querySelector('input[type=password],input[autocomplete=one-time-code]')) {
    throw Error('Logowanie i MFA wykonuje operator.');
  }
  if (action === 'screenshot') {
    // Embedded frames can contain a separate login or a different origin.
    if (document.querySelector('iframe,frame,webview')) throw Error('Zrzut zawiera osadzoną ramkę.');
    return document.defaultView.innerWidth;
  }
  if (action === 'key') {
    if (document.activeElement?.matches('iframe,frame,webview')) throw Error('Fokus poza dokumentem strony.');
    return;
  }
  if (action === 'click-at') {
    const x = Number(selector), y = Number(value);
    if (!selector.trim() || !value.trim() || !Number.isFinite(x) || !Number.isFinite(y)) throw Error('Podaj współrzędne CSS.');
    const el = document.elementFromPoint(x, y);
    if (!el || el.matches('iframe,frame,webview,input[type=file]')) throw Error('Punkt poza obsługiwanym elementem strony.');
    return { x: Math.floor(x), y: Math.floor(y) };
  }
  if (action === 'scroll') {
    const delta = Number(value);
    if (!value.trim() || !Number.isFinite(delta)) throw Error('Podaj przesunięcie w pikselach.');
    const targets = selector ? document.querySelectorAll(selector) : [document.scrollingElement];
    if (targets.length !== 1 || !targets[0]) throw Error('Wskaż jeden przewijany element.');
    targets[0].scrollBy({ top: delta, behavior: 'instant' });
    return targets[0].scrollTop;
  }
  if (action === 'type') {
    const el = document.activeElement;
    if (!el || el.disabled || el.readOnly ||
        !(el.isContentEditable || el.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=url],[type=tel])'))) {
      throw Error('Najpierw kliknij edytowalne pole.');
    }
    if (!document.execCommand('insertText', false, selector)) throw Error('Nie udało się wpisać tekstu.');
    return 'OK';
  }
  const controls = 'a,button,input,textarea,select,[role=button],[role=link]';
  const visible = el => el.getClientRects().length > 0;
  const label = el => (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.name || '').trim().slice(0, 100);
  if (action === 'read') {
    return { title: document.title, text: document.body.innerText,
      controls: [...document.querySelectorAll(controls)].filter(visible).map(el => ({
        tag: el.localName, id: el.id, name: el.getAttribute('name'), label: label(el),
        ...(el.matches('input:not([type=file]), textarea, select') && { value: el.value }),
        ...(el.matches('input[type=checkbox],input[type=radio]') && { checked: el.checked }),
        ...(el.matches('select[multiple]') && { values: Array.from(el.selectedOptions, option => option.value) })
      })) };
  }
  const matches = [...document.querySelectorAll(selector)].filter(visible);
  if (matches.length !== 1) throw Error('Selektor musi wskazywać jeden widoczny element.');
  const el = matches[0];
  if (action === 'click') { el.focus({ preventScroll: true }); el.click(); return 'OK'; }
  if (action === 'fill' && el.matches('textarea,select,input:not([type]),input:is([type=text],[type=search],[type=email],[type=url],[type=tel],[type=number],[type=date],[type=time],[type=datetime-local],[type=month],[type=week],[type=color],[type=range])')) {
    if (el.disabled || el.readOnly) throw Error('Pole jest zablokowane.');
    const proto = { textarea: HTMLTextAreaElement, input: HTMLInputElement, select: HTMLSelectElement }[el.localName].prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'OK';
  }
  throw Error('Nieobsługiwana operacja lub pole.');
}

async function browserCommand(token, args) {
  const terminal = terminals.get(token);
  if (Array.isArray(args) && args[0] === 'open') {
    const url = args.length === 2 && webUrl(args[1]);
    if (!url || !terminal?.openUrl) throw Error('Otwieranie wymaga adresu HTTP(S) i terminala EBARTNET-UI.');
    terminal.openUrl(url);
    return { requested: url };
  }
  const currentGrant = () => activeBrowsers.get(terminals.get(token)?.owner);
  const grant = currentGrant();
  if (!grant || !grant.browser.visible) throw Error('Brak widocznej karty HTTPS lub localhost dla tej sesji terminala.');
  if (!Array.isArray(args)) throw Error('Nieprawidłowe polecenie.');
  const [action, selector, value] = args;
  if (!['read', 'click', 'fill', 'click-at', 'scroll', 'type', 'screenshot', 'key'].includes(action) || args.some(arg => typeof arg !== 'string')) throw Error('Nieprawidłowe polecenie.');
  const parameters = [grant.origin, action, selector || '', value || ''].map(arg => JSON.stringify(arg)).join(',');
  const result = await grant.browser.contents.executeJavaScriptInIsolatedWorld(1001, [{
    code: '(' + pageAction.toString() + ')(' + parameters + ')'
  }]);
  const contents = grant.browser.contents;
  if (currentGrant() !== grant || !grant.browser.visible || new URL(contents.getURL()).origin !== grant.origin) throw Error('Dostęp cofnięty.');
  if (action === 'key') {
    if (!['Enter','Tab','Escape','Backspace','Delete','Up','Down','Left','Right','Home','End','PageUp','PageDown','Space'].includes(selector)) throw Error('Nieobsługiwany klawisz.');
    contents.sendInputEvent({ type: 'keyDown', keyCode: selector });
    contents.sendInputEvent({ type: 'keyUp', keyCode: selector });
    return 'OK';
  }
  if (action === 'click-at') {
    const zoom = contents.getZoomFactor();
    const point = { x: Math.round(result.x * zoom), y: Math.round(result.y * zoom) };
    for (const type of ['mouseDown','mouseUp']) contents.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
    return 'OK';
  }
  if (action === 'screenshot') {
    const image = await contents.capturePage();
    if (currentGrant() !== grant || !grant.browser.visible || new URL(contents.getURL()).origin !== grant.origin) throw Error('Dostęp cofnięty.');
    return image.resize({ width: result }).toPNG().toString('base64');
  }
  return result;
}

module.exports = { registerTerminal, unregisterTerminal, bindVisibleBrowser, forgetBrowser, browserCommand };
