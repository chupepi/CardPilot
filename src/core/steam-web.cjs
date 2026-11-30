'use strict';

const { isCommunityUrl, sanitizeCookies, steamIdFromCookies } = require('./policy.cjs');
const { parseBadgePage, SteamError } = require('./parser.cjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
class SteamWeb {
  constructor({ fetchImpl = fetch, wait = sleep } = {}) {
    this.fetch = fetchImpl;
    this.wait = wait;
    this.cookies = [];
    this.lastRequest = 0;
    this.controller = null;
  }
  setCookies(cookies) { this.cookies = sanitizeCookies(cookies); this.steamId = steamIdFromCookies(this.cookies); }
  clear() { this.controller?.abort(); this.cookies = []; this.steamId = null; }
  async request(raw) {
    let url = raw;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (!isCommunityUrl(url)) throw new SteamError('Запрос за пределы Steam заблокирован.', 'SECURITY');
      if (!this.steamId) throw new SteamError('Войдите в Steam.', 'AUTH');
      await this.wait(Math.max(0, 1200 - (Date.now() - this.lastRequest)));
      this.lastRequest = Date.now();
      this.controller = new AbortController();
      const timeout = setTimeout(() => this.controller?.abort(), 20000);
      let response;
      try {
        response = await this.fetch(url, {
          redirect: 'manual', signal: this.controller.signal,
          headers: { Cookie: this.cookies.map(c => `${c.name}=${c.value}`).join('; '), 'Accept-Language': 'en-US,en;q=0.9' }
        });
      } catch {
        if (attempt === 3) throw new SteamError('Steam не отвечает. Проверьте интернет.');
        await this.wait(2000 * 2 ** attempt);
        continue;
      } finally { clearTimeout(timeout); }
      if (response.status >= 300 && response.status < 400) {
        const next = new URL(response.headers.get('location') || '/', url).href;
        if (!isCommunityUrl(next) || new URL(next).pathname.includes('/login')) throw new SteamError('Войдите в Steam снова.', 'AUTH');
        url = next;
        continue;
      }
      if (response.status === 401 || response.status === 403) throw new SteamError('Steam отклонил сессию. Войдите снова.', 'AUTH');
      if (response.status === 429 || response.status >= 500) {
        if (attempt === 3) throw new SteamError('Steam временно ограничил запросы. Повторим позже.');
        const retryAfter = Number(response.headers.get('retry-after'));
        await this.wait(Math.min(120000, Math.max(3000 * 2 ** attempt, Number.isFinite(retryAfter) ? retryAfter * 1000 : 0)));
        continue;
      }
      if (!response.ok) throw new SteamError(`Steam вернул ошибку ${response.status}.`);
      // Bound decompressed body size as well as the optional Content-Length.
      if (Number(response.headers.get('content-length')) > 8 * 1024 * 1024) throw new SteamError('Слишком большой ответ Steam.', 'PARSE');
      let size = 0;
      const chunks = [];
      const bodyTimer = setTimeout(() => this.controller?.abort(), 20000);
      try {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) { this.controller.abort(); throw new SteamError('Слишком большой ответ Steam.', 'PARSE'); }
          chunks.push(Buffer.from(chunk));
        }
      } finally { clearTimeout(bodyTimer); }
      return Buffer.concat(chunks).toString('utf8');
    }
    throw new SteamError('Steam перенаправляет запрос слишком много раз.');
  }
  async scan(progress = () => {}) {
    if (!this.steamId) throw new SteamError('Войдите в Steam.', 'AUTH');
    const games = new Map();
    let pages = 1;
    let name = 'Аккаунт Steam';
    for (let p = 1; p <= pages; p++) {
      progress(p, pages);
      const result = parseBadgePage(await this.request(`https://steamcommunity.com/profiles/${this.steamId}/badges/?p=${p}&l=english`));
      pages = Math.max(pages, result.pages);
      name = result.name;
      for (const game of result.games) games.set(game.appId, game);
    }
    return { games: [...games.values()], name, steamId: this.steamId };
  }
}
module.exports = { SteamWeb };
