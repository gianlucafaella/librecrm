import { Capacitor, registerPlugin } from '@capacitor/core';

// Funzioni del telefono (plugin Java LibreDevice): dati del dispositivo, GPS, apertura file, stampa/PDF.
// Nei test fuori dall'APK il plugin è fornito da window.LibreDevice.
export const Device = Capacitor.isNativePlatform() ? registerPlugin('LibreDevice') : window.LibreDevice;

const NO = () => { throw new Error('Funzione disponibile solo nell\'app Android'); };

export const deviceInfo = () => (Device ? Device.info() : Promise.resolve({ id: '', manufacturer: '', model: '', os: navigator.userAgent.slice(0, 40), app: '', ips: [] }));
// Posizione con l'ora del satellite; null se non disponibile (permesso negato, GPS spento, nessun segnale).
export const gpsFix = () => (Device ? Device.location().then((g) => ({ ...g, time: new Date(g.time).toISOString() })).catch(() => null) : Promise.resolve(null));

// Apre un file ricevuto come data URL con l'app del telefono (PDF, immagini, documenti).
export function openDataUrl(name, dataUrl) {
  if (!Device) NO();
  const [head, data] = dataUrl.split(',');
  return Device.openFile({ name, data, mime: /data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream' });
}

// Stampa di sistema di Android: si sceglie "Salva come PDF" o una stampante.
export function printHtml(html, name) {
  if (!Device) NO();
  return Device.printHtml({ html, name });
}
