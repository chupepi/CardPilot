'use strict';

const LOGIN_DOMAINS = ['steamcommunity.com', 'steampowered.com', 'steamstatic.com', 'steamusercontent.com'];
function isSteamLoginUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') &&
      LOGIN_DOMAINS.some(d => u.hostname === d || u.hostname.endsWith('.' + d));
  } catch { return false; }
}
function isCommunityUrl(raw) {
  try {
    const u = new URL(raw);
    return u.origin === 'https://steamcommunity.com' && !u.username && !u.password;
  } catch { return false; }
}
function steamIdFromCookies(cookies) {
  const token = cookies.find(c => c.name === 'steamLoginSecure')?.value;
  if (!token || token.length > 16384 || /[\r\n;]/.test(token)) throw new Error('Нужна действующая сессия Steam.');
  let value;
  try { value = decodeURIComponent(token); } catch { throw new Error('Некорректная сессия Steam.'); }
  const id = value.split('||')[0];
  if (!/^7656119\d{10}$/.test(id) || !value.includes('||')) throw new Error('Не удалось определить аккаунт Steam.');
  return id;
}
function sanitizeCookies(cookies) {
  const allowed = new Set(['steamLoginSecure', 'sessionid', 'steamparental']);
  if (!Array.isArray(cookies)) throw new Error('Некорректная сессия.');
  const result = cookies.filter(c => allowed.has(c.name) && (!c.domain || c.domain.replace(/^\./, '') === 'steamcommunity.com'))
    .map(c => ({ name: c.name, value: String(c.value), domain: 'steamcommunity.com' }));
  if (result.some(c => /[\r\n;]/.test(c.value) || c.value.length > 16384)) throw new Error('Некорректная сессия.');
  steamIdFromCookies(result);
  return result;
}
function redact(message) {
  return String(message).replace(/7656119\d{10}/g, '[Steam ID]')
    .replace(/(steamLoginSecure|sessionid|steamparental)\s*[=:]\s*[^\s;]+/gi, '$1=[скрыто]')
    .replace(/eyJ[A-Za-z0-9_.%-]+/g, '[токен]');
}
module.exports = { isSteamLoginUrl, isCommunityUrl, steamIdFromCookies, sanitizeCookies, redact };
