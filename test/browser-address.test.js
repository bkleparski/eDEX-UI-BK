'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { webUrl, addressBarUrl } = require('../src/main/browser-address');

test('address bar accepts bare hosts, ports, IDN, paths and local development servers', () => {
  for (const [input, expected] of [
    [' google.pl ', 'https://google.pl/'],
    ['google.pl:443/a?q=1#b', 'https://google.pl/a?q=1#b'],
    ['żółw.pl', new URL('https://żółw.pl').href],
    ['localhost:8080/a', 'http://localhost:8080/a'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['[::1]:8080', 'http://[::1]:8080/'],
    ['http://example.org:80/', 'http://example.org/'],
    ['https://localhost:443/', 'https://localhost/']
  ]) assert.equal(addressBarUrl(input), expected, input);
});

test('scheme inference only applies to typed hosts and excludes other schemes and credentials', () => {
  assert.equal(webUrl('google.pl'), null);
  for (const input of ['', null, '//google.pl', '/local', 'file:///tmp/test', 'javascript:alert(1)',
    'data:text/html,test', 'https://me:pass@google.pl', 'me@google.pl', 'ftp://google.pl',
    'two words.com', 'google.pl:65536', 'localhost:bad']) {
    assert.equal(addressBarUrl(input), null, String(input));
  }
});
