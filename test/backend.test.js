'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const { computeTotals } = require('../server/services/sales');
const totp = require('../server/totp');

// Codice 2FA valido ora per il segreto mostrato all'attivazione.
const codeFor = (secret, offset = 0) => totp.codeAt(secret.replace(/\s/g, ''), totp.currentStep() + offset);

// Ogni "sessione" simula un utente distinto sullo stesso database.
function setup() {
  const db = openDatabase(':memory:');
  const errors = [];
  const mk = () => createApi(db, { onError: (n, e) => errors.push([n, e]) });
  return { db, errors, mk };
}
const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };

function seed() {
  const s = setup();
  const admin = s.mk();
  const enroll = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna Admin', password: 'Password1' }));
  const enrolled = ok(admin.call('auth.enroll2fa', { code: codeFor(enroll.secret) }));
  s.secret = enroll.secret;
  s.recoveryCodes = enrolled.recoveryCodes;
  ok(admin.call('users.save', { username: 'mario', full_name: 'Mario Rossi', password: 'Commerciale1', role: 'sales' }));
  ok(admin.call('users.save', { username: 'luca', full_name: 'Luca Bianchi', password: 'Commerciale2', role: 'sales' }));
  const mario = s.mk(); ok(mario.call('auth.login', { username: 'mario', password: 'Commerciale1' }));
  const luca = s.mk(); ok(luca.call('auth.login', { username: 'luca', password: 'Commerciale2' }));
  const company = ok(mario.call('companies.save', { name: 'Rossi Srl', vat_number: '01234567890', address: 'Via Roma 1', city: 'Milano' }));
  return { ...s, admin, mario, luca, company };
}

