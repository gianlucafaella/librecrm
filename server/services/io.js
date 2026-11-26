'use strict';
// Import da Excel/CSV e viste delle tabelle (colonne, ordine e ordinamento scelti dall'amministratore).
const v = require('../validate');

const IMPORTABLE = ['companies', 'contacts', 'products', 'opportunities'];
const MAX_ROWS = 5000;

module.exports = function ioServices(db, log, internal) {
  const companyByName = db.prepare('SELECT id FROM companies WHERE name=? COLLATE NOCASE');
  const readViews = () => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='views'").get()?.value) || {}; } catch { return {}; } };

  // Riga del file (già mappata sul client: { campo: valore }) → payload del metodo <entity>.save.
  function toPayload(row) {
    const p = { custom: {} };
    for (const [k, val] of Object.entries(row)) {
      if (val === null || val === undefined || val === '') continue;
      if (k.startsWith('custom.')) p.custom[k.slice(7)] = val;
      else if (k === 'company') p.company_id = (companyByName.get(String(val).trim()) || v.fail(`Azienda "${val}" non trovata`)).id;
      else p[k] = typeof val === 'number' ? val : String(val).trim();
    }
    return p;
  }

  return {
    // Tutte le righe in un'unica transazione: con anche un solo errore (o in verifica) non viene salvato nulla.
    'import.run': { perm: 'dynamic', fn: (ctx, p) => {
      const entity = v.oneOf(p.entity, 'Sezione', IMPORTABLE);
      ctx.need(entity, 'create');
      if (!Array.isArray(p.rows) || !p.rows.length) v.fail('Il file non contiene righe');
      if (p.rows.length > MAX_ROWS) v.fail(`Massimo ${MAX_ROWS} righe per importazione`);
      const errors = [];
      const ROLLBACK = {};
      try {
        db.transaction(() => {
          p.rows.forEach((row, i) => {
            try {
              db.transaction(() => internal(`${entity}.save`, ctx, toPayload(row && typeof row === 'object' ? row : {})))();
            } catch (e) {
              errors.push({ row: i + 2, error: e instanceof v.AppError ? e.message : 'Riga non valida' }); // +2: intestazione e base 1
            }
          });
          if (errors.length || !p.commit) throw ROLLBACK;
        })();
      } catch (e) { if (e !== ROLLBACK) throw e; }
      const imported = p.commit && !errors.length ? p.rows.length : 0;
      if (imported) log(ctx.user.id, `import ${imported}`, entity, null);
      return { total: p.rows.length, errors: errors.slice(0, 200), errorCount: errors.length, imported };
    } },

    'views.save': { admin: true, fn: (ctx, p) => {
      const table = v.text(p.table, 'Tabella', { required: true, max: 40 });
      const views = readViews();
      if (p.reset) delete views[table];
      else {
        if (!Array.isArray(p.columns) || !p.columns.length || p.columns.some((c) => typeof c !== 'string' || c.length > 60)) v.fail('Scegli almeno una colonna');
        const sort = p.sort && typeof p.sort.key === 'string' ? { key: p.sort.key.slice(0, 60), dir: p.sort.dir === 'desc' ? 'desc' : 'asc' } : null;
        views[table] = { columns: p.columns.slice(0, 50), sort };
      }
      db.prepare("INSERT INTO settings (key, value) VALUES ('views', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(views));
      log(ctx.user.id, 'view', 'settings', null);
      return views;
    } },
  };
};
