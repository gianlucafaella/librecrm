'use strict';
// Database cifrato, chiave, certificato e server HTTPS con abbinamento dei dispositivi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { openDatabase, copyDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const keystore = require('../server/keystore');
const { createNetServer, ensureTls } = require('../server/net');
const { shortFingerprint } = require('../server/x509');
const { fetchServerCert, pinnedPost, shortFp } = require('../electron/pinned');
const totp = require('../server/totp');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-test-'));
// "Protezione" finta al posto di DPAPI: basta che sia reversibile.
const fakeOs = { protect: (s) => Buffer.from('P:' + s), unprotect: (b) => { const s = b.toString(); if (!s.startsWith('P:')) throw new Error('x'); return s.slice(2); } };

test('database cifrato: illeggibile senza chiave, copia di backup cifrata', () => {
  const dir = tmp();
  const file = path.join(dir, 'crm.db');
  const key = crypto.randomBytes(32);
  const db = openDatabase(file, key);
  db.prepare("INSERT INTO settings (key, value) VALUES ('company_name', 'Segreto Spa')").run();
  const bak = path.join(dir, 'bak.db');
  copyDatabase(db, bak);
  db.close();
  for (const f of [file, bak]) {
    const raw = fs.readFileSync(f);
    assert.ok(!raw.subarray(0, 16).toString('latin1').startsWith('SQLite format 3'), 'intestazione in chiaro');
    assert.ok(!raw.includes(Buffer.from('Segreto Spa')), 'dati in chiaro nel file');
    assert.throws(() => openDatabase(f, crypto.randomBytes(32)), /Chiave del database errata/);
    assert.throws(() => openDatabase(f), /Chiave del database errata/);
    const again = openDatabase(f, key);
    assert.equal(again.prepare("SELECT value FROM settings WHERE key='company_name'").get().value, 'Segreto Spa');
    again.close();
  }
});

