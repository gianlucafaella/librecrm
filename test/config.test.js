'use strict';
// Fase 2: sezioni, causali documento definite dall'amministratore, campi personalizzati, migrazione dei documenti.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3-multiple-ciphers');
const { openDatabase, MIGRATIONS } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };
const ITEMS = [{ description: 'Bulloni', quantity: 10, unit_price: 2, vat_rate: 22 }];

function seed() {
  const db = openDatabase(':memory:');
  const errors = [];
  const mk = () => createApi(db, { onError: (n, e) => errors.push([n, e]) });
  const admin = mk();
  const en = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(admin.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  ok(admin.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Mario2026', role: 'sales' }));
  const mario = mk(); ok(mario.call('auth.login', { username: 'mario', password: 'Mario2026' }));
  const company = ok(admin.call('companies.save', { name: 'Fornitore Spa' }));
  return { db, errors, mk, admin, mario, company };
}

test('migrazione 3: documenti e righe esistenti conservati, numerazione invariata', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-mig-')), 'v2.db');
  const raw = new Database(file);
  raw.exec(MIGRATIONS[0]); raw.exec(MIGRATIONS[1]); raw.pragma('user_version = 2');
  raw.exec(`INSERT INTO users (id, username, full_name, password_hash, role) VALUES (1, 'admin', 'A', 'x', 'admin');
    INSERT INTO companies (id, name) VALUES (1, 'Rossi');
    INSERT INTO documents (id, type, number, year, seq, company_id, owner_id, status, date, total) VALUES (1, 'quote', 'PRV-2026/0001', 2026, 1, 1, 1, 'accepted', '2026-01-10', 122);
    INSERT INTO documents (id, type, number, year, seq, company_id, parent_id, owner_id, status, date) VALUES (2, 'order', 'ORD-2026/0001', 2026, 1, 1, 1, 1, 'confirmed', '2026-01-11');
    INSERT INTO document_items (document_id, position, description, quantity, unit_price) VALUES (1, 1, 'Riga', 1, 100), (2, 1, 'Riga', 1, 100);
    INSERT INTO shipments (number, year, seq, order_id, status) VALUES ('DDT-2026/0001', 2026, 1, 2, 'prepared');`);
  raw.close();
  const db = openDatabase(file);
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM document_items').get().n, 2, 'righe non cancellate dalla ricostruzione');
  assert.equal(db.prepare('SELECT parent_id FROM documents WHERE id=2').get().parent_id, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shipments').get().n, 1);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.throws(() => db.prepare("INSERT INTO documents (type, number, year, seq, company_id, owner_id, status, date) VALUES ('nessuna','X',2026,9,1,1,'x','2026-01-01')").run(), /FOREIGN KEY/);
  db.close();
});

test('causali: creazione, numerazione propria, permessi, conversioni, eliminazione', () => {
  const { admin, mario, company, mk, errors } = seed();
  const cfg0 = ok(admin.call('config.get'));
  assert.deepEqual(cfg0.docTypes.map((t) => t.code), ['quote', 'order', 'invoice', 'pur_order', 'pur_invoice']);
  ko(mario.call('sections.save', { name: 'Servizi' }), /amministratori/);
  const sec = ok(admin.call('sections.save', { name: 'Servizi' }));
  ko(admin.call('sections.save', { name: 'servizi' }), /già una sezione/);

  const base = { name: 'Ordine fornitore', plural: 'Ordini fornitore', model: 'order', prefix: 'ofr', direction: 'purchase', section_id: sec.id, direct: true };
  ko(admin.call('doctypes.save', { ...base, prefix: 'ORD' }), /Prefisso già usato/);
  ko(admin.call('doctypes.save', { ...base, prefix: 'O-F' }), /solo lettere e numeri/);
  ko(admin.call('doctypes.save', { ...base, converts_to: ['inesistente'] }), /Conversioni/);
  const of = ok(admin.call('doctypes.save', base)).code;
  assert.equal(of, 'doc_1');
  const nc = ok(admin.call('doctypes.save', { name: 'Nota di credito', plural: 'Note di credito', model: 'invoice', prefix: 'NC', section_id: 1, direct: false })).code;
  assert.equal(nc, 'doc_2');

  // L'admin crea un ordine fornitore con numerazione propria
  const d = ok(admin.call('documents.save', { type: of, company_id: company.id, date: '2026-03-01', items: ITEMS }));
  assert.equal(ok(admin.call('documents.get', { id: d.id })).number, 'OFR-2026/0001');
  assert.equal(ok(admin.call('documents.get', { id: d.id })).status, 'confirmed', 'stato iniziale dal modello Ordine');
  ko(admin.call('documents.save', { type: nc, company_id: company.id, date: '2026-03-01', items: ITEMS }), /convertendo/);

  // Mario: le nuove causali partono senza permessi
  ko(mario.call('documents.list', { type: of }), /permessi/);
  assert.equal(ok(mario.call('auth.status')).permissions[of].view, false);
  const meta = ok(admin.call('users.meta'));
  assert.ok(meta.modules.some((m) => m.id === of && m.label === 'Ordini fornitore'));
  const marioId = ok(admin.call('users.list')).find((u) => u.username === 'mario').id;
  const perms = meta.defaults;
  perms.desktop[of] = { view: true, create: true, edit: true, delete: false, all: false };
  ok(admin.call('users.save', { id: marioId, full_name: 'Mario', role: 'sales', active: true, permissions: perms }));
  assert.deepEqual(ok(mario.call('documents.list', { type: of })), [], 'vede solo i propri');
  const md = ok(mario.call('documents.save', { type: of, company_id: company.id, date: '2026-03-02', items: ITEMS }));
  assert.equal(ok(mario.call('documents.get', { id: md.id })).number, 'OFR-2026/0002');
  ko(mario.call('documents.delete', { id: md.id }), /permessi/);

  // Conversioni: solo quelle previste dalla causale
  ko(admin.call('documents.convert', { id: d.id }), /non può essere convertito/);
  ok(admin.call('doctypes.save', { ...base, code: of, converts_to: ['invoice'] }));
  ko(admin.call('documents.convert', { id: d.id, target: nc }), /non prevista/);
  const inv = ok(admin.call('documents.convert', { id: d.id }));
  const invDoc = ok(admin.call('documents.get', { id: inv.id }));
  assert.equal(invDoc.type, 'invoice');
  assert.equal(invDoc.parent.id, d.id);
  ok(admin.call('doctypes.save', { name: 'Fattura', plural: 'Fatture', model: 'invoice', prefix: 'FT', section_id: 1, code: 'invoice', converts_to: [nc] }));
  const n = ok(admin.call('documents.convert', { id: inv.id, target: nc }));
  assert.equal(ok(admin.call('documents.get', { id: n.id })).number, 'NC-' + new Date().getFullYear() + '/0001');
  ko(admin.call('documents.convert', { id: inv.id, target: nc }), /Esiste già/);
  ko(admin.call('documents.delete', { id: n.id }), /non si eliminano/, 'regole del modello Fattura');

  // Modello e cancellazione
  ko(admin.call('doctypes.save', { ...base, code: of, model: 'quote' }), /modello non si può cambiare/);
  ko(admin.call('doctypes.save', { name: 'X', plural: 'X', model: 'order', prefix: 'ORD', section_id: 1, code: 'quote' }), /Prefisso già usato/);
  ko(admin.call('doctypes.delete', { code: 'quote' }), /di sistema/);
  ko(admin.call('doctypes.delete', { code: of }), /esistono documenti/);
  ko(admin.call('sections.delete', { id: sec.id }), /Sposta prima/);
  const tmp = ok(admin.call('doctypes.save', { name: 'Bozza', plural: 'Bozze', model: 'quote', prefix: 'BZ', section_id: sec.id, direct: true })).code;
  ok(admin.call('doctypes.save', { ...base, code: of, converts_to: ['invoice', tmp] }));
  ok(admin.call('doctypes.delete', { code: tmp }));
  assert.deepEqual(ok(admin.call('config.get')).docTypes.find((t) => t.code === of).converts_to, ['invoice'], 'conversione rimossa');

  // Configurazione solo dal server
  const remote = mk();
  remote.desktopSession.channel = 'desktop';
  remote.desktopSession.userId = ok(admin.call('auth.status')).user.id;
  ko(remote.call('doctypes.save', base), /solo sul server/);
  assert.ok(ok(remote.call('config.get')).docTypes.length >= 5, 'la configurazione si legge da tutti i canali');
  assert.deepEqual(errors, []);
});

test('campi personalizzati: definizione, validazione, conservazione', () => {
  const { admin, mario, company, errors } = seed();
  ko(admin.call('fields.save', { entity: 'users', label: 'X', kind: 'text' }), /Scheda/);
  ko(admin.call('fields.save', { entity: 'companies', label: 'Classe', kind: 'select', options: [] }), /da 1 a 50/);
  const codice = ok(admin.call('fields.save', { entity: 'companies', label: 'Codice SAP', kind: 'text', required: true })).id;
  const classe = ok(admin.call('fields.save', { entity: 'companies', label: 'Classe', kind: 'select', options: ['A', 'B', 'A', ' '] })).id;
  const fido = ok(admin.call('fields.save', { entity: 'companies', label: 'Fido', kind: 'number' })).id;
  const vip = ok(admin.call('fields.save', { entity: 'companies', label: 'VIP', kind: 'bool', required: true })).id;
  const cfg = ok(admin.call('config.get')).fields;
  assert.deepEqual(cfg.find((f) => f.id === classe).options, ['A', 'B']);
  assert.equal(cfg.find((f) => f.id === vip).required, false, 'sì/no non può essere obbligatorio');
  ko(mario.call('fields.save', { entity: 'companies', label: 'X', kind: 'text' }), /amministratori/);

  ko(mario.call('companies.save', { name: 'Nuova', custom: {} }), /Codice SAP è obbligatorio/);
  ko(mario.call('companies.save', { name: 'Nuova', custom: { [codice]: 'S1', [classe]: 'Z' } }), /Classe: valore non valido/);
  ko(mario.call('companies.save', { name: 'Nuova', custom: { [codice]: 'S1', [fido]: 'tanto' } }), /Fido: numero non valido/);
  ko(mario.call('companies.save', { name: 'Nuova', custom: 'x' }), /formato non valido/);
  const c = ok(mario.call('companies.save', { name: 'Nuova', custom: { [codice]: 'S1', [classe]: 'B', [fido]: '5000', [vip]: true, 999: 'ignorato' } }));
  const row = () => ok(mario.call('companies.list')).find((x) => x.id === c.id);
  assert.deepEqual(JSON.parse(row().custom), { [codice]: 'S1', [classe]: 'B', [fido]: 5000, [vip]: true });
  // Un client che non invia i campi personalizzati non li cancella
  ok(mario.call('companies.save', { id: c.id, name: 'Nuova Srl' }));
  assert.equal(JSON.parse(row().custom)[codice], 'S1');
  // Campo eliminato: il valore sparisce al salvataggio successivo
  ok(admin.call('fields.delete', { id: fido }));
  ok(mario.call('companies.save', { id: c.id, name: 'Nuova Srl', custom: { [codice]: 'S2', [fido]: 1 } }));
  assert.deepEqual(JSON.parse(row().custom), { [codice]: 'S2' });

  // Documenti: i campi passano anche nella conversione
  const rif = ok(admin.call('fields.save', { entity: 'documents', label: 'Rif. cliente', kind: 'text' })).id;
  const scad = ok(admin.call('fields.save', { entity: 'documents', label: 'Consegna richiesta', kind: 'date' })).id;
  ko(mario.call('documents.save', { type: 'quote', company_id: company.id, date: '2026-03-01', items: ITEMS, custom: { [scad]: '31/12/2026' } }), /data non valida/);
  const q = ok(mario.call('documents.save', { type: 'quote', company_id: company.id, date: '2026-03-01', items: ITEMS, custom: { [rif]: 'PO-77', [scad]: '2026-04-01' } }));
  const o = ok(mario.call('documents.convert', { id: q.id }));
  assert.equal(JSON.parse(ok(mario.call('documents.get', { id: o.id })).custom)[rif], 'PO-77');

  // Contatti e opportunità
  const ruolo = ok(admin.call('fields.save', { entity: 'contacts', label: 'Reparto', kind: 'select', options: ['Acquisti', 'Tecnico'] })).id;
  ok(mario.call('contacts.save', { first_name: 'Ugo', last_name: 'Neri', custom: { [ruolo]: 'Tecnico' } }));
  const dl = ok(admin.call('fields.save', { entity: 'opportunities', label: 'Gara', kind: 'bool' })).id;
  const op = ok(mario.call('opportunities.save', { title: 'Gara', company_id: company.id, custom: { [dl]: true } }));
  assert.equal(JSON.parse(ok(mario.call('opportunities.list')).find((x) => x.id === op.id).custom)[dl], true);
  // Modifica: tipo ed entità restano quelli originali
  ok(admin.call('fields.save', { id: ruolo, label: 'Ufficio', kind: 'number', entity: 'companies', options: ['Acquisti', 'Tecnico', 'Commerciale'] }));
  const f = ok(admin.call('config.get')).fields.find((x) => x.id === ruolo);
  assert.deepEqual([f.label, f.kind, f.entity, f.options.length], ['Ufficio', 'select', 'contacts', 3]);
  assert.deepEqual(errors, []);
});

test('2.1 blocco D: campi personalizzati legati a una singola causale', () => {
  const { admin, errors, company: c } = seed();
  const company = c.id;
  const riga = [{ description: 'Consulenza', quantity: 1, unit_price: 100, vat_rate: 22 }];
  ko(admin.call('fields.save', { entity: 'documents', label: 'X', kind: 'text', doc_type: 'nessuna' }), /Causale non trovata/);
  const validita = ok(admin.call('fields.save', { entity: 'documents', doc_type: 'quote', label: 'Validità offerta', kind: 'date', required: true })).id;
  const cig = ok(admin.call('fields.save', { entity: 'documents', label: 'CIG', kind: 'text' })).id;
  // Un campo delle anagrafiche non prende la causale
  const az = ok(admin.call('fields.save', { entity: 'companies', doc_type: 'quote', label: 'Settore', kind: 'text' })).id;
  assert.equal(ok(admin.call('config.get')).fields.find((f) => f.id === az).doc_type, null);

  // Preventivo: campo obbligatorio della sua causale
  ko(admin.call('documents.save', { type: 'quote', company_id: company, date: '2026-07-01', items: riga }), /Validità offerta è obbligatorio/);
  const q = ok(admin.call('documents.save', { type: 'quote', company_id: company, date: '2026-07-01', items: riga, custom: { [validita]: '2026-07-31', [cig]: 'Z123' } })).id;
  assert.deepEqual(JSON.parse(ok(admin.call('documents.get', { id: q })).custom), { [validita]: '2026-07-31', [cig]: 'Z123' });

  // Ordine: il campo del preventivo non vale; nella conversione passa solo il CIG
  const o = ok(admin.call('documents.convert', { id: q })).id;
  assert.deepEqual(JSON.parse(ok(admin.call('documents.get', { id: o })).custom), { [cig]: 'Z123' });
  ok(admin.call('documents.save', { id: o, type: 'order', company_id: company, date: '2026-07-02', items: riga, custom: { [validita]: '2026-08-01' } }));
  assert.equal(ok(admin.call('documents.get', { id: o })).custom, null);

  // Eliminando una causale spariscono anche i suoi campi
  ok(admin.call('doctypes.save', { name: 'Offerta', plural: 'Offerte', prefix: 'OFF', model: 'quote', section_id: 1 }));
  const off = ok(admin.call('config.get')).docTypes.find((t) => t.name === 'Offerta').code;
  const fo = ok(admin.call('fields.save', { entity: 'documents', doc_type: off, label: 'Nota offerta', kind: 'text' })).id;
  ok(admin.call('doctypes.delete', { code: off }));
  assert.equal(ok(admin.call('config.get')).fields.some((f) => f.id === fo), false);
  assert.deepEqual(errors, []);
});
