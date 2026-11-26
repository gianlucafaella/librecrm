'use strict';
// Fase 4 (postvendita): ticket, interventi, resi RMA, matricole con garanzia, contratti di assistenza.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };
const today = () => new Date().toLocaleDateString('sv-SE');
const year = new Date().getFullYear();

function seed() {
  const db = openDatabase(':memory:');
  const errors = [];
  const mk = () => createApi(db, { onError: (n, e) => errors.push([n, e]) });
  const admin = mk();
  const en = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(admin.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  for (const u of ['mario', 'luca']) ok(admin.call('users.save', { username: u, full_name: u, password: 'Tecnico2026', role: 'sales' }));
  const login = (u) => { const a = mk(); ok(a.call('auth.login', { username: u, password: 'Tecnico2026' })); return a; };
  const cliente = ok(admin.call('companies.save', { name: 'Rossi Srl' })).id;
  const altro = ok(admin.call('companies.save', { name: 'Bianchi Spa' })).id;
  const users = ok(admin.call('users.list'));
  return { db, errors, admin, mario: login('mario'), luca: login('luca'), cliente, altro, uid: (n) => users.find((u) => u.username === n).id };
}

test('matricole e contratti: validazione, garanzia, ore consumate', () => {
  const { admin, mario, cliente, altro, errors } = seed();
  const prod = ok(admin.call('products.save', { code: 'CALD-24', name: 'Caldaia 24kW' })).id;
  const a = ok(mario.call('assets.save', { company_id: cliente, product_id: prod, serial: 'SN-001', description: 'Caldaia 24kW', sale_date: '2026-01-10', warranty_end: '2028-01-10' })).id;
  ko(mario.call('assets.save', { company_id: altro, serial: 'sn-001', description: 'Doppione' }), /già registrata/);
  ko(mario.call('assets.save', { company_id: cliente, serial: 'SN-X', description: 'X', sale_date: '2026-05-01', warranty_end: '2026-01-01' }), /prima della vendita/);
  ok(admin.call('assets.save', { company_id: cliente, serial: 'SN-OLD', description: 'Vecchia', warranty_end: '2020-01-01' }));
  const list = ok(mario.call('assets.list'));
  assert.equal(list.find((x) => x.id === a).in_warranty, true);
  assert.equal(list.find((x) => x.serial === 'SN-OLD').in_warranty, false);
  assert.equal(list.find((x) => x.id === a).product_code, 'CALD-24');

  ko(mario.call('contracts.save', { company_id: cliente, name: 'X', start_date: '2026-01-01', end_date: '2026-12-31' }), /permessi/, 'commerciale: contratti in sola lettura');
  ko(admin.call('contracts.save', { company_id: cliente, name: 'X', start_date: '2026-12-31', end_date: '2026-01-01' }), /precedente/);
  const c = ok(admin.call('contracts.save', { company_id: cliente, name: 'Manutenzione 2026', start_date: `${year}-01-01`, end_date: `${year}-12-31`, hours_included: 10, amount: 900 })).id;
  const t = ok(mario.call('tickets.save', { company_id: cliente, contract_id: c, asset_id: a, subject: 'Caldaia in blocco' })).id;
  ok(mario.call('interventions.save', { ticket_id: t, date: today(), hours: 2.5, description: 'Sostituita valvola' }));
  ok(mario.call('interventions.save', { ticket_id: t, date: '2000-01-01', hours: 1, description: 'Fuori periodo' }));
  const cc = ok(mario.call('contracts.list')).find((x) => x.id === c);
  assert.equal(cc.hours_used, 2.5, 'contano solo le ore nel periodo del contratto');
  assert.equal(cc.active, true);
  const tk = ok(mario.call('tickets.get', { id: t }));
  assert.equal(tk.asset.in_warranty, true);
  assert.equal(tk.contract.hours_used, 2.5);

  ko(admin.call('assets.delete', { id: a }), /ticket collegati/);
  ko(admin.call('contracts.delete', { id: c }), /ticket collegati/);
  ko(admin.call('contracts.save', { id: c, company_id: altro, name: 'X', start_date: `${year}-01-01`, end_date: `${year}-12-31` }), /cliente non si cambia/);
  assert.deepEqual(errors, []);
});

test('ticket: numerazione, collegamenti coerenti, visibilità, assegnazione, stati', () => {
  const { admin, mario, luca, cliente, altro, uid, errors } = seed();
  const aAltro = ok(admin.call('assets.save', { company_id: altro, serial: 'B-1', description: 'Pompa' })).id;
  ko(mario.call('tickets.save', { company_id: cliente, subject: '' }), /Oggetto/);
  ko(mario.call('tickets.save', { company_id: cliente, subject: 'X', asset_id: aAltro }), /un'altra azienda/);
  ko(mario.call('tickets.save', { company_id: cliente, subject: 'X', priority: 'altissima' }), /Priorità/);
  const t = ok(mario.call('tickets.save', { company_id: cliente, subject: 'Stampante non stampa', priority: 'high' })).id;
  const tk = ok(mario.call('tickets.get', { id: t }));
  assert.equal(tk.number, `TK-${year}/0001`);
  assert.deepEqual([tk.status, tk.owner_id], ['open', uid('mario')]);

  // Senza permesso "tutti": niente ticket altrui e niente assegnazioni ad altri
  ko(luca.call('tickets.get', { id: t }), /non trovato/);
  assert.equal(ok(luca.call('tickets.list')).length, 0);
  ko(luca.call('interventions.save', { ticket_id: t, date: today(), hours: 1, description: 'x' }), /non trovato/);
  ko(mario.call('tickets.save', { company_id: cliente, subject: 'Y', owner_id: uid('luca') }), /assegnare/);
  assert.deepEqual(ok(mario.call('tickets.assignees')).map((u) => u.id), [uid('mario')]);
  // L'admin assegna a Luca: Mario non lo vede più
  ok(admin.call('tickets.save', { ...tk, owner_id: uid('luca') }));
  assert.equal(ok(luca.call('tickets.list')).length, 1);
  ko(mario.call('tickets.get', { id: t }), /non trovato/);
  assert.ok(ok(admin.call('tickets.assignees')).length >= 3);

  // Intervento: il ticket passa in lavorazione; solo l'autore modifica il proprio
  const i = ok(luca.call('interventions.save', { ticket_id: t, date: today(), hours: 1.5, description: 'Pulizia testina', billable: true })).id;
  assert.equal(ok(luca.call('tickets.get', { id: t })).status, 'in_progress');
  const i2 = ok(admin.call('interventions.save', { ticket_id: t, date: today(), hours: 0.5, description: 'Verifica' })).id;
  ko(luca.call('interventions.delete', { id: i2 }), /solo i tuoi/);
  ok(luca.call('interventions.save', { id: i, date: today(), hours: 2, description: 'Pulizia testina e rulli', billable: true }));
  ko(luca.call('interventions.save', { ticket_id: t, date: today(), hours: 30, description: 'x' }), /Ore/);
  assert.equal(ok(luca.call('tickets.list'))[0].hours, 2.5);

  // Chiusura: data e soluzione; un ticket chiuso non si modifica finché non viene riaperto
  ok(luca.call('tickets.setStatus', { id: t, status: 'closed', resolution: 'Testina sostituita' }));
  let d = ok(luca.call('tickets.get', { id: t }));
  assert.deepEqual([d.closed_at, d.resolution], [today(), 'Testina sostituita']);
  ko(luca.call('interventions.save', { ticket_id: t, date: today(), hours: 1, description: 'x' }), /chiuso/);
  ok(luca.call('tickets.setStatus', { id: t, status: 'open' }));
  d = ok(luca.call('tickets.get', { id: t }));
  assert.equal(d.closed_at, null);
  ko(luca.call('tickets.delete', { id: t }), /permessi/);
  ko(admin.call('tickets.delete', { id: t }), /interventi registrati/);
  const vuoto = ok(admin.call('tickets.save', { company_id: altro, subject: 'Aperto per errore' })).id;
  ok(admin.call('tickets.delete', { id: vuoto }));
  assert.deepEqual(errors, []);
});

test('reso RMA: rientro a magazzino una sola volta', () => {
  const { admin, mario, cliente, errors } = seed();
  const prod = ok(admin.call('products.save', { code: 'PMP', name: 'Pompa' })).id;
  ko(mario.call('tickets.save', { kind: 'rma', company_id: cliente, subject: 'Reso', product_id: prod }), /Quantità resa/);
  const r = ok(mario.call('tickets.save', { kind: 'rma', company_id: cliente, subject: 'Pompa difettosa', product_id: prod, quantity: 2 })).id;
  const tk = ok(mario.call('tickets.get', { id: r }));
  assert.equal(tk.number, `RMA-${year}/0001`);
  assert.equal(tk.product.code, 'PMP');
  ok(mario.call('tickets.receive', { id: r }));
  ko(mario.call('tickets.receive', { id: r }), /già rientrata/);
  const p = ok(admin.call('products.get', { id: prod }));
  assert.equal(p.stock, 2);
  assert.equal(p.moves[0].reason, `Reso RMA-${year}/0001`);
  ko(mario.call('tickets.save', { ...tk, quantity: 5 }), /già rientrata/);
  ko(admin.call('tickets.delete', { id: r }), /rientrata/);
  ko(admin.call('products.delete', { id: prod }), /disattivalo/);
  const s = ok(mario.call('tickets.save', { company_id: cliente, subject: 'Assistenza' })).id;
  ko(mario.call('tickets.receive', { id: s }), /non è un reso/);
  assert.deepEqual(errors, []);
});

test('permessi: il telefono di default gestisce i ticket ma non crea matricole', () => {
  const { admin, mario, cliente } = seed();
  const meta = ok(admin.call('users.meta'));
  assert.equal(meta.defaults.mobile.tickets.create, true);
  assert.equal(meta.defaults.mobile.assets.create, false);
  assert.equal(meta.defaults.desktop.contracts.create, false);
  mario.desktopSession.channel = 'mobile';
  ok(mario.call('tickets.save', { company_id: cliente, subject: 'Dal telefono' }));
  ko(mario.call('assets.save', { company_id: cliente, serial: 'M-1', description: 'X' }), /permessi/);
});
