const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('viz', {
  onSettings: cb => ipcRenderer.on('settings', (_, s) => cb(s)),
  update: patch => ipcRenderer.send('update', patch),
  setIgnore: ignore => ipcRenderer.send('set-ignore', ignore),
  dragStart: () => ipcRenderer.send('drag-start'),
  dragEnd: () => ipcRenderer.send('drag-end'),
  menu: () => ipcRenderer.send('menu'),
  openSettings: () => ipcRenderer.send('open-settings'),

  // settings window
  closeSettings: () => ipcRenderer.send('close-settings'),
  resetPosition: () => ipcRenderer.send('reset-position'),
  setLogin: on => ipcRenderer.send('set-login', on),

  // player
  onPlayerCmd: cb => ipcRenderer.on('player-cmd', (_, action) => cb(action)),
  playerPlaying: playing => ipcRenderer.send('player-playing', playing),
  listDir: dir => ipcRenderer.invoke('music:list', dir),
  collect: dir => ipcRenderer.invoke('music:collect', dir),
  meta: file => ipcRenderer.invoke('music:meta', file),
  durations: files => ipcRenderer.invoke('music:durations', files),
  chooseRoot: () => ipcRenderer.invoke('music:choose-root'),
});