test('setup iniziale: crea admin una sola volta', () => {
  const { mk } = setup();
  const a = mk();
  assert.equal(ok(a.call('auth.status')).needsSetup, true);
  ko(a.call('auth.setup', { username: 'ad', full_name: 'X', password: 'Password1' }), /Nome utente/);
  ko(a.call('auth.setup', { username: 'admin', full_name: 'X', password: 'corta' }), /8 caratteri/);
  ko(a.call('auth.setup', { username: 'admin', full_name: 'X', password: 'solalettere' }), /lettere e numeri/);
  const en = ok(a.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  assert.equal(en.mfa, 'enroll');
  assert.match(en.uri, /^otpauth:\/\/totp\/LibreCRM:admin\?secret=[A-Z2-7]+/);
  assert.match(en.qr, /^data:image\/svg\+xml;base64,/);
  ko(a.call('companies.list'), /Sessione/); // senza 2FA confermata non si entra
  ko(a.call('auth.enroll2fa', { code: '000000' }), /non valido/);
  const done = ok(a.call('auth.enroll2fa', { code: codeFor(en.secret) }));
  assert.equal(done.user.role, 'admin');
  assert.equal(done.recoveryCodes.length, 8);
  ok(a.call('companies.list'));
  ko(mk().call('auth.setup', { username: 'altro', full_name: 'X', password: 'Password1' }), /già eseguita/);
});

test('autenticazione: login, sessione, blocco dopo 5 tentativi', () => {
  const { mk, db } = seed();
  const anon = mk();
  ko(anon.call('companies.list'), /Sessione/);
  ko(anon.call('metodo.inesistente'), /non disponibile/);
  ko(anon.call('__proto__'), /non disponibile/);
  ko(anon.call('auth.login', { username: 'nessuno', password: 'x' }), /non corretti/);
  for (let i = 0; i < 5; i++) ko(anon.call('auth.login', { username: 'luca', password: 'sbagliata1' }), /non corretti/);
  ko(anon.call('auth.login', { username: 'luca', password: 'Commerciale2' }), /bloccato/);
  db.prepare("UPDATE users SET locked_until=NULL WHERE username='luca'").run();
  ok(anon.call('auth.login', { username: 'LUCA', password: 'Commerciale2' })); // username case-insensitive
  ok(anon.call('auth.logout'));
  ko(anon.call('companies.list'), /Sessione/);
  const hash = db.prepare("SELECT password_hash h FROM users WHERE username='luca'").get().h;
  assert.match(hash, /^scrypt\$/);
  assert.ok(!hash.includes('Commerciale2'));
});

test('permessi: il commerciale non accede alle funzioni admin', () => {
  const { mario, admin } = seed();
  ko(mario.call('users.list'), /amministratori/);
  ko(mario.call('users.save', { username: 'hacker', full_name: 'H', password: 'Password1', role: 'admin' }), /amministratori/);
  ko(mario.call('settings.save', { default_vat: 22, quote_validity_days: 30 }), /amministratori/);
  assert.equal(ok(admin.call('users.list')).length, 3);
});

test('utenti: almeno un admin attivo, disattivazione immediata', () => {
  const { admin, mario, mk } = seed();
  const me = ok(admin.call('auth.status')).user;
  ko(admin.call('users.save', { id: me.id, full_name: 'Anna', role: 'sales', active: true }), /almeno un amministratore/);
  ko(admin.call('users.save', { id: me.id, full_name: 'Anna', role: 'admin', active: false }), /almeno un amministratore|tuo account/);
  ko(admin.call('users.save', { username: 'mario', full_name: 'Doppio', password: 'Password1', role: 'sales' }), /già in uso/);
  const marioId = ok(mario.call('auth.status')).user.id;
  ok(admin.call('users.save', { id: marioId, full_name: 'Mario Rossi', role: 'sales', active: false }));
  ko(mario.call('companies.list'), /Sessione/);
  ko(mk().call('auth.login', { username: 'mario', password: 'Commerciale1' }), /disattivato/);
});

test('opportunità: visibilità per proprietario e probabilità per fase', () => {
  const { mario, luca, admin, company } = seed();
  const o = ok(mario.call('opportunities.save', { title: 'Licenze', company_id: company.id, amount: 12000, stage: 'qualification' }));
  const list = ok(mario.call('opportunities.list'));
  assert.equal(list.length, 1);
  assert.equal(list[0].probability, 25);
  assert.equal(list[0].owner_name, 'Mario Rossi');
  assert.equal(ok(luca.call('opportunities.list')).length, 0);
  assert.equal(ok(admin.call('opportunities.list')).length, 1);
  ko(luca.call('opportunities.setStage', { id: o.id, stage: 'won' }), /non trovata/);
  ko(luca.call('opportunities.delete', { id: o.id }), /non trovata/);
  ok(mario.call('opportunities.setStage', { id: o.id, stage: 'negotiation' }));
  assert.equal(ok(mario.call('opportunities.list'))[0].probability, 75);
  ko(mario.call('opportunities.save', { title: '', company_id: company.id }), /Titolo/);
  ko(mario.call('opportunities.save', { title: 'X', company_id: 999 }), /Azienda non trovata/);
  ko(mario.call('opportunities.save', { title: 'X', company_id: company.id, stage: 'boh' }), /Fase/);
  ko(mario.call('opportunities.save', { title: 'X', company_id: company.id, amount: 'abc' }), /Valore/);
  // Il commerciale non può riassegnare a un altro utente
  const lucaId = ok(luca.call('auth.status')).user.id;
  ok(mario.call('opportunities.save', { id: o.id, title: 'Licenze', company_id: company.id, stage: 'negotiation', owner_id: lucaId }));
  assert.equal(ok(luca.call('opportunities.list')).length, 0);
  ok(admin.call('opportunities.save', { id: o.id, title: 'Licenze', company_id: company.id, stage: 'negotiation', owner_id: lucaId }));
  assert.equal(ok(luca.call('opportunities.list')).length, 1);
});

test('calcolo totali con sconto e IVA', () => {
  const t = computeTotals([
    { quantity: 3, unit_price: 19.99, discount: 10, vat_rate: 22 },
    { quantity: 1, unit_price: 100, discount: 0, vat_rate: 4 },
  ]);
  assert.deepEqual(t, { subtotal: 153.97, vat_total: 15.87, total: 169.84 });
});

test('flusso completo: opportunità → preventivo → ordine → fattura + spedizione', () => {
  const { mario, luca, admin, company } = seed();
  ok(admin.call('settings.save', { company_name: 'Mia Spa', default_vat: 22, quote_validity_days: 15, default_payment_terms: 'Bonifico 30 gg' }));
  const opp = ok(mario.call('opportunities.save', { title: 'Fornitura server', company_id: company.id, amount: 5000, stage: 'prospect' }));

  const q = ok(mario.call('documents.fromOpportunity', { id: opp.id }));
  let quote = ok(mario.call('documents.get', { id: q.id }));
  const year = new Date().getFullYear();
  assert.equal(quote.number, `PRV-${year}/0001`);
  assert.equal(quote.status, 'draft');
  assert.equal(quote.total, 6100);
  assert.equal(quote.payment_terms, 'Bonifico 30 gg');
  assert.equal(ok(mario.call('opportunities.list'))[0].stage, 'proposal');
  ko(luca.call('documents.get', { id: q.id }), /non trovato/);

  ok(mario.call('documents.save', { id: q.id, company_id: company.id, date: quote.date, items: [
    { description: 'Server', quantity: 2, unit_price: 2000, discount: 5, vat_rate: 22 },
    { description: 'Installazione', quantity: 1, unit_price: 500, discount: 0, vat_rate: 22 },
  ] }));
  quote = ok(mario.call('documents.get', { id: q.id }));
  assert.equal(quote.subtotal, 4300);
  assert.equal(quote.total, 5246);
  ko(mario.call('documents.save', { id: q.id, company_id: company.id, date: quote.date, items: [] }), /almeno una riga/);
  ko(mario.call('documents.save', { type: 'invoice', company_id: company.id, date: quote.date, items: [{ description: 'x', quantity: 1, unit_price: 1, vat_rate: 22 }] }), /convertendo/);

  const o = ok(mario.call('documents.convert', { id: q.id }));
  const order = ok(mario.call('documents.get', { id: o.id }));
  assert.equal(order.number, `ORD-${year}/0001`);
  assert.equal(order.total, 5246);
  assert.equal(order.items.length, 2);
  assert.equal(order.parent.id, q.id);
  assert.equal(ok(mario.call('documents.get', { id: q.id })).status, 'accepted');
  assert.equal(ok(mario.call('documents.get', { id: q.id })).editable, false);
  assert.equal(ok(mario.call('opportunities.list'))[0].stage, 'won');
  ko(mario.call('documents.convert', { id: q.id }), /già un documento "Ordine"/);
  ko(mario.call('documents.delete', { id: q.id }), /collegati/);

  const s = ok(mario.call('shipments.save', { order_id: o.id, address: 'Via Roma 1, Milano', carrier: 'BRT', status: 'shipped', packages: 2 }));
  const ship = ok(mario.call('shipments.list'))[0];
  assert.equal(ship.number, `DDT-${year}/0001`);
  assert.ok(ship.ship_date);
  assert.equal(ok(mario.call('documents.get', { id: o.id })).status, 'shipped');
  ko(mario.call('shipments.delete', { id: s.id }), /in preparazione/);
  ko(luca.call('shipments.save', { order_id: o.id, address: 'x' }), /non trovato/);
  assert.equal(ok(luca.call('shipments.list')).length, 0);

  const i = ok(mario.call('documents.convert', { id: o.id }));
  const inv = ok(mario.call('documents.get', { id: i.id }));
  assert.equal(inv.number, `FT-${year}/0001`);
  assert.equal(inv.status, 'issued');
  assert.ok(inv.due_date > inv.date);
  ko(mario.call('documents.convert', { id: o.id }), /già un documento "Fattura"/);
  ko(mario.call('documents.convert', { id: i.id }), /non può essere convertito/);
  ko(mario.call('documents.delete', { id: i.id }), /permessi/);
  ko(admin.call('documents.delete', { id: i.id }), /non si eliminano/);
  ok(mario.call('documents.setStatus', { id: i.id, status: 'paid' }));
  ko(mario.call('documents.save', { id: i.id, company_id: company.id, date: inv.date, items: inv.items }), /non modificabile/);
  ko(mario.call('documents.setStatus', { id: i.id, status: 'draft' }), /Stato/);

  const dash = ok(mario.call('dashboard.summary'));
  assert.equal(dash.invoicedYear, 5246);
  assert.equal(ok(luca.call('dashboard.summary')).invoicedYear, 0);
  assert.equal(ok(admin.call('dashboard.summary')).invoicedYear, 5246);
});

test('preventivo rifiutato riporta opportunità in negoziazione e blocca conversione', () => {
  const { mario, company } = seed();
  const opp = ok(mario.call('opportunities.save', { title: 'Consulenza', company_id: company.id, amount: 1000, stage: 'proposal' }));
  const q = ok(mario.call('documents.fromOpportunity', { id: opp.id }));
  ok(mario.call('documents.setStatus', { id: q.id, status: 'rejected' }));
  assert.equal(ok(mario.call('opportunities.list'))[0].stage, 'negotiation');
  ko(mario.call('documents.convert', { id: q.id }), /rifiutato/);
  // Il secondo preventivo ha numerazione progressiva
  const q2 = ok(mario.call('documents.fromOpportunity', { id: opp.id }));
  assert.match(ok(mario.call('documents.get', { id: q2.id })).number, /\/0002$/);
});

test('aziende: eliminazione solo admin e solo se non collegate', () => {
  const { mario, admin, company } = seed();
  ko(mario.call('companies.delete', { id: company.id }), /permessi/);
  ok(mario.call('opportunities.save', { title: 'X', company_id: company.id }));
  ko(admin.call('companies.delete', { id: company.id }), /collegati/);
  const c2 = ok(admin.call('companies.save', { name: 'Vuota Srl' }));
  const ct = ok(admin.call('contacts.save', { company_id: c2.id, first_name: 'Gino', last_name: 'Verdi', email: 'gino@vuota.it' }));
  ko(admin.call('contacts.save', { first_name: 'A', last_name: 'B', email: 'non-email' }), /Email/);
  ok(admin.call('companies.delete', { id: c2.id }));
  assert.equal(ok(admin.call('contacts.list')).find((c) => c.id === ct.id).company_id, null);
});

test('input malevoli: SQL injection e payload non validi', () => {
  const { mario, company } = seed();
  const evil = "x'); DROP TABLE users; --";
  ok(mario.call('companies.save', { name: evil }));
  assert.ok(ok(mario.call('companies.list')).some((c) => c.name === evil));
  assert.equal(ok(mario.call('users.options')).length, 3);
  ko(mario.call('opportunities.save', { title: { $gt: 1 }, company_id: company.id }), /Titolo/);
  ko(mario.call('documents.get', { id: '1 OR 1=1' }), /Documento/);
  ko(mario.call('documents.list', { type: "quote' --" }), /Causale non trovata/);
  ko(mario.call('companies.save', { name: 'a'.repeat(201) }), /massimo/);
  assert.ok(ok(mario.call('companies.list')).length >= 2);
  ok(mario.call('companies.list', null));
});

test('errori imprevisti: messaggio generico e log', () => {
  const { mario, errors, db } = seed();
  db.exec('DROP TABLE shipments');
  ko(mario.call('shipments.list'), /imprevisto/);
  assert.equal(errors.length, 1);
});

test('2FA amministratore: codice obbligatorio, niente riuso, codici di recupero monouso', () => {
  const { mk, secret, recoveryCodes, db } = seed();
  const a = mk();
  assert.equal(ok(a.call('auth.login', { username: 'admin', password: 'Password1' })).mfa, 'verify');
  ko(a.call('companies.list'), /Sessione/);
  ko(a.call('auth.verify2fa', { code: '123456' }), /non valido/);
  // Il codice usato per l'attivazione (stesso passo temporale) non è riutilizzabile.
  ko(a.call('auth.verify2fa', { code: codeFor(secret) }), /non valido/);
  ok(a.call('auth.verify2fa', { code: codeFor(secret, 1) }));
  ok(a.call('users.list'));
  // Codice di recupero: funziona una sola volta
  const b = mk();
  ok(b.call('auth.login', { username: 'admin', password: 'Password1' }));
  assert.equal(ok(b.call('auth.verify2fa', { code: recoveryCodes[0].toLowerCase() })).recoveryCodesLeft, 7);
  const c = mk();
  ok(c.call('auth.login', { username: 'admin', password: 'Password1' }));
  ko(c.call('auth.verify2fa', { code: recoveryCodes[0] }), /non valido/);
  // Troppi codici errati bloccano l'account
  for (let i = 0; i < 3; i++) ko(c.call('auth.verify2fa', { code: '000000' }));
  ko(c.call('auth.verify2fa', { code: '000000' }), /bloccato|non valido/);
  ko(c.call('auth.verify2fa', { code: codeFor(secret) }), /bloccato/);
  // Senza password non si arriva al secondo passo
  ko(mk().call('auth.verify2fa', { code: codeFor(secret) }), /scaduto/);
  // Reset 2FA da parte di un admin: al login successivo si riattiva
  db.prepare("UPDATE users SET locked_until=NULL, failed_logins=0 WHERE username='admin'").run();
  const d = mk();
  ok(d.call('auth.login', { username: 'admin', password: 'Password1' }));
  ok(d.call('auth.verify2fa', { code: recoveryCodes[1] }));
  const me = ok(d.call('auth.status')).user;
  ok(d.call('users.reset2fa', { id: me.id }));
  assert.equal(ok(mk().call('auth.login', { username: 'admin', password: 'Password1' })).mfa, 'enroll');
});

test('area di configurazione solo sul server; permessi per canale e ambito', () => {
  const { db, admin, mario, company, secret } = seed();
  const api = createApi(db);
  // L'admin che accede da un client o dal telefono lavora sui dati ma non configura nulla.
  for (const channel of ['desktop', 'mobile']) {
    const s = { userId: null, channel };
    ok(api.call('auth.login', { username: 'admin', password: 'Password1' }, s));
    db.prepare('UPDATE users SET totp_last_step=0').run();
    ok(api.call('auth.verify2fa', { code: codeFor(secret) }, s));
    ko(api.call('users.list', null, s), /solo sul server/);
    ko(api.call('settings.save', { default_vat: 22, quote_validity_days: 30 }, s), /solo sul server/);
    ok(api.call('companies.list', null, s));
    assert.equal(ok(api.call('auth.status', null, s)).adminArea, false);
  }
  assert.equal(ok(admin.call('auth.status')).adminArea, true);
  ko(api.call('auth.setup', { username: 'x1x', full_name: 'X', password: 'Password1' }, { channel: 'mobile' }), /sul server/);

  // Permessi personalizzati: sul PC vede tutte le opportunità ma non le fatture; sul telefono solo lettura aziende.
  const marioId = ok(mario.call('auth.status')).user.id;
  const meta = ok(admin.call('users.meta'));
  const p = structuredClone(meta.defaults);
  p.desktop.opportunities.all = true;
  p.desktop.invoice = { view: false, create: false, edit: false, delete: false };
  p.mobile = { companies: { view: true } };
  ok(admin.call('users.save', { id: marioId, full_name: 'Mario Rossi', role: 'sales', active: true, permissions: p }));
  ok(admin.call('opportunities.save', { title: 'Di Anna', company_id: company.id }));
  assert.equal(ok(mario.call('opportunities.list')).length, 1); // effetto immediato, senza nuovo login
  ko(mario.call('documents.list', { type: 'invoice' }), /permessi/);
  const st = ok(mario.call('auth.status'));
  assert.equal(st.permissions.invoice.view, false);
  assert.equal(st.permissions.opportunities.all, true);
  const ms = { userId: null, channel: 'mobile' };
  ok(api.call('auth.login', { username: 'mario', password: 'Commerciale1' }, ms));
  ok(api.call('companies.list', null, ms));
  ko(api.call('companies.save', { name: 'Nuova' }, ms), /permessi/);
  ko(api.call('opportunities.list', null, ms), /permessi/);
  assert.deepEqual(ok(api.call('dashboard.summary', null, ms)).byStage, []);
  // Modificare un utente senza inviare i permessi non li azzera
  ok(admin.call('users.save', { id: marioId, full_name: 'Mario R.', role: 'sales', active: true }));
  assert.equal(ok(admin.call('users.list')).find((u) => u.id === marioId).permissions.desktop.opportunities.all, true);
  // Formato non valido rifiutato
  ko(admin.call('users.save', { id: marioId, full_name: 'Mario', role: 'sales', active: true, permissions: 'tutto' }), /Permessi/);
});
