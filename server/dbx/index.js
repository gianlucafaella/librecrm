'use strict';
// Database esterno (PostgreSQL, MySQL/MariaDB, SQL Server) con la stessa interfaccia sincrona di
// better-sqlite3 usata dai servizi: prepare().get/all/run/pluck, transaction(), close().
// Lo schema non ha migrazioni proprie: si genera dalle migrazioni SQLite (database di riferimento in memoria).
const path = require('path');
const crypto = require('crypto');
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');
const S = require('./sql');

const TIMEOUT_MS = 90000;

function parseUrl(url) {
  const u = new URL(url);
  const engine = { 'postgres:': 'postgres', 'postgresql:': 'postgres', 'mysql:': 'mysql', 'mariadb:': 'mysql', 'mssql:': 'mssql', 'sqlserver:': 'mssql' }[u.protocol];
  if (!engine) throw new Error(`Indirizzo database non valido: ${u.protocol}`);
  return {
    engine, host: u.hostname, port: u.port ? Number(u.port) : undefined,
    user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, '') || undefined, ssl: u.searchParams.get('ssl') || false,
  };
}

class Bridge {
  constructor(cfg) {
    this.shared = new SharedArrayBuffer(4);
    this.flag = new Int32Array(this.shared);
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { cfg, shared: this.shared, port: port2 }, transferList: [port2] });
    this.worker.unref();
    this.port.unref();
  }

  call(msg) {
    if (!this.worker) throw new Error('Database chiuso');
    Atomics.store(this.flag, 0, 0);
    this.port.postMessage(msg);
    if (Atomics.wait(this.flag, 0, 0, TIMEOUT_MS) === 'timed-out') throw new Error('Il server database non risponde');
    const r = receiveMessageOnPort(this.port).message;
    if (r.rows) for (const row of r.rows) for (const k in row) if (row[k] instanceof Uint8Array && !Buffer.isBuffer(row[k])) row[k] = Buffer.from(row[k].buffer, row[k].byteOffset, row[k].byteLength);
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r;
  }

  close() {
    if (!this.worker) return;
    try { this.call({ op: 'close' }); } catch { /* già chiuso */ }
    this.worker.terminate();
    this.worker = null;
  }
}

const normParams = (args) => (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v));

class Statement {
  constructor(db, sql) {
    this.db = db;
    this.source = sql;
    this.t = S.translate(db.engine, sql, db.schema);
    this.isPluck = false;
  }

  pluck(on = true) { this.isPluck = on; return this; }

  exec(args) { return this.db.bridge.call({ op: 'query', sql: this.t.sql, params: normParams(args) }); }

  all(...args) {
    const rows = this.exec(args).rows;
    return this.isPluck ? rows.map((r) => Object.values(r)[0]) : rows;
  }

  get(...args) { return this.all(...args)[0]; }

  run(...args) {
    const r = this.exec(args);
    let id = r.lastId != null ? r.lastId : r.rows && r.rows[0] && this.t.returnsId ? Object.values(r.rows[0])[0] : null;
    if (this.t.explicitId && !this.db.bulk) this.db.fixIdentity(this.t.insertTable);
    if (id == null) id = 0;
    return { changes: r.changes, lastInsertRowid: Number(id) };
  }
}

class ExternalDatabase {
  constructor(cfg, schema) {
    this.engine = cfg.engine;
    this.external = cfg.engine;
    this.schema = schema;
    this.bridge = new Bridge(cfg);
    this.depth = 0;
    this.bulk = false;
    this.cache = new Map();
    this.bridge.call({ op: 'connect' });
  }

  get inTransaction() { return this.depth > 0; }
  get open() { return !!this.bridge.worker; }

  prepare(sql) {
    let st = this.cache.get(sql);
    if (!st) { st = new Statement(this, sql); if (this.cache.size < 2000) this.cache.set(sql, st); }
    // ogni chiamata restituisce un oggetto proprio (pluck() non deve influenzare gli altri)
    const own = Object.create(st);
    own.isPluck = false;
    return own;
  }

  exec(sql) { this.bridge.call({ op: 'batch', sql }); }

  // Solo user_version (versione dello schema) ha senso fuori da SQLite.
  pragma(text, opts = {}) {
    if (/^user_version$/i.test(String(text).trim())) {
      const v = Number((this.query("SELECT v FROM librecrm_meta WHERE k='schema_version'")[0] || {}).v || 0);
      return opts.simple ? v : [{ user_version: v }];
    }
    return [];
  }

  transaction(fn) {
    const db = this;
    return function (...args) {
      const level = db.depth;
      const sp = `sp_${level}`;
      db.bridge.call({ op: 'tx', action: level === 0 ? 'begin' : 'savepoint', name: sp });
      db.depth++;
      try {
        const r = fn.apply(this, args);
        db.depth--;
        db.bridge.call({ op: 'tx', action: level === 0 ? 'commit' : 'release', name: sp });
        return r;
      } catch (e) {
        db.depth--;
        try { db.bridge.call({ op: 'tx', action: level === 0 ? 'rollback' : 'rollbackTo', name: sp }); } catch { /* connessione persa */ }
        throw e;
      }
    };
  }

