'use strict';
// ERP di base: articoli e magazzino, scadenzario e riepilogo IVA, export FatturaPA.
const v = require('../validate');
const { buildFatturaPA } = require('../fatturapa');

module.exports = function erpServices(db, log, call) {
  const stockOf = 'COALESCE((SELECT SUM(quantity) FROM stock_moves WHERE product_id=p.id),0)';
  const getProduct = db.prepare(`SELECT p.*, ${stockOf} stock FROM products p WHERE id=?`);
  const stockBy = db.prepare(`SELECT w.id warehouse_id, w.name, COALESCE(SUM(m.quantity),0) stock FROM warehouses w
    LEFT JOIN stock_moves m ON m.warehouse_id=w.id AND m.product_id=? GROUP BY w.id, w.name, w.active, w.position HAVING w.active=1 OR COALESCE(SUM(m.quantity),0)<>0 ORDER BY w.position, w.name`);
  // Magazzino attivo (predefinito: principale).
  const warehouse = (id) => {
    const wid = id ? v.id(id, 'Magazzino') : 1;
    if (!db.prepare('SELECT 1 FROM warehouses WHERE id=? AND active=1').get(wid)) v.fail('Magazzino non trovato o disattivato');
    return wid;
  };

  // Ubicazioni a livelli (es. Zona A › Scaffale 3 › Ripiano 2): percorso completo calcolato dai genitori.
  const MAX_DEPTH = 6;
  function locationList() {
    const rows = db.prepare('SELECT * FROM locations ORDER BY warehouse_id, position, name COLLATE NOCASE').all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const pathOf = (r) => { const parts = []; for (let x = r, n = 0; x && n <= MAX_DEPTH; x = byId.get(x.parent_id), n++) parts.unshift(x.name); return parts; };
    return rows.map((r) => { const parts = pathOf(r); return { ...r, path: parts.join(' › '), depth: parts.length }; })
      .sort((a, b) => a.warehouse_id - b.warehouse_id || a.path.localeCompare(b.path, 'it', { numeric: true }));
  }
  const locationOf = db.prepare('SELECT location_id FROM product_locations WHERE product_id=? AND warehouse_id=?');
  const withLocations = (productId, rows) => {
    const paths = new Map(locationList().map((l) => [l.id, l.path]));
    return rows.map((w) => { const l = locationOf.get(productId, w.warehouse_id); return { ...w, location_id: l?.location_id ?? null, location: l ? paths.get(l.location_id) : null }; });
  };

  function productFields(p) {
    const kind = v.oneOf(p.kind || 'stock', 'Tipo', ['stock', 'sale', 'service']);
    return {
      kind,
      barcode: v.text(p.barcode, 'Codice a barre', { max: 50 }),
      category: v.text(p.category, 'Categoria', { max: 60 }),
      code: v.text(p.code, 'Codice articolo', { required: true, max: 35 }),
      name: v.text(p.name, 'Descrizione', { required: true, max: 200 }),
      unit: v.text(p.unit, 'Unità di misura', { max: 10 }) || (kind === 'service' ? 'h' : 'pz'),
      price: v.number(p.price, 'Prezzo di vendita', { min: 0, max: 1e12 }) || 0,
      cost: v.number(p.cost, 'Costo', { min: 0, max: 1e12 }) || 0,
      vat_rate: v.number(p.vat_rate ?? 22, 'IVA', { required: true, min: 0, max: 100 }),
      min_stock: kind === 'stock' ? v.number(p.min_stock, 'Scorta minima', { min: 0, max: 1e9 }) || 0 : 0,
      active: p.active === false ? 0 : 1,
      notes: v.text(p.notes, 'Note', { max: 2000 }),
    };
  }

  // Scadenzario: documenti delle causali con effetto contabile (modello fattura). Note di credito (TD04) con segno negativo.
  const duesSql = `SELECT d.id, d.type, d.number, d.date, d.due_date, d.status, d.paid_date, d.payment_method,
      CASE WHEN t.fpa_type='TD04' THEN -1 ELSE 1 END * d.total total,
      CASE WHEN t.fpa_type='TD04' THEN -1 ELSE 1 END * d.subtotal subtotal,
      CASE WHEN t.fpa_type='TD04' THEN -1 ELSE 1 END * d.vat_total vat_total,
      t.name type_name, t.direction, c.name company_name
    FROM documents d JOIN doc_types t ON t.code=d.type JOIN companies c ON c.id=d.company_id
    WHERE t.accounting=1 AND t.model='invoice' AND d.status<>'cancelled'`;

  const methods = {
    // ---------- Articoli e magazzino (anagrafica condivisa) ----------
    'products.list': { perm: 'products.view', fn: () => db.prepare(`SELECT p.*, ${stockOf} stock FROM products p ORDER BY p.active DESC, p.code COLLATE NOCASE`).all() },

    'products.get': { perm: 'products.view', fn: (ctx, p) => {
      const prod = getProduct.get(v.id(p.id, 'Articolo')) || v.fail('Articolo non trovato');
      const moves = db.prepare(`SELECT m.*, d.type doc_type, u.full_name user_name, w.name warehouse_name FROM stock_moves m
        LEFT JOIN documents d ON d.id=m.document_id LEFT JOIN users u ON u.id=m.user_id LEFT JOIN warehouses w ON w.id=m.warehouse_id
        WHERE m.product_id=? ORDER BY m.date DESC, m.id DESC LIMIT 200`).all(prod.id);
      return { ...prod, moves, stockBy: withLocations(prod.id, stockBy.all(prod.id)) };
    } },

    // Ubicazione predefinita dell'articolo in un magazzino (location_id vuoto = nessuna).
    'products.setLocation': { perm: 'products.edit', fn: (ctx, p) => {
      const prod = getProduct.get(v.id(p.product_id, 'Articolo')) || v.fail('Articolo non trovato');
      if (prod.kind !== 'stock') v.fail('Solo gli articoli di magazzino hanno un\'ubicazione');
      const wh = warehouse(p.warehouse_id);
      const loc = v.id(p.location_id, 'Ubicazione', { required: false });
      if (!loc) { db.prepare('DELETE FROM product_locations WHERE product_id=? AND warehouse_id=?').run(prod.id, wh); return true; }
      const l = db.prepare('SELECT warehouse_id, active FROM locations WHERE id=?').get(loc) || v.fail('Ubicazione non trovata');
      if (l.warehouse_id !== wh) v.fail("L'ubicazione appartiene a un altro magazzino");
      if (!l.active) v.fail("L'ubicazione è disattivata");
      db.prepare('INSERT INTO product_locations (product_id, warehouse_id, location_id) VALUES (?,?,?) ON CONFLICT(product_id, warehouse_id) DO UPDATE SET location_id=excluded.location_id').run(prod.id, wh, loc);
      log(ctx.user.id, 'location', 'product', prod.id);
      return true;
    } },

    'products.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('products', p.id ? 'edit' : 'create');
      const f = productFields(p);
      if (db.prepare('SELECT 1 FROM products WHERE code=? AND id<>?').get(f.code, p.id || 0)) v.fail('Codice articolo già usato');
      if (f.barcode && db.prepare('SELECT 1 FROM products WHERE barcode=? AND id<>?').get(f.barcode, p.id || 0)) v.fail('Codice a barre già usato');
      if (p.id && f.kind !== 'stock' && db.prepare('SELECT 1 FROM stock_moves WHERE product_id=?').get(p.id)) v.fail("L'articolo ha movimenti di magazzino: non può diventare articolo di vendita o servizio");
      const cols = Object.keys(f);
      if (p.id) {
        const id = v.id(p.id, 'Articolo');
        if (!db.prepare(`UPDATE products SET ${cols.map((c) => c + '=?').join(', ')} WHERE id=?`).run(...Object.values(f), id).changes) v.fail('Articolo non trovato');
        log(ctx.user.id, 'update', 'product', id);
        return { id };
      }
      const id = Number(db.prepare(`INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(f)).lastInsertRowid);
      log(ctx.user.id, 'create', 'product', id);
      return { id };
    } },

    'products.delete': { perm: 'products.delete', fn: (ctx, p) => {
      const id = v.id(p.id, 'Articolo');
      if (db.prepare('SELECT 1 FROM stock_moves WHERE product_id=? UNION SELECT 1 FROM document_items WHERE product_id=?').get(id, id)) {
        v.fail('L\'articolo ha movimenti o documenti: disattivalo invece di eliminarlo');
      }
      db.prepare('DELETE FROM products WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'product', id);
      return true;
    } },

    // Rettifica manuale (inventario, rotture, carichi senza documento): quantità positiva = carico, negativa = scarico.
    'stock.adjust': { perm: 'products.edit', fn: (ctx, p) => {
      const prod = getProduct.get(v.id(p.product_id, 'Articolo')) || v.fail('Articolo non trovato');
      if (prod.kind !== 'stock') v.fail('Solo gli articoli di magazzino hanno una giacenza');
      const wh = warehouse(p.warehouse_id);
      const qty = v.number(p.quantity, 'Quantità', { required: true, min: -1e9, max: 1e9 });
      if (!qty) v.fail('Quantità: indicare un valore diverso da zero');
      const reason = v.text(p.reason, 'Causale del movimento', { required: true, max: 200 });
      const date = v.date(p.date, 'Data') || new Date().toLocaleDateString('sv-SE');
      const id = Number(db.prepare('INSERT INTO stock_moves (product_id, quantity, date, reason, user_id, warehouse_id) VALUES (?,?,?,?,?,?)')
        .run(prod.id, qty, date, reason, ctx.user.id, wh).lastInsertRowid);
      log(ctx.user.id, 'adjust', 'product', prod.id);
      return { id };
    } },

    // Trasferimento tra magazzini: due movimenti (scarico e carico) con la stessa causale; la giacenza totale non cambia.
    'stock.transfer': { perm: 'products.edit', fn: (ctx, p) => {
      const from = warehouse(p.from_id), to = warehouse(p.to_id);
      if (from === to) v.fail('Scegli due magazzini diversi');
      const qty = v.number(p.quantity, 'Quantità', { required: true, min: 0.0001, max: 1e9 });
      const names = db.prepare('SELECT id, name FROM warehouses WHERE id IN (?,?)').all(from, to);
      const name = (id) => names.find((w) => w.id === id).name;
      const reason = v.text(p.reason, 'Causale', { max: 200 }) || `Trasferimento ${name(from)} → ${name(to)}`;
      db.transaction(() => {
        methods['stock.adjust'].fn(ctx, { product_id: p.product_id, warehouse_id: from, quantity: -qty, reason });
        methods['stock.adjust'].fn(ctx, { product_id: p.product_id, warehouse_id: to, quantity: qty, reason });
      })();
      return true;
    } },

    // ---------- Magazzini ----------
    'warehouses.list': { self: true, fn: () => db.prepare('SELECT * FROM warehouses ORDER BY active DESC, position, name').all() },
    'warehouses.save': { admin: true, fn: (ctx, p) => {
      const name = v.text(p.name, 'Nome magazzino', { required: true, max: 60 });
      if (db.prepare('SELECT 1 FROM warehouses WHERE name=? AND id<>?').get(name, p.id || 0)) v.fail('Esiste già un magazzino con questo nome');
      const active = p.active === false ? 0 : 1;
      if (p.id) {
        const id = v.id(p.id, 'Magazzino');
        if (id === 1 && !active) v.fail('Il magazzino principale non si può disattivare');
        if (!db.prepare('UPDATE warehouses SET name=?, active=? WHERE id=?').run(name, active, id).changes) v.fail('Magazzino non trovato');
        log(ctx.user.id, 'update', 'warehouse', id);
        return { id };
      }
      const id = Number(db.prepare('INSERT INTO warehouses (name, active, position) VALUES (?,?,(SELECT COALESCE(MAX(position),0)+1 FROM warehouses))').run(name, active).lastInsertRowid);
      log(ctx.user.id, 'create', 'warehouse', id);
      return { id };
    } },

    // ---------- Ubicazioni (struttura del magazzino) ----------
    'locations.list': { self: true, fn: () => locationList() },
    'locations.save': { admin: true, fn: (ctx, p) => {
      const name = v.text(p.name, 'Nome ubicazione', { required: true, max: 40 });
      const active = p.active === false ? 0 : 1;
      if (p.id) {
        const id = v.id(p.id, 'Ubicazione');
        const old = db.prepare('SELECT * FROM locations WHERE id=?').get(id) || v.fail('Ubicazione non trovata');
        if (db.prepare('SELECT 1 FROM locations WHERE warehouse_id=? AND COALESCE(parent_id,0)=? AND name=? COLLATE NOCASE AND id<>?').get(old.warehouse_id, old.parent_id || 0, name, id)) v.fail('Esiste già un\'ubicazione con questo nome allo stesso livello');
        db.prepare('UPDATE locations SET name=?, active=? WHERE id=?').run(name, active, id);
        log(ctx.user.id, 'update', 'location', id);
        return { id };
      }
      const wh = v.id(p.warehouse_id, 'Magazzino');
      if (!db.prepare('SELECT 1 FROM warehouses WHERE id=?').get(wh)) v.fail('Magazzino non trovato');
      const parent = v.id(p.parent_id, 'Ubicazione superiore', { required: false });
      if (parent) {
        const par = locationList().find((l) => l.id === parent) || v.fail('Ubicazione superiore non trovata');
        if (par.warehouse_id !== wh) v.fail("L'ubicazione superiore appartiene a un altro magazzino");
        if (par.depth >= MAX_DEPTH) v.fail(`Massimo ${MAX_DEPTH} livelli`);
      }
      if (db.prepare('SELECT 1 FROM locations WHERE warehouse_id=? AND COALESCE(parent_id,0)=? AND name=? COLLATE NOCASE').get(wh, parent || 0, name)) v.fail('Esiste già un\'ubicazione con questo nome allo stesso livello');
      const id = Number(db.prepare('INSERT INTO locations (warehouse_id, parent_id, name, active, position) VALUES (?,?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM locations))')
        .run(wh, parent || null, name, active).lastInsertRowid);
      log(ctx.user.id, 'create', 'location', id);
      return { id };
    } },
    'locations.delete': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Ubicazione');
      if (db.prepare('SELECT 1 FROM locations WHERE parent_id=?').get(id)) v.fail('Elimina prima le ubicazioni contenute');
      const used = db.prepare('SELECT COUNT(*) n FROM product_locations WHERE location_id=?').get(id).n;
      if (used) v.fail(`Ubicazione assegnata a ${used} ${used === 1 ? 'articolo' : 'articoli'}: cambiala negli articoli o disattivala`);
      if (!db.prepare('DELETE FROM locations WHERE id=?').run(id).changes) v.fail('Ubicazione non trovata');
      log(ctx.user.id, 'delete', 'location', id);
      return true;
    } },

    // ---------- Contabilità di base ----------
    'accounting.dues': { perm: 'accounting.view', fn: () => db.prepare(`${duesSql} ORDER BY d.status='paid', COALESCE(d.due_date, d.date), d.id`).all() },

    // Registra (o annulla) il pagamento di una fattura: incasso per le vendite, pagamento per gli acquisti.
    'accounting.setPaid': { perm: 'accounting.edit', fn: (ctx, p) => {
      const d = db.prepare(`${duesSql} AND d.id=?`).get(v.id(p.id, 'Documento')) || v.fail('Documento non trovato');
      const paid = p.paid !== false;
      const date = paid ? (v.date(p.paid_date, 'Data pagamento') || new Date().toLocaleDateString('sv-SE')) : null;
      const method = paid ? v.text(p.payment_method, 'Modalità di pagamento', { max: 100 }) : null;
      db.prepare('UPDATE documents SET status=?, paid_date=?, payment_method=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(paid ? 'paid' : 'issued', date, method, d.id);
      log(ctx.user.id, paid ? 'paid' : 'unpaid', d.type, d.id);
      return true;
    } },

    // Riepilogo IVA del periodo (per data documento): vendite = IVA a debito, acquisti = IVA a credito.
    'accounting.vat': { perm: 'accounting.view', fn: (ctx, p) => {
      const from = v.date(p.from, 'Dal', { required: true });
      const to = v.date(p.to, 'Al', { required: true });
      if (from > to) v.fail('Periodo non valido');
      const rows = db.prepare(`SELECT direction, SUM(subtotal) subtotal, SUM(vat_total) vat_total, SUM(total) total, COUNT(*) n
        FROM (${duesSql} AND d.date BETWEEN ? AND ?) x GROUP BY direction`).all(from, to);
      const get = (dir) => rows.find((r) => r.direction === dir) || { subtotal: 0, vat_total: 0, total: 0, n: 0 };
      const sale = get('sale'), purchase = get('purchase');
      const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
      return { from, to, sale, purchase, balance: r2(sale.vat_total - purchase.vat_total) };
    } },

    // ---------- FatturaPA ----------
    'documents.fatturapa': { perm: 'dynamic', fn: (ctx, p) => {
      const doc = call('documents.get', ctx, p);
      const t = db.prepare('SELECT * FROM doc_types WHERE code=?').get(doc.type);
      if (t.direction !== 'sale' || t.model !== 'invoice' || !t.fpa_type) v.fail('Questa causale non prevede la fattura elettronica');
      if (doc.status === 'cancelled') v.fail('Il documento è annullato');
      const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
      const out = buildFatturaPA(doc, t.fpa_type, settings);
      log(ctx.user.id, 'export_xml', doc.type, doc.id);
      return out;
    } },
  };
  return methods;
};
