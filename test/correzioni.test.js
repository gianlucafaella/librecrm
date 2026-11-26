'use strict';
// Correzioni 2.1: ubicazioni dei magazzini, allegati dei documenti, PDF per l'app, foto certificate degli interventi,
// operazioni dell'app inviate una sola volta (anche dopo il lavoro offline).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };
const JPEG = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(200)]).toString('base64');

function seed() {
  const db = openDatabase(':memory:');
  const mk = () => createApi(db);
  const admin = mk();
  const en = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(admin.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  ok(admin.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Mario2026', role: 'sales' }));
  const u = ok(admin.call('users.list')).find((x) => x.username === 'mario');
  ok(admin.call('users.save', { ...u, permissions: { ...u.permissions,
    mobile: { ...u.permissions.mobile, terminal: { view: true, create: true, edit: false, delete: false, all: false },
      quote: { view: true, create: true, edit: true, delete: false, all: false } } } }));
  const mario = mk();
  const session = { userId: null, channel: 'mobile', ip: '192.168.1.77' };
  const m = (method, payload) => mario.call(method, payload, session);
  ok(m('auth.login', { username: 'mario', password: 'Mario2026' }));
  const cliente = ok(admin.call('companies.save', { name: 'Rossi Srl' })).id;
  const vite = ok(admin.call('products.save', { code: 'V-10', name: 'Vite', barcode: '800123' })).id;
  return { db, admin, m, cliente, vite, marioId: u.id };
}
const uuid = () => crypto.randomUUID();

test('ubicazioni a livelli: percorso, unicità, assegnazione all\'articolo, eliminazione protetta', () => {
  const { admin, m, vite } = seed();
  const zona = ok(admin.call('locations.save', { warehouse_id: 1, name: 'Zona A' })).id;
  const scaff = ok(admin.call('locations.save', { warehouse_id: 1, parent_id: zona, name: 'Scaffale 3' })).id;
  const rip = ok(admin.call('locations.save', { warehouse_id: 1, parent_id: scaff, name: 'Ripiano 2' })).id;
  ko(admin.call('locations.save', { warehouse_id: 1, parent_id: scaff, name: 'ripiano 2' }), /Esiste già/);
  ko(m('locations.save', { warehouse_id: 1, name: 'X' }), /configurazione|amministratori/);
  const retro = ok(admin.call('warehouses.save', { name: 'Retro' })).id;
  ko(admin.call('locations.save', { warehouse_id: retro, parent_id: zona, name: 'B' }), /altro magazzino/);
  assert.equal(ok(m('locations.list')).find((l) => l.id === rip).path, 'Zona A › Scaffale 3 › Ripiano 2');
  ko(admin.call('products.setLocation', { product_id: vite, warehouse_id: retro, location_id: rip }), /altro magazzino/);
  ok(admin.call('products.setLocation', { product_id: vite, warehouse_id: 1, location_id: rip }));
  const main = ok(admin.call('products.get', { id: vite })).stockBy.find((w) => w.warehouse_id === 1);
  assert.equal(main.location, 'Zona A › Scaffale 3 › Ripiano 2');
  // Il terminale vede l'ubicazione e l'elenco per la ricerca manuale
  assert.equal(ok(m('terminal.lookup', { code: '800123' })).stockBy.find((w) => w.warehouse_id === 1).location, 'Zona A › Scaffale 3 › Ripiano 2');
  assert.deepEqual(ok(m('terminal.products')).map((p) => p.code), ['V-10']);
  ko(admin.call('locations.delete', { id: scaff }), /contenute/);
  ko(admin.call('locations.delete', { id: rip }), /assegnata a 1 articolo/);
  ok(admin.call('products.setLocation', { product_id: vite, warehouse_id: 1, location_id: null }));
  ok(admin.call('locations.delete', { id: rip }));
});

test('allegati: ammessi dalla causale, limiti, permessi, eliminazione con il documento', () => {
  const { admin, m, cliente } = seed();
  const doc = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-05-01', items: [{ description: 'A', quantity: 1, unit_price: 10, vat_rate: 22 }] })).id;
  const data = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 prova').toString('base64');
  const id = ok(admin.call('attachments.add', { document_id: doc, name: 'specifiche/tecniche.pdf', data })).id;
  const list = ok(admin.call('attachments.list', { document_id: doc }));
  assert.equal(list[0].name, 'specifiche_tecniche.pdf');
  assert.equal(list[0].mime, 'application/pdf');
  assert.equal(ok(admin.call('attachments.get', { id })).data, data);
  ko(admin.call('attachments.add', { document_id: doc, name: 'x', data: 'non-base64' }), /File non valido/);
  ko(admin.call('attachments.add', { document_id: doc, name: 'big', data: 'data:application/octet-stream;base64,' + Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') }), /10 MB/);
  // Mario non vede il preventivo dell'admin (permesso "solo i propri")
  ko(m('attachments.get', { id }), /non trovato/);
  const t = ok(admin.call('config.get')).docTypes.find((x) => x.code === 'quote');
  assert.equal(t.attachments, true);
  ok(admin.call('doctypes.save', { ...t, attachments: false }));
  ko(admin.call('attachments.add', { document_id: doc, name: 'b.txt', data: 'data:text/plain;base64,QQ==' }), /non ammette allegati/);
  assert.equal(ok(admin.call('documents.get', { id: doc })).attachments_allowed, false);
  ok(admin.call('documents.delete', { id: doc }));
  ko(admin.call('attachments.get', { id }), /non trovato/);
});

test('documenti dall\'app: pagina per il PDF secondo i permessi', () => {
  const { admin, m, cliente } = seed();
  const mine = ok(m('documents.save', { type: 'quote', company_id: cliente, date: '2026-05-02', items: [{ description: 'Dal telefono', quantity: 2, unit_price: 5, vat_rate: 22 }] })).id;
  const r = ok(m('documents.html', { id: mine }));
  assert.match(r.html, /Dal telefono/);
  assert.match(r.filename, /^PRV-2026_0001\.pdf$/);
  const other = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-05-02', items: [{ description: 'X', quantity: 1, unit_price: 1, vat_rate: 22 }] })).id;
  ko(m('documents.html', { id: other }), /non trovato/);
});

test('foto certificate: firma del server, dati del telefono, verifica, intervento protetto', () => {
  const { db, admin, m, cliente, marioId } = seed();
  const tk = ok(admin.call('tickets.save', { company_id: cliente, subject: 'Caldaia', owner_id: marioId })).id;
  const iv = ok(m('interventions.save', { ticket_id: tk, date: '2026-05-03', hours: 1, description: 'Controllo' })).id;
  const gpsTime = Date.parse('2026-05-03T10:00:00Z');
  const ph = ok(m('interventions.addPhoto', { intervention_id: iv, image: JPEG, taken_at: '2026-05-03T10:00:05Z',
    gps: { lat: 45.4642, lon: 9.19, accuracy: 6, time: gpsTime, provider: 'gps', mock: false },
    device: { id: 'a1b2c3d4e5f6', manufacturer: 'Samsung', model: 'SM-A546B', os: 'Android 14', app: '2.1.0', ips: ['192.168.1.77'] } }));
  ko(m('interventions.addPhoto', { intervention_id: iv, image: 'data:image/jpeg;base64,iVBORw0KGgo=' }), /JPEG/);
  const p = ok(m('interventions.photo', { id: ph.id }));
  assert.equal(p.valid, true);
  assert.equal(p.meta.sha256, ph.sha256);
  assert.equal(p.meta.remote_ip, '192.168.1.77');
  assert.equal(p.meta.device.model, 'SM-A546B');
  assert.equal(p.meta.gps.time, '2026-05-03T10:00:00.000Z');
  assert.equal(p.meta.clock_skew_s, 5);
  assert.equal(p.meta.clock_warning, false);
  assert.equal(ok(admin.call('tickets.get', { id: tk })).interventions[0].photos[0].id, ph.id);
  // Foto modificata nel database: la verifica fallisce
  db.prepare('UPDATE intervention_photos SET data=? WHERE id=?').run(Buffer.from([0xff, 0xd8, 0xff, 0, 1]), ph.id);
  assert.equal(ok(admin.call('interventions.photo', { id: ph.id })).valid, false);
  ko(m('interventions.delete', { id: iv }), /foto certificate/);
});

test('operazioni dall\'app (offline): una sola volta, intervento e foto collegati dal codice', () => {
  const { db, admin, m, cliente, vite, marioId } = seed();
  const tk = ok(admin.call('tickets.save', { company_id: cliente, subject: 'Pompa', owner_id: marioId })).id;
  const u1 = uuid();
  const iv = { uuid: u1, method: 'interventions.save', payload: { ticket_id: tk, date: '2026-05-04', hours: 2, description: 'Sostituita pompa' } };
  const first = ok(m('sync.push', iv));
  assert.deepEqual(ok(m('sync.push', iv)), first); // ripetuto dopo una rete caduta: nessun doppione
  assert.equal(ok(admin.call('tickets.get', { id: tk })).interventions.length, 1);
  ok(m('sync.push', { uuid: uuid(), method: 'interventions.addPhoto', payload: { intervention_ref: u1, image: JPEG, offline: true, taken_at: '2026-05-04T08:00:00Z' } }));
  const photo = ok(admin.call('tickets.get', { id: tk })).interventions[0].photos[0];
  assert.equal(photo.offline, true);
  assert.equal(photo.intervention_id, first.id);
  // Movimento di magazzino registrato offline
  const mv = { uuid: uuid(), method: 'terminal.move', payload: { op: 'in', product_id: vite, quantity: 5 } };
  ok(m('sync.push', mv)); ok(m('sync.push', mv));
  assert.equal(ok(admin.call('products.get', { id: vite })).stock, 5);
  ko(m('sync.push', { uuid: uuid(), method: 'documents.delete', payload: {} }), /non ammessa/);
  ko(m('sync.push', { uuid: 'x', method: 'terminal.move', payload: {} }), /non valida/);
  ko(admin.call('sync.push', mv), /non valida/); // lo stesso codice non vale per un altro utente
  // Errore di validazione: l'operazione non viene registrata e si può correggere
  const bad = { uuid: uuid(), method: 'terminal.move', payload: { op: 'in', product_id: vite, quantity: 0 } };
  ko(m('sync.push', bad), /Quantità/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sync_ops WHERE uuid=?').get(bad.uuid).n, 0);
});
