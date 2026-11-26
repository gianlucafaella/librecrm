'use strict';
// Solo per test/mobile-e2e.js: espone un PinnedHttp equivalente al plugin Java dell'APK.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('PinnedHttp', {
  fetchCert: (o) => ipcRenderer.invoke('pinned.fetchCert', o),
  post: (o) => ipcRenderer.invoke('pinned.post', o).then((r) => { if (r.error) throw new Error(r.error); return r; }),
});
