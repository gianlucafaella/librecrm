'use strict';
// Chiave del database: 32 byte casuali (AES-256 di SQLCipher).
// Sul disco esiste solo cifrata dal sistema operativo (protect/unprotect: DPAPI su Windows tramite Electron safeStorage).
// La "chiave di recupero" è la stessa chiave scritta in base32: serve se il file protetto non è più leggibile
// (PC nuovo, utente Windows diverso, reinstallazione del sistema).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { base32, unbase32 } = require('./totp');

const KEY_FILE = 'librecrm.key';

const formatRecoveryKey = (key) => base32(key).match(/.{1,4}/g).join('-');

function parseRecoveryKey(text) {
  const key = unbase32(text);
  if (key.length !== 32) throw new Error('Chiave di recupero non valida');
  return key;
}

async function saveKey(dir, key, protect) {
  fs.writeFileSync(path.join(dir, KEY_FILE), await protect(key.toString('hex')));
}

// Ritorna { key, created } oppure { key: null, reason } se serve la chiave di recupero.
async function loadOrCreateKey(dir, dbFile, { protect, unprotect }) {
  const file = path.join(dir, KEY_FILE);
  if (fs.existsSync(file)) {
    try {
      const hex = await unprotect(fs.readFileSync(file));
      if (/^[a-f0-9]{64}$/.test(hex)) return { key: Buffer.from(hex, 'hex'), created: false };
    } catch { /* file protetto da un altro utente o da un altro PC */ }
    return { key: null, reason: 'La chiave del database non è leggibile su questo PC o con questo utente.' };
  }
  // Anche con un server database esterno la chiave serve (protegge la password in database.json).
  if (fs.existsSync(dbFile) || fs.existsSync(path.join(path.dirname(dbFile), 'database.json'))) return { key: null, reason: 'Il file della chiave del database non è presente.' };
  const key = crypto.randomBytes(32);
  await saveKey(dir, key, protect);
  return { key, created: true };
}

module.exports = { KEY_FILE, formatRecoveryKey, parseRecoveryKey, saveKey, loadOrCreateKey };