test('chiave: creata una volta, protetta dal sistema, recuperabile con la chiave di recupero', async () => {
  const dir = tmp();
  const dbFile = path.join(dir, 'crm.db');
  const first = await keystore.loadOrCreateKey(dir, dbFile, fakeOs);
  assert.equal(first.created, true);
  assert.equal(first.key.length, 32);
  assert.ok(!fs.readFileSync(path.join(dir, keystore.KEY_FILE)).toString().includes(first.key.toString('base64')));
  openDatabase(dbFile, first.key).close();
  const second = await keystore.loadOrCreateKey(dir, dbFile, fakeOs);
  assert.equal(second.created, false);
  assert.ok(second.key.equals(first.key));
  // File della chiave non leggibile (altro PC/utente) → serve la chiave di recupero
  const otherOs = { ...fakeOs, unprotect: () => { throw new Error('DPAPI'); } };
  assert.equal((await keystore.loadOrCreateKey(dir, dbFile, otherOs)).key, null);
  fs.unlinkSync(path.join(dir, keystore.KEY_FILE));
  assert.match((await keystore.loadOrCreateKey(dir, dbFile, fakeOs)).reason, /non è presente/);
  const rec = keystore.formatRecoveryKey(first.key);
  assert.match(rec, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
  assert.ok(keystore.parseRecoveryKey(rec.toLowerCase().replace(/-/g, ' ')).equals(first.key));
  assert.throws(() => keystore.parseRecoveryKey('ABCD-EFGH'), /non valida/);
});

test('rete HTTPS: pinning, abbinamento monouso, permessi per canale, revoca', async () => {
  const db = openDatabase(':memory:');
  const api = createApi(db);
  const en = api.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }).data;
  const secret = en.secret.replace(/\s/g, '');
  assert.equal(api.call('auth.enroll2fa', { code: totp.codeAt(secret, totp.currentStep()) }).ok, true);
  api.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Mario2026', role: 'sales' });
  const tlsCfg = ensureTls(db);
  assert.deepEqual(ensureTls(db), tlsCfg, 'certificato stabile tra un avvio e l\'altro');
  const net = createNetServer({ api, db, tls: tlsCfg });
  const PORT = 18000 + Math.floor(Math.random() * 1000);
  const st = await net.start(PORT, '127.0.0.1');
  try {
    assert.equal(st.running, true);
    assert.equal(st.shortFingerprint, shortFingerprint(st.fingerprint));
    assert.equal(shortFp(st.fingerprint), st.shortFingerprint);
    const where = { host: '127.0.0.1', port: PORT };

    // Abbinamento: impronta sbagliata → nessun dato inviato
    await assert.rejects(fetchServerCert(where, 'AAAA-AAAA-AAAA-AAAA'), /non corrisponde/);
    const pinned = { ...where, ...(await fetchServerCert(where, st.shortFingerprint.toLowerCase())) };
    assert.equal(pinned.fingerprint, st.fingerprint);
    // Un certificato diverso (server sostituito/intercettato) viene rifiutato
    const fake = { ...pinned, fingerprint: '00'.repeat(32) };
    await assert.rejects(pinnedPost(fake, '/api', { method: 'auth.status' }), /non corrisponde/);

    const post = (p, body, headers) => pinnedPost(pinned, p, body, headers);
    assert.equal((await post('/api', { method: 'auth.status' })).status, 401, 'senza dispositivo abbinato');
    assert.equal((await post('/api', { method: 'auth.status' }, { Origin: 'https://sito-malevolo.example' })).status, 403);
    assert.match((await post('/pair', { code: '1234-5678' })).error, /non valido/);

    const pc = net.createPairing({ kind: 'mobile', name: 'Telefono Mario', createdBy: 1 });
    assert.match((await post('/pair', { code: pc.code, kind: 'desktop' })).error, /telefono/, 'tipo di dispositivo verificato');
    assert.match(pc.code, /^\d{4}-\d{4}$/);
    const paired = await post('/pair', { code: pc.code });
    assert.equal(paired.ok, true);
    assert.match((await post('/pair', { code: pc.code })).error, /non valido/, 'codice monouso');
    const dev = { 'X-Device-Token': paired.data.token };

    const st0 = await post('/api', { method: 'auth.status' }, dev);
    assert.equal(st0.data.user, null);
    assert.equal(st0.data.channel, 'mobile');
    assert.match((await post('/api', { method: 'auth.setup', payload: { username: 'x1x', full_name: 'X', password: 'Password1' } }, dev)).error, /server/);

    const login = await post('/api', { method: 'auth.login', payload: { username: 'mario', password: 'Mario2026' } }, dev);
    assert.match(login.data.token, /^[a-f0-9]{64}$/);
    const auth = { ...dev, Authorization: 'Bearer ' + login.data.token };
    assert.equal((await post('/api', { method: 'companies.list' }, auth)).ok, true);
    // Default mobile: niente eliminazioni
    const comp = await post('/api', { method: 'companies.save', payload: { name: 'Da telefono' } }, auth);
    assert.match((await post('/api', { method: 'companies.delete', payload: { id: comp.data.id } }, auth)).error, /permessi/);
    // Il token di sessione non vale con un altro dispositivo
    const pc2 = net.createPairing({ kind: 'desktop', name: 'PC ufficio', createdBy: 1 });
    const dev2 = { 'X-Device-Token': (await post('/pair', { code: pc2.code })).data.token };
    assert.match((await post('/api', { method: 'companies.list' }, { ...dev2, Authorization: auth.Authorization })).error, /Sessione/);

    // Admin dalla rete: serve la 2FA e l'area di configurazione resta chiusa
    const al = await post('/api', { method: 'auth.login', payload: { username: 'admin', password: 'Password1' } }, dev2);
    assert.equal(al.data.mfa, 'verify');
    const aauth = { ...dev2, Authorization: 'Bearer ' + al.data.token };
    assert.match((await post('/api', { method: 'companies.list' }, aauth)).error, /Sessione/);
    const v = await post('/api', { method: 'auth.verify2fa', payload: { code: totp.codeAt(secret, totp.currentStep() + 1) } }, aauth);
    assert.equal(v.ok, true, v.error);
    assert.equal((await post('/api', { method: 'companies.list' }, aauth)).ok, true);
    assert.match((await post('/api', { method: 'users.list' }, aauth)).error, /solo sul server/);

    // Revoca: il dispositivo e le sue sessioni smettono subito di funzionare
    const devId = net.devices().find((d) => d.name === 'Telefono Mario').id;
    assert.equal(net.revokeDevice(devId, 1), true);
    assert.equal((await post('/api', { method: 'companies.list' }, auth)).status, 401);
    assert.equal((await post('/api', { method: 'companies.list' }, aauth)).ok, true, 'gli altri dispositivi restano attivi');
    assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='revoke'").get());
  } finally {
    await net.stop();
  }
});

