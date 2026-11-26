'use strict';
// LibreCRM Client (Windows): stessa interfaccia del server, ma tutti i dati arrivano dal server via HTTPS pinnato.
// Sul PC resta solo l'abbinamento (indirizzo, certificato del server, token del dispositivo protetto con DPAPI).
// L'area di configurazione non esiste qui: il server rifiuta i metodi admin da qualsiasi client.
const { app, ipcMain, Menu, session, safeStorage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fetchServerCert, pinnedPost } = require('./pinned');
const { createMainWindow, savePdf, saveXml } = require('./window');

const USER_DIR = app.getPath('userData');
const PAIR_FILE = path.join(USER_DIR, 'client.json');
const LOG_FILE = path.join(USER_DIR, 'logs', 'librecrm-client.log');
const DEFAULT_PORT = 8787;

function logError(where, err) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${where}: ${err && err.stack ? err.stack : err}\n`);
  } catch { /* il logging non deve mai bloccare l'app */ }
}

async function readPairing() {
  try {
    const p = JSON.parse(fs.readFileSync(PAIR_FILE, 'utf8'));
    return { ...p, deviceToken: (await safeStorage.decryptStringAsync(Buffer.from(p.deviceToken, 'base64'))).result };
  } catch { return null; }
}
async function writePairing(p) {
  fs.mkdirSync(USER_DIR, { recursive: true });
  fs.writeFileSync(PAIR_FILE, JSON.stringify({ ...p, deviceToken: (await safeStorage.encryptStringAsync(p.deviceToken)).toString('base64') }, null, 2));
}

// "192.168.1.20", "192.168.1.20:8787", "server.tailnet.ts.net:9000" → { host, port }
function parseAddress(input) {
  const s = String(input || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(s);
  if (!m) throw new Error('Indirizzo del server non valido (es. 192.168.1.20 oppure 192.168.1.20:8787)');
  const port = m[2] ? Number(m[2]) : DEFAULT_PORT;
  if (port < 1 || port > 65535) throw new Error('Porta non valida');
  return { host: m[1], port };
}

if (!app.requestSingleInstanceLock()) app.quit();
let win;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
process.on('uncaughtException', (e) => logError('uncaught', e));

app.whenReady().then(async () => {
  let pairing = await readPairing();
  let sessionToken = null;

  async function call(method, payload) {
    if (!pairing) return { ok: false, error: 'Client non abbinato al server' };
    const headers = { 'X-Device-Token': pairing.deviceToken };
    if (sessionToken) headers.Authorization = 'Bearer ' + sessionToken;
    let r;
    try {
      r = await send('/api', { method, payload }, headers);
    } catch (e) {
      return { ok: false, error: `${e.message}. Verifica che il server sia acceso e raggiungibile.` };
    }
    if (r.status === 401) return { ok: false, error: r.error, revoked: true };
    if (method === 'auth.login' && r.ok) { sessionToken = r.data.token; delete r.data.token; }
    if (method === 'auth.logout') sessionToken = null;
    if (!r.ok && /Sessione scaduta/.test(r.error || '')) sessionToken = null;
    return { ok: r.ok, data: r.data, error: r.error };
  }

  // Primo indirizzo raggiungibile che presenta il certificato atteso (impronta completa o breve).
  async function reach(targets, expected, timeout) {
    try {
      return await Promise.any(targets.map(async (w) => ({ ...w, ...(await fetchServerCert(w, expected, timeout)) })));
    } catch (e) {
      const errs = e.errors || [e];
      throw errs.find((x) => /impronta/i.test(x.message)) || errs[0];
    }
  }

  // Richiesta al server; se l'indirizzo in uso non risponde (richiesta non partita) prova gli altri indirizzi
  // del server (rete locale, VPN) e ricorda quello che funziona.
  async function send(path, body, headers) {
    try {
      return await pinnedPost(pairing, path, body, headers);
    } catch (e) {
      const others = (pairing.hosts || []).filter((h) => h !== pairing.host).map((h) => ({ host: h, port: pairing.port }));
      if (!e.notSent || !others.length) throw e;
      const found = await reach(others, pairing.fingerprint, 5000).catch(() => null);
      if (!found) throw e;
      pairing = { ...pairing, host: found.host };
      await writePairing(pairing);
      return pinnedPost(pairing, path, body, headers);
    }
  }

  // p: { address, fingerprint (breve), code } digitati, oppure { hosts, port, fingerprint (completa), code } dal link.
  async function pair(p) {
    const targets = Array.isArray(p && p.hosts) && p.hosts.length
      ? p.hosts.slice(0, 10).map((h) => parseAddress(`${h}:${p.port}`))
      : [parseAddress(p && p.address)];
    const found = await reach(targets, p && p.fingerprint);
    const server = { host: found.host, port: found.port, cert: found.cert, fingerprint: found.fingerprint };
    const name = String((p && p.name) || os.hostname()).slice(0, 100);
    const r = await pinnedPost(server, '/pair', { code: p && p.code, name, kind: 'desktop' });
    if (!r.ok) throw new Error(r.error);
    const where = server;
    pairing = { ...server, hosts: r.data.hosts || targets.map((t) => t.host), name: r.data.name, deviceToken: r.data.token };
    await writePairing(pairing);
    return { host: where.host, port: where.port, name: r.data.name };
  }

  ipcMain.handle('api', (_e, method, payload) => call(String(method), payload));

  ipcMain.handle('system', async (_e, action, payload) => {
    try {
      if (action === 'startup') {
        return { ok: true, data: { mode: 'client', paired: !!pairing, server: pairing && { host: pairing.host, port: pairing.port, name: pairing.name } } };
      }
      if (action === 'pair') return { ok: true, data: await pair(payload) };
      if (action === 'forget') {
        if (sessionToken) await call('auth.logout');
        pairing = null; sessionToken = null;
        fs.rmSync(PAIR_FILE, { force: true });
        return { ok: true, data: true };
      }
      if (action === 'pdf') {
        const doc = await call('documents.get', { id: payload && payload.id });
        if (!doc.ok) return doc;
        const settings = await call('settings.get');
        if (!settings.ok) return settings;
        return await savePdf(win, doc.data, settings.data);
      }
      if (action === 'xml') {
        const res = await call('documents.fatturapa', { id: payload && payload.id });
        return res.ok ? await saveXml(win, res.data) : res;
      }
      return { ok: false, error: 'Operazione disponibile solo sul server' };
    } catch (e) {
      if (!/Server non raggiungibile|impronta|Codice|codice|Indirizzo|Porta|certificato/i.test(e.message)) logError('system.' + action, e);
      return { ok: false, error: e.message };
    }
  });

  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  Menu.setApplicationMenu(null);
  win = createMainWindow('LibreCRM');
});

app.on('window-all-closed', () => app.quit());
