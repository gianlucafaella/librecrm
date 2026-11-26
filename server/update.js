'use strict';
// Pacchetti di aggiornamento firmati (Ed25519). Formato di un file:
//   [contenuto: installer .exe (Windows) o .zip con dist/ + server/ (Linux)] [manifest JSON] [firma 64 byte]
//   [lunghezza del manifest, uint32 BE] ["LCUPDT01"]
// La firma copre il manifest, che contiene sha256 e dimensione del contenuto: niente aggiornamenti non firmati.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from('LCUPDT01');
const PRODUCT = 'librecrm-server';
const PLATFORMS = ['win32', 'linux'];
// Chiavi pubbliche dell'editore (incluse nel programma). L'amministratore può aggiungerne di sue.
const PUBLISHER_KEYS = require('./update-keys.json');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fail = (m) => { throw new Error(m); };

function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

// Chiave pubblica in formato testo: base64 dei 32 byte grezzi Ed25519.
const rawPublic = (keyObj) => keyObj.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const publicFromRaw = (b64) => {
  const raw = Buffer.from(String(b64 || '').trim(), 'base64');
  if (raw.length !== 32) fail('Chiave pubblica non valida: servono 32 byte Ed25519 in base64');
  return crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
};
const fingerprint = (b64) => sha256(Buffer.from(b64, 'base64')).slice(0, 16);

function generateKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicKey: rawPublic(publicKey), privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
}

function sign(payload, { platform, version, notes = '' }, privatePem) {
  if (!PLATFORMS.includes(platform)) fail('Piattaforma non valida');
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('Versione non valida (es. 2.1.0)');
  const key = crypto.createPrivateKey(privatePem);
  const manifest = Buffer.from(JSON.stringify({ product: PRODUCT, platform, version, size: payload.length, sha256: sha256(payload), notes, created: new Date().toISOString(), key: rawPublic(crypto.createPublicKey(key)) }));
  const len = Buffer.alloc(4); len.writeUInt32BE(manifest.length);
  return Buffer.concat([payload, manifest, crypto.sign(null, manifest, key), len, MAGIC]);
}

// Verifica completa: firma di una chiave autorizzata, integrità, prodotto, piattaforma e versione più recente.
function verify(buf, { trustedKeys, platform, currentVersion }) {
  if (buf.length < 80 || !buf.subarray(-8).equals(MAGIC)) fail('Il file non è un pacchetto di aggiornamento LibreCRM firmato');
  const mlen = buf.readUInt32BE(buf.length - 12);
  const mEnd = buf.length - 12 - 64;
  if (mlen > 64 * 1024 || mlen > mEnd) fail('Pacchetto danneggiato');
  const mBuf = buf.subarray(mEnd - mlen, mEnd);
  const sig = buf.subarray(mEnd, mEnd + 64);
  let m; try { m = JSON.parse(mBuf.toString('utf8')); } catch { fail('Pacchetto danneggiato'); }
  if (!trustedKeys.includes(m.key)) fail('Pacchetto firmato con una chiave non autorizzata');
  if (!crypto.verify(null, mBuf, publicFromRaw(m.key), sig)) fail('Firma non valida: il pacchetto è stato modificato');
  const payload = buf.subarray(0, mEnd - mlen);
  if (payload.length !== m.size || sha256(payload) !== m.sha256) fail('Contenuto non integro: il pacchetto è stato modificato');
  if (m.product !== PRODUCT) fail('Pacchetto di un altro prodotto');
  if (m.platform !== platform) fail(`Pacchetto per ${m.platform === 'win32' ? 'Windows' : 'Linux'}: questo server è ${platform === 'win32' ? 'Windows' : 'Linux'}`);
  if (cmpVersion(m.version, currentVersion) <= 0) fail(`La versione ${m.version} non è più recente di quella installata (${currentVersion})`);
  return { manifest: { version: m.version, platform: m.platform, notes: m.notes, created: m.created, signer: fingerprint(m.key), publisher: PUBLISHER_KEYS.includes(m.key) }, payload };
}

// Linux: estrae lo zip in <updatesDir>/<versione> e lo segna da provare al prossimo avvio (vedi boot.js).
async function stage(payload, version, updatesDir) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(payload).catch(() => fail('Lo zip del pacchetto non è leggibile'));
  if (!zip.file('server/headless.js') || !zip.file('package.json')) fail('Lo zip non contiene server/headless.js e package.json');
  const dir = path.join(updatesDir, version);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [name, entry] of Object.entries(zip.files)) {
    const out = path.resolve(dir, name);
    if (!out.startsWith(path.resolve(dir) + path.sep)) fail('Lo zip contiene percorsi non consentiti');
    if (entry.dir) { fs.mkdirSync(out, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, await entry.async('nodebuffer'));
  }
  const st = readState(updatesDir);
  writeState(updatesDir, { ...st, pending: version });
  return dir;
}

// Chiavi autorizzate: quelle dell'editore + quelle aggiunte dall'amministratore (server_secrets 'update_keys').
function customKeys(db) { try { return JSON.parse(db.prepare("SELECT value FROM server_secrets WHERE key='update_keys'").get()?.value) || []; } catch { return []; } }
const trustedKeys = (db) => [...PUBLISHER_KEYS, ...customKeys(db).map((k) => k.key)];

const stateFile = (d) => path.join(d, 'state.json');
function readState(d) { try { return JSON.parse(fs.readFileSync(stateFile(d), 'utf8')); } catch { return { current: null, previous: null, pending: null }; } }
function writeState(d, s) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(stateFile(d), JSON.stringify(s, null, 2)); }

module.exports = { EXIT_UPDATE: 75, customKeys, trustedKeys, MAGIC, PLATFORMS, PUBLISHER_KEYS, cmpVersion, generateKeys, sign, verify, stage, readState, writeState, publicFromRaw, fingerprint };
