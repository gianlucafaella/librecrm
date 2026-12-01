'use strict';
// Thread che parla con il server database (driver asincroni). Il thread principale invia una richiesta
// e attende la risposta in modo sincrono (Atomics.wait), come avviene con SQLite.
const { workerData } = require('worker_threads');

const { cfg, shared, port } = workerData;
const flag = new Int32Array(shared);
let conn = null;
let inTx = 0;

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
function tzOffset() {
  const m = -new Date().getTimezoneOffset();
  const a = Math.abs(m);
  return `${m < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

// ---------- Driver ----------

const drivers = {
  async postgres() {
    const pg = require('pg');
    pg.types.setTypeParser(20, (v) => Number(v));       // bigint (COUNT, id)
    pg.types.setTypeParser(1700, (v) => Number(v));     // numeric (SUM, AVG)
    pg.types.setTypeParser(16, (v) => (v === 't' ? 1 : 0)); // boolean come in SQLite
    const c = new pg.Client({
      host: cfg.host, port: cfg.port || 5432, user: cfg.user, password: cfg.password, database: cfg.database || 'postgres',
      ssl: cfg.ssl ? { rejectUnauthorized: cfg.ssl !== 'insecure' } : false, connectionTimeoutMillis: 10000, application_name: 'LibreCRM',
    });
    c.on('error', () => { conn = null; });
    await c.connect();
    await c.query(`SET TIME ZONE '${TZ.replace(/'/g, '')}'`);
    if (cfg.schema) await c.query(`SET search_path TO "${cfg.schema.replace(/"/g, '')}"`);
    return {
      async query(sql, params) { const r = await c.query({ text: sql, values: params }); return { rows: r.rows || [], changes: r.rowCount || 0 }; },
      async batch(sql) { await c.query(sql); },
      async use(name) { await c.query(`SET search_path TO "${name.replace(/"/g, '')}"`); },
      close: () => c.end(),
    };
  },

  async mysql() {
    const mysql = require('mysql2/promise');
    const c = await mysql.createConnection({
      host: cfg.host, port: cfg.port || 3306, user: cfg.user, password: cfg.password, database: cfg.database || undefined,
      ssl: cfg.ssl ? { rejectUnauthorized: cfg.ssl !== 'insecure' } : undefined, connectTimeout: 10000,
      decimalNumbers: true, supportBigNumbers: true, bigNumberStrings: false, dateStrings: true, charset: 'utf8mb4_bin',
      flags: ['FOUND_ROWS'], multipleStatements: false,
    });
    c.on('error', () => { conn = null; });
    await c.query("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,PIPES_AS_CONCAT,NO_BACKSLASH_ESCAPES,NO_ENGINE_SUBSTITUTION'");
    await c.query('SET time_zone = ?', [tzOffset()]);
    return {
      async query(sql, params) {
        const [r] = await c.query(sql, params);
        if (Array.isArray(r)) return { rows: r.map((x) => ({ ...x })), changes: 0 };
        return { rows: [], changes: r.affectedRows || 0, lastId: r.insertId || null };
      },
      async batch(sql) { await c.query(sql); },
      async use(name) { await c.query(`USE \`${name.replace(/`/g, '')}\``); },
      close: () => c.end(),
    };
  },

  async mssql() {
    const { Connection, Request, TYPES } = require('tedious');
    const c = new Connection({
      server: cfg.host, authentication: { type: 'default', options: { userName: cfg.user, password: cfg.password } },
      options: { port: cfg.port || 1433, database: cfg.database || 'master', encrypt: !!cfg.ssl, trustServerCertificate: !cfg.ssl || cfg.ssl === 'insecure', rowCollectionOnRequestCompletion: true, connectTimeout: 10000, requestTimeout: 60000 },
    });
    await new Promise((ok, ko) => { c.on('connect', (e) => (e ? ko(e) : ok())); c.connect(); });
    c.on('error', () => { conn = null; });
    c.on('end', () => { conn = null; });
    const exec = (sql, params) => new Promise((ok, ko) => {
      const req = new Request(sql, (e, rowCount, rows) => (e ? ko(e) : ok({ rowCount, rows: rows || [] })));
      (params || []).forEach((v, i) => {
        const type = v == null ? TYPES.NVarChar : Buffer.isBuffer(v) ? TYPES.VarBinary : typeof v === 'number' ? (Number.isInteger(v) ? TYPES.BigInt : TYPES.Float) : TYPES.NVarChar;
        req.addParameter(`p${i + 1}`, type, v == null ? null : typeof v === 'number' || Buffer.isBuffer(v) ? v : String(v));
      });
      if (params && params.length) c.execSql(req); else c.execSqlBatch(req);
    });
    const toObj = (row) => { const o = {}; for (const col of row) o[col.metadata.colName] = typeof col.value === 'bigint' ? Number(col.value) : col.value; return o; };
    return {
      async query(sql, params) { const r = await exec(sql, params); return { rows: r.rows.map(toObj), changes: r.rowCount || 0 }; },
      async batch(sql) { await exec(sql); },
      async use(name) { await exec(`USE [${name.replace(/]/g, '')}]`); },
      close: () => c.close(),
    };
  },
};

