'use strict';

function webUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function addressBarUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  const address = value.trim();
  if (/^https?:\/\//i.test(address)) return webUrl(address);
  // Only infer a scheme for a host typed into the address bar. Page links and
  // redirects still pass through the absolute HTTP(S) check.
  const authority = address.split(/[/?#]/, 1)[0];
  if (!authority || /[\s@\\]/u.test(authority) || address.includes('\\')) return null;
  try {
    const target = new URL('https://' + address);
    const host = target.hostname;
    const local = host === 'localhost' || host.endsWith('.localhost') || /^127(?:\.\d+){3}$/.test(host) || host === '[::1]';
    if (!local && !host.includes('.') && !host.startsWith('[')) return null;
    return webUrl((local ? 'http://' : 'https://') + address);
  } catch { return null; }
}

module.exports = { webUrl, addressBarUrl };
