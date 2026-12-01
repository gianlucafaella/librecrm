'use strict';
// Server Linux/Docker: sposta i dati dal database cifrato al server database di LIBRECRM_DB_URL (vuoto).
//   docker compose stop librecrm
//   docker compose run --rm librecrm node server/migrate-db.js
// Poi riavvia con LIBRECRM_DB_URL impostato nel file .env.
const fs = require('fs');
const path = require('path');
const { openSqlite } = require('./db');
const keystore = require('./keystore');
const { migrateFromSqlite } = require('./dbx');

const DATA_DIR = path.resolve(process.env.LIBRECRM_DATA_DIR || '/data');
const KEY_DIR = path.resolve(process.env.LIBRECRM_KEY_DIR || '/secrets');

function main() {
  const url = process.env.LIBRECRM_DB_URL;
  if (!url) throw new Error('Imposta LIBRECRM_DB_URL con l\'indirizzo del server database di destinazione');
  const file = path.join(DATA_DIR, 'librecrm.db');
  if (!fs.existsSync(file)) throw new Error(`Database cifrato non trovato: ${file}`);
  const keyFile = path.join(KEY_DIR, keystore.KEY_FILE);
  const hex = fs.readFileSync(keyFile, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error(`Chiave del database non valida: ${keyFile}`);
  const src = openSqlite(file, Buffer.from(hex, 'hex'));
  try {
    const counts = migrateFromSqlite(src, { url });
    const rows = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(`Dati spostati: ${rows} righe in ${Object.keys(counts).length} tabelle, conteggi verificati.`);
    console.log('Il database cifrato resta nella cartella dati come copia. Avvia LibreCRM con LIBRECRM_DB_URL impostato.');
  } finally { src.close(); }
}

try { main(); } catch (e) { console.error(`Errore: ${e.message}`); process.exit(1); }
