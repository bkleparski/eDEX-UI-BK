'use strict';

const crypto = require('node:crypto');

function configuredOrigins(value, port) {
  const entries = value === undefined
    ? [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`]
    : value.split(',').map((entry) => entry.trim());
  return new Set(entries.map((entry) => {
    const parsed = new URL(entry);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('EDEX_WEB_ORIGINS must contain exact http/https origins, without paths or credentials.');
    }
    return parsed.origin;
  }));
}

function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    if (cookies.has(key)) return new Map(); // Ambiguous credentials are not accepted.
    try {
      cookies.set(key, decodeURIComponent(part.slice(separator + 1).trim()));
    } catch {
      // A malformed client cookie must never escape an HTTP/upgrade callback.
      return new Map();
    }
  }
  return cookies;
}

function createRequestAuth({ token, cookieName, origins }) {
  const expected = Buffer.from(token);
  const matches = (value) => {
    if (typeof value !== 'string') return false;
    const actual = Buffer.from(value);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };
  return (req, { websocket = false } = {}) => {
    // Accept origin-form only. Never build a URL from an untrusted Host or proxy header.
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) return null;
    let requestUrl;
    try { requestUrl = new URL(req.url, 'http://localhost'); } catch { return null; }
    if (websocket && (requestUrl.pathname !== '/ws' || !origins.has(req.headers.origin))) return null;
    const queryToken = requestUrl.searchParams.get('token');
    const cookieToken = parseCookies(req.headers.cookie).get(cookieName);
    if (!matches(queryToken) && !matches(cookieToken)) return null;
    return { requestUrl, token };
  };
}

module.exports = { configuredOrigins, createRequestAuth, parseCookies };
