// The few things the page needs from Windows itself.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('kotatsu', {
  pickFolder: (current) => ipcRenderer.invoke('pick-folder', current),
  showInFolder: (target) => ipcRenderer.invoke('show-in-folder', target),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  leaveFullscreen: () => ipcRenderer.invoke('leave-fullscreen'),
  watching: (on) => ipcRenderer.invoke('watching', on),
  showWindow: () => ipcRenderer.invoke('show-window'),
  anilistLogin: (clientId) => ipcRenderer.invoke('anilist-login', clientId),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
})
