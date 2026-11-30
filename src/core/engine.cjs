'use strict';

const { EventEmitter } = require('node:events');
const { DEFAULT_SETTINGS, validateSettings, plan, orderedGames } = require('./planner.cjs');
const { redact } = require('./policy.cjs');

class Engine extends EventEmitter {
  constructor({ web, createWorker, now = Date.now, settings = {}, preferences = {}, notify = () => {} }) {
    super();
    this.web = web;
    this.createWorker = createWorker;
    this.now = now;
    this.notify = notify;
    this.settings = validateSettings({ ...DEFAULT_SETTINGS, ...settings });
    this.preferences = preferences;
    this.games = [];
    this.workers = new Map();
    this.elapsed = new Map();
    this.deferred = new Map();
    this.skipSerial = 0;
    this.logs = [];
    this.account = null;
    this.status = 'disconnected';
    this.phase = 'idle';
    this.epoch = 0;
    this.running = false;
    this.scanning = false;
    this.lastScan = null;
    this.nextScan = null;
    this.runMs = 0;
    this.runSince = null;
    this.observedDrops = 0;
    this.lastError = null;
    this.reconciling = false;
  }
  log(message, level = 'info') {
    this.logs.unshift({ at: this.now(), level, message: redact(message) });
    this.logs.length = Math.min(this.logs.length, 250);
    this.emit('change');
  }
  snapshot() {
    return {
      account: this.account ? { name: this.account.name, idSuffix: this.account.steamId.slice(-4) } : null,
      games: this.games.map(g => ({ ...g, active: this.workers.has(g.appId) })),
      status: this.status, phase: this.phase, running: this.running, scanning: this.scanning,
      lastScan: this.lastScan, nextScan: this.nextScan, settings: this.settings,
      sessionMs: this.runMs + (this.runSince === null ? 0 : this.now() - this.runSince),
      observedDrops: this.observedDrops, logs: this.logs, lastError: this.lastError,
      activeIds: [...this.workers.keys()],
      queueIds: orderedGames(this.games, this.settings, this.deferred).map(g => g.appId)
    };
  }
  async connect(cookies) {
    if (this.scanning) throw new Error('Дождитесь завершения проверки Steam.');
    this.disconnect(false);
    this.web.setCookies(cookies);
    this.status = 'ready';
    try { await this.refresh(); }
    catch (err) { this.disconnect(false); throw err; }
    this.log('Steam подключён. Карточки и библиотека синхронизированы.');
  }
  disconnect(log = true) {
    this.pause(null);
    this.epoch++;
    this.web.clear();
    this.account = null;
    this.games = [];
    this.elapsed.clear();
    this.deferred.clear();
    this.skipSerial = 0;
    this.runMs = 0;
    this.observedDrops = 0;
    this.lastScan = this.nextScan = null;
    this.lastError = null;
    this.status = 'disconnected';
    if (log) this.log('Сессия Steam удалена с этого устройства.');
    this.emit('change');
  }
  async refresh() {
    if (this.scanning) throw new Error('Проверка Steam уже выполняется.');
    if (!this.web.steamId) throw new Error('Сначала войдите в Steam.');
    this.scanning = true;
    const accountId = this.web.steamId;
    this.emit('change');
    try {
      const result = await this.web.scan((p, total) => {
        this.scanProgress = { page: p, total };
        this.emit('change');
      });
      if (this.web.steamId !== accountId) return;
      const old = new Map(this.games.map(g => [g.appId, g.remaining]));
      let drops = 0;
      const preferences = this.preferences[accountId] || {};
      this.games = result.games.map(g => {
        if (old.has(g.appId)) drops += Math.max(0, old.get(g.appId) - g.remaining);
        // Steam's updated hours are authoritative; reset the local increment after every scan.
        this.elapsed.set(g.appId, 0);
        const entry = this.workers.get(g.appId);
        if (entry) entry.started = this.now();
        return { ...g, excluded: !!preferences[g.appId]?.excluded, priority: !!preferences[g.appId]?.priority };
      });
      this.observedDrops += drops;
      this.account = { steamId: result.steamId, name: result.name };
      this.lastScan = this.now();
      this.nextScan = this.now() + this.settings.pollMinutes * 60000;
      this.lastError = null;
      if (!this.running) this.status = 'ready';
      this.log(drops ? `Steam подтвердил уменьшение остатка на ${drops} карточек.` : `Синхронизация: ${this.games.filter(g => g.remaining > 0).length} игр с доступными карточками.`);
      if (drops && this.settings.notifications) this.notify(`Получено карточек: ${drops}`);
      if (this.running) await this.reconcile();
    } catch (err) {
      if (this.web.steamId === accountId) {
        this.lastError = err.message;
        this.nextScan = this.now() + Math.min(30, this.settings.pollMinutes * 2) * 60000;
        if (err.code === 'AUTH' || err.code === 'PARSE' || err.code === 'SECURITY') this.pause(null);
        this.status = err.code === 'AUTH' ? 'expired' : this.running ? 'retrying' : 'error';
        this.log(err.message, 'error');
      }
      throw err;
    } finally { this.scanning = false; this.emit('change'); }
  }
  async start() {
    if (this.running) return;
    if (!this.account || ['expired', 'disconnected'].includes(this.status)) throw new Error('Сначала подключите Steam.');
    if (this.scanning || this.reconciling) throw new Error('Дождитесь завершения текущей операции.');
    // Always revalidate the authenticated session before starting or resuming native workers.
    const startEpoch = this.epoch;
    await this.refresh();
    if (startEpoch !== this.epoch) return; // A tray pause/suspend during the request cancels startup.
    if (!this.account) throw new Error('Сессия отключена.');
    if (!plan(this.games, this.settings).ids.length) throw new Error('В очереди нет игр с доступными карточками.');
    if (this.settings.stopAfterMinutes && this.runMs >= this.settings.stopAfterMinutes * 60000) {
      this.runMs = 0; // Starting explicitly after a finished timer begins a fresh session.
    }
    this.epoch++;
    this.running = true;
    this.runSince = this.now();
    this.status = 'running';
    this.log('Сбор запущен. Проверяем аккаунт в клиенте Steam.');
    await this.reconcile();
  }
  pause(message = 'Сбор приостановлен. Все процессы игр остановлены.') {
    this.epoch++;
    this.running = false;
    if (this.runSince !== null) this.runMs += this.now() - this.runSince;
    this.runSince = null;
    for (const [id, entry] of this.workers) {
      this.elapsed.set(id, (this.elapsed.get(id) || 0) + this.now() - entry.started);
      entry.worker.stop();
    }
    this.workers.clear();
    this.phase = 'idle';
    if (this.account) this.status = 'paused';
    if (message) this.log(message);
    this.emit('change');
  }
  async reconcile() {
    if (!this.running || this.reconciling) return;
    this.reconciling = true;
    const epoch = this.epoch;
    try {
      const elapsed = new Map(this.elapsed);
      for (const [id, entry] of this.workers) elapsed.set(id, (elapsed.get(id) || 0) + this.now() - entry.started);
      const desired = plan(this.games, this.settings, elapsed, this.deferred);
      this.phase = desired.phase;
      for (const [id, entry] of this.workers) {
        if (!desired.ids.includes(id)) {
          this.elapsed.set(id, elapsed.get(id));
          entry.worker.stop();
          this.workers.delete(id);
        }
      }
      if (!desired.ids.length) {
        this.pause(null);
        this.status = 'complete';
        this.log('Готово: в выбранной очереди больше нет доступных карточек.');
        if (this.settings.notifications) this.notify('Все доступные карточки в очереди собраны.');
        return;
      }
      for (const id of desired.ids) {
        if (!this.running || epoch !== this.epoch) return;
        if (this.workers.has(id)) continue;
        const worker = this.createWorker(id, this.account.steamId);
        const entry = { worker, started: this.now() };
        this.workers.set(id, entry);
        worker.onFailure = () => {
          if (this.running && this.workers.get(id) === entry) {
            this.pause(null);
            this.status = 'error';
            this.lastError = 'Связь с клиентом Steam потеряна. Запустите Steam и возобновите сбор.';
            this.log(this.lastError, 'error');
          }
        };
        try { await worker.ready; }
        catch (err) {
          if (!this.running || epoch !== this.epoch) return;
          this.pause(null);
          this.status = 'error';
          this.lastError = err.message;
          this.log(err.message, 'error');
          throw err;
        }
        if (!this.running || epoch !== this.epoch) { worker.stop(); return; }
        this.log(`Активна игра: ${this.games.find(g => g.appId === id)?.name || id}.`);
      }
      if (this.running) this.status = 'running';
    } catch (err) {
      if (this.running && epoch === this.epoch) {
        this.pause(null);
        this.status = 'error';
        this.lastError = 'Не удалось запустить процесс игры. Проверьте клиент Steam и повторите запуск.';
        this.log(this.lastError, 'error');
        throw new Error(this.lastError);
      }
      throw err;
    } finally { this.reconciling = false; this.emit('change'); }
  }
  async tick() {
    if (!this.running) return;
    const duration = this.runMs + this.now() - this.runSince;
    if (this.settings.stopAfterMinutes > 0 && duration >= this.settings.stopAfterMinutes * 60000) {
      this.pause('Сбор остановлен по таймеру.');
      return;
    }
    if (this.scanning || this.reconciling) return;
    if (this.now() >= this.nextScan) await this.refresh();
    else await this.reconcile();
  }
  async skip() {
    if (!this.running) throw new Error('Сначала запустите сбор.');
    if (this.scanning || this.reconciling) throw new Error('Дождитесь завершения текущей операции.');
    if (orderedGames(this.games, this.settings).length <= this.workers.size) throw new Error('В очереди нет другой игры.');
    const serial = ++this.skipSerial;
    for (const id of this.workers.keys()) this.deferred.set(id, serial);
    this.log('Текущая игра перенесена в конец очереди.');
    await this.reconcile();
  }
  async updateSettings(input) {
    this.settings = validateSettings(input);
    if (this.lastScan) this.nextScan = this.now() + this.settings.pollMinutes * 60000;
    await this.persist?.();
    if (this.running) await this.reconcile();
    this.log('Настройки сохранены на этом устройстве.');
  }
  async updateGame(id, patch) {
    if (!Number.isInteger(id) || typeof patch !== 'object' || !patch) throw new Error('Некорректная игра.');
    const game = this.games.find(g => g.appId === id);
    if (!game || !this.account) throw new Error('Игра не найдена.');
    for (const key of ['excluded', 'priority']) if (key in patch) {
      if (typeof patch[key] !== 'boolean') throw new Error('Некорректное значение.');
      game[key] = patch[key];
    }
    const prefs = this.preferences[this.account.steamId] ||= {};
    prefs[id] = { excluded: game.excluded, priority: game.priority };
    await this.persist?.();
    if (this.running) await this.reconcile();
    this.emit('change');
  }
}
module.exports = { Engine };
