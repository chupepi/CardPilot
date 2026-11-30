'use strict';

const path = require('node:path');
const { utilityProcess } = require('electron');
function createNativeWorker(appId, steamId) {
  let settled = false;
  let stopped = false;
  let resolveReady;
  let rejectReady;
  let heartbeat = Date.now();
  const worker = {
    onFailure: null,
    ready: new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }),
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(watchdog);
      clearTimeout(timeout);
      if (!settled) { settled = true; rejectReady(new Error('Запуск отменён.')); }
      child.kill();
    }
  };
  const child = utilityProcess.fork(path.join(__dirname, 'steam-worker.cjs'), [String(appId), steamId], {
    serviceName: `CardPilot · ${appId}`,
    stdio: 'ignore',
    // macOS signed production builds need the corresponding library-validation entitlement.
    allowLoadingUnsignedLibraries: true
  });
  function fail(message) {
    if (stopped) return;
    const wasReady = settled;
    if (!settled) { settled = true; rejectReady(new Error(message)); }
    worker.stop();
    if (wasReady) worker.onFailure?.();
  }
  const timeout = setTimeout(() => fail('Steam не подтвердил запуск игры. Проверьте клиент и владение игрой.'), 20000);
  const watchdog = setInterval(() => {
    if (settled && Date.now() - heartbeat > 35000) fail('Клиент Steam перестал отвечать.');
  }, 5000);
  child.on('message', msg => {
    if (stopped) return;
    if (msg.type === 'ready') {
      heartbeat = Date.now();
      clearTimeout(timeout);
      if (!settled) { settled = true; resolveReady(); }
    } else if (msg.type === 'heartbeat') heartbeat = Date.now();
    else if (msg.type === 'error') fail(msg.code === 'ACCOUNT'
      ? 'В клиенте Steam открыт другой аккаунт. Войдите в один аккаунт в клиенте и CardPilot.'
      : 'Не удалось подключиться к Steam. Запустите клиент, войдите в аккаунт и проверьте владение игрой.');
  });
  child.on('exit', () => fail('Процесс Steam завершился. Сбор приостановлен.'));
  return worker;
}
module.exports = { createNativeWorker };
