'use strict';
// Console web del server headless: sessioni salvate solo quando servono, pulizia delle scadute,
// autorizzazione del caricamento dell'aggiornamento prima di leggere il corpo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createConsole } = require('../server/console');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');
const up = require('../server/update');

const ROOT = path.join(__dirname, '..');
const IDLE_MS = 30 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function req(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(b); } catch { /* testo */ }
        resolve({ status: res.statusCode, headers: res.headers, body: b, json });
      });
    });
    r.on('error', reject);
    r.end(body);
  });
}

function consoleClient(port) {
  let cookie = '';
  const post = async (p, payload) => {
    const r = await req(port, {
      method: 'POST', path: p, body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json', 'X-LibreCRM': '1', Origin: `http://localhost:${port}`, ...(cookie ? { Cookie: cookie } : {}) },
    });
    const set = r.headers['set-cookie'];
    if (set) cookie = set[0].split(';')[0];
    return r;
  };
  return {
    call: async (method, payload) => (await post('/console/api', { method, payload })).json,
    raw: (method, payload) => post('/console/api', { method, payload }),
    system: async (action, payload) => (await post('/console/system', { action, payload })).json,
    upload: (body) => req(port, {
      method: 'POST', path: '/console/update', body,
      headers: { 'Content-Type': 'application/octet-stream', 'X-LibreCRM': '1', Origin: `http://localhost:${port}`, ...(cookie ? { Cookie: cookie } : {}) },
    }),
    cookie: () => cookie,
    setCookie: (c) => { cookie = c; },
  };
}

// Richiesta di caricamento che invia solo gli header (e, se indicato, una parte del corpo) senza chiuderla.
function openUpload(port, cookie, length, partial) {
  const r = http.request({
    host: '127.0.0.1', port, method: 'POST', path: '/console/update',
    headers: { Host: `localhost:${port}`, 'X-LibreCRM': '1', 'Content-Length': String(length), ...(cookie ? { Cookie: cookie } : {}) },
  });
  const response = new Promise((resolve) => {
    r.on('response', (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b) })); });
    r.on('error', () => resolve(null));
  });
  r.flushHeaders();
  if (partial) r.write(partial);
  return { r, response };
}