test('rete remota: indirizzi VPN, link del QR, fallback solo se la richiesta non è partita', async () => {
  const { serverHosts, isVpnAddress, pairingLink } = require('../server/net');
  assert.equal(isVpnAddress('100.64.0.1'), true);
  assert.equal(isVpnAddress('100.127.255.1'), true);
  assert.equal(isVpnAddress('100.128.0.1'), false);
  assert.equal(isVpnAddress('192.168.1.10'), false);
  const hosts = serverHosts(['crm.tailnet.ts.net']);
  assert.equal(hosts[hosts.length - 1], 'crm.tailnet.ts.net', 'nomi extra in coda');
  const firstVpn = hosts.findIndex(isVpnAddress);
  if (firstVpn >= 0) assert.ok(hosts.slice(firstVpn).every((h) => isVpnAddress(h) || !/^\d/.test(h)), 'LAN prima della VPN');

  const { parsePairLink } = await import('../src/api.js');
  const fp = 'ab'.repeat(32);
  const link = pairingLink({ hosts: ['192.168.1.10', '100.70.1.2'], port: 8787, fingerprint: fp, code: '1234-5678' });
  assert.deepEqual(parsePairLink(link), { hosts: ['192.168.1.10', '100.70.1.2'], port: 8787, fingerprint: fp, code: '12345678' });
  assert.equal(parsePairLink('192.168.1.10:8787'), null, 'un indirizzo normale non è un link');
  assert.throws(() => parsePairLink('librecrm://pair?h=x&p=1&f=zz&c=1'), /non valido/);

  const db = openDatabase(':memory:');
  const api = createApi(db);
  api.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' });
  const net = createNetServer({ api, db, tls: ensureTls(db), extraHosts: () => ['crm.example.ts.net'] });
  const PORT = 19000 + Math.floor(Math.random() * 1000);
  const st = await net.start(PORT, '127.0.0.1');
  try {
    const pc = net.createPairing({ kind: 'desktop', name: 'PC remoto', createdBy: 1 });
    assert.match(pc.link, /^librecrm:\/\/pair\?/);
    assert.match(pc.qr, /^data:image\/svg\+xml/);
    const l = parsePairLink(pc.link);
    assert.equal(l.fingerprint, st.fingerprint, 'il link porta l\'impronta completa');
    assert.ok(l.hosts.includes('crm.example.ts.net'));
    // Impronta completa (dal QR) accettata quanto quella breve
    const pinned = { host: '127.0.0.1', port: PORT, ...(await fetchServerCert({ host: '127.0.0.1', port: PORT }, st.fingerprint)) };
    const r = await pinnedPost(pinned, '/pair', { code: pc.code });
    assert.equal(r.ok, true, r.error);
    assert.ok(r.data.hosts.includes('crm.example.ts.net'), 'il server comunica i suoi indirizzi');
    // Porta chiusa: errore "non inviato" → il client può riprovare su un altro indirizzo senza doppioni
    await assert.rejects(pinnedPost({ ...pinned, port: PORT + 1 }, '/api', { method: 'auth.status' }), (e) => e.notSent === true);
    // Certificato sbagliato: connessione avvenuta, nessun fallback
    await assert.rejects(pinnedPost({ ...pinned, fingerprint: '00'.repeat(32) }, '/api', {}), (e) => e.notSent === false);
  } finally {
    await net.stop();
  }
});
