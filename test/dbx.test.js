'use strict';
// Database esterni: traduzione SQL (sempre) e, con LIBRECRM_TEST_DB impostato, spostamento dei dati da SQLite
// e aggiornamento dello schema su un server vero (PostgreSQL, MySQL/MariaDB, SQL Server).
const test = require('node:test');
const assert = require('node:assert/strict');
const { openSqlite, MIGRATIONS } = require('../server/db');
const S = require('../server/dbx/sql');
const dbx = require('../server/dbx');

const ref = openSqlite(':memory:');
const schema = S.readSchema(ref);
const tr = (engine, sql) => S.translate(engine, sql, schema).sql;

test('traduzione: segnaposti, data/ora, upsert, NOCASE, parole riservate', () => {
  assert.equal(tr('postgres', 'SELECT * FROM users WHERE id=? AND (? IS NULL OR role=?)'), 'SELECT * FROM users WHERE id=$1 AND ($2::text IS NULL OR role=$3)');
  assert.match(tr('postgres', 'INSERT INTO companies (name) VALUES (?)'), /RETURNING id$/);
  assert.match(tr('postgres', 'UPDATE devices SET last_seen=CURRENT_TIMESTAMP WHERE id=?'), /to_char\(now\(\) AT TIME ZONE 'UTC'/);
  assert.equal(tr('mysql', 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
    'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value=VALUES(value)');
  assert.equal(tr('postgres', 'INSERT OR REPLACE INTO server_secrets (key, value) VALUES (?,?)'),
    'INSERT INTO server_secrets (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value');
  assert.equal(tr('mysql', 'INSERT OR IGNORE INTO sdi_inbox (provider, ref) VALUES (?,?)'), 'INSERT IGNORE INTO sdi_inbox (provider, ref) VALUES (?,?)');
  assert.match(tr('mssql', 'INSERT OR IGNORE INTO sdi_inbox (provider, ref) VALUES (?,?)'), /^MERGE INTO sdi_inbox .* WHEN NOT MATCHED THEN INSERT/);
  assert.equal(tr('mysql', 'SELECT * FROM companies ORDER BY name COLLATE NOCASE'), 'SELECT * FROM companies ORDER BY name COLLATE utf8mb4_unicode_ci');
  assert.equal(tr('postgres', 'SELECT 1 FROM documents WHERE a=1 AND 0'), 'SELECT 1 FROM documents WHERE a=1 AND 1=0');
  assert.match(tr('postgres', "SELECT group_concat(method, ',') FROM receipt_payments"), /string_agg\(method, ','\)/);
  assert.match(tr('mysql', "SELECT 1 FROM receipts r WHERE date(r.created_at, 'localtime')=?"), /CONVERT_TZ\(r\.created_at/);
  assert.match(tr('postgres', "SELECT 1 FROM documents WHERE due_date < date('now','localtime')"), /due_date < to_char\(now\(\),'YYYY-MM-DD'\)/);
  // il testo tra apici non viene mai toccato
  assert.equal(tr('postgres', "SELECT 'key ? CURRENT_TIMESTAMP' x"), "SELECT 'key ? CURRENT_TIMESTAMP' x");
  assert.equal(tr('mssql', 'SELECT id FROM products WHERE barcode=? OR code=? ORDER BY barcode=? DESC LIMIT 1'),
    'SELECT id FROM products WHERE barcode=@p1 OR code=@p2 ORDER BY CASE WHEN barcode=@p3 THEN 1 ELSE 0 END DESC OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY');
  assert.throws(() => tr('postgres', 'VACUUM INTO ?'), /database esterno/);
});

test('schema generato per ogni motore da tutte le tabelle delle migrazioni', () => {
  const names = Object.keys(schema.tables);
  assert.ok(names.length > 30);
  for (const e of S.ENGINES) {
    for (const n of names) assert.match(S.createTable(e, schema.tables[n], schema.indexes), new RegExp(`^CREATE TABLE ${n} \\(`));
  }
  assert.match(S.createTable('mysql', schema.tables.settings, schema.indexes), /`key` VARCHAR\(255\)/);
  assert.match(S.createTable('postgres', schema.tables.users, schema.indexes), /username TEXT COLLATE nocase/);
});

const URL = process.env.LIBRECRM_TEST_DB;

// Un database/schema esterno vuoto (openExternal lo riempirebbe con i dati iniziali).
function emptyTarget() {
  const probe = dbx.openExternal({ url: URL }, { isolate: true });
  const name = `${probe.isolated}_m`;
  const engine = probe.engine;
  probe.exec(engine === 'postgres' ? `CREATE SCHEMA ${name}` : `CREATE DATABASE ${name}`);
  probe.close();
  if (engine === 'postgres') return { url: URL, schema: name };
  const u = new globalThis.URL(URL);
  u.pathname = `/${name}`;
  return { url: u.toString() };
}

test('sposta i dati dal database cifrato a un database esterno vuoto', { skip: !URL && 'LIBRECRM_TEST_DB non impostato' }, () => {
  const src = openSqlite(':memory:');
  src.prepare('INSERT INTO companies (name, city) VALUES (?, ?)').run('Rossi Srl', 'Milano');
  src.prepare('INSERT INTO companies (name) VALUES (?)').run('Bianchi Spa');
  const target = emptyTarget();
  const counts = dbx.migrateFromSqlite(src, target);
  assert.equal(counts.companies, 2);
  const db = dbx.openExternal(target);
  try {
    assert.deepEqual(db.prepare('SELECT name FROM companies ORDER BY id').pluck().all(), ['Rossi Srl', 'Bianchi Spa']);
    // la numerazione degli id prosegue dopo i dati copiati
    assert.equal(db.prepare('INSERT INTO companies (name) VALUES (?)').run('Verdi').lastInsertRowid, 3);
    assert.throws(() => dbx.migrateFromSqlite(src, target), /non è vuoto/);
  } finally { db.close(); src.close(); }
});

test('aggiornamento: tabelle e colonne nuove vengono aggiunte', { skip: !URL && 'LIBRECRM_TEST_DB non impostato' }, () => {
  const N = MIGRATIONS.length;
  const prev = openSqlite(':memory:', null, N - 1);
  const had = new Set(prev.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all());
  prev.close();
  const added = Object.keys(schema.tables).filter((t) => !had.has(t));
  assert.ok(added.length, 'l\'ultima migrazione crea almeno una tabella');

  const db = dbx.openExternal({ url: URL }, { isolate: true });
  try {
    // riporta il database alla versione precedente: via le tabelle nuove e una colonna
    if (db.engine === 'mysql') db.exec('SET FOREIGN_KEY_CHECKS=0');
    for (const t of added.reverse()) db.exec(`DROP TABLE ${t}${db.engine === 'postgres' ? ' CASCADE' : ''}`);
    if (db.engine === 'mysql') db.exec('SET FOREIGN_KEY_CHECKS=1');
    db.exec('ALTER TABLE companies DROP COLUMN website');
    db.exec(`UPDATE librecrm_meta SET v='${N - 1}' WHERE k='schema_version'`);
    dbx.syncSchema(db);
    assert.equal(db.pragma('user_version', { simple: true }), N);
    for (const t of added) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0);
    db.prepare('INSERT INTO companies (name, website) VALUES (?, ?)').run('Web', 'https://example.org');
    assert.equal(db.prepare('SELECT website FROM companies WHERE name=?').pluck().get('Web'), 'https://example.org');
  } finally { db.close(); }
});

test('riavvio: il server riapre il database esterno da database.json con la chiave', { skip: !URL && 'LIBRECRM_TEST_DB non impostato' }, () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const crypto = require('crypto');
  const { openDatabase, DB_CONFIG, sealSecret } = require('../server/db');
  const target = emptyTarget();
  const c = { ...dbx.parseUrl(target.url), ...(target.schema ? { schema: target.schema } : {}) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-dbx-'));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(dir, DB_CONFIG), JSON.stringify({ ...c, password: sealSecret(c.password, key) }));
  const saved = process.env.LIBRECRM_TEST_DB;
  delete process.env.LIBRECRM_TEST_DB;
  try {
    const db = openDatabase(path.join(dir, 'librecrm.db'), key);
    assert.equal(db.external, c.engine);
    db.prepare('INSERT INTO companies (name) VALUES (?)').run('Dopo il riavvio');
    db.close();
    const again = openDatabase(path.join(dir, 'librecrm.db'), key);
    assert.equal(again.prepare('SELECT COUNT(*) n FROM companies').get().n, 1);
    again.close();
    assert.throws(() => openDatabase(path.join(dir, 'librecrm.db'), crypto.randomBytes(32)), /Chiave del database errata/);
    assert.ok(!fs.existsSync(path.join(dir, 'librecrm.db')));
  } finally { process.env.LIBRECRM_TEST_DB = saved; }
});
