'use strict';
// Scelta e configurazione del database (server Windows e Linux): cifrato su questo computer oppure
// server PostgreSQL, MySQL/MariaDB, SQL Server. La configurazione sta in <cartella dati>/database.json
// con la password cifrata con la chiave del database; su Linux si può usare LIBRECRM_DB_URL.
const fs = require('fs');
const path = require('path');
const { DB_CONFIG, sealSecret } = require('./db');
const v = require('./validate');

const ENGINES = { postgres: { label: 'PostgreSQL', port: 5432 }, mysql: { label: 'MySQL / MariaDB', port: 3306 }, mssql: { label: 'Microsoft SQL Server', port: 1433 } };

const configFile = (dataDir) => path.join(dataDir, DB_CONFIG);

// Primo avvio: nessun database e nessuna scelta fatta.
function needsChoice(dataDir, dbFile) {
  return !process.env.LIBRECRM_DB_URL && !fs.existsSync(dbFile) && !fs.existsSync(configFile(dataDir));
}

// Dati del modulo → configurazione di connessione validata.
function parseInput(p) {
  p = p || {};
  if (!ENGINES[p.engine]) v.fail('Scegli il tipo di database');
  const host = v.text(p.host, 'Server', { required: true, max: 253 });
  if (!/^[A-Za-z0-9.\-:[\]\\_]+$/.test(host)) v.fail('Indirizzo del server non valido');
  const port = p.port === '' || p.port == null ? ENGINES[p.engine].port : Number(p.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) v.fail('Porta non valida');
  const name = (x, label) => { const s = v.text(x, label, { required: true, max: 63 }); if (!/^[A-Za-z0-9_.$-]+$/.test(s)) v.fail(`${label}: usa solo lettere, numeri, _ . - $`); return s; };
  const cfg = { engine: p.engine, host, port, database: name(p.database, 'Nome del database'), user: name(p.user, 'Utente'), password: String(p.password || ''), ssl: p.ssl ? (p.ssl === 'insecure' ? 'insecure' : true) : false };
  if (cfg.password.length > 200) v.fail('Password troppo lunga');
  if (p.engine === 'postgres' && p.schema) cfg.schema = name(p.schema, 'Schema');
  return cfg;
}

function test(p) {
  const cfg = parseInput(p);
  try { return { ...require('./dbx').testConnection(cfg), engine: cfg.engine }; } catch (e) {
    v.fail(`Connessione non riuscita: ${e.message}`);
  }
}

function save(dataDir, cfg, key) {
  const { password, ...rest } = cfg;
  fs.writeFileSync(configFile(dataDir), JSON.stringify({ ...rest, password: password ? sealSecret(password, key) : null, savedAt: new Date().toISOString() }, null, 2));
}

// Usa un server database alla prima configurazione: vuoto (viene preparato) o già di LibreCRM.
function choose(dataDir, p, key) {
  const info = test(p);
  if (!info.empty && !info.schemaVersion) v.fail('Il database contiene già altre tabelle: usa un database vuoto dedicato a LibreCRM');
  save(dataDir, parseInput(p), key);
  return info;
}

// Sposta i dati dal database cifrato al server indicato (che deve essere vuoto).
function migrate(dataDir, sqliteDb, p, key) {
  const cfg = parseInput(p);
  if (!test(p).empty) v.fail('Il database di destinazione non è vuoto');
  let counts;
  try { counts = require('./dbx').migrateFromSqlite(sqliteDb, cfg); } catch (e) { v.fail(`Spostamento non riuscito: ${e.message}`); }
  save(dataDir, cfg, key);
  return { rows: Object.values(counts).reduce((a, b) => a + b, 0) };
}

// Descrizione per le impostazioni (mai la password).
function describe(dataDir, db) {
  if (process.env.LIBRECRM_DB_URL) {
    const c = require('./dbx').parseUrl(process.env.LIBRECRM_DB_URL);
    return { engine: c.engine, label: ENGINES[c.engine].label, host: c.host, port: c.port, database: c.database, user: c.user, fromEnv: true };
  }
  if (!db || !db.external) return { engine: 'sqlite', label: 'Database cifrato su questo computer' };
  const { engine, host, port, database, user, schema, ssl } = JSON.parse(fs.readFileSync(configFile(dataDir), 'utf8'));
  return { engine, label: ENGINES[engine].label, host, port, database, user, schema, ssl: !!ssl };
}

module.exports = { ENGINES, needsChoice, parseInput, test, choose, migrate, describe };
