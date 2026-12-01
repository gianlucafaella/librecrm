'use strict';
// Traduzione del dialetto SQLite usato dai servizi verso PostgreSQL, MySQL/MariaDB e SQL Server,
// e generazione dello schema a partire dal database di riferimento (migrazioni SQLite).

const ENGINES = ['postgres', 'mysql', 'mssql'];

// Nomi di colonna che sono parole riservate nel motore di destinazione: vanno sempre racchiusi.
const RESERVED = { postgres: [], mysql: ['key', 'system'], mssql: ['key'] };
const quoteId = (engine, n) => (engine === 'mysql' ? `\`${n}\`` : engine === 'mssql' ? `[${n}]` : `"${n}"`);

// Data e ora come le scrive SQLite (testo UTC 'AAAA-MM-GG HH:MM:SS'), così il formato dei dati non cambia.
const NOW_UTC = {
  postgres: "to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')",
  mysql: "DATE_FORMAT(UTC_TIMESTAMP(),'%Y-%m-%d %H:%i:%s')",
  mssql: 'CONVERT(varchar(19), SYSUTCDATETIME(), 120)',
};
const TODAY_LOCAL = {
  postgres: "to_char(now(),'YYYY-MM-DD')",
  mysql: "DATE_FORMAT(NOW(),'%Y-%m-%d')",
  mssql: 'CONVERT(char(10), SYSDATETIME(), 23)',
};
const LOCAL_DATE = {
  postgres: (x) => `to_char((${x})::timestamp AT TIME ZONE 'UTC','YYYY-MM-DD')`,
  mysql: (x) => `DATE_FORMAT(CONVERT_TZ(${x},'+00:00',@@session.time_zone),'%Y-%m-%d')`,
  mssql: (x) => `CONVERT(char(10), DATEADD(minute, DATEDIFF(minute, SYSUTCDATETIME(), SYSDATETIME()), CAST(${x} AS datetime2)), 23)`,
};
const NOCASE = { postgres: 'COLLATE nocase', mysql: 'COLLATE utf8mb4_unicode_ci', mssql: 'COLLATE Latin1_General_100_CI_AS' };

// Sostituisce le stringhe letterali con segnaposti, così le regole non toccano il testo tra apici.
function mask(sql) {
  const lits = [];
  const body = sql.replace(/'(?:[^']|'')*'/g, (m) => { lits.push(m); return `\u0001${lits.length - 1}\u0001`; });
  return { body, lit: (i) => lits[i], restore: (s) => s.replace(/\u0001(\d+)\u0001/g, (_, i) => lits[i]) };
}