  // Dopo un INSERT con id esplicito la sequenza di PostgreSQL va riallineata (MySQL e SQL Server lo fanno da soli).
  fixIdentity(table) {
    if (this.engine !== 'postgres') return;
    const id = this.schema.tables[table].idCol;
    this.bridge.call({ op: 'query', sql: `SELECT setval(pg_get_serial_sequence('${table}','${id}'), COALESCE((SELECT MAX(${id}) FROM ${table}),0)+1, false)`, params: [] });
  }

  query(sql, params = []) { return this.bridge.call({ op: 'query', sql, params }).rows; }

  close() { this.bridge.close(); }
}

// ---------- Schema ----------

function introspect(db) {
  const q = {
    postgres: ["SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema=current_schema()",
      'SELECT indexname n FROM pg_indexes WHERE schemaname=current_schema()',
      "SELECT constraint_name n FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY' AND table_schema=current_schema()"],
    mysql: ['SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema=DATABASE()',
      'SELECT DISTINCT index_name n FROM information_schema.statistics WHERE table_schema=DATABASE()',
      "SELECT constraint_name n FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY' AND table_schema=DATABASE()"],
    mssql: ["SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema=SCHEMA_NAME()",
      'SELECT name n FROM sys.indexes WHERE name IS NOT NULL',
      "SELECT constraint_name n FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY'"],
  }[db.engine];
  const tables = {};
  for (const r of db.query(q[0])) {
    const t = String(r.t || r.TABLE_NAME).toLowerCase();
    (tables[t] = tables[t] || new Set()).add(String(r.c || r.COLUMN_NAME).toLowerCase());
  }
  const names = (rows) => new Set(rows.map((r) => String(r.n || r.INDEX_NAME || r.CONSTRAINT_NAME).toLowerCase()));
  return { tables, indexes: names(db.query(q[1])), fks: names(db.query(q[2])) };
}

const META = 'librecrm_meta';
function readVersion(db, have) {
  if (!have.tables[META]) return 0;
  const r = db.query(`SELECT v FROM ${META} WHERE k='schema_version'`)[0];
  return r ? Number(r.v) : 0;
}

function copyRows(db, table, rows) {
  if (!rows.length) return;
  const t = db.schema.tables[table];
  const cols = Object.keys(rows[0]).filter((c) => t.cols.some((x) => x.name === c));
  const st = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
  const identity = db.engine === 'mssql' && t.idCol && cols.includes(t.idCol);
  if (identity) db.exec(`SET IDENTITY_INSERT ${table} ON`);
  try {
    for (const r of rows) st.run(cols.map((c) => r[c]));
  } finally { if (identity) db.exec(`SET IDENTITY_INSERT ${table} OFF`); }
  if (t.idCol && cols.includes(t.idCol)) db.fixIdentity(table);
}

function addForeignKeys(db, t, have) {
  for (const fk of S.foreignKeys(db.engine, t)) {
    const name = /CONSTRAINT (\w+)/.exec(fk.base)[1];
    if (have.fks.has(name)) continue;
    try { db.exec(fk.base + fk.action); } catch (e) {
      // SQL Server rifiuta più percorsi di cancellazione a cascata: il vincolo resta, senza azione automatica
      if (db.engine === 'mssql' && fk.action && /cascade paths|cycles/i.test(e.message)) db.exec(fk.base); else throw e;
    }
  }
}

