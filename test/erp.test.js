'use strict';
// Fase 3 (ERP): magazzino, effetti delle causali, fornitori, scadenzario e IVA, export FatturaPA.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');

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
  const cliente = ok(admin.call('companies.save', { name: 'Rossi & Figli Srl', vat_number: '01234567890', address: 'Via Roma 1', zip: '20100', city: 'Milano', province: 'mi', sdi_code: 'abc1234' })).id;
  const fornitore = ok(admin.call('companies.save', { name: 'Ferramenta Spa', kind: 'supplier' })).id;
  const vite = ok(admin.call('products.save', { code: 'V-10', name: 'Vite 10mm', unit: 'pz', price: 0.5, vat_rate: 22, min_stock: 100 })).id;
  return { db, errors, admin, mario, cliente, fornitore, vite };
}
const stock = (api, id) => ok(api.call('products.get', { id })).stock;

test('migrazione 4: causali di acquisto, effetti della fattura, nuove colonne', () => {
  const { admin, db } = seed();
  const cfg = ok(admin.call('config.get'));
  const inv = cfg.docTypes.find((t) => t.code === 'invoice');
  assert.equal(inv.stock_effect, 'unload');
  assert.equal(inv.accounting, true);
  assert.equal(inv.fpa_type, 'TD01');
  const pi = cfg.docTypes.find((t) => t.code === 'pur_invoice');
  assert.deepEqual([pi.direction, pi.stock_effect, pi.model], ['purchase', 'load', 'invoice']);
  assert.ok(cfg.sections.some((s) => s.name === 'Acquisti'));
  assert.ok(db.pragma('user_version', { simple: true }) >= 4);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('aziende: tipo, codice destinatario e PEC validati', () => {
  const { admin, cliente } = seed();
  const c = ok(admin.call('companies.list')).find((x) => x.id === cliente);
  assert.equal(c.sdi_code, 'ABC1234');
  assert.equal(c.kind, 'customer');
  ko(admin.call('companies.save', { name: 'X', sdi_code: '12' }), /Codice destinatario/);
  ko(admin.call('companies.save', { name: 'X', kind: 'altro' }), /Tipo/);
  ko(admin.call('companies.save', { name: 'X', pec: 'non-una-pec' }), /PEC/);
});

test('magazzino: carico da fattura fornitore, scarico da fattura, annullamento, rettifiche', () => {
  const { admin, cliente, fornitore, vite, errors } = seed();
  ko(admin.call('products.save', { code: 'v-10', name: 'Doppione' }), /già usato/);
  const riga = (q) => [{ description: 'Vite 10mm', quantity: q, unit_price: 0.3, vat_rate: 22, product_id: vite }];

  // Carico: fattura fornitore (creazione diretta, causale con effetto "carico")
  const ff = ok(admin.call('documents.save', { type: 'pur_invoice', company_id: fornitore, date: '2026-02-01', items: riga(1000) })).id;
  assert.equal(stock(admin, vite), 1000);
  assert.equal(ok(admin.call('documents.get', { id: ff })).number, 'FF-2026/0001');

  // Ordine cliente → fattura: l'ordine non muove, la fattura scarica
  const q = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-02-02', items: riga(300) })).id;
  const o = ok(admin.call('documents.convert', { id: q })).id;
  assert.equal(stock(admin, vite), 1000, 'preventivo e ordine non muovono il magazzino');
  const ft = ok(admin.call('documents.convert', { id: o })).id;
  assert.equal(stock(admin, vite), 700);
  assert.equal(ok(admin.call('documents.get', { id: ft })).items[0].product_code, 'V-10', 'articolo copiato nella conversione');

  // Modifica della fattura: movimenti rigenerati, non duplicati
  ok(admin.call('documents.save', { ...ok(admin.call('documents.get', { id: ft })), custom: undefined, items: riga(250) }));
  assert.equal(stock(admin, vite), 750);
  // Annullata: il movimento sparisce
  ok(admin.call('documents.setStatus', { id: ft, status: 'cancelled' }));
  assert.equal(stock(admin, vite), 1000);

  // Rettifica manuale e storico
  ko(admin.call('stock.adjust', { product_id: vite, quantity: 0, reason: 'x' }), /diverso da zero/);
  ko(admin.call('stock.adjust', { product_id: vite, quantity: -5 }), /obbligatorio/);
  ok(admin.call('stock.adjust', { product_id: vite, quantity: -5, reason: 'Inventario' }));
  const p = ok(admin.call('products.get', { id: vite }));
  assert.equal(p.stock, 995);
  assert.deepEqual(p.moves.map((m) => m.quantity).sort((a, b) => a - b), [-5, 1000]);

  // Eliminazione: solo articoli mai movimentati
  ko(admin.call('products.delete', { id: vite }), /disattivalo/);
  const nuovo = ok(admin.call('products.save', { code: 'TMP', name: 'Temporaneo' })).id;
  ok(admin.call('products.delete', { id: nuovo }));
  ko(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-02-02', items: [{ ...riga(1)[0], product_id: nuovo }] }), /Articolo non trovato/);
  assert.deepEqual(errors, []);
});

test('causali: effetti validati e movimenti rigenerati quando cambia l\'effetto', () => {
  const { admin, cliente, vite } = seed();
  const ft = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-03-01', items: [{ description: 'V', quantity: 10, unit_price: 1, vat_rate: 22, product_id: vite }] })).id;
  const inv = ok(admin.call('documents.convert', { id: ok(admin.call('documents.convert', { id: ft })).id })).id;
  assert.ok(inv);
  assert.equal(stock(admin, vite), -10, 'giacenza negativa ammessa');
  const t = ok(admin.call('config.get')).docTypes.find((x) => x.code === 'invoice');
  ok(admin.call('doctypes.save', { ...t, stock_effect: 'none' }));
  assert.equal(stock(admin, vite), 0);
  ok(admin.call('doctypes.save', { ...t, stock_effect: 'unload' }));
  assert.equal(stock(admin, vite), -10);
  const q = ok(admin.call('config.get')).docTypes.find((x) => x.code === 'quote');
  ko(admin.call('doctypes.save', { ...q, stock_effect: 'load' }), /non muovono il magazzino/);
  ko(admin.call('doctypes.save', { ...t, code: 'pur_invoice', name: 'FF', plural: 'FF', prefix: 'FF', direction: 'purchase', fpa_type: 'TD01' }), /solo per le fatture di vendita/);
  ko(admin.call('doctypes.save', { ...t, fpa_type: 'TD99' }), /Tipo FatturaPA/);
});

test('permessi: magazzino in sola lettura e niente contabilità per il commerciale', () => {
  const { mario, vite } = seed();
  assert.equal(ok(mario.call('products.list')).length, 1);
  ko(mario.call('products.save', { code: 'X', name: 'X' }), /permessi/);
  ko(mario.call('stock.adjust', { product_id: vite, quantity: 1, reason: 'x' }), /permessi/);
  ko(mario.call('accounting.dues'), /permessi/);
  ko(mario.call('accounting.vat', { from: '2026-01-01', to: '2026-12-31' }), /permessi/);
});

test('contabilità: scadenzario, pagamenti, note di credito, riepilogo IVA', () => {
  const { admin, cliente, fornitore } = seed();
  const item = (price) => [{ description: 'Servizio', quantity: 1, unit_price: price, vat_rate: 22 }];
  const o = ok(admin.call('documents.convert', { id: ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-04-01', items: item(1000) })).id })).id;
  const ft = ok(admin.call('documents.convert', { id: o })).id;
  ok(admin.call('documents.save', { ...ok(admin.call('documents.get', { id: ft })), custom: undefined, date: '2026-04-10' }));
  const ff = ok(admin.call('documents.save', { type: 'pur_invoice', company_id: fornitore, date: '2026-04-15', due_date: '2026-05-15', items: item(200) })).id;
  // Nota di credito (TD04) creata dall'admin: importi negativi nello scadenzario e nell'IVA
  const t = ok(admin.call('config.get')).docTypes.find((x) => x.code === 'invoice');
  const nc = ok(admin.call('doctypes.save', { name: 'Nota di credito', plural: 'Note di credito', model: 'invoice', prefix: 'NC', section_id: 1, direct: true, accounting: true, fpa_type: 'TD04' })).code;
  ok(admin.call('doctypes.save', { ...t, converts_to: [nc] }));
  ok(admin.call('documents.save', { type: nc, company_id: cliente, date: '2026-04-20', items: item(100) }));

  const dues = ok(admin.call('accounting.dues'));
  assert.equal(dues.length, 3);
  assert.deepEqual(dues.map((d) => d.total).sort((a, b) => a - b), [-122, 244, 1220]);
  const vat = ok(admin.call('accounting.vat', { from: '2026-04-01', to: '2026-04-30' }));
  assert.equal(vat.sale.vat_total, 198);
  assert.equal(vat.purchase.vat_total, 44);
  assert.equal(vat.balance, 154);
  ko(admin.call('accounting.vat', { from: '2026-05-01', to: '2026-04-01' }), /Periodo/);

  ok(admin.call('accounting.setPaid', { id: ff, paid_date: '2026-05-10', payment_method: 'Bonifico' }));
  let d = ok(admin.call('documents.get', { id: ff }));
  assert.deepEqual([d.status, d.paid_date, d.payment_method], ['paid', '2026-05-10', 'Bonifico']);
  ok(admin.call('accounting.setPaid', { id: ff, paid: false }));
  d = ok(admin.call('documents.get', { id: ff }));
  assert.deepEqual([d.status, d.paid_date], ['issued', null]);
  ko(admin.call('accounting.setPaid', { id: o }), /non trovato/, 'gli ordini non sono nello scadenzario');
  // Pagata dal cambio di stato: data odierna
  ok(admin.call('documents.setStatus', { id: ft, status: 'paid' }));
  assert.equal(ok(admin.call('documents.get', { id: ft })).paid_date, new Date().toLocaleDateString('sv-SE'));
  // Annullata: esce dallo scadenzario
  ok(admin.call('documents.setStatus', { id: ff, status: 'cancelled' }));
  assert.equal(ok(admin.call('accounting.dues')).length, 2);
});

// Controllo strutturale dell'XML: tag bilanciati e ordine degli elementi principali.
function balanced(xml) {
  const stack = [];
  for (const m of xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) { if (stack.pop() !== m[2]) return false; } else stack.push(m[2]);
  }
  return stack.length === 0;
}

test('FatturaPA: controlli sui dati e XML FPR12', () => {
  const { admin, mario, cliente, fornitore, vite } = seed();
  const items = [
    { description: 'Vite 10mm <inox> & "speciale"', quantity: 100, unit_price: 0.5, discount: 10, vat_rate: 22, product_id: vite },
    { description: 'Trasporto esente', quantity: 1, unit_price: 20, vat_rate: 0 },
  ];
  const q = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-05-01', items })).id;
  const o = ok(admin.call('documents.convert', { id: q })).id;
  ko(admin.call('documents.fatturapa', { id: o }), /non prevede/);
  const ft = ok(admin.call('documents.convert', { id: o })).id;

  ko(admin.call('documents.fatturapa', { id: ft }), /partita IVA della tua azienda/);
  ok(admin.call('settings.save', { company_name: 'LibreCRM Demo Srl', company_vat: 'IT 09876543210', company_address: 'Via Verdi 2', company_zip: '10100', company_city: 'Torino', company_province: 'TO', company_iban: 'IT60 X054 2811 1010 0000 0123 456', default_vat: 22, quote_validity_days: 30 }));
  ko(admin.call('documents.fatturapa', { id: ft }), /Riga 2: con IVA 0% indica la natura/);
  const doc = { ...ok(admin.call('documents.get', { id: ft })), custom: undefined };
  ko(admin.call('documents.save', { ...doc, items: [items[0], { ...items[1], vat_nature: 'N9' }] }), /natura IVA/);
  ok(admin.call('documents.save', { ...doc, items: [items[0], { ...items[1], vat_nature: 'N3.1' }] }));
  ko(admin.call('settings.save', { company_regime: 'RF99', default_vat: 22, quote_validity_days: 30 }), /Regime/);

  const { filename, xml } = ok(admin.call('documents.fatturapa', { id: ft }));
  assert.match(filename, /^IT09876543210_[0-9A-Z]{5}\.xml$/);
  assert.ok(balanced(xml), 'tag bilanciati');
  assert.match(xml, /versione="FPR12"/);
  assert.match(xml, /<CodiceDestinatario>ABC1234<\/CodiceDestinatario>/);
  assert.match(xml, /<TipoDocumento>TD01<\/TipoDocumento>/);
  assert.match(xml, /<Descrizione>Vite 10mm &lt;inox&gt; &amp; &quot;speciale&quot;<\/Descrizione>/);
  assert.match(xml, /<CodiceValore>V-10<\/CodiceValore>/);
  assert.match(xml, /<Percentuale>10.00<\/Percentuale><\/ScontoMaggiorazione><PrezzoTotale>45.00<\/PrezzoTotale><AliquotaIVA>22.00<\/AliquotaIVA>/);
  assert.match(xml, /<AliquotaIVA>0.00<\/AliquotaIVA><Natura>N3.1<\/Natura>/);
  assert.match(xml, /<ImponibileImporto>45.00<\/ImponibileImporto><Imposta>9.90<\/Imposta><EsigibilitaIVA>I<\/EsigibilitaIVA>/);
  assert.match(xml, /<ImportoTotaleDocumento>74.90<\/ImportoTotaleDocumento>/);
  assert.match(xml, /<Provincia>MI<\/Provincia>/);
  assert.match(xml, /<IBAN>IT60X0542811101000000123456<\/IBAN>/);
  // Ordine degli elementi richiesto dallo schema
  const order = ['DatiTrasmissione', 'CedentePrestatore', 'CessionarioCommittente', 'DatiGenerali', 'DatiBeniServizi', 'DatiPagamento'];
  assert.deepEqual(order.map((t) => xml.indexOf('<' + t + '>')).every((x, i, a) => x > 0 && (i === 0 || x > a[i - 1])), true);

  // Cliente estero: codice destinatario XXXXXXX, nazione ISO obbligatoria
  ok(admin.call('companies.save', { ...ok(admin.call('companies.list')).find((c) => c.id === cliente), custom: undefined, country: 'Germania' }));
  ko(admin.call('documents.fatturapa', { id: ft }), /codice ISO/);
  ok(admin.call('companies.save', { ...ok(admin.call('companies.list')).find((c) => c.id === cliente), custom: undefined, country: 'DE', vat_number: 'DE123456789', province: '' }));
  assert.match(ok(admin.call('documents.fatturapa', { id: ft })).xml, /<CodiceDestinatario>XXXXXXX<\/CodiceDestinatario>.*<IdPaese>DE<\/IdPaese><IdCodice>123456789<\/IdCodice>/s);

  // Fatture di acquisto: nessun export; Mario vede le fatture ma solo le proprie
  const ff = ok(admin.call('documents.save', { type: 'pur_invoice', company_id: fornitore, date: '2026-05-01', items: [items[0]] })).id;
  ko(admin.call('documents.fatturapa', { id: ff }), /non prevede/);
  ko(mario.call('documents.fatturapa', { id: ft }), /non trovato/);
});

test('2.1 blocco A: articoli di magazzino, di vendita e servizi nelle righe', () => {
  const { admin, db, errors, cliente, vite } = seed();
  // Gli articoli già esistenti restano di magazzino
  assert.equal(ok(admin.call('products.get', { id: vite })).kind, 'stock');
  const serv = ok(admin.call('products.save', { kind: 'service', code: 'MAN-H', name: 'Manodopera', price: 40 })).id;
  const vend = ok(admin.call('products.save', { kind: 'sale', code: 'CANONE', name: 'Canone assistenza', price: 100, barcode: '8001234567890', category: 'Contratti' })).id;
  const s = ok(admin.call('products.get', { id: serv }));
  assert.deepEqual([s.unit, s.min_stock], ['h', 0]);
  ko(admin.call('products.save', { kind: 'magic', code: 'X', name: 'X' }), /Tipo/);
  ko(admin.call('products.save', { kind: 'sale', code: 'DUP', name: 'Doppio', barcode: '8001234567890' }), /barre già usato/);

  // Fattura con tre tipi di riga: si scarica solo l'articolo di magazzino
  const items = [
    { description: 'Vite', quantity: 10, unit_price: 0.5, vat_rate: 22, product_id: vite },
    { description: 'Manodopera', quantity: 2, unit_price: 40, vat_rate: 22, product_id: serv },
    { description: 'Canone', quantity: 1, unit_price: 100, vat_rate: 22, product_id: vend },
  ];
  const pr = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-06-01', items })).id;
  const ft = ok(admin.call('documents.convert', { id: ok(admin.call('documents.convert', { id: pr })).id })).id;
  const moves = db.prepare('SELECT product_id, quantity FROM stock_moves WHERE document_id=?').all(ft);
  assert.deepEqual(moves.map((m) => [m.product_id, m.quantity]), [[vite, -10]]);
  assert.equal(ok(admin.call('documents.get', { id: ft })).items.length, 3);

  // Cambio dell'effetto della causale: rigenera solo i movimenti degli articoli di magazzino
  const t = ok(admin.call('config.get')).docTypes.find((x) => x.code === 'invoice');
  ok(admin.call('doctypes.save', { ...t, stock_effect: 'none' }));
  ok(admin.call('doctypes.save', { ...t, stock_effect: 'unload' }));
  assert.deepEqual(db.prepare('SELECT product_id FROM stock_moves WHERE document_id=?').all(ft).map((m) => m.product_id), [vite]);

  // Niente giacenza per servizi e articoli di vendita; un articolo movimentato non cambia tipo
  ko(admin.call('stock.adjust', { product_id: serv, quantity: 1, reason: 'x' }), /Solo gli articoli di magazzino/);
  ko(admin.call('products.save', { ...ok(admin.call('products.get', { id: vite })), kind: 'service' }), /movimenti di magazzino/);
  ok(admin.call('products.save', { ...ok(admin.call('products.get', { id: vend })), kind: 'service' }));
  assert.deepEqual(errors, []);
});

test('2.1 blocco E: righe dell opportunita e documento collegato', () => {
  const { admin, mario, errors, cliente, vite } = seed();
  const serv = ok(admin.call('products.save', { kind: 'service', code: 'INST', name: 'Installazione', price: 50 })).id;
  const righe = [
    { description: 'Vite', quantity: 100, unit_price: 0.5, vat_rate: 22, product_id: vite },
    { description: 'Installazione', quantity: 2, unit_price: 50, discount: 10, vat_rate: 22, product_id: serv },
  ];
  const opp = ok(admin.call('opportunities.save', { title: 'Impianto', company_id: cliente, amount: 1, items: righe })).id;
  let o = ok(admin.call('opportunities.get', { id: opp }));
  assert.equal(o.amount, 140, 'valore = imponibile delle righe');
  assert.deepEqual(o.items.map((i) => i.product_kind), ['stock', 'service']);
  // Salvataggio senza righe nel payload: restano quelle salvate
  ok(admin.call('opportunities.save', { id: opp, title: 'Impianto', company_id: cliente, stage: 'qualification' }));
  assert.equal(ok(admin.call('opportunities.get', { id: opp })).items.length, 2);

  // Preventivo dalle righe, collegato nei due sensi
  const q = ok(admin.call('documents.fromOpportunity', { id: opp })).id;
  const doc = ok(admin.call('documents.get', { id: q }));
  assert.deepEqual(doc.items.map((i) => [i.product_id, i.quantity]), [[vite, 100], [serv, 2]]);
  assert.equal(doc.subtotal, 140);
  assert.deepEqual(doc.opportunity, { id: opp, title: 'Impianto' });
  o = ok(admin.call('opportunities.get', { id: opp }));
  assert.equal(o.stage, 'proposal');
  assert.deepEqual(o.documents.map((d) => d.id), [q]);
  // Mario non vede l'opportunita dell'amministratore
  ko(mario.call('opportunities.get', { id: opp }), /non trovata/);

  // Ordine diretto dall'opportunita: l'opportunita diventa vinta. Le fatture non si creano da qui.
  ko(admin.call('documents.fromOpportunity', { id: opp, type: 'invoice' }), /non si creano da un'opportunità/);
  const ord = ok(admin.call('documents.fromOpportunity', { id: opp, type: 'order' })).id;
  assert.equal(ok(admin.call('documents.get', { id: ord })).items.length, 2);
  assert.equal(ok(admin.call('opportunities.get', { id: opp })).stage, 'won');
  ko(admin.call('documents.fromOpportunity', { id: opp }), /già chiusa/);

  // Righe tolte: si torna al valore inserito a mano; senza righe il documento ha la riga con il titolo
  const opp2 = ok(admin.call('opportunities.save', { title: 'Consulenza', company_id: cliente, amount: 300, items: [] })).id;
  const q2 = ok(admin.call('documents.fromOpportunity', { id: opp2 })).id;
  assert.deepEqual(ok(admin.call('documents.get', { id: q2 })).items.map((i) => [i.description, i.unit_price]), [['Consulenza', 300]]);
  assert.deepEqual(errors, []);
});

test('2.1 blocco G: logo dell azienda nelle impostazioni e nel PDF', () => {
  const { admin, mario, errors } = seed();
  const { documentHtml } = require('../electron/pdf');
  const base = { default_vat: 22, quote_validity_days: 30 };
  const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]).toString('base64');
  ko(admin.call('settings.save', { ...base, company_logo: 'data:image/svg+xml;base64,PHN2Zz4=' }), /PNG o JPG/);
  ko(admin.call('settings.save', { ...base, company_logo: 'data:image/png;base64,' + Buffer.from('<script>').toString('base64') }), /non è un'immagine/);
  ko(admin.call('settings.save', { ...base, company_logo: 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(600 * 1024)]).toString('base64') }), /512 KB/);
  ko(mario.call('settings.save', { ...base, company_logo: png }));
  ok(admin.call('settings.save', { ...base, company_name: 'Rossi Srl', company_logo: png }));
  // Salvataggio senza logo nel payload: resta; con stringa vuota: si toglie
  ok(admin.call('settings.save', { ...base, company_name: 'Rossi Srl' }));
  const s = ok(admin.call('settings.get'));
  assert.equal(s.company_logo, png);
  const doc = { type: 'quote', number: 'PRV-1', date: '2026-01-01', items: [], company: {} };
  assert.ok(documentHtml(doc, s).includes(`<img class="logo" src="${png}"`));
  // Un valore manomesso nel database non finisce nel PDF
  assert.ok(!documentHtml(doc, { company_logo: 'x" onerror="alert(1)' }).includes('onerror'));
  ok(admin.call('settings.save', { ...base, company_logo: '' }));
  assert.equal(ok(admin.call('settings.get')).company_logo, undefined);
  assert.deepEqual(errors, []);
});