test('console: sessioni salvate solo con login o 2FA in attesa, rotazione del token, pulizia delle scadute', async () => {
  const db = openDatabase(':memory:');
  const api = createApi(db);
  const system = async (action, payload, s) => ({ ok: true, data: api.call('auth.status', null, s).data });
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-console-'));
  fs.writeFileSync(path.join(dist, 'index.html'), "<meta http-equiv=\"Content-Security-Policy\" content=\"connect-src 'none'\">");
  const con = createConsole({ api, distDir: dist, system, documentHtml: () => '' });
  const port = await con.start(0, '127.0.0.1');
  try {
    // Richieste anonime: nessuna sessione creata, nessun cookie
    const anon = consoleClient(port);
    assert.equal((await req(port)).status, 200);
    assert.equal((await req(port, { path: '/console/pdf?id=1' })).status, 403);
    assert.equal((await anon.system('startup')).ok, true);
    const st = await anon.raw('auth.status');
    assert.equal(st.json.data.user, null);
    assert.equal(st.headers['set-cookie'], undefined);
    assert.equal((await anon.call('users.list')).ok, false);
    assert.equal((await anon.call('auth.login', { username: 'nessuno', password: 'x' })).ok, false);
    assert.equal(con.sessionCount(), 0, 'le richieste anonime non creano sessioni');
    assert.equal(anon.cookie(), '');

    // Configurazione iniziale: la 2FA in attesa crea la sessione, il completamento ruota il token
    const admin = consoleClient(port);
    const en = await admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' });
    assert.equal(en.ok, true, en.error);
    assert.equal(con.sessionCount(), 1, 'sessione con 2FA in attesa');
    const pendingCookie = admin.cookie();
    assert.ok(pendingCookie);
    const secret = en.data.secret.replace(/\s/g, '');
    assert.equal((await admin.call('auth.enroll2fa', { code: totp.codeAt(secret, totp.currentStep()) })).ok, true);
    assert.notEqual(admin.cookie(), pendingCookie, 'token rinnovato al login');
    assert.equal(con.sessionCount(), 1, 'il vecchio token è rimosso');
    assert.equal((await admin.call('users.list')).ok, true);
    const stale = consoleClient(port);
    stale.setCookie(pendingCookie);
    assert.equal((await stale.call('users.list')).ok, false, 'il token precedente non vale più');
    assert.equal((await admin.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Commerciale1', role: 'sales' })).ok, true);

    // Logout: la sessione viene rimossa
    assert.equal((await admin.call('auth.logout')).ok, true);
    assert.equal(con.sessionCount(), 0);
    assert.equal((await admin.call('users.list')).ok, false);

    // Login con 2FA in attesa: sessione salvata, poi abbandonata e rimossa dalla pulizia periodica
    const r = await admin.call('auth.login', { username: 'admin', password: 'Password1' });
    assert.equal(r.data.mfa, 'verify');
    assert.equal(con.sessionCount(), 1);
    con.sweep(Date.now() + IDLE_MS - 60 * 1000);
    assert.equal(con.sessionCount(), 1, 'sessione ancora attiva');
    con.sweep(Date.now() + IDLE_MS + 1);
    assert.equal(con.sessionCount(), 0, 'sessione abbandonata rimossa');
    assert.match((await admin.call('auth.verify2fa', { code: totp.codeAt(secret, totp.currentStep() + 1) })).error, /scaduto/);
    assert.equal(con.sessionCount(), 0);

    // Utente senza 2FA: login diretto, sessione salvata e poi scaduta per inattività
    const mario = consoleClient(port);
    assert.equal((await mario.call('auth.login', { username: 'mario', password: 'Commerciale1' })).ok, true);
    assert.equal(con.sessionCount(), 1);
    assert.equal((await mario.call('auth.status')).data.user.username, 'mario');
    con.sweep(Date.now() + IDLE_MS + 1);
    assert.equal(con.sessionCount(), 0);
    assert.equal((await mario.call('auth.status')).data.user, null, 'sessione scaduta per inattività');
  } finally {
    await con.stop();
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

test('console: caricamento dell\'aggiornamento autorizzato prima della lettura del corpo', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-upload-'));
  const PORT = 23000 + Math.floor(Math.random() * 1000);
  const CPORT = PORT + 1000;
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'headless.js')], {
    env: {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', LIBRECRM_BOOT: '1',
      LIBRECRM_DATA_DIR: path.join(tmp, 'data'), LIBRECRM_KEY_DIR: path.join(tmp, 'secrets'),
      LIBRECRM_PORT: String(PORT), LIBRECRM_CONSOLE_PORT: String(CPORT), LIBRECRM_CONSOLE_HOST: '127.0.0.1', LIBRECRM_AUTO_HOSTS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  try {
    for (let i = 0; i < 100 && !/Console amministratore/.test(out); i++) await sleep(100);
    assert.match(out, /Console amministratore/);

    // Anonimo: respinto subito, senza attendere il corpo annunciato
    const anon = openUpload(CPORT, '', 50 * 1024 * 1024);
    const a = await anon.response;
    assert.equal(a.status, 403);
    assert.match(a.json.error, /Sessione scaduta/);
    anon.r.destroy();

    const admin = consoleClient(CPORT);
    const en = await admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' });
    assert.equal((await admin.call('auth.enroll2fa', { code: totp.codeAt(en.data.secret.replace(/\s/g, ''), totp.currentStep()) })).ok, true);
    assert.equal((await admin.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Commerciale1', role: 'sales' })).ok, true);

    // Utente senza privilegi: respinto prima della lettura
    const mario = consoleClient(CPORT);
    assert.equal((await mario.call('auth.login', { username: 'mario', password: 'Commerciale1' })).ok, true);
    const m = await openUpload(CPORT, mario.cookie(), 50 * 1024 * 1024).response;
    assert.equal(m.status, 403);
    assert.match(m.json.error, /amministratori/);

    // Amministratore: dimensione dichiarata eccessiva respinta, pacchetto valido verificato
    assert.equal((await openUpload(CPORT, admin.cookie(), 301 * 1024 * 1024).response).status, 413);
    const keys = up.generateKeys();
    assert.equal((await admin.call('updates.addKey', { name: 'Test', key: keys.publicKey })).ok, true);
    const pkg = up.sign(Buffer.from('contenuto'), { platform: 'linux', version: '99.0.0', notes: 'Prova' }, keys.privatePem);
    const okRes = await admin.upload(pkg);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.ok, true, okRes.json.error);
    assert.equal(okRes.json.data.version, '99.0.0');
    const bad = Buffer.from(pkg); bad[0] ^= 1;
    assert.match((await admin.upload(bad)).json.error, /non integro/, 'la firma resta verificata');

    // Un caricamento alla volta; un client che si disconnette libera il posto
    const slow = openUpload(CPORT, admin.cookie(), 1024 * 1024, Buffer.alloc(1000));
    await sleep(200);
    assert.equal((await admin.upload(pkg)).status, 429);
    slow.r.destroy();
    await sleep(200);
    assert.equal((await admin.upload(pkg)).json.ok, true, 'risorse liberate dopo la disconnessione');
  } finally {
    child.kill();
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignora */ }
  }
});
