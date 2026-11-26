import { useEffect, useState } from 'react';
import { Offline, SessionExpired, Unpaired, call } from './net';

// Uso senza rete: le letture di campo e magazzino restano salvate sul telefono (IndexedDB) e si consultano offline;
// interventi, foto e movimenti di magazzino vanno in una coda inviata al server appena torna raggiungibile.
// Ogni operazione in coda ha un identificativo (uuid): il server la applica una sola volta anche se arriva due volte.
const CACHED = new Set(['auth.status', 'config.get', 'dashboard.summary', 'companies.list', 'contacts.list', 'products.list',
  'tickets.list', 'tickets.get', 'terminal.products', 'warehouses.list', 'locations.list']);
const SYNC_EVERY_MS = 30000;

let dbp = null;
const idb = () => dbp || (dbp = new Promise((resolve, reject) => {
  const r = indexedDB.open('librecrm', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('cache'); r.result.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true }); };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
}));
async function tx(store, mode, fn) {
  const d = await idb();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}

const state = { online: true, queue: [], user: null };
const changed = () => window.dispatchEvent(new Event('crm-sync'));
function setOnline(v) {
  if (state.online === v) return;
  state.online = v; changed();
  if (v) flush();
}
const refresh = () => tx('queue', 'readonly', (s) => s.getAll()).then((q) => { state.queue = q; changed(); });

const saved = (key) => tx('cache', 'readonly', (s) => s.get(key)).catch(() => undefined);

// Lettura: dal server quando raggiungibile (e salvata), altrimenti l'ultima copia salvata sul telefono.
// Senza rete la copia salvata arriva subito, senza attendere i tentativi di connessione.
export async function load(method, payload) {
  if (!CACHED.has(method)) return call(method, payload);
  const key = method + '|' + JSON.stringify(payload ?? null);
  if (!state.online) { const c = await saved(key); if (c !== undefined) return c; }
  try {
    const r = await call(method, payload);
    setOnline(true);
    tx('cache', 'readwrite', (s) => s.put(r, key)).catch(() => {});
    return r;
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    setOnline(false);
    const c = await saved(key);
    if (c === undefined) throw new Offline('Senza rete: questi dati non sono ancora salvati sul telefono');
    return c;
  }
}

let flushing = null;
const results = new Map();
// Invia la coda in ordine (prima l'intervento, poi le sue foto). Si ferma se il server non risponde.
export function flush() {
  if (flushing || !state.user) return flushing || Promise.resolve();
  flushing = (async () => {
    const q = await tx('queue', 'readonly', (s) => s.getAll());
    for (const it of q.filter((x) => x.user_id === state.user)) {
      try {
        results.set(it.uuid, await call('sync.push', { uuid: it.uuid, method: it.method, payload: it.payload }));
        await tx('queue', 'readwrite', (s) => s.delete(it.seq));
        setOnline(true);
      } catch (e) {
        if (e instanceof Offline) { setOnline(false); break; }
        if (e instanceof SessionExpired || e instanceof Unpaired) break;
        await tx('queue', 'readwrite', (s) => s.put({ ...it, error: e.message }));
      }
    }
  })().finally(() => { flushing = null; return refresh(); });
  return flushing;
}

// Scrittura che funziona anche senza rete. Ritorna { uuid, sent, result }.
export async function submit(method, payload) {
  const uuid = crypto.randomUUID();
  const seq = await tx('queue', 'readwrite', (s) => s.add({ uuid, method, payload, user_id: state.user, created_at: new Date().toISOString(), error: null }));
  if (flushing) await flushing;
  await flush();
  const left = await tx('queue', 'readonly', (s) => s.get(seq));
  if (left?.error) { await removeQueued(seq); throw new Error(left.error); } // rifiutata dal server (es. dati mancanti): si corregge subito
  if (left && method === 'interventions.addPhoto' && !left.payload.offline) {
    await tx('queue', 'readwrite', (s) => s.put({ ...left, payload: { ...left.payload, offline: true } })); // scattata senza rete, inviata dopo
  }
  await refresh();
  return { uuid, sent: !left, result: results.get(uuid) };
}

export const removeQueued = (seq) => tx('queue', 'readwrite', (s) => s.delete(seq)).then(refresh);
export const clearCache = () => tx('cache', 'readwrite', (s) => s.clear()).catch(() => {});
export const clearAll = () => Promise.all([clearCache(), tx('queue', 'readwrite', (s) => s.clear())]).then(refresh).catch(() => {});

// Senza rete: prova se il server è tornato raggiungibile (poi la coda parte da sola).
const probe = () => call('auth.status').then(() => setOnline(true)).catch(() => {});
export const retry = () => (state.online ? flush() : probe());

// Utente collegato: la coda si invia con il suo account, all'accesso, al ritorno della rete e ogni 30 secondi.
let timer = 0;
export function startSync(userId) {
  state.user = userId;
  clearInterval(timer);
  if (userId) timer = setInterval(retry, SYNC_EVERY_MS);
  refresh().then(flush).catch(() => {});
}
window.addEventListener('online', () => retry());

export function useSync() {
  const [, setN] = useState(0);
  useEffect(() => {
    const on = () => setN((n) => n + 1);
    window.addEventListener('crm-sync', on);
    return () => window.removeEventListener('crm-sync', on);
  }, []);
  const mine = state.queue.filter((x) => x.user_id === state.user);
  return { online: state.online, queue: mine, errors: mine.filter((x) => x.error) };
}
