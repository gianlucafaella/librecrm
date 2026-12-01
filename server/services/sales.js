'use strict';
const v = require('../validate');
const { customValues, carryCustom } = require('./config');
const { REGIMES } = require('../fatturapa');

// Ogni causale (tabella doc_types) segue uno dei tre modelli: stati, regole di modifica e cancellazione vengono dal modello.
const STATUSES = {
  quote: ['draft', 'sent', 'accepted', 'rejected'],
  order: ['confirmed', 'processing', 'shipped', 'completed', 'cancelled'],
  invoice: ['issued', 'paid', 'cancelled'],
};
const EDITABLE = { quote: ['draft', 'sent'], order: ['confirmed', 'processing'], invoice: ['issued'] };
const INITIAL = { quote: 'draft', order: 'confirmed', invoice: 'issued' };
const SHIP_STATUSES = ['prepared', 'shipped', 'delivered'];
// Natura IVA FatturaPA per le righe con aliquota 0 (esenti, non imponibili, reverse charge…).
const VAT_NATURES = ['N1', 'N2.1', 'N2.2', 'N3.1', 'N3.2', 'N3.3', 'N3.4', 'N3.5', 'N3.6', 'N4', 'N5',
  'N6.1', 'N6.2', 'N6.3', 'N6.4', 'N6.5', 'N6.6', 'N6.7', 'N6.8', 'N6.9', 'N7'];

const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

// Filtro SQL sui documenti visibili all'utente: causali che può vedere, propri o di tutti secondo i permessi.
function docScope(ctx, codes, alias = '') {
  const parts = [], args = [];
  for (const t of codes) {
    if (!ctx.can(t, 'view')) continue;
    if (ctx.all(t)) { parts.push(`${alias}type=?`); args.push(t); }
    else { parts.push(`(${alias}type=? AND ${alias}owner_id=?)`); args.push(t, ctx.user.id); }
  }
  return { sql: parts.length ? `(${parts.join(' OR ')})` : '0', args };
}
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD locale
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + n); return t.toLocaleDateString('sv-SE'); };

function lineNet(i) { return round2(i.quantity * i.unit_price * (1 - i.discount / 100)); }

function computeTotals(items) {
  let subtotal = 0, vat = 0;
  for (const i of items) { const net = lineNet(i); subtotal += net; vat += net * i.vat_rate / 100; }
  return { subtotal: round2(subtotal), vat_total: round2(vat), total: round2(subtotal + vat) };
}

function parseItems(items) {
  if (!Array.isArray(items) || items.length === 0) v.fail('Inserire almeno una riga');
  if (items.length > 500) v.fail('Troppe righe');
  return items.map((i, n) => ({
    description: v.text(i.description, `Riga ${n + 1}: descrizione`, { required: true, max: 1000 }),
    quantity: v.number(i.quantity, `Riga ${n + 1}: quantità`, { required: true, min: 0.0001, max: 1e9 }),
    unit_price: v.number(i.unit_price, `Riga ${n + 1}: prezzo`, { required: true, min: 0, max: 1e12 }),
    discount: v.number(i.discount, `Riga ${n + 1}: sconto`, { min: 0, max: 100 }) || 0,
    vat_rate: v.number(i.vat_rate, `Riga ${n + 1}: IVA`, { required: true, min: 0, max: 100 }),
    product_id: v.id(i.product_id, `Riga ${n + 1}: articolo`, { required: false }),
    vat_nature: Number(i.vat_rate) === 0 && i.vat_nature ? v.oneOf(i.vat_nature, `Riga ${n + 1}: natura IVA`, VAT_NATURES) : null,
  }));
}

// Logo dell'azienda: solo PNG o JPEG (niente SVG, che può contenere script), al massimo 512 KB,
// salvato come data URL e usato nell'intestazione dei PDF. Si controllano anche i primi byte del file.
const LOGO_MAX = 512 * 1024;
const ATTACH_MAX = 10 * 1024 * 1024; // allegati dei documenti
function companyLogo(x) {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof x === 'string' ? x : '');
  if (!m) v.fail('Logo: usare un\'immagine PNG o JPG');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > LOGO_MAX) v.fail('Logo: massimo 512 KB');
  const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const jpg = buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!(m[1] === 'png' ? png : jpg)) v.fail('Logo: il file non è un\'immagine valida');
  return x;
}