const colsOf = (list) => list.split(',').map((c) => c.trim().replace(/[`"[\]]/g, '').toLowerCase());

// schema: risultato di readSchema() (serve per chiavi primarie e colonne id)
function translate(engine, sql, schema) {
  if (!ENGINES.includes(engine)) throw new Error(`Motore non supportato: ${engine}`);
  const { body, lit, restore } = mask(sql.trim());
  let s = body;
  const info = { insertTable: null, returnsId: false, explicitId: false };

  if (/^VACUUM\b/i.test(s)) throw Object.assign(new Error('Copia del database non disponibile con un database esterno: usa gli strumenti di backup del server database'), { code: 'LIBRECRM_EXTERNAL' });

  const ins = /^INSERT\s+(?:OR\s+(IGNORE|REPLACE)\s+)?INTO\s+(\w+)\s*\(([^)]*)\)/i.exec(s);
  const cols = ins ? colsOf(ins[3]) : [];
  const t = ins ? schema.tables[ins[2]] : null;
  if (ins) {
    info.insertTable = ins[2];
    info.explicitId = !!(t && t.idCol && cols.includes(t.idCol));
    info.returnsId = !!(t && t.idCol);
    const mode = ins[1] && ins[1].toUpperCase();
    if (mode) {
      s = s.replace(/^INSERT\s+OR\s+\w+\s+INTO/i, 'INSERT INTO');
      const pk = (t && t.pk) || [];
      if (engine === 'postgres') {
        if (mode === 'IGNORE') s += ' ON CONFLICT DO NOTHING';
        else s += ` ON CONFLICT (${pk.join(', ')}) DO UPDATE SET ${cols.filter((c) => !pk.includes(c)).map((c) => `${c}=EXCLUDED.${c}`).join(', ')}`;
      } else if (engine === 'mysql') {
        s = s.replace(/^INSERT INTO/i, mode === 'IGNORE' ? 'INSERT IGNORE INTO' : 'REPLACE INTO');
      } else {
        s = mssqlUpsert(s, ins[2], cols, mode === 'IGNORE' ? uniqueKey(t, cols) : pk, mode);
        info.returnsId = false;
      }
    }
  }

  // ON CONFLICT(x) DO UPDATE SET a=excluded.a  (unica forma usata dai servizi)
  const oc = /\s+ON\s+CONFLICT\s*\(([^)]*)\)\s+DO\s+UPDATE\s+SET\s+(.+)$/is.exec(s);
  if (oc && engine === 'mysql') s = s.slice(0, oc.index) + ' ON DUPLICATE KEY UPDATE ' + oc[2].replace(/\bexcluded\.(\w+)/gi, 'VALUES($1)');
  if (oc && engine === 'mssql') { s = mssqlUpsert(s.slice(0, oc.index), info.insertTable, cols, colsOf(oc[1]), 'REPLACE'); info.returnsId = false; }

  s = s.replace(/\bCURRENT_TIMESTAMP\b/gi, NOW_UTC[engine]);
  s = s.replace(/\bdate\(\s*\u0001(\d+)\u0001\s*,\s*\u0001\d+\u0001\s*\)/gi, (m, i) => (/^'now'$/i.test(lit(i)) ? TODAY_LOCAL[engine] : m));
  s = s.replace(/\bdate\(\s*([\w.]+)\s*,\s*\u0001\d+\u0001\s*\)/gi, (_, x) => LOCAL_DATE[engine](x));
  s = s.replace(/\bgroup_concat\(\s*([\w.]+)\s*,\s*(\u0001\d+\u0001)\s*\)/gi, (_, x, sep) =>
    (engine === 'mysql' ? `GROUP_CONCAT(${x} SEPARATOR ${sep})` : `${engine === 'postgres' ? 'string_agg' : 'STRING_AGG'}(${x}, ${sep})`));
  s = s.replace(/\bCOLLATE\s+NOCASE\b/gi, NOCASE[engine]);
  // "AND 0" / "OR 1" usati come condizione costante: negli altri motori serve un'espressione booleana.
  s = s.replace(/\b(WHERE|AND|OR)\s+([01])(?=\s*(?:\)|$|AND\b|OR\b|ORDER\b|GROUP\b|LIMIT\b))/gi, (_, k, v) => `${k} 1=${v}`);
  if (engine === 'mysql') s = s.replace(/\bCAST\(((?:[^()]|\([^()]*\))*?)\s+AS\s+INTEGER\)/gi, 'CAST($1 AS SIGNED)');
  if (engine === 'mssql') s = mssqlRewrite(s);

  for (const r of RESERVED[engine]) s = s.replace(new RegExp(`(?<![\\w.\`"[])${r}(?![\\w\`"\\]])(?!\\s*\\()`, 'gi'), quoteId(engine, r));
  if (engine === 'mysql') s = s.replace(/ON DUPLICATE `key` UPDATE/gi, 'ON DUPLICATE KEY UPDATE');

  if (engine === 'postgres') {
    // "? IS NULL": PostgreSQL non deduce il tipo del parametro, lo dichiariamo testo
    let n = 0;
    s = s.replace(/\?(\s+IS\s+(?:NOT\s+)?NULL)?/gi, (_, isNull) => `$${++n}${isNull ? `::text${isNull}` : ''}`);
    if (info.returnsId && !/\bRETURNING\b/i.test(s)) s += ` RETURNING ${t.idCol}`;
  } else if (engine === 'mssql') {
    let n = 0;
    s = s.replace(/\?/g, () => `@p${++n}`);
    if (info.returnsId) s = s.replace(/^(INSERT\s+INTO\s+\w+\s*\([^)]*\))/i, `$1 OUTPUT INSERTED.${t.idCol}`);
  }
  return { sql: restore(s), ...info };
}

function uniqueKey(t, cols) {
  const u = (t && t.uniques.find((x) => x.every((c) => cols.includes(c)))) || (t && t.pk) || [];
  return u;
}

function mssqlUpsert(insertSql, table, cols, keys, mode) {
  const m = /^INSERT\s+INTO\s+\w+\s*\([^)]*\)\s*VALUES\s*\((.*)\)\s*$/is.exec(insertSql);
  if (!m || !keys.length) throw new Error('Forma di INSERT non supportata su SQL Server');
  const q = (c) => `[${c}]`;
  const upd = cols.filter((c) => !keys.includes(c)).map((c) => `t.${q(c)}=s.${q(c)}`).join(', ');
  return `MERGE INTO ${table} WITH (HOLDLOCK) AS t USING (VALUES (${m[1]})) AS s (${cols.map(q).join(', ')}) ON ${keys.map((k) => `t.${q(k)}=s.${q(k)}`).join(' AND ')}` +
    (mode === 'REPLACE' && upd ? ` WHEN MATCHED THEN UPDATE SET ${upd}` : '') +
    ` WHEN NOT MATCHED THEN INSERT (${cols.map(q).join(', ')}) VALUES (${cols.map((c) => `s.${q(c)}`).join(', ')});`;
}

