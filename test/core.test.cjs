'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBadgePage, SteamError } = require('../src/core/parser.cjs');
const { isSteamLoginUrl, isCommunityUrl, sanitizeCookies, redact } = require('../src/core/policy.cjs');
const { SteamWeb } = require('../src/core/steam-web.cjs');
const { plan, DEFAULT_SETTINGS, validateSettings } = require('../src/core/planner.cjs');
const { Engine } = require('../src/core/engine.cjs');

const id = '76561198000000000';
const cookies = [{ name: 'steamLoginSecure', value: `${id}%7C%7Ctest-token`, domain: '.steamcommunity.com' }];
const row = (appId, remaining = '3 card drops remaining', hours = '1.4 hrs on record', extra = '') => `<div class="badge_row is_link"><a class="badge_row_overlay" href="https://steamcommunity.com/profiles/${id}/gamecards/${appId}/${extra}"></a><div class="badge_title">Game &amp; ${appId}<div>Level 1</div></div><div class="badge_title_stats_playtime">${hours}</div><span class="progress_info_bold">${remaining}</span></div>`;
const badgePage = body => `<div id="account_pulldown">Owner</div><div class="actual_persona_name">Tester</div><div class="badges_sheet">${body}</div>`;
const game = (appId, remaining = 3, hours = 3) => ({ appId, name: `Game ${appId}`, remaining, hours, excluded: false, priority: false });

test('badge parser handles normal, zero-drop, foil and event badges without conflating them', () => {
  const html = badgePage(row(10) + row(20, 'No card drops remaining') + row(30, '1 card drop remaining', '0,5 hrs', '?border=1') + '<div class="badge_row"><a href="/badges/1"></a></div>') + '<a class="pagelink" href="?p=2">2</a>';
  const result = parseBadgePage(html);
  assert.equal(result.pages, 2);
  assert.equal(result.name, 'Tester');
  assert.deepEqual(result.games.map(g => [g.appId, g.remaining, g.name]), [[10, 3, 'Game & 10'], [20, 0, 'Game & 20']]);
});
test('unauthenticated public pages and login forms never become a queue', () => {
  assert.throws(() => parseBadgePage('<div class="playerAvatar"></div><div class="badges_sheet"></div>'), e => e.code === 'AUTH');
  assert.throws(() => parseBadgePage('<input name="password">'), e => e.code === 'AUTH');
});
test('ambiguous counters or a changed layout raise a parse error rather than mark games complete', () => {
  assert.throws(() => parseBadgePage(badgePage(row(10, 'unknown'))), e => e.code === 'PARSE');
  assert.throws(() => parseBadgePage('<div id="account_pulldown"></div>Maintenance'), e => e.code === 'PARSE');
  assert.deepEqual(parseBadgePage(badgePage('')).games, []);
});
test('only official HTTPS hosts can open in login; only Steam Community receives cookies', () => {
  for (const url of ['https://steamcommunity.com/login', 'https://login.steampowered.com', 'https://community.cloudflare.steamstatic.com']) assert.ok(isSteamLoginUrl(url));
  for (const url of ['https://steamcommunity.com.evil.test', 'http://steamcommunity.com', 'file:///etc/passwd', 'https://evil.test@steamcommunity.com', 'https://steamcommunity.com:9999']) assert.ok(!isSteamLoginUrl(url));
  assert.ok(!isCommunityUrl('https://login.steampowered.com'));
  assert.ok(!isCommunityUrl('https://steamcommunity.com.evil.test'));
});
test('cookie whitelist drops unrelated secrets and refuses header injection', () => {
  assert.equal(sanitizeCookies([...cookies, { name: 'password', value: 'secret' }]).length, 1);
  assert.throws(() => sanitizeCookies([{ ...cookies[0], value: 'x\r\nAuthorization: secret' }]));
  assert.throws(() => sanitizeCookies([{ ...cookies[0], domain: 'evil.test' }]));
  assert.ok(!redact(`sessionid=secret; ${id}`).includes('secret'));
  assert.ok(!redact(id).includes(id));
});
test('web client never forwards session cookies across redirects to another host', async () => {
  const requests = [];
  const web = new SteamWeb({ wait: async () => {}, fetchImpl: async (url, options) => {
    requests.push([url, options]);
    return new Response('', { status: 302, headers: { location: 'https://evil.test/collect' } });
  } });
  web.setCookies(cookies);
  await assert.rejects(web.request('https://steamcommunity.com/my/badges'), e => e.code === 'AUTH');
  assert.equal(requests.length, 1);
  await assert.rejects(web.request('https://evil.test'), e => e.code === 'SECURITY');
  assert.equal(requests.length, 1);
});
test('Steam 429 responses back off and can recover without losing the session', async () => {
  let calls = 0;
  const waits = [];
  const web = new SteamWeb({ wait: async ms => waits.push(ms), fetchImpl: async () => ++calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '10' } }) : new Response(badgePage(row(10))) });
  web.setCookies(cookies);
  const result = await web.scan();
  assert.equal(result.games.length, 1);
  assert.equal(calls, 2);
  assert.ok(waits.includes(10000));
});
test('scan follows every page and deduplicates app IDs', async () => {
  const web = new SteamWeb({ wait: async () => {}, fetchImpl: async url => new Response(badgePage(row(10) + (url.includes('p=2') ? row(20) : '')) + '<a class="pagelink" href="?p=2">2</a>') });
  web.setCookies(cookies);
  const result = await web.scan();
  assert.deepEqual(result.games.map(g => g.appId), [10, 20]);
});
test('planner respects exclusions, zero drops, priorities and warmup transitions', () => {
  const games = [game(1, 5), game(2, 1), { ...game(3), priority: true }, { ...game(4), excluded: true }, game(5, 0)];
  assert.deepEqual(plan(games, DEFAULT_SETTINGS).ids, [3]);
  const settings = { ...DEFAULT_SETTINGS, mode: 'warmup', maxParallel: 2 };
  const young = [game(1, 4, 0), game(2, 3, 0), game(3, 2, 0)];
  assert.deepEqual(plan(young, settings).ids, [3, 2]);
  assert.deepEqual(plan(young, settings, new Map([[1, 7200000]])).ids, [1]);
  assert.throws(() => validateSettings({ maxParallel: 999 }));
  assert.throws(() => validateSettings({ pollMinutes: 0 }));
});

