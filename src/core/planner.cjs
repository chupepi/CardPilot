'use strict';

const DEFAULT_SETTINGS = { mode: 'sequential', order: 'fewest', maxParallel: 4, warmupHours: 2, pollMinutes: 5, stopAfterMinutes: 0, preventSleep: true, notifications: true, closeToTray: true };
function validateSettings(input) {
  const s = { ...DEFAULT_SETTINGS, ...input };
  if (!['sequential', 'warmup'].includes(s.mode) || !['fewest', 'most', 'name'].includes(s.order)) throw new Error('Некорректный режим очереди.');
  for (const [key, min, max] of [['maxParallel', 1, 8], ['warmupHours', 1, 4], ['pollMinutes', 3, 30], ['stopAfterMinutes', 0, 1440]]) {
    if (!Number.isInteger(s[key]) || s[key] < min || s[key] > max) throw new Error('Некорректное значение настройки.');
  }
  for (const key of ['preventSleep', 'notifications', 'closeToTray']) if (typeof s[key] !== 'boolean') throw new Error('Некорректная настройка.');
  return Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map(k => [k, s[k]]));
}
function orderedGames(games, settings, deferred = new Map()) {
  return games.filter(g => g.remaining > 0 && !g.excluded).sort((a, b) => {
    const postponed = (deferred.get(a.appId) || 0) - (deferred.get(b.appId) || 0);
    if (postponed) return postponed;
    if (!!a.priority !== !!b.priority) return a.priority ? -1 : 1;
    if (settings.order === 'name') return a.name.localeCompare(b.name, 'ru');
    return settings.order === 'most' ? b.remaining - a.remaining || a.appId - b.appId : a.remaining - b.remaining || a.appId - b.appId;
  });
}
function plan(games, settings, elapsed = new Map(), deferred = new Map()) {
  const queue = orderedGames(games, settings, deferred);
  if (!queue.length) return { ids: [], phase: 'complete' };
  if (settings.mode === 'warmup') {
    const ready = queue.filter(g => g.hours + (elapsed.get(g.appId) || 0) / 3600000 >= settings.warmupHours);
    if (ready.length) return { ids: [ready[0].appId], phase: 'individual' };
    return { ids: queue.slice(0, settings.maxParallel).map(g => g.appId), phase: 'warmup' };
  }
  return { ids: [queue[0].appId], phase: 'individual' };
}
module.exports = { DEFAULT_SETTINGS, validateSettings, plan, orderedGames };
