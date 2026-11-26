'use strict';
const v = require('../validate');

const STAGES = ['prospect', 'qualification', 'proposal', 'negotiation', 'won', 'lost'];
const STAGE_PROBABILITY = { prospect: 10, qualification: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 };
const { docScope, parseItems, computeTotals } = require('./sales');
const { customValues } = require('./config');

module.exports = function crmServices(db, log) {
  const getOpp = db.prepare('SELECT * FROM opportunities WHERE id = ?');

  function visibleOpp(ctx, id) {
    const o = getOpp.get(v.id(id, 'Opportunità'));
    if (!o || (!ctx.all('opportunities') && o.owner_id !== ctx.user.id)) v.fail('Opportunità non trovata');
    return o;
  }

  function saveItems(oppId, items) {
    db.prepare('DELETE FROM opportunity_items WHERE opportunity_id=?').run(oppId);
    const ins = db.prepare('INSERT INTO opportunity_items (opportunity_id, position, product_id, description, quantity, unit_price, discount, vat_rate, vat_nature) VALUES (?,?,?,?,?,?,?,?,?)');
    items.forEach((i, n) => ins.run(oppId, n, i.product_id, i.description, i.quantity, i.unit_price, i.discount, i.vat_rate, i.vat_nature));
  }

  // Codice destinatario SDI: 7 caratteri (6 per la pubblica amministrazione).
  function sdiCode(x) {
    const s = v.text(x, 'Codice destinatario', { max: 7 });
    if (s && !/^[A-Z0-9]{6,7}$/i.test(s)) v.fail('Codice destinatario: 6 o 7 lettere/cifre');
    return s && s.toUpperCase();
  }

  function companyFields(p) {
    return [
      v.text(p.name, 'Ragione sociale', { required: true, max: 200 }),
      v.text(p.vat_number, 'Partita IVA', { max: 30 }), v.text(p.tax_code, 'Codice fiscale', { max: 30 }),
      v.text(p.address, 'Indirizzo', { max: 200 }), v.text(p.zip, 'CAP', { max: 10 }),
      v.text(p.city, 'Città', { max: 100 }), v.text(p.province, 'Provincia', { max: 50 }),
      v.text(p.country, 'Nazione', { max: 100 }), v.email(p.email, 'Email'),
      v.text(p.phone, 'Telefono', { max: 50 }), v.text(p.website, 'Sito web', { max: 200 }),
      v.text(p.industry, 'Settore', { max: 100 }), v.text(p.notes, 'Note', { max: 5000 }),
      v.oneOf(p.kind || 'customer', 'Tipo', ['customer', 'supplier', 'both']),
      sdiCode(p.sdi_code), v.email(p.pec, 'PEC'),
    ];
  }

  return {
    // ---------- Aziende (condivise tra tutti gli utenti) ----------
    'companies.list': { perm: 'companies.view', fn: () => db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM contacts WHERE company_id=c.id) contacts_count,
             (SELECT COUNT(*) FROM opportunities WHERE company_id=c.id AND stage NOT IN ('won','lost')) open_opps
      FROM companies c ORDER BY c.name COLLATE NOCASE`).all() },

    'companies.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('companies', p.id ? 'edit' : 'create');
      const f = companyFields(p);
      if (p.id) {
        const id = v.id(p.id, 'Azienda');
        const old = db.prepare('SELECT custom FROM companies WHERE id=?').get(id) || v.fail('Azienda non trovata');
        db.prepare(`UPDATE companies SET name=?, vat_number=?, tax_code=?, address=?, zip=?, city=?, province=?, country=?,
          email=?, phone=?, website=?, industry=?, notes=?, kind=?, sdi_code=?, pec=?, custom=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...f, customValues(db, 'companies', p.custom, old.custom), id);
        log(ctx.user.id, 'update', 'company', id);
        return { id };
      }
      const r = db.prepare(`INSERT INTO companies (name, vat_number, tax_code, address, zip, city, province, country,
        email, phone, website, industry, notes, kind, sdi_code, pec, custom) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...f, customValues(db, 'companies', p.custom ?? {}));
      log(ctx.user.id, 'create', 'company', r.lastInsertRowid);
      return { id: Number(r.lastInsertRowid) };
    } },

    'companies.delete': { perm: 'companies.delete', fn: (ctx, p) => {
      const id = v.id(p.id, 'Azienda');
      const used = db.prepare('SELECT (SELECT COUNT(*) FROM opportunities WHERE company_id=?) + (SELECT COUNT(*) FROM documents WHERE company_id=?) n').get(id, id).n;
      if (used) v.fail('Impossibile eliminare: l\'azienda ha opportunità o documenti collegati');
      db.prepare('DELETE FROM companies WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'company', id);
      return true;
    } },

    // ---------- Contatti ----------
    'contacts.list': { perm: 'contacts.view', fn: () => db.prepare(`
      SELECT ct.*, c.name company_name FROM contacts ct LEFT JOIN companies c ON c.id = ct.company_id
      ORDER BY ct.last_name COLLATE NOCASE, ct.first_name COLLATE NOCASE`).all() },

    'contacts.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('contacts', p.id ? 'edit' : 'create');
      const f = [
        v.id(p.company_id, 'Azienda', { required: false }),
        v.text(p.first_name, 'Nome', { required: true, max: 100 }), v.text(p.last_name, 'Cognome', { required: true, max: 100 }),
        v.email(p.email, 'Email'), v.text(p.phone, 'Telefono', { max: 50 }),
        v.text(p.job_title, 'Ruolo', { max: 100 }), v.text(p.notes, 'Note', { max: 5000 }),
      ];
      if (p.id) {
        const id = v.id(p.id, 'Contatto');
        const old = db.prepare('SELECT custom FROM contacts WHERE id=?').get(id) || v.fail('Contatto non trovato');
        db.prepare('UPDATE contacts SET company_id=?, first_name=?, last_name=?, email=?, phone=?, job_title=?, notes=?, custom=? WHERE id=?')
          .run(...f, customValues(db, 'contacts', p.custom, old.custom), id);
        log(ctx.user.id, 'update', 'contact', id);
        return { id };
      }
      const r = db.prepare('INSERT INTO contacts (company_id, first_name, last_name, email, phone, job_title, notes, custom) VALUES (?,?,?,?,?,?,?,?)')
        .run(...f, customValues(db, 'contacts', p.custom ?? {}));
      log(ctx.user.id, 'create', 'contact', r.lastInsertRowid);
      return { id: Number(r.lastInsertRowid) };
    } },

    'contacts.delete': { perm: 'contacts.delete', fn: (ctx, p) => {
      const id = v.id(p.id, 'Contatto');
      db.prepare('DELETE FROM contacts WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'contact', id);
      return true;
    } },

    // ---------- Opportunità (il commerciale vede solo le proprie) ----------
    'opportunities.list': { perm: 'opportunities.view', fn: (ctx) => db.prepare(`
      SELECT o.*, c.name company_name, u.full_name owner_name,
             TRIM(COALESCE(ct.first_name,'') || ' ' || COALESCE(ct.last_name,'')) contact_name
      FROM opportunities o
      JOIN companies c ON c.id = o.company_id
      JOIN users u ON u.id = o.owner_id
      LEFT JOIN contacts ct ON ct.id = o.contact_id
      WHERE (? = 1 OR o.owner_id = ?)
      ORDER BY o.updated_at DESC`).all(ctx.all('opportunities') ? 1 : 0, ctx.user.id) },

    'opportunities.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('opportunities', p.id ? 'edit' : 'create');
      const stage = v.oneOf(p.stage || 'prospect', 'Fase', STAGES);
      const companyId = v.id(p.company_id, 'Azienda');
      if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(companyId)) v.fail('Azienda non trovata');
      const contactId = v.id(p.contact_id, 'Contatto', { required: false });
      // Solo chi vede le opportunità di tutti può assegnarle a un altro utente.
      let ownerId = ctx.user.id;
      if (ctx.all('opportunities') && p.owner_id) {
        ownerId = v.id(p.owner_id, 'Responsabile');
        if (!db.prepare('SELECT 1 FROM users WHERE id=? AND active=1').get(ownerId)) v.fail('Responsabile non valido');
      }
      const prob = v.number(p.probability, 'Probabilità', { min: 0, max: 100, int: true });
      // Righe facoltative: se presenti, il valore dell'opportunità è il loro imponibile. Non inviate = restano quelle salvate.
      const items = p.items === undefined ? null : (Array.isArray(p.items) && p.items.length ? parseItems(p.items) : []);
      for (const i of items || []) if (i.product_id && !db.prepare('SELECT 1 FROM products WHERE id=?').get(i.product_id)) v.fail('Articolo non trovato');
      const f = [
        v.text(p.title, 'Titolo', { required: true, max: 200 }), companyId, contactId,
        items?.length ? computeTotals(items).subtotal : v.number(p.amount, 'Valore', { min: 0, max: 1e12 }) || 0, stage,
        stage === 'won' ? 100 : stage === 'lost' ? 0 : (prob ?? STAGE_PROBABILITY[stage]),
        v.date(p.expected_close, 'Chiusura prevista'), v.text(p.source, 'Origine', { max: 100 }),
        v.text(p.notes, 'Note', { max: 5000 }), stage === 'lost' ? v.text(p.lost_reason, 'Motivo perdita', { max: 500 }) : null,
      ];
      if (p.id) {
        const o = visibleOpp(ctx, p.id);
        if (!ctx.all('opportunities')) ownerId = o.owner_id;
        db.transaction(() => {
          db.prepare(`UPDATE opportunities SET title=?, company_id=?, contact_id=?, amount=?, stage=?, probability=?, expected_close=?,
            source=?, notes=?, lost_reason=?, owner_id=?, custom=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...f, ownerId, customValues(db, 'opportunities', p.custom, o.custom), o.id);
          if (items) saveItems(o.id, items);
        })();
        log(ctx.user.id, 'update', 'opportunity', o.id);
        return { id: o.id };
      }
      const r = db.transaction(() => {
        const res = db.prepare(`INSERT INTO opportunities (title, company_id, contact_id, amount, stage, probability, expected_close,
          source, notes, lost_reason, owner_id, custom) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(...f, ownerId, customValues(db, 'opportunities', p.custom ?? {}));
        if (items) saveItems(Number(res.lastInsertRowid), items);
        return res;
      })();
      log(ctx.user.id, 'create', 'opportunity', r.lastInsertRowid);
      return { id: Number(r.lastInsertRowid) };
    } },

    // Scheda: righe e documenti nati dall'opportunità (solo quelli che l'utente può vedere).
    'opportunities.get': { perm: 'opportunities.view', fn: (ctx, p) => {
      const o = visibleOpp(ctx, p.id);
      const items = db.prepare(`SELECT i.product_id, i.description, i.quantity, i.unit_price, i.discount, i.vat_rate, i.vat_nature, p.code product_code, p.kind product_kind
        FROM opportunity_items i LEFT JOIN products p ON p.id=i.product_id WHERE i.opportunity_id=? ORDER BY i.position`).all(o.id);
      const scope = docScope(ctx, db.prepare('SELECT code FROM doc_types').all().map((t) => t.code));
      const documents = db.prepare(`SELECT id, type, number, date, status, total FROM documents WHERE opportunity_id=? AND ${scope.sql} ORDER BY id`).all(o.id, ...scope.args);
      return { ...o, items, documents };
    } },

    'opportunities.setStage': { perm: 'opportunities.edit', fn: (ctx, p) => {
      const o = visibleOpp(ctx, p.id);
      const stage = v.oneOf(p.stage, 'Fase', STAGES);
      db.prepare('UPDATE opportunities SET stage=?, probability=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(stage, STAGE_PROBABILITY[stage], o.id);
      log(ctx.user.id, 'stage_' + stage, 'opportunity', o.id);
      return true;
    } },

    'opportunities.delete': { perm: 'opportunities.delete', fn: (ctx, p) => {
      const o = visibleOpp(ctx, p.id);
      db.prepare('DELETE FROM opportunities WHERE id=?').run(o.id);
      log(ctx.user.id, 'delete', 'opportunity', o.id);
      return true;
    } },

    // ---------- Dashboard ----------
    // Ogni sezione mostra solo ciò che l'utente può vedere (moduli e ambito dei suoi permessi).
    'dashboard.summary': { self: true, fn: (ctx) => {
      const oppAll = ctx.can('opportunities', 'view') ? (ctx.all('opportunities') ? 1 : 0) : -1; // -1 = nessuna
      const uid = ctx.user.id;
      const year = String(new Date().getFullYear());
      const ds = docScope(ctx, db.prepare('SELECT code FROM doc_types').pluck().all());
      const byStage = db.prepare(`SELECT stage, COUNT(*) count, COALESCE(SUM(amount),0) amount,
        COALESCE(SUM(amount*probability/100.0),0) weighted FROM opportunities WHERE (?=1 OR (?=0 AND owner_id=?)) GROUP BY stage`).all(oppAll, oppAll, uid);
      const docs = db.prepare(`SELECT type, status, COUNT(*) count, COALESCE(SUM(total),0) total FROM documents
        WHERE ${ds.sql} GROUP BY type, status`).all(...ds.args);
      const overdue = db.prepare(`SELECT COUNT(*) count, COALESCE(SUM(total),0) total FROM documents
        WHERE type='invoice' AND status='issued' AND due_date < date('now','localtime') AND ${ds.sql}`).get(...ds.args);
      const invoicedYear = db.prepare(`SELECT COALESCE(SUM(total),0) total FROM documents
        WHERE type='invoice' AND status<>'cancelled' AND substr(date,1,4)=? AND ${ds.sql}`).get(year, ...ds.args).total;
      const upcoming = db.prepare(`SELECT o.id, o.title, o.amount, o.stage, o.expected_close, c.name company_name
        FROM opportunities o JOIN companies c ON c.id=o.company_id
        WHERE o.stage NOT IN ('won','lost') AND (?=1 OR (?=0 AND o.owner_id=?))
        ORDER BY o.expected_close IS NULL, o.expected_close LIMIT 6`).all(oppAll, oppAll, uid);
      return { byStage, docs, overdue, invoicedYear, upcoming };
    } },
  };
};

module.exports.STAGES = STAGES;
module.exports.STAGE_PROBABILITY = STAGE_PROBABILITY;