function fixture({ deferredWorker = false } = {}) {
  let clock = 1000000;
  let games = [game(1, 2), game(2, 4)];
  let error = null;
  const workers = [];
  const web = {
    steamId: null, setCookies() { this.steamId = id; }, clear() { this.steamId = null; },
    async scan() { if (error) throw error; return { steamId: id, name: 'Tester', games: games.map(g => ({ ...g })) }; }
  };
  const engine = new Engine({ web, now: () => clock, createWorker: appId => {
    let resolve, reject;
    const worker = { appId, stopped: false, ready: deferredWorker ? new Promise((r, j) => { resolve = r; reject = j; }) : Promise.resolve(), stop() { this.stopped = true; reject?.(new Error('cancelled')); }, resolve: () => resolve?.() };
    workers.push(worker);
    return worker;
  } });
  return { engine, workers, advance: ms => { clock += ms; }, setGames: value => { games = value; }, setError: value => { error = value; } };
}
test('engine switches only after successful zero-drop confirmation and stops all workers on pause', async () => {
  const f = fixture();
  await f.engine.connect(cookies);
  await f.engine.start();
  assert.equal(f.workers[0].appId, 1);
  f.setGames([game(1, 0), game(2, 4)]);
  await f.engine.refresh();
  assert.ok(f.workers[0].stopped);
  assert.equal(f.workers[1].appId, 2);
  assert.equal(f.engine.observedDrops, 2);
  f.engine.pause();
  assert.ok(f.workers[1].stopped);
  assert.equal(f.engine.workers.size, 0);
});
test('network failure retains remaining cards and active game; auth failure pauses', async () => {
  const f = fixture();
  await f.engine.connect(cookies); await f.engine.start();
  f.setError(new SteamError('Network'));
  await assert.rejects(f.engine.refresh());
  assert.equal(f.engine.games[0].remaining, 2);
  assert.equal(f.engine.status, 'retrying');
  assert.ok(!f.workers[0].stopped);
  f.setError(new SteamError('Expired', 'AUTH'));
  await assert.rejects(f.engine.refresh());
  assert.equal(f.engine.status, 'expired');
  assert.ok(f.workers[0].stopped);
});
test('pausing during native startup cannot leave a worker running', async () => {
  const f = fixture({ deferredWorker: true });
  await f.engine.connect(cookies);
  const starting = f.engine.start();
  await new Promise(resolve => setImmediate(resolve));
  f.engine.pause();
  await starting;
  assert.ok(f.workers[0].stopped);
  assert.equal(f.engine.workers.size, 0);
  assert.equal(f.engine.running, false);
});
test('native worker failure pauses the queue without claiming a card drop', async () => {
  const f = fixture();
  await f.engine.connect(cookies); await f.engine.start();
  f.workers[0].onFailure();
  assert.equal(f.engine.status, 'error');
  assert.equal(f.engine.running, false);
  assert.equal(f.engine.observedDrops, 0);
});
test('timer stops native workers at the configured active duration', async () => {
  const f = fixture();
  await f.engine.connect(cookies);
  await f.engine.updateSettings({ ...DEFAULT_SETTINGS, stopAfterMinutes: 1 });
  await f.engine.start();
  f.advance(61000); await f.engine.tick();
  assert.ok(f.workers[0].stopped);
  assert.equal(f.engine.status, 'paused');
  assert.equal(f.engine.snapshot().sessionMs, 61000);
});
test('renderer snapshots never expose cookies or complete Steam ID', async () => {
  const f = fixture();
  await f.engine.connect(cookies);
  const serialized = JSON.stringify(f.engine.snapshot());
  assert.ok(!serialized.includes(id));
  assert.ok(!serialized.includes('test-token'));
  assert.ok(!serialized.includes('steamLoginSecure'));
});
test('failure to create a native process leaves no active queue', async () => {
  const f = fixture();
  await f.engine.connect(cookies);
  f.engine.createWorker = () => { throw new Error('spawn failed'); };
  await assert.rejects(f.engine.start());
  assert.equal(f.engine.running, false);
  assert.equal(f.engine.status, 'error');
  assert.equal(f.engine.workers.size, 0);
});
test('a pause while revalidating the web session cancels a pending start', async () => {
  const f = fixture();
  await f.engine.connect(cookies);
  let finish;
  f.engine.web.scan = () => new Promise(resolve => { finish = resolve; });
  const starting = f.engine.start();
  f.engine.pause();
  finish({ steamId: id, name: 'Tester', games: [game(1)] });
  await starting;
  assert.equal(f.engine.running, false);
  assert.equal(f.workers.length, 0);
});
test('timer remains effective while an outstanding Steam request is in progress', async () => {
  const f = fixture();
  await f.engine.connect(cookies);
  await f.engine.updateSettings({ ...DEFAULT_SETTINGS, stopAfterMinutes: 1 });
  await f.engine.start();
  f.engine.scanning = true;
  f.advance(61000);
  await f.engine.tick();
  assert.equal(f.engine.running, false);
  assert.ok(f.workers[0].stopped);
});
test('next game moves the current game to the end without excluding it', async () => {
  const f = fixture();
  await f.engine.connect(cookies); await f.engine.start();
  await f.engine.skip();
  assert.equal(f.engine.snapshot().activeIds[0], 2);
  assert.equal(f.engine.games[0].excluded, false);
  await f.engine.skip();
  assert.equal(f.engine.snapshot().activeIds[0], 1);
  f.engine.pause();
});
