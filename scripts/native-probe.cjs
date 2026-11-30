'use strict';
// Only loads the native module. Does not initialize a game or contact a Steam account.
try {
  const steamworks = require('steamworks.js');
  process.parentPort.postMessage({ ok: typeof steamworks.init === 'function' && typeof steamworks.SteamCallback.SteamServersDisconnected === 'number', arch: process.arch });
} catch (error) { process.parentPort.postMessage({ ok: false, error: error.message }); }
setTimeout(() => process.exit(0), 50);
