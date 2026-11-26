'use strict';
// Fase 7 (blocco K): cassa, turni, scontrini, magazzino e registratore telematico Epson (simulato).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');
const rt = require('../server/rt-epson');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };

function seed() {
  const db = openDatabase(':memory:');
  const errors = [];
  const mk = () => createApi(db, { onError: (n, e) => errors.push([n, e]) });
  const admin = mk();
  const en = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(admin.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  ok(admin.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Mario2026', role: 'sales' }));
  const mario = mk(); ok(mario.call('auth.login', { username: 'mario', password: 'Mario2026' }));
  const vite = ok(admin.call('products.save', { code: 'V-10', name: 'Vite 10mm', price: 1 })).id;
  ok(admin.call('stock.adjust', { product_id: vite, quantity: 100, reason: 'Carico' }));
  const u = ok(admin.call('users.list')).find((x) => x.username === 'mario');
  ok(admin.call('users.save', { ...u, permissions: { ...u.permissions, desktop: { ...u.permissions.desktop, pos: { view: true, create: true, edit: false, delete: false, all: false } } } }));
  return { db, admin, mario, vite, errors };
}
const riga = (product_id, quantity = 1, unit_price = 1.22, extra = {}) => ({ product_id, description: 'Vite 10mm', quantity, unit_price, vat_rate: 22, ...extra });

// Simulatore del servizio fpmate.cgi: registra le richieste e risponde come l'RT.
function fakeRt(reply) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { seen.push({ url: req.url, body: b }); res.setHeader('Content-Type', 'text/xml'); res.end(reply(b, seen.length)); });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, host: `127.0.0.1:${srv.address().port}` })));
}
const okXml = (info) => `<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><response success="true" code="" status="2"><addInfo>${info}</addInfo></response></soapenv:Body></soapenv:Envelope>`;

test('cassa senza RT: turno, vendita con resto e carta, scarico magazzino, annullo, chiusura', async () => {
  const { admin, mario, vite, errors } = seed();
  ko(mario.call('pos.registerSave', { name: 'X' }), /amministratori/);
  ko(await mario.call('pos.sell', { register_id: 1, items: [riga(vite)], payments: [{ method: 'cash', amount: 5 }] }), /Apri il turno/);
  ok(mario.call('pos.open', { register_id: 1, opening_float: 100 }));
  ko(mario.call('pos.open', { register_id: 1 }), /già aperto/);
  // 3 viti a 1,22 con sconto 10% = 3,29; sconto 0,29 sul totale → 3,00; paga 5 in contanti → resto 2.
  const s1 = ok(await mario.call('pos.sell', { register_id: 1, items: [riga(vite, 3, 1.22, { discount: 10 })], discount: 0.29, payments: [{ method: 'cash', amount: 5 }] }));
  assert.deepEqual([s1.seq, s1.total, s1.change], [1, 3, 2]);
  ko(await mario.call('pos.sell', { register_id: 1, items: [riga(vite, 10)], payments: [{ method: 'cash', amount: 5 }] }), /mancano 7,20/);
  // Pagamento misto: 10 € carta + resto contanti.
  const s2 = ok(await mario.call('pos.sell', { register_id: 1, items: [riga(vite, 10), { description: 'Montaggio', quantity: 1, unit_price: 20, vat_rate: 22 }],
    payments: [{ method: 'card', amount: 10, reference: 'POS 123' }, { method: 'cash', amount: 22.2 }] }));
  assert.equal(s2.change, 0);
  assert.equal(ok(admin.call('products.get', { id: vite })).stock, 87);
  ko(mario.call('pos.void', { id: s2.id }), /permessi/);
  ok(admin.call('pos.void', { id: s2.id }));
  assert.equal(ok(admin.call('products.get', { id: vite })).stock, 97);
  const st = ok(mario.call('pos.state', { register_id: 1 })).shift;
  assert.deepEqual([st.count, st.cash, st.card, st.expected_cash], [1, 3, 0, 103]);
  assert.equal(ok(mario.call('pos.receipts', {})).length, 2);
  const c = ok(await mario.call('pos.close', { register_id: 1, counted_cash: 102.5 }));
  assert.deepEqual([c.expected_cash, c.difference, c.z_number], [103, -0.5, null]);
  ko(admin.call('pos.void', { id: s1.id }), /turno è chiuso/);
  assert.deepEqual(errors, []);
});

