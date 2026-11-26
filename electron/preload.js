'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Espone all'interfaccia solo due canali controllati, nessun accesso diretto a Node.
contextBridge.exposeInMainWorld('crm', {
  call: (method, payload) => ipcRenderer.invoke('api', method, payload),
  system: (action, payload) => ipcRenderer.invoke('system', action, payload),
});
