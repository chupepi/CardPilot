'use strict';
const { load } = require('cheerio');
function parseCatalog(data) {
  if (!data || !data.success || typeof data.results_html !== 'string') throw new Error('Steam не вернул каталог игр.');
  const $ = load(data.results_html);
  const games = [];
  $('.search_result_row').each((_, element) => {
    const row = $(element), rawId = row.attr('data-ds-appid') || '';
    if (!/^\d+$/.test(rawId) || !row.find('.discount_final_price.free').length) return;
    const appId = Number(rawId);
    if (!Number.isSafeInteger(appId) || appId <= 0 || appId > 0xffffffff) return;
    const name = row.find('.title').text().trim();
    if (!name) return;
    games.push({ appId, name, mac: !!row.find('.platform_img.mac').length, windows: !!row.find('.platform_img.win').length });
  });
  return { games, total: Math.max(0, Number(data.total_count) || 0) };
}
class Catalog {
  constructor({ fetchImpl = fetch } = {}) { this.fetch = fetchImpl; this.cache = new Map(); this.busy = false; }
  async page(offset = 0, term = '') {
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000 || typeof term !== 'string' || term.length > 80) throw new Error('Некорректный запрос каталога.');
    const key = `${offset}:${term}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < 300000) return cached.value;
    if (this.busy) throw new Error('Дождитесь загрузки каталога.');
    this.busy = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const params = new URLSearchParams({ query: '', start: String(offset), count: '25', dynamic_data: '', sort_by: '_ASC', maxprice: 'free', category1: '998', category2: '29', infinite: '1', l: 'english', term });
      const response = await this.fetch(`https://store.steampowered.com/search/results/?${params}`, { redirect: 'error', signal: controller.signal, headers: { 'Accept-Language': 'en-US' } });
      if (!response.ok) throw new Error('Каталог Steam временно недоступен.');
      let size = 0; const chunks = [];
      for await (const chunk of response.body) { size += chunk.length; if (size > 4 * 1024 * 1024) throw new Error('Steam вернул слишком большой каталог.'); chunks.push(Buffer.from(chunk)); }
      const result = parseCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const value = { ...result, nextOffset: offset + 25 < result.total ? offset + 25 : null };
      if (this.cache.size > 40) this.cache.clear();
      this.cache.set(key, { at: Date.now(), value });
      return value;
    } catch (err) { throw new Error(err.name === 'AbortError' ? 'Steam не отвечает. Попробуйте ещё раз.' : err.message); }
    finally { clearTimeout(timeout); this.busy = false; }
  }
}
module.exports = { Catalog, parseCatalog };
