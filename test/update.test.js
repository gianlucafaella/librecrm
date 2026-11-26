'use strict';
// Fase 7 (blocco I): pacchetti di aggiornamento firmati, chiavi autorizzate, installazione su Linux con ritorno indietro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const up = require('../server/update');
const boot = require('../server/boot');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); };

test('firma e verifica: integrità, chiave, piattaforma e versione', () => {
  const a = up.generateKeys();
  const b = up.generateKeys();
  const payload = Buffer.from('installer finto');
  const pkg = up.sign(payload, { platform: 'win32', version: '2.1.0', notes: 'Correzioni' }, a.privatePem);
  const opts = { trustedKeys: [a.publicKey], platform: 'win32', currentVersion: '2.0.0' };
  const r = up.verify(pkg, opts);
  assert.equal(r.manifest.version, '2.1.0');
  assert.equal(r.manifest.notes, 'Correzioni');
  assert.deepEqual(r.payload, payload);
  assert.throws(() => up.verify(pkg, { ...opts, trustedKeys: [b.publicKey] }), /non autorizzata/);
  assert.throws(() => up.verify(pkg, { ...opts, platform: 'linux' }), /per Windows/);
  assert.throws(() => up.verify(pkg, { ...opts, currentVersion: '2.1.0' }), /non è più recente/);
  assert.throws(() => up.verify(payload, opts), /non è un pacchetto/);
  const bad = Buffer.from(pkg); bad[0] ^= 1; // contenuto alterato
  assert.throws(() => up.verify(bad, opts), /non integro/);
  const bad2 = Buffer.from(pkg); bad2[payload.length + 5] ^= 1; // manifest alterato
  assert.throws(() => up.verify(bad2, opts), /danneggiato|Firma non valida|non autorizzata/);
  assert.equal(up.cmpVersion('2.10.0', '2.9.9') > 0, true);
});

test('chiavi autorizzate: editore fisso, chiavi dell\'amministratore aggiunte e rimosse', () => {
  const db = openDatabase(':memory:');
  const admin = createApi(db);
  const en = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(admin.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  assert.equal(ok(admin.call('updates.keys')).length, up.PUBLISHER_KEYS.length);
  const mine = up.generateKeys();
  ko(admin.call('updates.addKey', { name: 'Mia', key: 'abc' }), /32 byte/);
  ok(admin.call('updates.addKey', { name: 'Mia', key: mine.publicKey }));
  ko(admin.call('updates.addKey', { name: 'Mia', key: mine.publicKey }), /già autorizzata/);
  assert.equal(up.trustedKeys(db).includes(mine.publicKey), true);
  ko(admin.call('updates.removeKey', { key: up.PUBLISHER_KEYS[0] }), /editore/);
  ok(admin.call('updates.removeKey', { key: mine.publicKey }));
  assert.equal(up.trustedKeys(db).includes(mine.publicKey), false);
});

test('Linux: estrazione nella cartella aggiornamenti, prova e ritorno alla versione precedente', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lcupd-'));
  try {
    const zip = new JSZip();
    zip.file('server/headless.js', '// nuovo'); zip.file('package.json', '{"version":"2.1.0"}'); zip.file('dist/index.html', '<html>');
    await up.stage(await zip.generateAsync({ type: 'nodebuffer' }), '2.1.0', dir);
    assert.equal(fs.readFileSync(path.join(dir, '2.1.0', 'dist', 'index.html'), 'utf8'), '<html>');
    let st = up.readState(dir);
    assert.equal(st.pending, '2.1.0');
    const p = boot.plan(st, '2.0.0');
    assert.deepEqual(p, { version: '2.1.0', trial: true });
    // Non parte: si torna alla versione dell'immagine (current null) e la 2.1.0 è segnata come fallita.
    assert.deepEqual(boot.afterExit(st, p, 1, 1000), { ...st, pending: null, failed: '2.1.0' });
    assert.equal(boot.afterExit(st, p, 1, 10 * 60000), st); // errore dopo la prova: niente ritorno indietro
    st = boot.confirm(st, p);
    assert.deepEqual(st, { current: '2.1.0', previous: null, pending: null, failed: null });
    assert.deepEqual(boot.plan(st, '2.0.0'), { version: '2.1.0', trial: false });
    assert.deepEqual(boot.plan(st, '2.1.0'), { version: null, trial: false }); // immagine ricostruita più nuova
    assert.deepEqual(boot.plan({ pending: '2.0.5' }, '2.1.0'), { version: null, trial: false });
    // Zip senza server o con percorsi fuori cartella: rifiutato.
    const evil = new JSZip(); evil.file('../x.js', 'x'); evil.file('server/headless.js', ''); evil.file('package.json', '{}');
    await assert.rejects(up.stage(await evil.generateAsync({ type: 'nodebuffer' }), '2.2.0', dir), /non consentiti/);
    await assert.rejects(up.stage(Buffer.from('no'), '2.2.0', dir), /non è leggibile/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
