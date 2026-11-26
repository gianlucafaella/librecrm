import { Capacitor, registerPlugin } from '@capacitor/core';
import { parsePairLink } from '../../src/api';

// Client HTTPS verso il server LibreCRM. Le richieste passano dal plugin nativo PinnedHttp (Java), che accetta
// solo il certificato del server abbinato (impronta SHA-256) e controlla il certificato prima di inviare dati.
// Nei test fuori dall'APK il plugin è fornito da window.PinnedHttp.
const Pinned = Capacitor.isNativePlatform() ? registerPlugin('PinnedHttp') : window.PinnedHttp;
const K_PAIR = 'librecrm.pairing', K_TOKEN = 'librecrm.session';
const DEFAULT_PORT = 8787;
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignora */ } },
};

export const getPairing = () => store.get(K_PAIR);
export const hasToken = () => !!store.get(K_TOKEN);

export class SessionExpired extends Error {}
export class Unpaired extends Error {}
// Server non raggiungibile (senza rete o fuori ufficio): l'app lavora con i dati salvati sul telefono.
export class Offline extends Error {}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function shortFp(hex) {
  const bytes = hex.slice(0, 20).match(/../g).map((h) => parseInt(h, 16));
  let bits = 0, value = 0, out = '';
  for (const b of bytes) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  return out;
}
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '');

export function parseAddress(input) {
  const s = String(input || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(s);
  if (!m) throw new Error('Indirizzo del server non valido (es. 192.168.1.20:8787)');
  return { host: m[1], port: m[2] ? Number(m[2]) : DEFAULT_PORT };
}

// Errore di connessione prima dell'invio (il plugin lo segnala con il codice NOT_SENT): si può riprovare altrove.
const notSent = (e) => e && (e.code === 'NOT_SENT' || /^non connesso/.test(e.message || ''));

// Primo indirizzo del server che risponde con il certificato atteso (nessun dato inviato).
function reach(hosts, port, check) {
  return Promise.any(hosts.map(async (host) => {
    const cert = await Pinned.fetchCert({ host, port, timeout: 6000 });
    if (!check(cert.fingerprint)) throw new Error('impronta');
    return { host, port, fingerprint: cert.fingerprint };
  }));
}

async function post(server, path, body, headers = {}) {
  if (!Pinned) throw new Error('Connessione disponibile solo nell\'app Android');
  let res;
  const send = (to) => Pinned.post({ host: to.host, port: to.port, fingerprint: to.fingerprint, path, headers, body: JSON.stringify(body) });
  try {
    try {
      res = await send(server);
    } catch (e) {
      // Indirizzo in uso non raggiungibile (es. fuori ufficio): prova gli altri indirizzi del server (VPN) e ricorda quello buono.
      const others = (server.hosts || []).filter((h) => h !== server.host);
      if (!notSent(e) || !others.length) throw e;
      const found = await reach(others, server.port, (fp) => fp === server.fingerprint).catch(() => { throw e; });
      server.host = found.host;
      if (getPairing()) store.set(K_PAIR, { ...getPairing(), host: found.host });
      res = await send(server);
    }
  } catch (e) {
    if (/pin|certific/i.test(e.message || '')) throw new Error('Il certificato del server non corrisponde a quello abbinato: connessione rifiutata.');
    throw new Offline('Impossibile raggiungere il server. Verifica che sia acceso, con l\'accesso dai client attivo, e di essere sulla stessa rete o collegato alla VPN.');
  }
  let json;
  try { json = JSON.parse(res.body); } catch { throw new Error('Risposta non valida dal server'); }
  return { status: res.status, ...json };
}

// Abbinamento: il certificato viene accettato solo se l'impronta breve coincide con quella mostrata sul server.
// address può essere anche il link del QR (librecrm://pair?...), con indirizzi, impronta completa e codice.
export async function pair({ address, fingerprint, code, name }) {
  if (!Pinned) throw new Error('Abbinamento disponibile solo nell\'app Android');
  const link = parsePairLink(address);
  let server;
  if (link) {
    try { server = await reach(link.hosts.slice(0, 10), link.port, (fp) => fp === link.fingerprint); } catch {
      throw new Error('Nessun indirizzo del server raggiungibile con il certificato atteso. Sei sulla rete dell\'ufficio o collegato alla VPN?');
    }
    code = link.code;
  } else {
    const where = parseAddress(address);
    let cert;
    try { cert = await Pinned.fetchCert(where); } catch { throw new Error('Impossibile raggiungere il server a questo indirizzo.'); }
    if (shortFp(cert.fingerprint) !== norm(fingerprint)) throw new Error('L\'impronta del server non corrisponde: connessione interrotta (indirizzo sbagliato o possibile intercettazione).');
    server = { ...where, fingerprint: cert.fingerprint };
  }
  const r = await post(server, '/pair', { code, name: name || 'Telefono', kind: 'mobile' });
  if (!r.ok) throw new Error(r.error);
  store.set(K_PAIR, { ...server, hosts: r.data.hosts || [server.host], name: r.data.name, deviceToken: r.data.token });
  store.set(K_TOKEN, null);
}

export async function call(method, payload) {
  const p = getPairing();
  if (!p) throw new Unpaired('App non abbinata');
  const token = store.get(K_TOKEN);
  const r = await post(p, '/api', { method, payload }, { 'X-Device-Token': p.deviceToken, ...(token ? { Authorization: 'Bearer ' + token } : {}) });
  if (r.status === 401) { forget(); throw new Unpaired(r.error); }
  if (!r.ok) {
    if (/Sessione scaduta/.test(r.error || '')) { store.set(K_TOKEN, null); throw new SessionExpired(r.error); }
    throw new Error(r.error || 'Errore');
  }
  return r.data;
}

// Ritorna { user } oppure { mfa: 'verify' | 'enroll' } (amministratori).
export async function login(username, password) {
  const r = await call('auth.login', { username, password });
  store.set(K_TOKEN, r.token);
  return r;
}

export async function logout() {
  try { await call('auth.logout'); } catch { /* sessione già chiusa */ }
  store.set(K_TOKEN, null);
}

export function forget() { store.set(K_TOKEN, null); store.set(K_PAIR, null); }
