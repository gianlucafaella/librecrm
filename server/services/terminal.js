'use strict';
// Terminale di magazzino sul telefono ("Magazzino rapido"): lettura codici a barre, carico, scarico,
// trasferimento, inventario e prelievo da ordine. Permesso dedicato: modulo "terminal".
const v = require('../validate');

module.exports = function terminalServices(db, log, internal) {
  const byCode = db.prepare('SELECT id FROM products WHERE barcode=? OR code=? COLLATE NOCASE ORDER BY barcode=? DESC LIMIT 1');
  const stockIn = db.prepare('SELECT COALESCE(SUM(quantity),0) q FROM stock_moves WHERE product_id=? AND warehouse_id=?');
  const order = (id) => db.prepare(`SELECT d.*, c.name company_name FROM documents d JOIN doc_types t ON t.code=d.type JOIN companies c ON c.id=d.company_id
    WHERE d.id=? AND t.model='order' AND t.direction='sale'`).get(v.id(id, 'Ordine')) || v.fail('Ordine non trovato');
  // Righe da prelevare: solo articoli di magazzino, quantità sommate per articolo.
  const pickLines = (id) => db.prepare(`SELECT p.id product_id, p.code, p.barcode, p.name, p.unit, SUM(i.quantity) quantity
    FROM document_items i JOIN products p ON p.id=i.product_id AND p.kind='stock' WHERE i.document_id=? GROUP BY p.id ORDER BY MIN(i.position)`).all(id);

  return {
    // Elenco degli articoli di magazzino attivi per la ricerca manuale sul telefono (salvato anche per l'uso offline).
    'terminal.products': { perm: 'terminal.view', fn: () => db.prepare(`SELECT id, code, barcode, name, unit, category FROM products
      WHERE kind='stock' AND active=1 ORDER BY code COLLATE NOCASE`).all() },

    'terminal.lookup': { perm: 'terminal.view', fn: (ctx, p) => {
      const code = v.text(p.code, 'Codice', { required: true, max: 50 });
      const hit = byCode.get(code, code, code) || v.fail(`Nessun articolo con codice "${code}"`);
      const { moves, ...prod } = internal('products.get', ctx, { id: hit.id }); // eslint-disable-line no-unused-vars
      return prod;
    } },

    // op: in (carico), out (scarico), count (inventario: quantità contata), transfer (verso to_id).
    'terminal.move': { perm: 'terminal.create', fn: (ctx, p) => {
      const op = v.oneOf(p.op, 'Operazione', ['in', 'out', 'count', 'transfer']);
      const note = v.text(p.reason, 'Note', { max: 150 });
      if (op === 'transfer') return internal('stock.transfer', ctx, { product_id: p.product_id, from_id: p.warehouse_id, to_id: p.to_id, quantity: p.quantity, reason: note });
      const qty = v.number(p.quantity, 'Quantità', { required: true, min: op === 'count' ? 0 : 0.0001, max: 1e9 });
      let delta = op === 'in' ? qty : -qty;
      if (op === 'count') {
        delta = qty - stockIn.get(v.id(p.product_id, 'Articolo'), p.warehouse_id ? v.id(p.warehouse_id, 'Magazzino') : 1).q;
        if (Math.abs(delta) < 1e-9) return { delta: 0 };
      }
      const label = { in: 'Carico', out: 'Scarico', count: 'Inventario' }[op];
      internal('stock.adjust', ctx, { product_id: p.product_id, warehouse_id: p.warehouse_id, quantity: delta, reason: note ? `${label}: ${note}` : `${label} da terminale` });
      return { delta };
    } },

    'terminal.orders': { perm: 'terminal.view', fn: () => db.prepare(`SELECT d.id, d.number, d.date, d.status, c.name company_name FROM documents d
      JOIN doc_types t ON t.code=d.type JOIN companies c ON c.id=d.company_id
      WHERE t.model='order' AND t.direction='sale' AND d.status='confirmed' ORDER BY d.date, d.id`).all() },

    'terminal.order': { perm: 'terminal.view', fn: (ctx, p) => {
      const o = order(p.id);
      return { id: o.id, number: o.number, company_name: o.company_name, status: o.status, lines: pickLines(o.id) };
    } },

    // Prelievo completato: le quantità lette devono coincidere con l'ordine; l'ordine passa "In lavorazione".
    // Le giacenze cambiano con il DDT o la fattura, come per gli ordini gestiti dal PC.
    'terminal.picked': { perm: 'terminal.create', fn: (ctx, p) => {
      const o = order(p.id);
      if (o.status !== 'confirmed') v.fail(`L'ordine ${o.number} non è più da prelevare`);
      const read = p.picked && typeof p.picked === 'object' ? p.picked : {};
      const lines = pickLines(o.id);
      if (!lines.length) v.fail("L'ordine non ha articoli di magazzino");
      const wrong = lines.filter((l) => Math.abs((Number(read[l.product_id]) || 0) - l.quantity) > 1e-9);
      if (wrong.length) v.fail(`Quantità diverse dall'ordine: ${wrong.map((l) => l.code).join(', ')}`);
      db.prepare("UPDATE documents SET status='processing', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(o.id);
      log(ctx.user.id, 'picked', o.type, o.id);
      return true;
    } },
  };
};
