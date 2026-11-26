'use strict';
// Server Linux senza interfaccia (lo stesso processo che gira nel container Docker), avviato come processo separato.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const totp = require('../server/totp');
const { fetchServerCert, pinnedPost } = require('../electron/pinned');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'headless.js')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const ready = (async () => {
    for (let i = 0; i < 100; i++) {
      if (/Console amministratore/.test(out)) return;
      if (child.exitCode !== null) break;
      await sleep(100);
    }
    throw new Error('Server non avviato:\n' + out);
  })();
  return { child, ready, log: () => out };
}

// Richiesta HTTP alla console con header a scelta (fetch non permette di cambiare Host).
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
    return r.json;
  };
  return {
    call: (method, payload) => post('/console/api', { method, payload }),
    system: (action, payload) => post('/console/system', { action, payload }),
    cookie: () => cookie,
  };
}

test('server Linux headless: console locale protetta, chiave separata, API per i client, sblocco', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-headless-'));
  const PORT = 20000 + Math.floor(Math.random() * 1000);
  const CPORT = PORT + 1000;
  const env = {
    LIBRECRM_DATA_DIR: path.join(tmp, 'data'), LIBRECRM_KEY_DIR: path.join(tmp, 'secrets'),
    LIBRECRM_PORT: String(PORT), LIBRECRM_CONSOLE_PORT: String(CPORT), LIBRECRM_CONSOLE_HOST: '127.0.0.1',
    LIBRECRM_HOSTS: '192.168.50.10, 100.90.1.2', LIBRECRM_AUTO_HOSTS: '0',
  };
  let srv = startServer(env);
  try {
    await srv.ready;
    assert.ok(fs.existsSync(path.join(tmp, 'secrets', 'librecrm.key')), 'chiave nella cartella separata');
    assert.ok(!fs.existsSync(path.join(tmp, 'data', 'librecrm.key')), 'nessuna chiave accanto al database');
    assert.ok(fs.existsSync(path.join(tmp, 'data', 'librecrm.db')));

    // Pagina dell'app con CSP che consente solo connessioni verso sé stessa
    const page = await req(CPORT);
    assert.equal(page.status, 200);
    assert.match(page.body, /connect-src 'self'/);
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal((await req(CPORT, { path: '/../package.json' })).status, 404, 'nessun file fuori da dist');

    // Difese: Host esterno (DNS rebinding), Origin esterno, header mancante
    assert.equal((await req(CPORT, { headers: { Host: 'evil.example' } })).status, 421);
    const body = JSON.stringify({ method: 'auth.status' });
    assert.equal((await req(CPORT, { method: 'POST', path: '/console/api', body, headers: { 'Content-Type': 'application/json' } })).status, 403);
    assert.equal((await req(CPORT, { method: 'POST', path: '/console/api', body, headers: { 'X-LibreCRM': '1', Origin: 'http://evil.example' } })).status, 403);

    // Configurazione iniziale dalla console: canale "server", chiave di recupero mostrata, 2FA obbligatoria
    const admin = consoleClient(CPORT);
    const boot = (await admin.system('startup')).data;
    assert.equal(boot.headless, true);
    assert.equal(boot.locked, false);
    assert.match(boot.recoveryKey, /^[A-Z2-7]{4}(-[A-Z2-7]{1,4})+$/);
    const recoveryKey = boot.recoveryKey;
    const en = await admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' });
    assert.equal(en.ok, true, en.error);
    const before = admin.cookie();
    const secret = en.data.secret.replace(/\s/g, '');
    assert.equal((await admin.call('auth.enroll2fa', { code: totp.codeAt(secret, totp.currentStep()) })).ok, true);
    assert.notEqual(admin.cookie(), before, 'cookie rinnovato dopo il login');
    assert.equal((await admin.call('users.list')).ok, true, 'area di configurazione disponibile nella console');
    assert.equal((await admin.call('auth.status')).data.adminArea, true);

    // Un'altra sessione senza login non vede nulla; il PDF richiede il login
    const other = consoleClient(CPORT);
    assert.equal((await other.call('users.list')).ok, false);
    assert.equal((await req(CPORT, { path: '/console/pdf?id=1' })).status, 403);
    assert.match((await other.system('pairing', { kind: 'desktop' })).error, /Sessione scaduta/);

    // Indirizzi annunciati: solo LIBRECRM_HOSTS (niente IP interni del container)
    const info = (await admin.system('info')).data;
    assert.equal(info.headless, true);
    assert.deepEqual(info.network.addresses, ['192.168.50.10', '100.90.1.2']);
    assert.deepEqual(info.network.vpnAddresses, ['100.90.1.2']);
    assert.match((await admin.system('network', { enabled: false })).error, /sempre attivo/);
    assert.match((await admin.system('changeDataDir')).error, /non disponibile/);
    const pc = (await admin.system('pairing', { kind: 'desktop', name: 'PC Linux' })).data;
    assert.match(pc.link, /h=192\.168\.50\.10,100\.90\.1\.2&/);

    // Il client si abbina via HTTPS con pinning, come con il server Windows
    const pinned = { host: '127.0.0.1', port: PORT, ...(await fetchServerCert({ host: '127.0.0.1', port: PORT }, pc.shortFingerprint)) };
    const paired = await pinnedPost(pinned, '/pair', { code: pc.code });
    assert.equal(paired.ok, true, paired.error);
    const dev = { 'X-Device-Token': paired.data.token };
    assert.match((await pinnedPost(pinned, '/api', { method: 'auth.setup', payload: {} }, dev)).error, /server/);

    // Limite ai tentativi falliti nella console
    const bad = consoleClient(CPORT);
    let last;
    for (let i = 0; i < 11; i++) last = await bad.call('auth.login', { username: 'nessuno', password: 'x' });
    assert.match(last.error, /Troppi tentativi/);

    // Chiave mancante (es. volume dei secret perso) → database bloccato → sblocco con la chiave di recupero
    srv.child.kill(); await sleep(500);
    fs.rmSync(path.join(tmp, 'secrets', 'librecrm.key'));
    srv = startServer(env);
    await srv.ready;
    const c2 = consoleClient(CPORT);
    const locked = (await c2.system('startup')).data;
    assert.equal(locked.locked, true);
    assert.match((await c2.call('auth.status')).error, /bloccato/);
    assert.match((await c2.system('unlock', { recoveryKey: 'AAAA-BBBB' })).error, /non valida|errata/);
    assert.equal((await c2.system('unlock', { recoveryKey })).ok, true);
    assert.ok(fs.existsSync(path.join(tmp, 'secrets', 'librecrm.key')), 'chiave salvata di nuovo');
    assert.equal((await c2.system('startup')).data.locked, false);
  } finally {
    srv.child.kill();
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignora */ }
  }
});
