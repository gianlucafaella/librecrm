'use strict';
// Cassa: punti cassa, turni con fondo cassa, vendita al banco, scontrini e chiusura giornaliera.
// Con il registratore telematico Epson il documento commerciale lo emette l'RT (prima di salvare in LibreCRM);
// con "nessun RT" LibreCRM registra solo l'incasso (per chi emette fatture).
const v = require('../validate');
const rt = require('../rt-epson');
const sumup = require('../pos-sumup');

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const today = () => new Date().toLocaleDateString('sv-SE');

module.exports = function posServices(db, log) {
  const getRegister = (id) => db.prepare('SELECT * FROM cash_registers WHERE id=?').get(v.id(id, 'Cassa')) || v.fail('Cassa non trovata');
  const openShift = (regId) => db.prepare('SELECT * FROM cash_shifts WHERE register_id=? AND closed_at IS NULL').get(regId);
  const departments = (reg) => { try { return { ...rt.DEFAULT_DEPARTMENTS, ...JSON.parse(reg.rt_departments || '{}') }; } catch { return rt.DEFAULT_DEPARTMENTS; } };
  const secret = (key) => { try { return JSON.parse(db.prepare('SELECT value FROM server_secrets WHERE key=?').get(key)?.value) || null; } catch { return null; } };

  function shiftTotals(shiftId) {
    const by = Object.fromEntries(db.prepare(`SELECT p.method, SUM(p.amount) amount FROM receipt_payments p JOIN receipts r ON r.id=p.receipt_id
      WHERE r.shift_id=? AND r.status='issued' GROUP BY p.method`).all(shiftId).map((x) => [x.method, r2(x.amount)]));
    const c = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM receipts WHERE shift_id=? AND status='issued'").get(shiftId);
    return { cash: by.cash || 0, card: by.card || 0, count: c.n, total: r2(c.total) };
  }

  // Righe, sconto e pagamenti → importi controllati. Prezzi IVA inclusa, come sullo scontrino.
  function prepareSale(p) {
    if (!Array.isArray(p.items) || !p.items.length) v.fail('Lo scontrino non ha righe');
    if (p.items.length > 200) v.fail('Massimo 200 righe per scontrino');
    const items = p.items.map((i, n) => {
      const row = `Riga ${n + 1}`;
      const productId = v.id(i.product_id, `${row}: articolo`, { required: false });
      const prod = productId ? db.prepare('SELECT id, kind FROM products WHERE id=?').get(productId) || v.fail(`${row}: articolo non trovato`) : null;
      return {
        product_id: productId, kind: prod?.kind,
        description: v.text(i.description, `${row}: descrizione`, { required: true, max: 120 }),
        quantity: v.number(i.quantity, `${row}: quantità`, { required: true, min: 0.001, max: 1e6 }),
        unit_price: v.number(i.unit_price, `${row}: prezzo`, { required: true, min: 0, max: 1e7 }),
        discount: v.number(i.discount, `${row}: sconto`, { min: 0, max: 100 }) || 0,
        vat_rate: v.number(i.vat_rate ?? 22, `${row}: IVA`, { required: true, min: 0, max: 100 }),
      };
    });
    const gross = r2(items.reduce((s, i) => s + r2(i.quantity * i.unit_price * (1 - i.discount / 100)), 0));
    const discount = v.number(p.discount, 'Sconto sul totale', { min: 0, max: gross }) || 0;
    const total = r2(gross - discount);
    if (total <= 0) v.fail('Il totale dello scontrino deve essere maggiore di zero');
    // Carta: importo esatto (anche parziale); contanti: quanto consegnato dal cliente, con resto.
    const pays = Array.isArray(p.payments) ? p.payments : [];
    const card = pays.filter((x) => x.method === 'card');
    const cash = pays.filter((x) => x.method === 'cash');
    if (pays.length !== card.length + cash.length || card.length > 1 || cash.length > 1) v.fail('Pagamento: usa contanti e/o carta');
    const cardAmount = card.length ? v.number(card[0].amount, 'Importo carta', { required: true, min: 0.01, max: total }) : 0;
    const due = r2(total - cardAmount);
    const tendered = cash.length ? v.number(cash[0].amount, 'Contanti ricevuti', { required: true, min: 0, max: 1e6 }) : 0;
    if (r2(tendered - due) < 0) v.fail(`Pagamento insufficiente: mancano ${(due - tendered).toFixed(2).replace('.', ',')} €`);
    const payments = [];
    if (due > 0) payments.push({ method: 'cash', amount: due, tendered });
    if (cardAmount) payments.push({ method: 'card', amount: cardAmount, reference: v.text(card[0].reference, 'Riferimento POS', { max: 100 }) });
    return { items, gross, discount, total, payments, change: r2(tendered - due) };
  }

  const saveSale = db.transaction((ctx, reg, shiftId, sale, rtRes) => {
    const year = Number(today().slice(0, 4));
    const seq = db.prepare('SELECT COALESCE(MAX(seq),0)+1 n FROM receipts WHERE register_id=? AND year=?').get(reg.id, year).n;
    const id = Number(db.prepare(`INSERT INTO receipts (register_id, shift_id, year, seq, user_id, gross, discount, total, rt_number, rt_message)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(reg.id, shiftId, year, seq, ctx.user.id, sale.gross, sale.discount, sale.total,
      rtRes?.info.fiscalReceiptNumber || null, rtRes ? null : 'Senza registratore telematico').lastInsertRowid);
    const item = db.prepare('INSERT INTO receipt_items (receipt_id, position, product_id, description, quantity, unit_price, discount, vat_rate) VALUES (?,?,?,?,?,?,?,?)');
    const move = db.prepare('INSERT INTO stock_moves (product_id, quantity, receipt_id, date, reason, user_id, warehouse_id) VALUES (?,?,?,?,?,?,?)');
    sale.items.forEach((i, n) => {
      item.run(id, n, i.product_id, i.description, i.quantity, i.unit_price, i.discount, i.vat_rate);
      if (i.kind === 'stock') move.run(i.product_id, -i.quantity, id, today(), `Scontrino ${reg.name} ${seq}`, ctx.user.id, reg.warehouse_id);
    });
    const pay = db.prepare('INSERT INTO receipt_payments (receipt_id, method, amount, reference) VALUES (?,?,?,?)');
    for (const p of sale.payments) pay.run(id, p.method, p.amount, p.reference || null);
    log(ctx.user.id, 'create', 'receipt', id);
    return { id, seq };
  });

  return {
    // ---------- Configurazione (amministratore) ----------
    'pos.registersAll': { admin: true, fn: () => db.prepare('SELECT * FROM cash_registers ORDER BY active DESC, name').all() },
    'pos.registerSave': { admin: true, fn: (ctx, p) => {
      const f = {
        name: v.text(p.name, 'Nome cassa', { required: true, max: 60 }),
        warehouse_id: v.id(p.warehouse_id ?? 1, 'Magazzino'),
        rt_kind: v.oneOf(p.rt_kind || 'none', 'Registratore', ['none', 'epson']),
        rt_host: v.text(p.rt_host, 'Indirizzo registratore', { max: 100 }),
        rt_devid: v.text(p.rt_devid, 'ID dispositivo', { max: 50 }),
        rt_departments: v.text(p.rt_departments, 'Reparti IVA', { max: 500 }),
        pos_kind: v.oneOf(p.pos_kind || 'manual', 'POS', ['manual', 'sumup']),
        sumup_reader: v.text(p.sumup_reader, 'Lettore SumUp', { max: 60 }),
        active: p.active === false ? 0 : 1,
      };
      if (f.rt_kind === 'epson' && !/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(f.rt_host || '')) v.fail('Indirizzo del registratore non valido (es. 192.168.1.50)');
      if (f.rt_departments) { let ok = false; try { const d = JSON.parse(f.rt_departments); ok = d && typeof d === 'object' && Object.values(d).every((x) => Number.isInteger(x) && x > 0); } catch { /* sotto */ } if (!ok) v.fail('Reparti IVA: formato non valido, es. {"22":1,"10":2}'); }
      if (!db.prepare('SELECT 1 FROM warehouses WHERE id=?').get(f.warehouse_id)) v.fail('Magazzino non trovato');
      if (db.prepare('SELECT 1 FROM cash_registers WHERE name=? AND id<>?').get(f.name, p.id || 0)) v.fail('Esiste già una cassa con questo nome');
      const cols = Object.keys(f);
      if (p.id) {
        const id = v.id(p.id, 'Cassa');
        if (!f.active && openShift(id)) v.fail('Chiudi prima il turno aperto su questa cassa');
        if (!db.prepare(`UPDATE cash_registers SET ${cols.map((c) => c + '=?').join(', ')} WHERE id=?`).run(...Object.values(f), id).changes) v.fail('Cassa non trovata');
        log(ctx.user.id, 'update', 'cash_register', id);
        return { id };
      }
      const id = Number(db.prepare(`INSERT INTO cash_registers (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(f)).lastInsertRowid);
      log(ctx.user.id, 'create', 'cash_register', id);
      return { id };
    } },
    // La chiave API resta sul server: al client torna solo se è impostata.
    'pos.sumupGet': { admin: true, fn: () => { const c = secret('sumup'); return { merchant_code: c?.merchant_code || '', affiliate_app_id: c?.affiliate_app_id || '', configured: !!c?.api_key }; } },
    'pos.sumupSave': { admin: true, fn: (ctx, p) => {
      const old = secret('sumup') || {};
      const c = {
        merchant_code: v.text(p.merchant_code, 'Codice esercente', { max: 20 }),
        api_key: v.text(p.api_key, 'Chiave API', { max: 200 }) || old.api_key || null,
        affiliate_app_id: v.text(p.affiliate_app_id, 'App ID affiliato', { max: 100 }),
        affiliate_key: v.text(p.affiliate_key, 'Chiave affiliato', { max: 200 }) || old.affiliate_key || null,
      };
      if (p.clear) db.prepare("DELETE FROM server_secrets WHERE key='sumup'").run();
      else db.prepare("INSERT INTO server_secrets (key, value) VALUES ('sumup', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(c));
      log(ctx.user.id, 'sumup', 'settings', null);
      return true;
    } },

    // ---------- Cassa ----------
    'pos.registers': { perm: 'pos.view', fn: () => db.prepare(`SELECT r.id, r.name, r.rt_kind, r.pos_kind, r.warehouse_id, s.id shift_id, s.opened_at, u.full_name opened_by_name
      FROM cash_registers r LEFT JOIN cash_shifts s ON s.register_id=r.id AND s.closed_at IS NULL LEFT JOIN users u ON u.id=s.opened_by
      WHERE r.active=1 ORDER BY r.name`).all() },

    // Articoli vendibili al banco, con prezzo IVA inclusa.
    'pos.products': { perm: 'pos.view', fn: () => db.prepare('SELECT id, code, barcode, name, kind, unit, vat_rate, price FROM products WHERE active=1 ORDER BY code COLLATE NOCASE').all()
      .map((x) => ({ ...x, gross: r2(x.price * (1 + x.vat_rate / 100)) })) },

    'pos.state': { perm: 'pos.view', fn: (ctx, p) => {
      const reg = getRegister(p.register_id);
      const s = openShift(reg.id);
      if (!s) return { register: { id: reg.id, name: reg.name, rt_kind: reg.rt_kind, pos_kind: reg.pos_kind }, shift: null };
      const t = shiftTotals(s.id);
      return { register: { id: reg.id, name: reg.name, rt_kind: reg.rt_kind, pos_kind: reg.pos_kind }, shift: { ...s, ...t, expected_cash: r2(s.opening_float + t.cash) } };
    } },

    'pos.open': { perm: 'pos.create', fn: (ctx, p) => {
      const reg = getRegister(p.register_id);
      if (!reg.active) v.fail('Cassa disattivata');
      if (openShift(reg.id)) v.fail('Il turno di questa cassa è già aperto');
      const float = v.number(p.opening_float, 'Fondo cassa', { min: 0, max: 1e6 }) || 0;
      const id = Number(db.prepare('INSERT INTO cash_shifts (register_id, opened_by, opening_float) VALUES (?,?,?)').run(reg.id, ctx.user.id, float).lastInsertRowid);
      log(ctx.user.id, 'open', 'cash_shift', id);
      return { id };
    } },

    // Chiusura del turno: contanti contati e, con l'RT, chiusura giornaliera (Z) emessa dal registratore.
    'pos.close': { perm: 'pos.create', fn: async (ctx, p) => {
      const reg = getRegister(p.register_id);
      const s = openShift(reg.id) || v.fail('Nessun turno aperto su questa cassa');
      const counted = v.number(p.counted_cash, 'Contanti contati', { required: true, min: 0, max: 1e7 });
      let z = null;
      if (reg.rt_kind === 'epson' && p.z_report !== false) {
        const res = await rt.send({ host: reg.rt_host, devid: reg.rt_devid }, rt.zReportXml(), 60000).catch((e) => v.fail(e.message));
        if (!res.ok) v.fail(`Il registratore non ha eseguito la chiusura giornaliera (${res.code || res.status || 'errore'})`);
        z = res.info.zRepNumber || '';
      }
      const t = shiftTotals(s.id);
      db.prepare('UPDATE cash_shifts SET closed_at=CURRENT_TIMESTAMP, closed_by=?, counted_cash=?, z_number=?, rt_message=? WHERE id=? AND closed_at IS NULL')
        .run(ctx.user.id, counted, z, reg.rt_kind === 'epson' ? (p.z_report === false ? 'Chiusura Z non eseguita' : 'Chiusura Z eseguita') : null, s.id);
      log(ctx.user.id, 'close', 'cash_shift', s.id);
      return { ...t, expected_cash: r2(s.opening_float + t.cash), difference: r2(counted - s.opening_float - t.cash), z_number: z };
    } },

    // Vendita al banco. Con l'RT lo scontrino si salva solo se il registratore lo ha emesso.
    'pos.sell': { perm: 'pos.create', fn: async (ctx, p) => {
      const reg = getRegister(p.register_id);
      if (!openShift(reg.id)) v.fail('Apri il turno di cassa prima di vendere');
      const sale = prepareSale(p);
      let rtRes = null;
      if (reg.rt_kind === 'epson') {
        rtRes = await rt.send({ host: reg.rt_host, devid: reg.rt_devid }, rt.receiptXml(sale, departments(reg))).catch((e) => v.fail(e.message));
        if (!rtRes.ok) v.fail(`Il registratore ha rifiutato lo scontrino (${rtRes.code || rtRes.status || 'errore'}): nessun incasso registrato`);
      }
      const shift = openShift(reg.id) || v.fail('Il turno è stato chiuso nel frattempo');
      const { id, seq } = saveSale(ctx, reg, shift.id, sale, rtRes);
      return { id, seq, total: sale.total, change: sale.change, rt_number: rtRes?.info.fiscalReceiptNumber || null };
    } },

    'pos.receipts': { perm: 'pos.view', fn: (ctx, p) => {
      const date = v.date(p.date, 'Data') || today();
      return db.prepare(`SELECT r.*, g.name register_name, u.full_name user_name,
          (SELECT group_concat(method, ',') FROM receipt_payments WHERE receipt_id=r.id) methods
        FROM receipts r JOIN cash_registers g ON g.id=r.register_id LEFT JOIN users u ON u.id=r.user_id
        WHERE date(r.created_at, 'localtime')=? AND (? IS NULL OR r.register_id=?) ORDER BY r.id DESC`).all(date, p.register_id || null, p.register_id || null);
    } },

    'pos.receipt': { perm: 'pos.view', fn: (ctx, p) => {
      const r = db.prepare('SELECT r.*, g.name register_name, g.rt_kind FROM receipts r JOIN cash_registers g ON g.id=r.register_id WHERE r.id=?').get(v.id(p.id, 'Scontrino')) || v.fail('Scontrino non trovato');
      return { ...r, items: db.prepare('SELECT * FROM receipt_items WHERE receipt_id=? ORDER BY position').all(r.id),
        payments: db.prepare('SELECT * FROM receipt_payments WHERE receipt_id=?').all(r.id) };
    } },

    // Annullo in LibreCRM: toglie l'incasso e rimette la merce a magazzino. Con l'RT il documento di annullo
    // va emesso anche sul registratore (procedura del modello di RT).
    'pos.void': { perm: 'pos.edit', fn: (ctx, p) => {
      const r = db.prepare('SELECT r.*, g.rt_kind FROM receipts r JOIN cash_registers g ON g.id=r.register_id WHERE r.id=?').get(v.id(p.id, 'Scontrino')) || v.fail('Scontrino non trovato');
      if (r.status === 'void') v.fail('Scontrino già annullato');
      const s = db.prepare('SELECT closed_at FROM cash_shifts WHERE id=?').get(r.shift_id);
      if (s.closed_at) v.fail('Il turno è chiuso: lo scontrino non si annulla più da qui');
      db.transaction(() => {
        db.prepare("UPDATE receipts SET status='void' WHERE id=?").run(r.id);
        db.prepare('DELETE FROM stock_moves WHERE receipt_id=?').run(r.id);
      })();
      log(ctx.user.id, 'void', 'receipt', r.id);
      return { rt_note: r.rt_kind === 'epson' ? 'Emetti il documento di annullo anche sul registratore telematico.' : null };
    } },

    // POS SumUp: invia l'importo al lettore; l'operatore conferma poi l'esito letto sul lettore.
    'pos.cardStart': { perm: 'pos.create', fn: async (ctx, p) => {
      const reg = getRegister(p.register_id);
      if (reg.pos_kind !== 'sumup') v.fail('Questa cassa usa il POS con importo manuale');
      const amount = v.number(p.amount, 'Importo', { required: true, min: 0.01, max: 1e6 });
      const ref = await sumup.startCheckout(secret('sumup'), reg.sumup_reader, Math.round(amount * 100), `LibreCRM ${reg.name}`).catch((e) => v.fail(e.message));
      log(ctx.user.id, 'card', 'cash_register', reg.id);
      return { reference: ref };
    } },
    'pos.cardCancel': { perm: 'pos.create', fn: async (ctx, p) => {
      const reg = getRegister(p.register_id);
      if (reg.pos_kind !== 'sumup') v.fail('Questa cassa usa il POS con importo manuale');
      await sumup.terminate(secret('sumup'), reg.sumup_reader).catch((e) => v.fail(e.message));
      return true;
    } },
  };
};