function mssqlRewrite(s) {
  s = s.replace(/\|\|/g, '+');
  s = s.replace(/\bsubstr\(([^,()]+),\s*([^,()]+)\)/gi, 'SUBSTRING($1, $2, 4000)').replace(/\bsubstr\(/gi, 'SUBSTRING(');
  s = s.replace(/\bCAST\(((?:[^()]|\([^()]*\))*?)\s+AS\s+INTEGER\)/gi, 'TRY_CAST($1 AS BIGINT)');
  s = s.replace(/\bTRIM\(/gi, 'LTRIM(RTRIM(').replace(/LTRIM\(RTRIM\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g, 'LTRIM(RTRIM($1))');
  // In SQL Server le espressioni booleane non sono valori: ORDER BY x IS NULL / ORDER BY a=? DESC
  const ob = /\bORDER\s+BY\s+/i.exec(s);
  if (ob) {
    const head = s.slice(0, ob.index + ob[0].length);
    const tail = s.slice(head.length).replace(/([\w.]+\s+IS\s+(?:NOT\s+)?NULL|[\w.]+\s*=\s*\?)(?=\s*(?:,|DESC\b|ASC\b|LIMIT\b|$))/gi, 'CASE WHEN $1 THEN 1 ELSE 0 END');
    s = head + tail;
  }
  const lim = /\s+LIMIT\s+(\d+|\?)\s*$/i.exec(s);
  if (lim) s = s.slice(0, lim.index) + (ob ? '' : ' ORDER BY (SELECT NULL)') + ` OFFSET 0 ROWS FETCH NEXT ${lim[1]} ROWS ONLY`;
  return s;
}

// ---------- Schema ----------

function splitTop(s) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

// Legge lo schema finale dal database SQLite di riferimento (dopo tutte le migrazioni).
function readSchema(ref) {
  const tables = {};
  for (const { name, sql } of ref.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()) {
    const defs = splitTop(sql.slice(sql.indexOf('(') + 1, sql.lastIndexOf(')')));
    const cols = ref.pragma(`table_info(${name})`).map((c) => {
      const def = defs.find((d) => new RegExp(`^["\`]?${c.name}["\`]?\\s`, 'i').test(d.trim())) || '';
      return { name: c.name, type: (c.type || 'TEXT').toUpperCase(), notnull: !!c.notnull, dflt: c.dflt_value, pk: c.pk, nocase: /COLLATE\s+NOCASE/i.test(def) };
    });
    const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const idCol = pk.length === 1 && cols.find((c) => c.name === pk[0]).type === 'INTEGER' ? pk[0] : null;
    const uniques = ref.pragma(`index_list(${name})`).filter((i) => i.origin === 'u' && i.unique)
      .map((i) => ref.pragma(`index_info(${i.name})`).map((x) => x.name));
    const fks = ref.pragma(`foreign_key_list(${name})`).map((f) => ({ from: f.from, table: f.table, to: f.to || 'id', onDelete: f.on_delete }));
    tables[name] = { name, cols, pk, idCol, uniques, fks };
  }
  const indexes = ref.prepare("SELECT name, tbl_name tbl, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all();
  return { tables, indexes };
}

const isPlainCol = (p) => /^\s*\w+\s*(COLLATE\s+\w+)?\s*$/i.test(p);

// Colonne che finiscono in una chiave/indice: in MySQL e SQL Server serve un tipo testo indicizzabile.
function keyedColumns(t, indexes) {
  const set = new Set([...t.pk, ...t.uniques.flat(), ...t.fks.map((f) => f.from)]);
  for (const ix of indexes.filter((i) => i.tbl === t.name)) {
    for (const p of splitTop(ix.sql.slice(ix.sql.indexOf('(') + 1, ix.sql.lastIndexOf(')')))) if (isPlainCol(p)) set.add(p.trim().split(/\s+/)[0]);
  }
  return set;
}

function colType(engine, c, keyed) {
  if (c.type === 'INTEGER') return 'BIGINT';
  if (c.type === 'REAL') return engine === 'postgres' ? 'DOUBLE PRECISION' : engine === 'mysql' ? 'DOUBLE' : 'FLOAT';
  if (c.type === 'BLOB') return engine === 'postgres' ? 'BYTEA' : engine === 'mysql' ? 'LONGBLOB' : 'VARBINARY(MAX)';
  if (engine === 'postgres') return `TEXT${c.nocase ? ' COLLATE nocase' : ''}`;
  if (engine === 'mysql') return `${keyed ? 'VARCHAR(255)' : 'LONGTEXT'} CHARACTER SET utf8mb4 ${c.nocase ? NOCASE.mysql : 'COLLATE utf8mb4_bin'}`;
  return `${keyed ? 'NVARCHAR(450)' : 'NVARCHAR(MAX)'} ${c.nocase ? NOCASE.mssql : 'COLLATE Latin1_General_100_BIN2'}`;
}

function colDefault(engine, c) {
  if (c.dflt == null) return '';
  if (/^CURRENT_TIMESTAMP$/i.test(c.dflt)) return engine === 'mssql' ? ` DEFAULT ${NOW_UTC.mssql}` : ` DEFAULT (${NOW_UTC[engine]})`;
  if (engine === 'mysql' && c.type === 'TEXT') return ` DEFAULT (${c.dflt})`;
  return ` DEFAULT ${c.dflt}`;
}

const qcol = (engine, n) => (RESERVED[engine].includes(n) ? quoteId(engine, n) : n);

// CREATE TABLE senza chiavi esterne (aggiunte dopo la copia dei dati) e senza CHECK (i valori li valida il programma).
function createTable(engine, t, indexes) {
  const q = (n) => qcol(engine, n);
  const keyed = keyedColumns(t, indexes);
  const lines = t.cols.map((c) => {
    if (t.idCol === c.name) {
      return engine === 'postgres' ? `${c.name} BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
        : engine === 'mysql' ? `${c.name} BIGINT AUTO_INCREMENT PRIMARY KEY` : `${c.name} BIGINT IDENTITY(1,1) PRIMARY KEY`;
    }
    return `${q(c.name)} ${colType(engine, c, keyed.has(c.name))}${c.notnull ? ' NOT NULL' : ''}${colDefault(engine, c)}`;
  });
  if (!t.idCol && t.pk.length) lines.push(`PRIMARY KEY (${t.pk.map(q).join(', ')})`);
  for (const u of t.uniques) {
    // SQL Server considera uguali due NULL: le UNIQUE su colonne facoltative diventano indici filtrati
    if (engine === 'mssql' && u.some((n) => !t.cols.find((c) => c.name === n).notnull)) continue;
    lines.push(`UNIQUE (${u.map(q).join(', ')})`);
  }
  const tail = engine === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin' : '';
  return `CREATE TABLE ${t.name} (\n  ${lines.join(',\n  ')}\n)${tail}`;
}

function createIndexes(engine, schema, tableName) {
  const out = [];
  const t = schema.tables[tableName];
  if (engine === 'mssql') {
    t.uniques.filter((u) => u.some((n) => !t.cols.find((c) => c.name === n).notnull)).forEach((u, i) => {
      out.push(`CREATE UNIQUE INDEX uq_${tableName}_${i} ON ${tableName} (${u.map((n) => qcol('mssql', n)).join(', ')}) WHERE ${u.map((n) => `${qcol('mssql', n)} IS NOT NULL`).join(' AND ')}`);
    });
  }
  for (const ix of schema.indexes.filter((i) => i.tbl === tableName)) {
    const parts = splitTop(ix.sql.slice(ix.sql.indexOf('(') + 1, ix.sql.lastIndexOf(')')));
    if (engine === 'postgres') { out.push(ix.sql.replace(/COLLATE\s+NOCASE/gi, 'COLLATE nocase')); continue; }
    if (!parts.every(isPlainCol)) continue; // indici su espressioni: il controllo resta nel programma
    let sql = ix.sql.replace(/\s+COLLATE\s+NOCASE/gi, '');
    if (engine === 'mysql' && /\sWHERE\s/i.test(sql)) {
      // MySQL non ha indici parziali: "IS NOT NULL" equivale (NULL ammesso più volte), gli altri diventano normali
      const notNull = /\sWHERE\s+\w+\s+IS\s+NOT\s+NULL\s*$/i.test(sql);
      sql = sql.replace(/\s+WHERE\s+.*$/is, '');
      if (!notNull) sql = sql.replace(/^CREATE UNIQUE INDEX/i, 'CREATE INDEX');
    }
    out.push(sql);
  }
  return out;
}

function foreignKeys(engine, t) {
  return t.fks.map((f, i) => {
    const base = `ALTER TABLE ${t.name} ADD CONSTRAINT fk_${t.name}_${i} FOREIGN KEY (${qcol(engine, f.from)}) REFERENCES ${f.table}(${qcol(engine, f.to)})`;
    return { base, action: /SET NULL|CASCADE/i.test(f.onDelete) ? ` ON DELETE ${f.onDelete}` : '' };
  });
}

module.exports = { ENGINES, translate, readSchema, createTable, createIndexes, foreignKeys, quoteId, qcol, RESERVED, NOW_UTC };