test('RT Epson simulato: XML dello scontrino, numero fiscale, rifiuto senza salvare, chiusura Z', async () => {
  const { admin, mario, vite } = seed();
  let fail = false;
  const sim = await fakeRt((body) => {
    if (body.includes('printZReport')) return okXml('<zRepNumber>0042</zRepNumber>');
    return fail ? '<s:Envelope xmlns:s="x"><s:Body><response success="false" code="EPTR_REC_EMPTY" status="2"/></s:Body></s:Envelope>' : okXml('<fiscalReceiptNumber>17</fiscalReceiptNumber><fiscalReceiptAmount>4,88</fiscalReceiptAmount>');
  });
  try {
    ko(admin.call('pos.registerSave', { id: 1, name: 'Cassa 1', rt_kind: 'epson', rt_host: 'http://x' }), /Indirizzo del registratore/);
    ok(admin.call('pos.registerSave', { id: 1, name: 'Cassa 1', rt_kind: 'epson', rt_host: sim.host, rt_devid: 'local_printer', rt_departments: '{"22":3}' }));
    ok(mario.call('pos.open', { register_id: 1 }));
    const s = ok(await mario.call('pos.sell', { register_id: 1, items: [riga(vite, 4, 1.22)], payments: [{ method: 'card', amount: 4.88 }] }));
    assert.equal(s.rt_number, '17');
    const req = sim.seen[0];
    assert.match(req.url, /^\/cgi-bin\/fpmate\.cgi\?devid=local_printer&timeout=\d+$/);
    assert.match(req.body, /<s:Envelope xmlns:s="http:\/\/schemas.xmlsoap.org\/soap\/envelope\/"><s:Body><printerFiscalReceipt><beginFiscalReceipt operator="1"\/>/);
    assert.match(req.body, /<printRecItem operator="1" description="Vite 10mm" quantity="4" unitPrice="1,22" department="3" justification="1"\/>/);
    assert.match(req.body, /<printRecTotal operator="1" description="PAGAMENTO ELETTRONICO" payment="4,88" paymentType="2" index="1" justification="1"\/><endFiscalReceipt operator="1"\/>/);
    fail = true;
    ko(await mario.call('pos.sell', { register_id: 1, items: [riga(vite)], payments: [{ method: 'cash', amount: 2 }] }), /rifiutato lo scontrino \(EPTR_REC_EMPTY\)/);
    assert.equal(ok(mario.call('pos.receipts', {})).length, 1); // niente salvato
    assert.equal(ok(admin.call('products.get', { id: vite })).stock, 96);
    assert.match(ok(admin.call('pos.void', { id: s.id })).rt_note, /annullo anche sul registratore/);
    const c = ok(await mario.call('pos.close', { register_id: 1, counted_cash: 0 }));
    assert.equal(c.z_number, '0042');
  } finally { sim.srv.close(); }
  // Registratore spento: errore leggibile.
  ok(admin.call('pos.registerSave', { id: 1, name: 'Cassa 1', rt_kind: 'epson', rt_host: '127.0.0.1:1' }));
  ok(mario.call('pos.open', { register_id: 1 }));
  ko(await mario.call('pos.sell', { register_id: 1, items: [riga(vite)], payments: [{ method: 'cash', amount: 2 }] }), /Registratore non raggiungibile/);
});

test('RT: XML di sconti, contanti con resto e lettura delle risposte', () => {
  const xml = rt.receiptXml({ items: [{ description: 'A & B <x>', quantity: 1.5, unit_price: 10, discount: 10, vat_rate: 10 }], discount: 1,
    payments: [{ method: 'cash', amount: 12.5, tendered: 20 }] });
  assert.match(xml, /description="A &amp; B &lt;x&gt;" quantity="1,500" unitPrice="10,00" department="2"/);
  assert.match(xml, /<printRecItemAdjustment operator="1" description="Sconto 10%" adjustmentType="0" amount="1,50" department="2"/);
  assert.match(xml, /<printRecSubtotalAdjustment operator="1" description="Sconto" adjustmentType="1" amount="1,00"/);
  assert.match(xml, /payment="20,00" paymentType="0"/);
  assert.deepEqual(rt.parseResponse('<a><response success="true" code="" status="2"><addInfo><zRepNumber>7</zRepNumber></addInfo></response></a>'),
    { ok: true, code: '', status: '2', info: { zRepNumber: '7' } });
  assert.equal(rt.parseResponse('html di errore').ok, false);
});

test('SumUp: configurazione riservata, chiave mai restituita, cassa con POS manuale rifiuta', async () => {
  const { admin, mario } = seed();
  ok(admin.call('pos.sumupSave', { merchant_code: 'M123', api_key: 'sup_sk_test' }));
  assert.deepEqual(ok(admin.call('pos.sumupGet')), { merchant_code: 'M123', affiliate_app_id: '', configured: true });
  ko(mario.call('pos.sumupGet'), /amministratori/);
  ok(mario.call('pos.open', { register_id: 1 }));
  ko(await mario.call('pos.cardStart', { register_id: 1, amount: 5 }), /importo manuale/);
  ok(admin.call('pos.registerSave', { id: 1, name: 'Cassa 1', pos_kind: 'sumup' }));
  ko(await mario.call('pos.cardStart', { register_id: 1, amount: 5 }), /Nessun lettore SumUp/);
});
