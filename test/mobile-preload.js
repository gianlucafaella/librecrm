'use strict';
// Solo per test/mobile-e2e.js: espone un PinnedHttp equivalente al plugin Java dell'APK.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('PinnedHttp', {
  fetchCert: (o) => ipcRenderer.invoke('pinned.fetchCert', o),
  post: (o) => ipcRenderer.invoke('pinned.post', o).then((r) => { if (r.error) throw new Error(r.error); return r; }),
});

// Equivalente del plugin Java LibreDevice: dati fissi del telefono e GPS simulato; file aperti e stampe registrati dal test.
contextBridge.exposeInMainWorld('LibreDevice', {
  info: () => Promise.resolve({ id: 'a1b2c3d4e5f60718', manufacturer: 'TestPhone', model: 'T1', os: 'Android 15 (API 35)', app: '2.1.0', ips: ['192.168.1.50'] }),
  location: () => Promise.resolve({ lat: 45.464211, lon: 9.191383, accuracy: 6, altitude: 120, time: Date.now(), provider: 'gps', mock: false }),
  openFile: (o) => ipcRenderer.invoke('device.record', 'openFile', o),
  printHtml: (o) => ipcRenderer.invoke('device.record', 'printHtml', o),
});
