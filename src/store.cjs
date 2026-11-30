'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { safeStorage } = require('electron');
class Store {
  constructor(dir) { this.dir = dir; this.pending = Promise.resolve(); }
  async init() { await fs.mkdir(this.dir, { recursive: true, mode: 0o700 }); }
  async readJson(name, fallback) {
    try { return JSON.parse(await fs.readFile(path.join(this.dir, name), 'utf8')); }
    catch { return fallback; }
  }
  write(name, data) {
    // Serialize atomic renames so fast successive UI changes cannot overwrite newer state.
    const operation = this.pending.catch(() => {}).then(async () => {
      const dest = path.join(this.dir, name);
      const temp = dest + '.tmp';
      await fs.writeFile(temp, data, { mode: 0o600 });
      await fs.rename(temp, dest);
    });
    this.pending = operation;
    return operation;
  }
  async saveSession(cookies) {
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Системное шифрование недоступно. Сессия не сохранена.');
    await this.write('session.enc', await safeStorage.encryptStringAsync(JSON.stringify(cookies)));
  }
  async loadSession() {
    let bytes;
    try { bytes = await fs.readFile(path.join(this.dir, 'session.enc')); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Не удалось открыть защищённое хранилище сессии.');
    const { result } = await safeStorage.decryptStringAsync(bytes);
    return JSON.parse(result);
  }
  async deleteSession() {
    await this.pending.catch(() => {});
    await fs.rm(path.join(this.dir, 'session.enc'), { force: true });
  }
  savePreferences(engine) { return this.write('preferences.json', JSON.stringify({ settings: engine.settings, preferences: engine.preferences }, null, 2)); }
}
module.exports = { Store };
