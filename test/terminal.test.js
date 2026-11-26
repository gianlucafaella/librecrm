'use strict';
// Fase 7 (blocco C): più magazzini e terminale di magazzino (barcode, carico, scarico, trasferimento, inventario, prelievo).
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
  const vite = ok(admin.call('products.save', { code: 'V-10', name: 'Vite 10mm', barcode: '8001234567890' })).id;
  const servizio = ok(admin.call('products.save', { code: 'INST', name: 'Installazione', kind: 'service' })).id;
  const cliente = ok(admin.call('companies.save', { name: 'Rossi Srl' })).id;
  const retro = ok(admin.call('warehouses.save', { name: 'Retro negozio' })).id;
  // Mario: permesso "Magazzino rapido" (non dato di default).
  const u = ok(admin.call('users.list')).find((x) => x.username === 'mario');
  const grant = (on) => ok(admin.call('users.save', { ...u, permissions: { ...u.permissions,
    desktop: { ...u.permissions.desktop, terminal: { view: on, create: on, edit: false, delete: false, all: false } } } }));
  return { db, admin, mario, vite, servizio, cliente, retro, grant, errors };
}
const stockOf = (api, id) => Object.fromEntries(ok(api.call('products.get', { id })).stockBy.map((w) => [w.name, w.stock]));

test('magazzini: solo admin, principale non disattivabile, nomi unici', () => {
  const { admin, mario } = seed();
  ko(mario.call('warehouses.save', { name: 'X' }), /amministratori/);
  ko(admin.call('warehouses.save', { id: 1, name: 'Magazzino principale', active: false }), /principale/);
  ko(admin.call('warehouses.save', { name: 'retro NEGOZIO' }), /Esiste già/);
  assert.deepEqual(ok(mario.call('warehouses.list')).map((w) => w.name), ['Magazzino principale', 'Retro negozio']);
});

test('terminale: permesso dedicato, lettura barcode, carico, scarico, trasferimento, inventario', () => {
  const { admin, mario, vite, retro, grant, errors } = seed();
  ko(mario.call('terminal.lookup', { code: '8001234567890' }), /permessi/);
  grant(true);
  const p = ok(mario.call('terminal.lookup', { code: '8001234567890' }));
  assert.equal(p.code, 'V-10');
  assert.equal(ok(mario.call('terminal.lookup', { code: 'v-10' })).id, vite); // anche col codice articolo
  ko(mario.call('terminal.lookup', { code: '000' }), /Nessun articolo/);
  ok(mario.call('terminal.move', { op: 'in', product_id: vite, quantity: 100 }));
  ok(mario.call('terminal.move', { op: 'out', product_id: vite, quantity: 10 }));
  ok(mario.call('terminal.move', { op: 'transfer', product_id: vite, warehouse_id: 1, to_id: retro, quantity: 30 }));
  assert.deepEqual(stockOf(admin, vite), { 'Magazzino principale': 60, 'Retro negozio': 30 });
  // Inventario: contati 25 nel retro → rettifica di -5; un secondo conteggio uguale non crea movimenti.
  assert.equal(ok(mario.call('terminal.move', { op: 'count', product_id: vite, warehouse_id: retro, quantity: 25 })).delta, -5);
  assert.equal(ok(mario.call('terminal.move', { op: 'count', product_id: vite, warehouse_id: retro, quantity: 25 })).delta, 0);
  assert.equal(ok(admin.call('products.get', { id: vite })).stock, 85);
  ko(mario.call('terminal.move', { op: 'transfer', product_id: vite, warehouse_id: retro, to_id: retro, quantity: 1 }), /diversi/);
  ko(mario.call('terminal.move', { op: 'in', product_id: vite, warehouse_id: 99, quantity: 1 }), /Magazzino non trovato/);
  ko(mario.call('terminal.move', { op: 'in', product_id: vite, quantity: 0 }), /Quantità/);
  const moves = ok(admin.call('products.get', { id: vite })).moves;
  assert.ok(moves.some((m) => m.warehouse_name === 'Retro negozio' && /Trasferimento Magazzino principale → Retro negozio/.test(m.reason)));
  assert.deepEqual(errors, []);
});

test('documenti: lo scarico avviene nel magazzino scelto sul documento', () => {
  const { admin, vite, cliente, retro } = seed();
  ok(admin.call('stock.adjust', { product_id: vite, warehouse_id: retro, quantity: 50, reason: 'Carico iniziale' }));
  const q = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-03-01', warehouse_id: retro,
    items: [{ description: 'Vite', quantity: 8, unit_price: 1, vat_rate: 22, product_id: vite }] })).id;
  const inv = ok(admin.call('documents.convert', { id: ok(admin.call('documents.convert', { id: q })).id })).id;
  assert.equal(ok(admin.call('documents.get', { id: inv })).warehouse_id, retro);
  assert.deepEqual(stockOf(admin, vite), { 'Magazzino principale': 0, 'Retro negozio': 42 });
});

test('prelievo da ordine: quantità controllate, poi ordine "In lavorazione"', () => {
  const { admin, mario, vite, servizio, cliente, grant } = seed();
  grant(true);
  const q = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-03-01', items: [
    { description: 'Vite', quantity: 4, unit_price: 1, vat_rate: 22, product_id: vite },
    { description: 'Installazione', quantity: 1, unit_price: 50, vat_rate: 22, product_id: servizio },
    { description: 'Vite', quantity: 2, unit_price: 1, vat_rate: 22, product_id: vite }] })).id;
  const o = ok(admin.call('documents.convert', { id: q })).id;
  assert.deepEqual(ok(mario.call('terminal.orders')).map((x) => x.id), [o]);
  const lines = ok(mario.call('terminal.order', { id: o })).lines;
  assert.deepEqual(lines.map((l) => [l.code, l.quantity]), [['V-10', 6]]); // servizi esclusi, righe sommate
  ko(mario.call('terminal.picked', { id: o, picked: { [vite]: 5 } }), /Quantità diverse dall'ordine: V-10/);
  ok(mario.call('terminal.picked', { id: o, picked: { [vite]: 6 } }));
  assert.equal(ok(admin.call('documents.get', { id: o })).status, 'processing');
  assert.deepEqual(ok(mario.call('terminal.orders')), []);
  ko(mario.call('terminal.picked', { id: o, picked: { [vite]: 6 } }), /non è più da prelevare/);
  ko(mario.call('terminal.order', { id: q }), /Ordine non trovato/); // un preventivo non è un ordine
});