// Allinea il database esterno alla versione delle migrazioni. source: database SQLite da cui copiare i dati
// delle tabelle create ora (predefinito: il riferimento, cioè i dati iniziali come causali e sezioni).
function syncSchema(db, { source = null } = {}) {
  const { openSqlite, MIGRATIONS } = require('../db');
  const N = MIGRATIONS.length;
  let have = introspect(db);
  const current = readVersion(db, have);
  if (current > N) throw new Error('Il database è stato aggiornato da una versione più recente di LibreCRM');
  if (current === N && !source) return;
  if (source && Object.keys(have.tables).some((t) => t !== META && db.schema.tables[t])) throw new Error('Il database di destinazione non è vuoto');

  const refN = openSqlite(':memory:', null, N);
  const refV = current ? openSqlite(':memory:', null, current) : null;
  const from = source || refN;
  try {
    if (db.engine === 'postgres') db.exec("DO $$ BEGIN CREATE COLLATION IF NOT EXISTS nocase (provider = icu, locale = 'und-u-ks-level2', deterministic = false); END $$");
    if (!have.tables[META]) {
      const text = db.engine === 'mysql' ? 'LONGTEXT' : db.engine === 'mssql' ? 'NVARCHAR(MAX)' : 'TEXT';
      db.exec(`CREATE TABLE ${META} (k VARCHAR(64) NOT NULL PRIMARY KEY, v ${text})`);
    }
    const order = Object.keys(db.schema.tables);
    const created = [];
    for (const name of order) {
      const t = db.schema.tables[name];
      if (!have.tables[name]) { db.exec(S.createTable(db.engine, t, db.schema.indexes)); created.push(name); continue; }
      for (const c of t.cols) {
        if (have.tables[name].has(c.name)) continue;
        const def = S.createTable(db.engine, { ...t, cols: [c], pk: [], idCol: null, uniques: [] }, db.schema.indexes);
        const colDef = /\(\n {2}(.*)\n\)/s.exec(def)[1];
        db.exec(`ALTER TABLE ${name} ADD ${db.engine === 'postgres' || db.engine === 'mysql' ? 'COLUMN ' : ''}${colDef}`);
      }
    }
    db.bulk = true;
    db.transaction(() => {
      for (const name of created) copyRows(db, name, from.prepare(`SELECT * FROM ${name}`).all());
      // righe iniziali aggiunte dalle migrazioni nuove a tabelle già esistenti (es. una causale di sistema)
      if (refV) {
        for (const name of order.filter((n) => !created.includes(n) && refV.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(n))) {
          const t = db.schema.tables[name];
          if (!t.pk.length) continue;
          const key = (r) => t.pk.map((k) => r[k]).join('\u0000');
          const old = new Set(refV.prepare(`SELECT * FROM ${name}`).all().map(key));
          const fresh = refN.prepare(`SELECT * FROM ${name}`).all().filter((r) => !old.has(key(r)));
          for (const r of fresh) { try { copyRows(db, name, [r]); } catch (e) { if (!/UNIQUE/.test(e.code || '')) throw e; } }
        }
      }
    })();
    db.bulk = false;
    have = introspect(db);
    for (const name of order) {
      for (const sql of S.createIndexes(db.engine, db.schema, name)) {
        const ix = /INDEX\s+(\w+)/i.exec(sql)[1].toLowerCase();
        if (!have.indexes.has(ix)) db.exec(sql);
      }
    }
    for (const name of order) addForeignKeys(db, db.schema.tables[name], have);
    const up = db.engine === 'mysql' ? `INSERT INTO ${META} (k, v) VALUES ('schema_version', ?) ON DUPLICATE KEY UPDATE v=VALUES(v)`
      : db.engine === 'postgres' ? `INSERT INTO ${META} (k, v) VALUES ('schema_version', $1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v`
        : `MERGE INTO ${META} AS t USING (VALUES ('schema_version', @p1)) AS s (k, v) ON t.k=s.k WHEN MATCHED THEN UPDATE SET v=s.v WHEN NOT MATCHED THEN INSERT (k, v) VALUES (s.k, s.v);`;
    db.query(up, [String(N)]);
  } finally {
    db.bulk = false;
    refN.close();
    if (refV) refV.close();
  }
}

let referenceSchema = null;
function getSchema() {
  if (!referenceSchema) {
    const { openSqlite } = require('../db');
    const ref = openSqlite(':memory:');
    referenceSchema = S.readSchema(ref);
    ref.close();
  }
  return referenceSchema;
}

// cfg: { engine, host, port, user, password, database, schema?, ssl? } oppure { url }.
// isolate: crea uno schema/database nuovo con nome casuale (test).
function openExternal(input, { isolate = false, source = null } = {}) {
  const cfg = input.url ? { ...parseUrl(input.url), ...input, url: undefined } : { ...input };
  const db = new ExternalDatabase(cfg, getSchema());
  try {
    if (isolate) {
      const name = `t_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
      db.exec(db.engine === 'postgres' ? `CREATE SCHEMA ${name}` : db.engine === 'mysql' ? `CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin` : `CREATE DATABASE ${name}`);
      db.bridge.call({ op: 'use', name });
      db.isolated = name;
    }
    syncSchema(db, { source });
  } catch (e) { db.close(); throw e; }
  return db;
}

// Prova di connessione per l'interfaccia di configurazione: versione del server e database vuoto o no.
function testConnection(input) {
  const cfg = input.url ? { ...parseUrl(input.url), ...input, url: undefined } : { ...input };
  const db = new ExternalDatabase(cfg, getSchema());
  try {
    const v = { postgres: 'SELECT version() v', mysql: 'SELECT version() v', mssql: 'SELECT @@VERSION v' }[db.engine];
    const version = String(db.query(v)[0].v).split('\n')[0];
    const have = introspect(db);
    return { version, empty: !Object.keys(have.tables).some((t) => db.schema.tables[t]), schemaVersion: readVersion(db, have) };
  } finally { db.close(); }
}

// Sposta tutti i dati dal database cifrato a un database esterno vuoto, con verifica dei conteggi.
function migrateFromSqlite(sqliteDb, input) {
  const db = openExternal(input, { source: sqliteDb });
  try {
    const counts = {};
    for (const name of Object.keys(db.schema.tables)) {
      const a = sqliteDb.prepare(`SELECT COUNT(*) n FROM ${name}`).get().n;
      const b = db.prepare(`SELECT COUNT(*) n FROM ${name}`).get().n;
      if (a !== b) throw new Error(`Copia incompleta della tabella ${name} (${b} di ${a} righe)`);
      counts[name] = a;
    }
    return counts;
  } finally { db.close(); }
}

module.exports = { openExternal, testConnection, migrateFromSqlite, parseUrl, syncSchema };
