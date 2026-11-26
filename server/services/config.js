'use strict';
// Personalizzazione definita dall'amministratore: sezioni del menu, causali documento, campi personalizzati.
const v = require('../validate');
const { FPA_TYPES } = require('../fatturapa');

const MODELS = ['quote', 'order', 'invoice'];
const ENTITIES = ['companies', 'contacts', 'opportunities', 'documents'];
const KINDS = ['text', 'number', 'date', 'select', 'bool'];

const parseList = (s) => { try { const a = JSON.parse(s); return Array.isArray(a) ? a : []; } catch { return []; } };

// Valida i valori dei campi personalizzati di un record. raw undefined = il client non li ha inviati: restano quelli salvati.
// I valori sono salvati come JSON { idCampo: valore }; i campi eliminati spariscono al primo salvataggio.
// Per i documenti valgono i campi di tutte le causali più quelli della causale docType.
const fieldsOf = (db, entity, docType) => db.prepare('SELECT * FROM custom_fields WHERE entity=? AND (doc_type IS NULL OR doc_type=?) ORDER BY position, id').all(entity, docType ?? null);

function customValues(db, entity, raw, prev = null, docType = null) {
  if (raw === undefined) return prev;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) v.fail('Campi personalizzati: formato non valido');
  const out = {};
  for (const f of fieldsOf(db, entity, docType)) {
    const x = raw[f.id];
    let val;
    if (f.kind === 'bool') val = x === true ? true : null;
    else if (f.kind === 'number') val = v.number(x, f.label, { min: -1e12, max: 1e12 });
    else if (f.kind === 'date') val = v.date(x, f.label);
    else if (f.kind === 'select') { val = v.text(x, f.label, { max: 200 }); if (val !== null) v.oneOf(val, f.label, parseList(f.options)); }
    else val = v.text(x, f.label, { max: 1000 });
    if (val !== null) out[f.id] = val;
    else if (f.required && f.kind !== 'bool') v.fail(`${f.label} è obbligatorio`);
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

// Conversione tra causali: passano solo i valori dei campi validi anche per la causale di destinazione.
function carryCustom(db, raw, docType) {
  let src; try { src = JSON.parse(raw); } catch { return null; }
  if (!src || typeof src !== 'object') return null;
  const out = {};
  for (const f of fieldsOf(db, 'documents', docType)) if (src[f.id] !== undefined) out[f.id] = src[f.id];
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

module.exports = function configServices(db, log) {
  const getType = db.prepare('SELECT * FROM doc_types WHERE code=?');
  const nextPos = (table) => db.prepare(`SELECT COALESCE(MAX(position),0)+1 n FROM ${table}`).get().n;
  const docType = (t) => ({ ...t, converts_to: parseList(t.converts_to), direct: !!t.direct, system: !!t.system, accounting: !!t.accounting, attachments: !!t.attachments });

  return {
    // Serve a tutti gli utenti per disegnare menu, documenti e form.
    'config.get': { self: true, fn: () => ({
      sections: db.prepare('SELECT * FROM sections ORDER BY position, id').all(),
      docTypes: db.prepare('SELECT * FROM doc_types ORDER BY position, plural').all().map(docType),
      fields: db.prepare('SELECT * FROM custom_fields ORDER BY position, id').all().map((f) => ({ ...f, options: parseList(f.options), required: !!f.required })),
      views: (() => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='views'").get()?.value) || {}; } catch { return {}; } })(),
    }) },

    'sections.save': { admin: true, fn: (ctx, p) => {
      const name = v.text(p.name, 'Nome sezione', { required: true, max: 40 });
      if (db.prepare('SELECT 1 FROM sections WHERE name=? AND id<>?').get(name, p.id || 0)) v.fail('Esiste già una sezione con questo nome');
      if (p.id) {
        const id = v.id(p.id, 'Sezione');
        if (!db.prepare('UPDATE sections SET name=? WHERE id=?').run(name, id).changes) v.fail('Sezione non trovata');
        log(ctx.user.id, 'update', 'section', id);
        return { id };
      }
      const id = Number(db.prepare('INSERT INTO sections (name, position) VALUES (?,?)').run(name, nextPos('sections')).lastInsertRowid);
      log(ctx.user.id, 'create', 'section', id);
      return { id };
    } },

    'sections.delete': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Sezione');
      if (db.prepare('SELECT 1 FROM doc_types WHERE section_id=?').get(id)) v.fail('Sposta prima le causali di questa sezione');
      db.prepare('DELETE FROM sections WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'section', id);
      return true;
    } },

    'doctypes.save': { admin: true, fn: (ctx, p) => {
      const existing = p.code ? (getType.get(String(p.code)) || v.fail('Causale non trovata')) : null;
      const f = {
        name: v.text(p.name, 'Nome', { required: true, max: 40 }),
        plural: v.text(p.plural, 'Nome al plurale', { required: true, max: 40 }),
        prefix: (v.text(p.prefix, 'Prefisso numerazione', { required: true, max: 6 }) || '').toUpperCase(),
        direction: v.oneOf(p.direction || 'sale', 'Direzione', ['sale', 'purchase']),
        section_id: v.id(p.section_id, 'Sezione'),
        direct: p.direct ? 1 : 0,
        attachments: p.attachments === false ? 0 : 1,
      };
      if (!/^[A-Z0-9]+$/.test(f.prefix)) v.fail('Prefisso numerazione: solo lettere e numeri');
      if (db.prepare('SELECT 1 FROM doc_types WHERE prefix=? AND code<>?').get(f.prefix, existing?.code || '')) v.fail('Prefisso già usato da un\'altra causale');
      if (!db.prepare('SELECT 1 FROM sections WHERE id=?').get(f.section_id)) v.fail('Sezione non trovata');
      let model = v.oneOf(p.model, 'Modello', MODELS);
      // Effetti della causale: magazzino (non per i preventivi), scadenzario e FatturaPA (solo modello fattura).
      f.stock_effect = v.oneOf(p.stock_effect || 'none', 'Effetto sul magazzino', ['none', 'load', 'unload']);
      if (model === 'quote' && f.stock_effect !== 'none') v.fail('I preventivi non muovono il magazzino');
      f.accounting = p.accounting && model === 'invoice' ? 1 : 0;
      f.fpa_type = p.fpa_type ? v.oneOf(p.fpa_type, 'Tipo FatturaPA', FPA_TYPES) : null;
      if (f.fpa_type && (model !== 'invoice' || f.direction !== 'sale')) v.fail('Il tipo FatturaPA vale solo per le fatture di vendita');
      if (existing && model !== existing.model && (existing.system || db.prepare('SELECT 1 FROM documents WHERE type=?').get(existing.code))) {
        v.fail('Il modello non si può cambiare: la causale è di sistema o ha già documenti');
      }
      const code = existing ? existing.code : 'doc_' + db.prepare("SELECT COALESCE(MAX(CAST(substr(code,5) AS INTEGER)),0)+1 n FROM doc_types WHERE code LIKE 'doc\\_%' ESCAPE '\\'").get().n;
      if (!Array.isArray(p.converts_to ?? [])) v.fail('Conversioni: formato non valido');
      const conv = [...new Set(p.converts_to || [])].map(String);
      for (const c of conv) if (c === code || !getType.get(c)) v.fail('Conversioni: causale non valida');
      if (existing) {
        db.transaction(() => {
          db.prepare('UPDATE doc_types SET name=?, plural=?, prefix=?, direction=?, section_id=?, direct=?, model=?, converts_to=?, stock_effect=?, accounting=?, fpa_type=?, attachments=? WHERE code=?')
            .run(f.name, f.plural, f.prefix, f.direction, f.section_id, f.direct, model, JSON.stringify(conv), f.stock_effect, f.accounting, f.fpa_type, f.attachments, code);
          // Effetto sul magazzino cambiato: si rigenerano i movimenti dei documenti già registrati con questa causale.
          if (f.stock_effect !== existing.stock_effect) {
            db.prepare('DELETE FROM stock_moves WHERE document_id IN (SELECT id FROM documents WHERE type=?)').run(code);
            if (f.stock_effect !== 'none') {
              db.prepare(`INSERT INTO stock_moves (product_id, quantity, document_id, date, reason, user_id, warehouse_id)
                SELECT i.product_id, ? * i.quantity, d.id, d.date, ? || ' ' || d.number, d.owner_id, COALESCE(d.warehouse_id, 1) FROM document_items i JOIN documents d ON d.id=i.document_id JOIN products p ON p.id=i.product_id AND p.kind='stock'
                WHERE d.type=? AND d.status NOT IN ('cancelled','rejected')`).run(f.stock_effect === 'load' ? 1 : -1, f.name, code);
            }
          }
        })();
      } else {
        db.prepare('INSERT INTO doc_types (code, name, plural, prefix, direction, section_id, direct, model, converts_to, stock_effect, accounting, fpa_type, attachments, position) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(code, f.name, f.plural, f.prefix, f.direction, f.section_id, f.direct, model, JSON.stringify(conv), f.stock_effect, f.accounting, f.fpa_type, f.attachments, nextPos('doc_types'));
      }
      log(ctx.user.id, existing ? 'update' : 'create', 'doc_type', null);
      return { code };
    } },

    'doctypes.delete': { admin: true, fn: (ctx, p) => {
      const t = getType.get(String(p.code)) || v.fail('Causale non trovata');
      if (t.system) v.fail('Le causali di sistema non si eliminano');
      if (db.prepare('SELECT 1 FROM documents WHERE type=?').get(t.code)) v.fail('Impossibile eliminare: esistono documenti con questa causale');
      db.transaction(() => {
        for (const o of db.prepare('SELECT code, converts_to FROM doc_types').all()) {
          const list = parseList(o.converts_to);
          if (list.includes(t.code)) db.prepare('UPDATE doc_types SET converts_to=? WHERE code=?').run(JSON.stringify(list.filter((c) => c !== t.code)), o.code);
        }
        db.prepare('DELETE FROM custom_fields WHERE doc_type=?').run(t.code);
        db.prepare('DELETE FROM doc_types WHERE code=?').run(t.code);
      })();
      log(ctx.user.id, 'delete', 'doc_type', null);
      return true;
    } },

    'fields.save': { admin: true, fn: (ctx, p) => {
      const label = v.text(p.label, 'Etichetta', { required: true, max: 60 });
      const existing = p.id ? (db.prepare('SELECT * FROM custom_fields WHERE id=?').get(v.id(p.id, 'Campo')) || v.fail('Campo non trovato')) : null;
      const entity = existing ? existing.entity : v.oneOf(p.entity, 'Scheda', ENTITIES);
      const kind = existing ? existing.kind : v.oneOf(p.kind, 'Tipo di campo', KINDS);
      let options = null;
      if (kind === 'select') {
        if (!Array.isArray(p.options)) v.fail('Elenco: inserire le voci');
        const list = [...new Set(p.options.map((o) => v.text(o, 'Voce elenco', { max: 200 })).filter(Boolean))];
        if (!list.length || list.length > 50) v.fail('Elenco: da 1 a 50 voci');
        options = JSON.stringify(list);
      }
      const required = p.required && kind !== 'bool' ? 1 : 0;
      const docType = entity === 'documents' && p.doc_type ? (getType.get(String(p.doc_type)) || v.fail('Causale non trovata')).code : null;
      if (existing) {
        db.prepare('UPDATE custom_fields SET label=?, options=?, required=?, doc_type=? WHERE id=?').run(label, options, required, docType, existing.id);
        log(ctx.user.id, 'update', 'custom_field', existing.id);
        return { id: existing.id };
      }
      const id = Number(db.prepare('INSERT INTO custom_fields (entity, label, kind, options, required, position, doc_type) VALUES (?,?,?,?,?,?,?)')
        .run(entity, label, kind, options, required, nextPos('custom_fields'), docType).lastInsertRowid);
      log(ctx.user.id, 'create', 'custom_field', id);
      return { id };
    } },

    'fields.delete': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Campo');
      db.prepare('DELETE FROM custom_fields WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'custom_field', id);
      return true;
    } },
  };
};

module.exports.customValues = customValues;
module.exports.carryCustom = carryCustom;
module.exports.MODELS = MODELS;
