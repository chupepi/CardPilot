'use strict';

const { app, BrowserWindow, ipcMain, session, shell, dialog, Notification, Menu, Tray, nativeImage, powerMonitor, powerSaveBlocker } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { SteamWeb } = require('./core/steam-web.cjs');
const { Catalog } = require('./core/catalog.cjs');
const { Engine } = require('./core/engine.cjs');
const { Store } = require('./store.cjs');
const { createNativeWorker } = require('./native-worker.cjs');
const { isSteamLoginUrl, sanitizeCookies } = require('./core/policy.cjs');

let window;
let loginWindow;
let engine;
let store;
let tray;
let quitting = false;
let tickTimer;
let powerId = null;
let accountOperation = false;
const catalog = new Catalog();
const smoke = !app.isPackaged && process.argv.includes('--smoke');
const demo = smoke && process.argv.includes('--fixture');
const uiFile = path.join(__dirname, 'renderer', 'index.html');
const uiURL = pathToFileURL(uiFile).href;
const network = { steamcommunity: 0, login: 0, native: 'Соединения клиента Steam' };
if (smoke) {
  const testData = path.join(__dirname, '..', 'test-output', demo ? 'demo-profile' : 'empty-profile');
  app.setPath('userData', testData);
  app.setPath('sessionData', testData);
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { window?.show(); window?.focus(); });
app.setName('CardPilot');

