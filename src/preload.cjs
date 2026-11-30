'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cardpilot', {
  snapshot: () => ipcRenderer.invoke('state'),
  login: () => ipcRenderer.invoke('login'),
  logout: () => ipcRenderer.invoke('logout'),
  start: () => ipcRenderer.invoke('start'),
  pause: () => ipcRenderer.invoke('pause'),
  skip: () => ipcRenderer.invoke('skip'),
  refresh: () => ipcRenderer.invoke('refresh'),
  settings: value => ipcRenderer.invoke('settings', value),
  game: (id, patch) => ipcRenderer.invoke('game', id, patch),
  exportLogs: () => ipcRenderer.invoke('export-logs'),
  openSteam: () => ipcRenderer.invoke('open-steam'),
  catalog: (offset, term) => ipcRenderer.invoke('catalog', offset, term),
  openGameStore: id => ipcRenderer.invoke('open-game-store', id),
  onState: callback => {
    const listener = (_, state) => callback(state);
    ipcRenderer.on('state', listener);
    return () => ipcRenderer.removeListener('state', listener);
  }
});
