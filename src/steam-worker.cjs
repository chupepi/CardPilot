'use strict';

// Isolated native Steamworks process. Never receives web cookies or a password.
const appId = Number(process.argv[2]);
const expectedId = process.argv[3];
const send = value => process.parentPort?.postMessage(value);
let timer;
try {
  if (!Number.isInteger(appId) || appId <= 0 || appId > 0xffffffff || !/^7656119\d{10}$/.test(expectedId)) throw new Error('input');
  process.env.SteamAppId = String(appId);
  process.env.SteamGameId = String(appId);
  const steam = require('steamworks.js').init(appId);
  const getId = () => String(steam.localplayer.getSteamId().steamId64);
  if (getId() !== expectedId) {
    send({ type: 'error', code: 'ACCOUNT' });
    process.exit(1);
  }
  if (!steam.apps.isSubscribedApp(appId)) throw new Error('ownership');
  const disconnected = steam.callback.register(require('steamworks.js').SteamCallback.SteamServersDisconnected, () => {
    send({ type: 'error', code: 'OFFLINE' }); process.exit(1);
  });
  send({ type: 'ready' });
  timer = setInterval(() => {
    void disconnected; // Keep the disconnect callback handle alive for the whole worker lifetime.
    try {
      if (getId() !== expectedId) throw new Error('offline');
      send({ type: 'heartbeat' });
    } catch { send({ type: 'error', code: 'OFFLINE' }); process.exit(1); }
  }, 10000);
  process.parentPort?.on('message', event => {
    if (event.data === 'stop') { clearInterval(timer); process.exit(0); }
  });
  // Parent crash/forced quit must not leave an idle process running indefinitely.
  const parentPid = process.ppid;
  setInterval(() => {
    try { process.kill(parentPid, 0); } catch { process.exit(0); }
  }, 3000);
} catch {
  send({ type: 'error', code: 'INIT' });
  process.exit(1);
}