function state() { return { ...engine.snapshot(), demo, version: app.getVersion(), platform: process.platform, network }; }
function publish() {
  if (window && !window.isDestroyed()) window.webContents.send('state', state());
  const hold = engine.running && engine.settings.preventSleep;
  if (hold && powerId === null) powerId = powerSaveBlocker.start('prevent-app-suspension');
  if (!hold && powerId !== null) { powerSaveBlocker.stop(powerId); powerId = null; }
  if (tray) {
    tray.setToolTip(`CardPilot · ${engine.running ? 'Сбор активен' : 'На паузе'}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Открыть CardPilot', click: () => window.show() },
      { label: 'Приостановить сбор', enabled: engine.running, click: () => engine.pause() },
      { type: 'separator' },
      { label: 'Завершить', click: () => app.quit() }
    ]));
  }
}
function notify(body) {
  if (Notification.isSupported() && !demo && !smoke) new Notification({ title: 'CardPilot', body }).show();
}
function createWindow() {
  window = new BrowserWindow({
    width: 720, height: 485, minWidth: 620, minHeight: 420, backgroundColor: '#f8f9fa',
    title: 'CardPilot', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== uiURL) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_, __, callback) => callback(false));
  window.loadFile(uiFile);
  window.once('ready-to-show', () => { if (!smoke) window.show(); });
  window.on('close', event => {
    if (!quitting && engine.settings.closeToTray && tray && !smoke) {
      event.preventDefault(); window.hide();
    }
  });
  window.on('closed', () => { window = null; });
}
function createTray() {
  // A local template icon, with no remote asset requests.
  const image = nativeImage.createFromPath(path.join(__dirname, 'renderer', 'tray.png'));
  if (image.isEmpty()) return;
  if (process.platform === 'darwin') image.setTemplateImage(true);
  tray = new Tray(image.resize({ width: process.platform === 'darwin' ? 18 : 24, height: process.platform === 'darwin' ? 18 : 24 }));
  tray.on('click', () => window?.show());
}
async function login() {
  if (demo) throw new Error('В демонстрации вход отключён. Запустите обычный режим.');
  if (loginWindow) { loginWindow.show(); return; }
  if (accountOperation || engine.scanning) throw new Error('Дождитесь текущей операции.');
  engine.pause(null);
  const loginSession = session.fromPartition(`cardpilot-login-${Date.now()}`);
  loginSession.setPermissionRequestHandler((_, __, callback) => callback(false));
  loginSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.url === 'about:blank' || details.url.startsWith('data:') || details.url.startsWith('blob:')) return callback({});
    const allowed = isSteamLoginUrl(details.url);
    if (allowed) network.login++;
    callback({ cancel: !allowed });
  });
  const win = loginWindow = new BrowserWindow({
    width: 1040, height: 790, parent: window, title: 'Вход · steamcommunity.com · CardPilot',
    autoHideMenuBar: true,
    webPreferences: { session: loginSession, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-redirect']) win.webContents.on(event, (ev, url) => {
    if (!isSteamLoginUrl(url)) ev.preventDefault();
  });
  win.webContents.on('page-title-updated', ev => ev.preventDefault());
  win.webContents.on('did-navigate', (_, url) => {
    if (isSteamLoginUrl(url)) win.setTitle(`Вход · ${new URL(url).hostname} · CardPilot`);
  });
  let capturing = false;
  async function capture() {
    if (capturing || accountOperation || win.isDestroyed()) return;
    const cookies = await loginSession.cookies.get({ url: 'https://steamcommunity.com' });
    if (!cookies.some(c => c.name === 'steamLoginSecure' && c.value && c.value !== 'deleted')) return;
    capturing = true;
    accountOperation = true;
    try {
      const clean = sanitizeCookies(cookies);
      await engine.connect(clean);
      try { await store.saveSession(clean); }
      catch {
        await store.deleteSession();
        engine.log('Сессия работает до выхода. Системное хранилище недоступно; на диск она не записана.', 'warning');
      }
      if (!win.isDestroyed()) win.close();
    } catch (err) {
      engine.log(err.message, 'error');
      capturing = false;
    } finally { accountOperation = false; publish(); }
  }
  loginSession.cookies.on('changed', capture);
  win.webContents.on('did-finish-load', capture);
  win.on('closed', () => {
    loginWindow = null;
    loginSession.cookies.removeListener('changed', capture);
    loginSession.clearStorageData().catch(() => {});
    loginSession.clearCache().catch(() => {});
    publish();
  });
  await win.loadURL('https://steamcommunity.com/login/home/?goto=my%2Fbadges');
}
function registerIPC() {
  const handlers = {
    state: () => state(), login,
    logout: async () => {
      if (accountOperation || engine.scanning) throw new Error('Дождитесь завершения проверки.');
      accountOperation = true;
      try { loginWindow?.close(); engine.disconnect(); await store.deleteSession(); }
      finally { accountOperation = false; }
    },
    start: () => engine.start(), pause: () => engine.pause(), skip: () => engine.skip(),
    refresh: () => engine.refresh(), settings: (_, value) => engine.updateSettings(value),
    game: (_, id, patch) => engine.updateGame(id, patch),
    'open-steam': () => shell.openExternal('steam://open/main'),
    'catalog': (_, offset, term) => catalog.page(offset, term),
    'open-game-store': (_, id) => {
      if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) throw new Error('Некорректная игра.');
      return shell.openExternal(`steam://store/${id}`);
    },
    'export-logs': async () => {
      const result = await dialog.showSaveDialog(window, { title: 'Экспорт журнала', defaultPath: 'CardPilot-journal.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!result.canceled && result.filePath) await fs.writeFile(result.filePath, JSON.stringify({ version: app.getVersion(), logs: engine.logs }, null, 2), { mode: 0o600 });
      return !result.canceled;
    }
  };
  for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, async (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== uiURL) return { ok: false, error: 'Доступ запрещён.' };
    try { const value = await handler(event, ...args); return { ok: true, value }; }
    catch (err) { return { ok: false, error: err.message || 'Не удалось выполнить действие.' }; }
  });
}
app.whenReady().then(async () => {
  if (!['darwin', 'win32'].includes(process.platform)) throw new Error('Поддерживаются Windows и macOS.');
  // Demo gets a separate data directory; it cannot read or replace a real saved session.
  store = new Store(path.join(app.getPath('userData'), demo || smoke ? 'preview' : 'private'));
  await store.init();
  const preferences = await store.readJson('preferences.json', {});
  const web = demo ? require('../test/fixture-web.cjs').createFixtureWeb() : new SteamWeb({ fetchImpl: async (...args) => { network.steamcommunity++; return fetch(...args); } });
  try {
    engine = new Engine({ web, createWorker: demo ? () => ({ ready: Promise.resolve(), stop() {} }) : createNativeWorker, settings: preferences.settings, preferences: preferences.preferences, notify });
  } catch { engine = new Engine({ web, createWorker: createNativeWorker, notify }); }
  engine.on('change', publish);
  engine.persist = () => store.savePreferences(engine).catch(() => { throw new Error('Не удалось сохранить настройки на диск.'); });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ label: 'CardPilot', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'quit' }] }] : []),
    { label: 'Правка', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'Окно', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }] }
  ]));
  registerIPC();
  createWindow();
  createTray();
  if (demo) {
    await engine.connect([]);
    await engine.start();
    engine.log('Тестовый профиль: внешние запросы отключены.');
  } else if (!smoke) {
    try {
      const saved = await store.loadSession();
      if (saved) await engine.connect(saved);
    } catch { engine.log('Сохранённая сессия недоступна или истекла. Войдите в Steam снова.', 'warning'); }
  }
  tickTimer = setInterval(() => engine.tick().catch(() => {}), 10000);
  powerMonitor.on('suspend', () => engine.pause('Компьютер перешёл в сон. Возобновите сбор после пробуждения.'));
  powerMonitor.on('lock-screen', () => publish());
  app.on('activate', () => { if (window) window.show(); else createWindow(); });
  publish();
}).catch(err => { dialog.showErrorBox('CardPilot', err.message); app.quit(); });

app.on('window-all-closed', () => { if (!tray || process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  quitting = true;
  clearInterval(tickTimer);
  engine?.pause(null);
  loginWindow?.close();
  tray?.destroy(); tray = null;
});
