'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Catalog, parseCatalog } = require('../src/core/catalog.cjs');
const item = (id, free = true) => `<a class="search_result_row" data-ds-appid="${id}"><span class="title">Game ${id}</span><span class="platform_img mac"></span><div class="discount_final_price${free ? ' free' : ''}">${free ? 'Free' : '$10'}</div></a>`;
test('catalog only returns explicitly free apps and parses platform support', () => {
  const result = parseCatalog({ success: 1, results_html: item(570) + item(100, false) + item('12,13'), total_count: 100 });
  assert.deepEqual(result.games, [{ appId: 570, name: 'Game 570', mac: true, windows: false }]);
});
test('catalog never sends account cookies or accepts an arbitrary destination', async () => {
  let calls = 0;
  const catalog = new Catalog({ fetchImpl: async (url, options) => {
    calls++;
    assert.equal(new URL(url).origin, 'https://store.steampowered.com');
    assert.equal(options.headers.Cookie, undefined);
    assert.equal(new URL(url).searchParams.get('category2'), '29');
    return new Response(JSON.stringify({ success: 1, results_html: item(570), total_count: 60 }));
  } });
  const result = await catalog.page(0, 'test');
  assert.equal(result.nextOffset, 25);
  await catalog.page(0, 'test'); assert.equal(calls, 1);
  await assert.rejects(catalog.page(-1));
  await assert.rejects(catalog.page(0, 'x'.repeat(81)));
});