module.exports = function salesServices(db, log) {
  const getDoc = db.prepare('SELECT * FROM documents WHERE id=?');
  const oppItems = db.prepare('SELECT description, quantity, unit_price, discount, vat_rate, product_id, vat_nature FROM opportunity_items WHERE opportunity_id=? ORDER BY position');
  const getItems = db.prepare(`SELECT i.description, i.quantity, i.unit_price, i.discount, i.vat_rate, i.product_id, i.vat_nature, p.code product_code, p.unit, p.kind product_kind
    FROM document_items i LEFT JOIN products p ON p.id=i.product_id WHERE i.document_id=? ORDER BY i.position`);
  const insItem = db.prepare('INSERT INTO document_items (document_id, position, description, quantity, unit_price, discount, vat_rate, product_id, vat_nature) VALUES (?,?,?,?,?,?,?,?,?)');
  const setting = (k, def) => (db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? def);
  const getType = db.prepare('SELECT * FROM doc_types WHERE code=?');
  const typeOf = (code) => getType.get(String(code)) || v.fail('Causale non trovata');
  const modelOf = (code) => typeOf(code).model;
  const parseList = (s) => { try { return JSON.parse(s) || []; } catch { return []; } };

  function visibleDoc(ctx, id) {
    const d = getDoc.get(v.id(id, 'Documento'));
    if (!d) v.fail('Documento non trovato');
    ctx.need(d.type, 'view');
    if (!ctx.all(d.type) && d.owner_id !== ctx.user.id) v.fail('Documento non trovato');
    return d;
  }

  // Le spedizioni seguono l'ambito del modulo Spedizioni, riferito al proprietario dell'ordine.
  function visibleShipOrder(ctx, orderId) {
    const d = getDoc.get(v.id(orderId, 'Ordine'));
    if (!d || (!ctx.all('shipments') && d.owner_id !== ctx.user.id)) v.fail('Ordine non trovato');
    return d;
  }

  function nextSeq(table, year, type) {
    const row = type
      ? db.prepare(`SELECT COALESCE(MAX(seq),0)+1 n FROM ${table} WHERE type=? AND year=?`).get(type, year)
      : db.prepare(`SELECT COALESCE(MAX(seq),0)+1 n FROM ${table} WHERE year=?`).get(year);
    return row.n;
  }
  const formatNumber = (prefix, year, seq) => `${prefix}-${year}/${String(seq).padStart(4, '0')}`;

  function writeItems(docId, items) {
    for (const i of items) if (i.product_id && !db.prepare('SELECT 1 FROM products WHERE id=?').get(i.product_id)) v.fail('Articolo non trovato');
    db.prepare('DELETE FROM document_items WHERE document_id=?').run(docId);
    items.forEach((i, n) => insItem.run(docId, n + 1, i.description, i.quantity, i.unit_price, i.discount, i.vat_rate, i.product_id || null, i.vat_nature || null));
    const t = computeTotals(items);
    db.prepare('UPDATE documents SET subtotal=?, vat_total=?, total=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(t.subtotal, t.vat_total, t.total, docId);
    syncStock(docId);
  }

  // Effetto della causale sul magazzino: i movimenti del documento vengono rigenerati a ogni modifica
  // (solo righe con articolo) e tolti quando il documento è annullato o rifiutato.
  function syncStock(docId) {
    const d = getDoc.get(docId);
    const t = typeOf(d.type);
    db.prepare('DELETE FROM stock_moves WHERE document_id=?').run(docId);
    if (t.stock_effect === 'none' || ['cancelled', 'rejected'].includes(d.status)) return;
    const sign = t.stock_effect === 'load' ? 1 : -1;
    const ins = db.prepare('INSERT INTO stock_moves (product_id, quantity, document_id, date, reason, user_id, warehouse_id) VALUES (?,?,?,?,?,?,?)');
    for (const i of getItems.all(docId)) if (i.product_kind === 'stock') ins.run(i.product_id, sign * i.quantity, docId, d.date, `${t.name} ${d.number}`, d.owner_id, d.warehouse_id || 1);
  }

  // Crea un documento (con numerazione progressiva per tipo e anno) dentro una transazione.
  const createDoc = db.transaction((ctx, d, items) => {
    const t = typeOf(d.type);
    const year = Number(d.date.slice(0, 4));
    const seq = nextSeq('documents', year, d.type);
    const r = db.prepare(`INSERT INTO documents (type, number, year, seq, company_id, opportunity_id, parent_id, owner_id, status,
      date, due_date, payment_terms, notes, custom, warehouse_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      d.type, formatNumber(t.prefix, year, seq), year, seq, d.company_id, d.opportunity_id || null, d.parent_id || null,
      d.owner_id, INITIAL[t.model], d.date, d.due_date || null, d.payment_terms || null, d.notes || null, d.custom || null, d.warehouse_id || null);
    const id = Number(r.lastInsertRowid);
    writeItems(id, items);
    log(ctx.user.id, 'create', d.type, id);
    return id;
  });

  const children = (id) => db.prepare("SELECT id, type, number, status, total FROM documents WHERE parent_id=? ORDER BY id").all(id);

  const methods = {
    'documents.list': { perm: 'dynamic', fn: (ctx, p) => {
      const type = typeOf(p.type).code;
      ctx.need(type, 'view');
      return db.prepare(`SELECT d.*, c.name company_name, u.full_name owner_name, par.number parent_number
        FROM documents d JOIN companies c ON c.id=d.company_id JOIN users u ON u.id=d.owner_id
        LEFT JOIN documents par ON par.id = d.parent_id
        WHERE d.type=? AND (?=1 OR d.owner_id=?) ORDER BY d.year DESC, d.seq DESC`).all(type, ctx.all(type) ? 1 : 0, ctx.user.id);
    } },

    'documents.get': { perm: 'dynamic', fn: (ctx, p) => {
      const d = visibleDoc(ctx, p.id);
      const company = db.prepare('SELECT * FROM companies WHERE id=?').get(d.company_id);
      const parent = d.parent_id ? db.prepare('SELECT id, type, number FROM documents WHERE id=?').get(d.parent_id) : null;
      const t = typeOf(d.type);
      const model = t.model;
      const opportunity = d.opportunity_id ? db.prepare('SELECT id, title FROM opportunities WHERE id=?').get(d.opportunity_id) : null;
      const shipments = model === 'order' ? db.prepare('SELECT * FROM shipments WHERE order_id=? ORDER BY id').all(d.id) : [];
      const tpl = db.prepare("SELECT layout FROM report_templates WHERE is_default=1 AND area IN (?, '*') ORDER BY CASE WHEN area='*' THEN 1 ELSE 0 END LIMIT 1").get(d.type);
      return { ...d, ...(tpl ? { print_template: JSON.parse(tpl.layout) } : {}), type_name: t.name, model, direction: t.direction, fpa_type: t.fpa_type, stock_effect: t.stock_effect, attachments_allowed: !!t.attachments, items: getItems.all(d.id), company, parent, children: children(d.id), opportunity, shipments, editable: EDITABLE[model].includes(d.status) };
    } },

    'documents.save': { perm: 'dynamic', fn: (ctx, p) => {
      const items = parseItems(p.items);
      const fields = {
        company_id: v.id(p.company_id, 'Cliente'),
        date: v.date(p.date, 'Data', { required: true }),
        due_date: v.date(p.due_date, 'Scadenza'),
        payment_terms: v.text(p.payment_terms, 'Pagamento', { max: 200 }),
        notes: v.text(p.notes, 'Note', { max: 5000 }),
        warehouse_id: v.id(p.warehouse_id, 'Magazzino', { required: false }),
      };
      if (!db.prepare('SELECT 1 FROM companies WHERE id=?').get(fields.company_id)) v.fail('Cliente non trovato');
      if (fields.warehouse_id && !db.prepare('SELECT 1 FROM warehouses WHERE id=?').get(fields.warehouse_id)) v.fail('Magazzino non trovato');
      if (p.id) {
        const d = visibleDoc(ctx, p.id);
        ctx.need(d.type, 'edit');
        if (!EDITABLE[modelOf(d.type)].includes(d.status)) v.fail('Documento non modificabile nello stato attuale');
        if (Number(fields.date.slice(0, 4)) !== d.year) v.fail('Non è possibile cambiare l\'anno di un documento già numerato');
        const custom = customValues(db, 'documents', p.custom, d.custom, d.type);
        db.transaction(() => {
          db.prepare('UPDATE documents SET company_id=?, date=?, due_date=?, payment_terms=?, notes=?, custom=?, warehouse_id=? WHERE id=?').run(
            fields.company_id, fields.date, fields.due_date, fields.payment_terms, fields.notes, custom, fields.warehouse_id, d.id);
          writeItems(d.id, items);
        })();
        log(ctx.user.id, 'update', d.type, d.id);
        return { id: d.id };
      }
      // Creazione diretta solo per le causali che la prevedono (es. preventivi); le altre nascono da una conversione.
      const t = typeOf(p.type);
      if (!t.direct) v.fail(`${t.plural}: si creano convertendo un altro documento`);
      ctx.need(t.code, 'create');
      return { id: createDoc(ctx, { ...fields, type: t.code, owner_id: ctx.user.id, custom: customValues(db, 'documents', p.custom ?? {}, null, t.code) }, items) };
    } },

    // Dall'opportunità nasce un preventivo o un ordine (causali di vendita con quei modelli) con le sue righe.
    'documents.fromOpportunity': { perm: 'dynamic', fn: (ctx, p) => {
      const t = typeOf(p.type ?? 'quote');
      if (t.direction !== 'sale' || !['quote', 'order'].includes(t.model)) v.fail(`${t.plural}: non si creano da un'opportunità`);
      ctx.need(t.code, 'create');
      ctx.need('opportunities', 'view');
      const o = db.prepare('SELECT * FROM opportunities WHERE id=?').get(v.id(p.id, 'Opportunità'));
      if (!o || (!ctx.all('opportunities') && o.owner_id !== ctx.user.id)) v.fail('Opportunità non trovata');
      if (['won', 'lost'].includes(o.stage)) v.fail('L\'opportunità è già chiusa');
      const date = today();
      const id = db.transaction(() => {
        const newId = createDoc(ctx, {
          type: t.code, company_id: o.company_id, opportunity_id: o.id, owner_id: o.owner_id, date,
          due_date: t.model === 'quote' ? addDays(date, Number(setting('quote_validity_days', 30))) : null, payment_terms: setting('default_payment_terms', null),
        }, oppItems.all(o.id).length ? oppItems.all(o.id)
          : [{ description: o.title, quantity: 1, unit_price: o.amount, discount: 0, vat_rate: Number(setting('default_vat', 22)) }]);
        if (t.model === 'order') {
          db.prepare("UPDATE opportunities SET stage='won', probability=100, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(o.id);
        } else if (['prospect', 'qualification'].includes(o.stage)) {
          db.prepare("UPDATE opportunities SET stage='proposal', probability=50, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(o.id);
        }
        return newId;
      })();
      return { id };
    } },

    // Conversioni ammesse dalla causale di origine (es. Preventivo → Ordine → Fattura). Le righe vengono copiate.
    'documents.convert': { perm: 'dynamic', fn: (ctx, p) => {
      const src = visibleDoc(ctx, p.id);
      const srcType = typeOf(src.type);
      const allowed = parseList(srcType.converts_to);
      if (!allowed.length) v.fail('Questo documento non può essere convertito');
      const target = typeOf(p.target ?? allowed[0]);
      if (!allowed.includes(target.code)) v.fail(`${srcType.name}: conversione in ${target.name} non prevista`);
      ctx.need(target.code, 'create');
      if (srcType.model === 'quote' && src.status === 'rejected') v.fail('Il preventivo è stato rifiutato');
      if (src.status === 'cancelled') v.fail('Il documento è annullato');
      if (children(src.id).some((c) => c.type === target.code && c.status !== 'cancelled')) {
        v.fail(`Esiste già un documento "${target.name}" collegato a ${src.number}`);
      }
      const date = today();
      const id = db.transaction(() => {
        const newId = createDoc(ctx, {
          type: target.code, company_id: src.company_id, opportunity_id: src.opportunity_id, parent_id: src.id, owner_id: src.owner_id,
          date, due_date: target.model === 'invoice' ? addDays(date, 30) : null, payment_terms: src.payment_terms, notes: src.notes, custom: carryCustom(db, src.custom, target.code), warehouse_id: src.warehouse_id,
        }, getItems.all(src.id));
        if (srcType.model === 'quote') {
          db.prepare("UPDATE documents SET status='accepted', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(src.id);
          if (src.opportunity_id) db.prepare("UPDATE opportunities SET stage='won', probability=100, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(src.opportunity_id);
        }
        return newId;
      })();
      return { id };
    } },

    'documents.setStatus': { perm: 'dynamic', fn: (ctx, p) => {
      const d = visibleDoc(ctx, p.id);
      ctx.need(d.type, 'edit');
      const model = modelOf(d.type);
      const status = v.oneOf(p.status, 'Stato', STATUSES[model]);
      if (model === 'invoice' && d.status === 'cancelled') v.fail('Una fattura annullata non può essere riattivata');
      // Fattura pagata: data di pagamento (oggi se non indicata); tornando "emessa" si azzera.
      const paid = status === 'paid' ? (v.date(p.paid_date, 'Data pagamento') || d.paid_date || today()) : null;
      const method = status === 'paid' ? (v.text(p.payment_method, 'Modalità di pagamento', { max: 100 }) ?? d.payment_method) : null;
      db.transaction(() => {
        db.prepare('UPDATE documents SET status=?, paid_date=?, payment_method=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status, paid, method, d.id);
        syncStock(d.id);
      })();
      if (model === 'quote' && status === 'rejected' && d.opportunity_id) {
        // Il preventivo rifiutato non chiude automaticamente l'opportunità: si torna in negoziazione.
        db.prepare("UPDATE opportunities SET stage='negotiation', probability=75, updated_at=CURRENT_TIMESTAMP WHERE id=? AND stage NOT IN ('won','lost')").run(d.opportunity_id);
      }
      log(ctx.user.id, 'status_' + status, d.type, d.id);
      return true;
    } },

    'documents.delete': { perm: 'dynamic', fn: (ctx, p) => {
      const d = visibleDoc(ctx, p.id);
      ctx.need(d.type, 'delete');
      if (modelOf(d.type) === 'invoice') v.fail('Le fatture non si eliminano: usa lo stato "Annullata"');
      if (children(d.id).length) v.fail('Impossibile eliminare: esistono documenti collegati');
      if (db.prepare('SELECT 1 FROM shipments WHERE order_id=?').get(d.id)) v.fail('Impossibile eliminare: esistono spedizioni collegate');
      db.prepare('DELETE FROM documents WHERE id=?').run(d.id);
      log(ctx.user.id, 'delete', d.type, d.id);
      return true;
    } },

    // Pagina HTML del documento (stessa del PDF del server): l'app Android la stampa o la salva in PDF.
    'documents.html': { perm: 'dynamic', fn: (ctx, p) => {
      const { documentHtml } = require('../../electron/pdf');
      const doc = methods['documents.get'].fn(ctx, p);
      const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
      log(ctx.user.id, 'export_pdf', doc.type, doc.id);
      return { html: documentHtml(doc, settings), filename: `${doc.number.replace(/[^A-Za-z0-9-]+/g, '_')}.pdf` };
    } },

    // ---------- Allegati dei documenti (ammessi o no dalla causale) ----------
    'attachments.list': { perm: 'dynamic', fn: (ctx, p) => {
      const d = visibleDoc(ctx, p.document_id);
      return db.prepare(`SELECT a.id, a.name, a.mime, a.size, a.created_at, u.full_name user_name FROM attachments a
        LEFT JOIN users u ON u.id=a.user_id WHERE a.document_id=? ORDER BY a.id`).all(d.id);
    } },

    'attachments.add': { perm: 'dynamic', fn: (ctx, p) => {
      const d = visibleDoc(ctx, p.document_id);
      ctx.need(d.type, 'edit');
      if (!typeOf(d.type).attachments) v.fail('Questa causale non ammette allegati');
      const name = v.text(p.name, 'Nome del file', { required: true, max: 200 }).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
      const m = /^data:([\w.+-]+\/[\w.+-]+)?(?:;[^,;]*)*;base64,([A-Za-z0-9+/]*={0,2})$/.exec(typeof p.data === 'string' ? p.data : '');
      if (!m) v.fail('File non valido');
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length) v.fail('Il file è vuoto');
      if (buf.length > ATTACH_MAX) v.fail('File troppo grande: massimo 10 MB');
      if (db.prepare('SELECT COUNT(*) n FROM attachments WHERE document_id=?').get(d.id).n >= 50) v.fail('Massimo 50 allegati per documento');
      const id = Number(db.prepare('INSERT INTO attachments (document_id, name, mime, size, data, user_id) VALUES (?,?,?,?,?,?)')
        .run(d.id, name, m[1] || 'application/octet-stream', buf.length, buf, ctx.user.id).lastInsertRowid);
      log(ctx.user.id, 'attach', d.type, d.id);
      return { id };
    } },

    'attachments.get': { perm: 'dynamic', fn: (ctx, p) => {
      const a = db.prepare('SELECT * FROM attachments WHERE id=?').get(v.id(p.id, 'Allegato')) || v.fail('Allegato non trovato');
      visibleDoc(ctx, a.document_id);
      return { id: a.id, name: a.name, mime: a.mime, size: a.size, data: `data:${a.mime};base64,${a.data.toString('base64')}` };
    } },

    'attachments.delete': { perm: 'dynamic', fn: (ctx, p) => {
      const a = db.prepare('SELECT id, document_id FROM attachments WHERE id=?').get(v.id(p.id, 'Allegato')) || v.fail('Allegato non trovato');
      const d = visibleDoc(ctx, a.document_id);
      ctx.need(d.type, 'edit');
      db.prepare('DELETE FROM attachments WHERE id=?').run(a.id);
      log(ctx.user.id, 'detach', d.type, d.id);
      return true;
    } },

    // ---------- Spedizioni (DDT) collegate agli ordini ----------
    'shipments.list': { perm: 'shipments.view', fn: (ctx) => db.prepare(`SELECT s.*, d.number order_number, c.name company_name
      FROM shipments s JOIN documents d ON d.id=s.order_id JOIN companies c ON c.id=d.company_id
      WHERE (?=1 OR d.owner_id=?) ORDER BY s.year DESC, s.seq DESC`).all(ctx.all('shipments') ? 1 : 0, ctx.user.id) },

    'shipments.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('shipments', p.id ? 'edit' : 'create');
      const status = v.oneOf(p.status || 'prepared', 'Stato', SHIP_STATUSES);
      const f = {
        status,
        carrier: v.text(p.carrier, 'Corriere', { max: 100 }),
        tracking_number: v.text(p.tracking_number, 'Tracking', { max: 100 }),
        address: v.text(p.address, 'Indirizzo di consegna', { required: true, max: 500 }),
        packages: v.number(p.packages, 'Colli', { min: 0, max: 100000, int: true }),
        weight: v.number(p.weight, 'Peso', { min: 0, max: 1e7 }),
        ship_date: v.date(p.ship_date, 'Data spedizione'),
        delivered_date: v.date(p.delivered_date, 'Data consegna'),
        notes: v.text(p.notes, 'Note', { max: 5000 }),
      };
      if (status !== 'prepared' && !f.ship_date) f.ship_date = today();
      if (status === 'delivered' && !f.delivered_date) f.delivered_date = today();
      const cols = Object.keys(f);
      const id = db.transaction(() => {
        let shipId, orderId;
        if (p.id) {
          const s = db.prepare('SELECT * FROM shipments WHERE id=?').get(v.id(p.id, 'Spedizione')) || v.fail('Spedizione non trovata');
          visibleShipOrder(ctx, s.order_id);
          db.prepare(`UPDATE shipments SET ${cols.map((c) => c + '=?').join(', ')} WHERE id=?`).run(...Object.values(f), s.id);
          shipId = s.id; orderId = s.order_id;
        } else {
          const order = visibleShipOrder(ctx, p.order_id);
          if (modelOf(order.type) !== 'order') v.fail('Le spedizioni si creano dagli ordini');
          if (order.status === 'cancelled') v.fail('L\'ordine è annullato');
          const year = new Date().getFullYear();
          const seq = nextSeq('shipments', year);
          const r = db.prepare(`INSERT INTO shipments (number, year, seq, order_id, ${cols.join(', ')}) VALUES (?,?,?,?,${cols.map(() => '?').join(',')})`)
            .run(formatNumber('DDT', year, seq), year, seq, order.id, ...Object.values(f));
          shipId = Number(r.lastInsertRowid); orderId = order.id;
        }
        if (status !== 'prepared') {
          db.prepare("UPDATE documents SET status='shipped', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('confirmed','processing')").run(orderId);
        }
        return shipId;
      })();
      log(ctx.user.id, p.id ? 'update' : 'create', 'shipment', id);
      return { id };
    } },

    'shipments.delete': { perm: 'shipments.delete', fn: (ctx, p) => {
      const s = db.prepare('SELECT * FROM shipments WHERE id=?').get(v.id(p.id, 'Spedizione')) || v.fail('Spedizione non trovata');
      visibleShipOrder(ctx, s.order_id);
      if (s.status !== 'prepared') v.fail('Si possono eliminare solo spedizioni in preparazione');
      db.prepare('DELETE FROM shipments WHERE id=?').run(s.id);
      log(ctx.user.id, 'delete', 'shipment', s.id);
      return true;
    } },

    // ---------- Impostazioni azienda ----------
    'settings.get': { self: true, fn: () => Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value])) },

    'settings.save': { admin: true, fn: (ctx, p) => {
      const keys = ['company_name', 'company_vat', 'company_tax_code', 'company_address', 'company_zip', 'company_city', 'company_province',
        'company_email', 'company_phone', 'company_iban', 'default_payment_terms'];
      const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
      db.transaction(() => {
        for (const k of keys) up.run(k, v.text(p[k], k, { max: 500 }));
        up.run('company_regime', v.oneOf(p.company_regime || 'RF01', 'Regime fiscale', REGIMES));
        up.run('default_vat', String(v.number(p.default_vat, 'IVA predefinita', { required: true, min: 0, max: 100 })));
        up.run('quote_validity_days', String(v.number(p.quote_validity_days, 'Validità preventivo', { required: true, min: 1, max: 365, int: true })));
        // Logo: non inviato = invariato; vuoto = rimosso.
        if (p.company_logo !== undefined) {
          if (p.company_logo) up.run('company_logo', companyLogo(p.company_logo));
          else db.prepare("DELETE FROM settings WHERE key='company_logo'").run();
        }
      })();
      log(ctx.user.id, 'update', 'settings', null);
      return true;
    } },
  };
  return methods;
};

module.exports.computeTotals = computeTotals;
module.exports.parseItems = parseItems;
module.exports.docScope = docScope;