// Errori dei vincoli con gli stessi codici di SQLite, così il dispatcher li traduce allo stesso modo.
function mapError(e) {
  const pg = { 23503: 'FOREIGNKEY', 23505: 'UNIQUE', 23502: 'NOTNULL', 23514: 'CHECK' }[e.code];
  const my = { 1451: 'FOREIGNKEY', 1452: 'FOREIGNKEY', 1062: 'UNIQUE', 1048: 'NOTNULL', 1364: 'NOTNULL' }[e.errno];
  const ms = { 547: 'FOREIGNKEY', 2627: 'UNIQUE', 2601: 'UNIQUE', 515: 'NOTNULL' }[e.number];
  const kind = (cfg.engine === 'postgres' && pg) || (cfg.engine === 'mysql' && my) || (cfg.engine === 'mssql' && ms);
  if (kind) return { message: `${kind === 'UNIQUE' ? 'UNIQUE' : kind === 'FOREIGNKEY' ? 'FOREIGN KEY' : kind.replace('NOTNULL', 'NOT NULL')} constraint failed: ${e.message}`, code: `SQLITE_CONSTRAINT_${kind}` };
  return { message: e.message || String(e), code: e.code || null };
}

const isConnError = (e) => /ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|Connection terminated|closed state|PROTOCOL_CONNECTION_LOST|ESOCKET|ECLOSE/i.test(`${e.code} ${e.message}`);

async function connect() { conn = await drivers[cfg.engine](); }

async function handle(msg) {
  if (msg.op === 'close') { if (conn) await conn.close().catch(() => {}); conn = null; return {}; }
  if (!conn) await connect();
  if (msg.op === 'connect') return {};
  if (msg.op === 'use') { cfg[cfg.engine === 'postgres' ? 'schema' : 'database'] = msg.name; await conn.use(msg.name); return {}; }
  if (msg.op === 'tx') {
    // begin/commit/rollback/savepoint/release/rollbackTo con un nome di savepoint
    const n = msg.name;
    const sql = {
      postgres: { begin: 'BEGIN', commit: 'COMMIT', rollback: 'ROLLBACK', savepoint: `SAVEPOINT ${n}`, release: `RELEASE SAVEPOINT ${n}`, rollbackTo: `ROLLBACK TO SAVEPOINT ${n}` },
      mysql: { begin: 'START TRANSACTION', commit: 'COMMIT', rollback: 'ROLLBACK', savepoint: `SAVEPOINT ${n}`, release: `RELEASE SAVEPOINT ${n}`, rollbackTo: `ROLLBACK TO SAVEPOINT ${n}` },
      mssql: { begin: 'BEGIN TRANSACTION', commit: 'COMMIT TRANSACTION', rollback: 'IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION', savepoint: `SAVE TRANSACTION ${n}`, release: null, rollbackTo: `ROLLBACK TRANSACTION ${n}` },
    }[cfg.engine][msg.action];
    if (sql) await conn.batch(sql);
    if (msg.action === 'begin') inTx = 1;
    if (msg.action === 'commit' || msg.action === 'rollback') inTx = 0;
    return {};
  }
  if (msg.op === 'batch') { await conn.batch(msg.sql); return {}; }
  // query: in PostgreSQL un errore annulla l'intera transazione; il savepoint lo limita all'istruzione,
  // così (come in SQLite) il codice può intercettare l'errore e proseguire.
  const guard = inTx && cfg.engine === 'postgres';
  if (guard) await conn.batch('SAVEPOINT q_guard');
  try {
    const r = await conn.query(msg.sql, msg.params);
    if (guard) await conn.batch('RELEASE SAVEPOINT q_guard');
    return r;
  } catch (e) {
    if (guard) await conn.batch('ROLLBACK TO SAVEPOINT q_guard').catch(() => {});
    throw e;
  }
}

port.on('message', async (msg) => {
  let res;
  try {
    // i Buffer attraversano il canale come Uint8Array
    if (msg.params) msg.params = msg.params.map((v) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v));
    try { res = await handle(msg); } catch (e) {
      // connessione persa fuori da una transazione: un nuovo tentativo
      if (!inTx && msg.op === 'query' && isConnError(e)) { conn = null; res = await handle(msg); } else throw e;
    }
  } catch (e) {
    if (isConnError(e)) { conn = null; inTx = 0; }
    res = { error: mapError(e) };
  }
  port.postMessage(res);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
});
