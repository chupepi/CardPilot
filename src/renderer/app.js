'use strict';
const api = window.cardpilot;
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
let state, busy = false, dirty = false, selectedId = null, receivedAt = Date.now(), toastTimer;
const statuses = { disconnected: 'Ожидание подключения', ready: 'Готово к запуску', running: 'Сейчас собираем', paused: 'На паузе', complete: 'Все карточки собраны', expired: 'Войдите в Steam снова', retrying: 'Ожидание сети', error: 'Сбор остановлен' };
const esc = value => String(value).replace(/[&<>"']/g, x => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[x]));
function cards(n) { const last = n % 10, tens = n % 100; return `${n} ${tens >= 11 && tens <= 14 ? 'карточек' : last === 1 ? 'карточка' : last >= 2 && last <= 4 ? 'карточки' : 'карточек'}`; }
function toast(message, error = false) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').className = error ? 'toast error' : 'toast'; $('#toast').hidden = false; toastTimer = setTimeout(() => $('#toast').hidden = true, 4500); }
function controls() {
  if (!state) return;
  $('#primary-action').disabled = busy || state.scanning;
  $('#next-button').disabled = busy || state.scanning || !state.running || state.queueIds.length <= state.activeIds.length;
  $('#refresh-button').disabled = busy || state.scanning || !state.account;
  $('#logout-button').disabled = busy || !state.account || state.demo;
  $('#account-button').disabled = busy || state.scanning || state.demo;
  $('#settings-form button[type=submit]').disabled = busy;
}
async function act(fn, success) {
  if (busy) return;
  busy = true; controls();
  try { const result = await fn(); if (!result.ok) throw new Error(result.error); if (success) toast(success); return result.value; }
  catch (err) { toast(err.message, true); }
  finally { busy = false; controls(); }
}
function time() {
  if (!state) return;
  const duration = state.sessionMs + (state.running ? Date.now() - receivedAt : 0);
  const minutes = Math.floor(duration / 60000);
  $('#session-time').textContent = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const seconds = state.nextScan ? Math.max(0, Math.ceil((state.nextScan - Date.now()) / 1000)) : 0;
  $('#next-check').textContent = state.scanning ? 'Проверяем…' : !state.running ? '—' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function queue() {
  const filter = $('#filter').value, query = $('#search').value.toLocaleLowerCase('ru-RU');
  const available = state.queueIds.map(id => state.games.find(g => g.appId === id)).filter(Boolean);
  const games = filter === 'remaining' ? available : state.games.filter(g => filter === 'all' || filter === 'excluded' && g.excluded || filter === 'complete' && !g.remaining);
  const visible = games.filter(g => g.name.toLocaleLowerCase('ru-RU').includes(query) || String(g.appId).includes(query));
  $('#queue-count').textContent = available.length;
  $('#queue-list').innerHTML = visible.length ? visible.map(g => `<button class="queue-item${selectedId === g.appId ? ' selected' : ''}" data-game="${g.appId}" aria-pressed="${selectedId === g.appId}"><span class="${g.active ? 'playing' : ''}">${g.priority ? '★ ' : ''}${esc(g.name)}</span><span class="count">${g.remaining}${g.excluded ? ' · искл.' : g.active ? ' · сбор' : ''}</span></button>`).join('') : `<div class="empty">${!state.account ? 'Игры появятся после входа.' : query || filter !== 'remaining' ? 'Нет подходящих игр.' : 'Доступных карточек нет.'}</div>`;
  $('#queue-total').textContent = state.account ? `Всего осталось: ${cards(available.reduce((n, g) => n + g.remaining, 0))}` : 'Всего осталось — карточек';
  const selected = state.games.find(g => g.appId === selectedId);
  $('#game-actions').hidden = !selected;
  if (selected) {
    $('#selected-name').textContent = `${selected.name} · ${selected.hours.toLocaleString('ru-RU')} ч · App ${selected.appId}`;
    $('#priority-button').textContent = selected.priority ? '★ Приоритет включён' : '☆ Приоритет';
    $('#priority-button').setAttribute('aria-pressed', String(selected.priority));
    $('#exclude-button').textContent = selected.excluded ? 'Вернуть в очередь' : 'Исключить';
  }
}
function render(next) {
  state = next; receivedAt = Date.now();
  $('#profile-name').textContent = state.account ? `${state.account.name} · Steam подключён` : 'Steam не подключён';
  $('#connection-dot').className = state.account && state.status !== 'expired' ? 'online' : '';
  $('#test-label').hidden = !state.demo;
  $('#version').textContent = state.version;
  $('#session-status').textContent = state.scanning ? 'Синхронизация со Steam' : state.phase === 'warmup' && state.running ? 'Прогрев игр' : statuses[state.status];
  const current = state.games.find(g => g.active) || state.games.find(g => g.appId === state.queueIds[0]);
  $('#current-title').textContent = !state.account ? 'Войдите в Steam' : current?.name || 'Очередь завершена';
  $('#current-description').textContent = !state.account ? 'Подключите аккаунт, чтобы загрузить доступные карточки.' : current ? `${cards(current.remaining)} в этой игре${state.activeIds.length > 1 ? ` · активно игр: ${state.activeIds.length}` : ''}` : 'Доступных карточек в выбранной очереди нет.';
  $('#primary-action').textContent = !state.account || state.status === 'expired' ? 'Подключить Steam' : state.running ? 'Ⅱ  Приостановить' : '▶  Начать сбор';
  $('#mode-label').textContent = state.settings.mode === 'warmup' ? 'Прогрев, затем по одной' : 'По одной игре';
  $('#drops').textContent = `Получено: ${state.observedDrops}`;
  $('#error-banner').hidden = !state.lastError;
  $('#error-banner').textContent = state.lastError || '';
  $('#refresh-button').textContent = state.scanning ? 'Проверяем…' : 'Проверить сейчас';
  $('#journal').innerHTML = state.logs.length ? state.logs.map(entry => `<div class="log-row${entry.level === 'error' ? ' error' : ''}"><time>${new Date(entry.at).toLocaleTimeString('ru-RU')}</time><span>${esc(entry.message)}</span></div>`).join('') : '<div class="empty">Событий пока нет.</div>';
  if (!dirty) for (const [key, value] of Object.entries(state.settings)) {
    const input = $('#settings-form').elements.namedItem(key);
    if (input) { if (input.type === 'checkbox') input.checked = value; else input.value = value; }
  }
  queue(); time(); controls();
}
function settings(privacy = false) { $('#settings-dialog').showModal(); if (privacy) selectSettingsTab('privacy'); }
function selectSettingsTab(target) { $$('[data-settings-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.settingsTab === target))); $$('[data-settings-panel]').forEach(p => p.hidden = p.dataset.settingsPanel !== target); }
$('#primary-action').addEventListener('click', () => act(() => !state.account || state.status === 'expired' ? api.login() : state.running ? api.pause() : api.start()));
$('#next-button').addEventListener('click', () => act(() => api.skip()));
$('#refresh-button').addEventListener('click', () => act(() => api.refresh(), 'Карточки проверены.'));
$('#steam-button').addEventListener('click', () => act(() => api.openSteam()));
$('#settings-button').addEventListener('click', () => settings());
$('#account-button').addEventListener('click', () => state.account ? settings(true) : act(() => api.login()));
$('#journal-button').addEventListener('click', () => $('#journal-dialog').showModal());
$('#export-button').addEventListener('click', () => act(() => api.exportLogs()));
$$('[data-close]').forEach(button => button.addEventListener('click', () => $(`#${button.dataset.close}`).close()));
$$('[data-settings-tab]').forEach(button => button.addEventListener('click', () => selectSettingsTab(button.dataset.settingsTab)));
$('#queue-tools-button').addEventListener('click', () => { $('#queue-tools').hidden = !$('#queue-tools').hidden; if (!$('#queue-tools').hidden) $('#search').focus(); });
$('#search').addEventListener('input', queue); $('#filter').addEventListener('change', queue);
$('#queue-list').addEventListener('click', event => { const row = event.target.closest('[data-game]'); if (row) { const id = Number(row.dataset.game); selectedId = selectedId === id ? null : id; queue(); } });
$('#priority-button').addEventListener('click', () => { const game = state.games.find(g => g.appId === selectedId); if (game) act(() => api.game(game.appId, { priority: !game.priority })); });
$('#exclude-button').addEventListener('click', () => { const game = state.games.find(g => g.appId === selectedId); if (game) act(() => api.game(game.appId, { excluded: !game.excluded })); });
$('#settings-form').addEventListener('input', () => { dirty = true; $('#settings-status').textContent = 'Есть изменения'; });
$('#settings-form').addEventListener('submit', event => {
  event.preventDefault(); const next = {};
  for (const key of Object.keys(state.settings)) { const input = event.target.elements.namedItem(key); next[key] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value; }
  act(async () => { const result = await api.settings(next); if (result.ok) { dirty = false; $('#settings-status').textContent = 'Сохранено'; } return result; });
});
$('#logout-button').addEventListener('click', () => $('#confirm-logout').showModal());
$('#confirm-logout-button').addEventListener('click', () => { $('#confirm-logout').close(); $('#settings-dialog').close(); selectedId = null; act(() => api.logout(), 'Сессия удалена.'); });
api.onState(render); api.snapshot().then(result => result.ok ? render(result.value) : toast(result.error, true));
setInterval(time, 1000);

let catalogGames = [], catalogNext = null, catalogBusy = false;
function renderCatalog() {
  $('#catalog-list').innerHTML = catalogGames.length ? catalogGames.map(game => {
    const known = state.games.find(g => g.appId === game.appId);
    const eligible = known && known.remaining > 0;
    return `<div class="catalog-row"><div><strong>${esc(game.name)}</strong><small>${eligible ? 'Доступно: ' + cards(known.remaining) : 'Выпадения не подтверждены'} · ${game.mac ? 'Mac / ' : ''}${game.windows ? 'Windows' : ''}</small></div><button class="button" data-store-game="${game.appId}">В Steam ↗</button></div>`;
  }).join('') : '<div class="empty">Ничего не найдено.</div>';
  $('#catalog-more').hidden = catalogNext === null;
  $('#catalog-more').disabled = catalogBusy;
  $('#catalog-sync').disabled = !state.account || state.scanning || catalogBusy;
}
async function loadCatalog(reset = false) {
  if (catalogBusy) return;
  catalogBusy = true; $('#catalog-status').textContent = 'Поиск в Steam…';
  try {
    const result = await api.catalog(reset ? 0 : catalogNext || 0, $('#catalog-query').value.trim());
    if (!result.ok) throw new Error(result.error);
    if (reset) catalogGames = [];
    const seen = new Set(catalogGames.map(g => g.appId));
    catalogGames.push(...result.value.games.filter(g => !seen.has(g.appId)));
    catalogNext = result.value.nextOffset;
    $('#catalog-status').textContent = `Показано ${catalogGames.length} · в поиске Steam: ${result.value.total}`;
  } catch (err) { $('#catalog-status').textContent = err.message; }
  finally { catalogBusy = false; renderCatalog(); }
}
$('#catalog-button').addEventListener('click', () => { $('#catalog-dialog').showModal(); if (!catalogGames.length) loadCatalog(true); });
$('#catalog-search-form').addEventListener('submit', event => { event.preventDefault(); loadCatalog(true); });
$('#catalog-more').addEventListener('click', () => loadCatalog());
$('#catalog-list').addEventListener('click', event => { const button = event.target.closest('[data-store-game]'); if (button) act(() => api.openGameStore(Number(button.dataset.storeGame))); });
$('#catalog-sync').addEventListener('click', async () => { await act(() => api.refresh(), 'Очередь обновлена. Игры с доступными выпадениями добавлены.'); renderCatalog(); });
