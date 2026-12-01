'use strict';
// Fase 7 (blocco F): import da Excel/CSV in un'unica transazione e viste delle tabelle decise dall'amministratore.
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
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
  return { db, admin, mario, errors };
}

test('import: verifica senza salvare, rifiuto in blocco con errori, poi importazione', () => {
  const { admin, errors } = seed();
  ok(admin.call('companies.save', { name: 'Rossi Srl' }));
  const prio = ok(admin.call('fields.save', { entity: 'contacts', label: 'Priorità', kind: 'select', options: ['Alta', 'Bassa'] }));
  const rows = [
    { first_name: 'Luca', last_name: 'Bianchi', company: 'rossi srl', email: 'luca@rossi.it', [`custom.${prio.id ?? prio}`]: 'Alta' },
    { first_name: 'Sara', last_name: 'Verdi' },
  ];
  // Verifica: tutto valido ma niente salvato.
  let r = ok(admin.call('import.run', { entity: 'contacts', rows, commit: false }));
  assert.deepEqual([r.errorCount, r.imported], [0, 0]);
  assert.equal(ok(admin.call('contacts.list')).length, 0);
  // Una riga non valida (azienda inesistente, nome mancante): nessuna riga salvata, errori con il numero di riga del file.
  r = ok(admin.call('import.run', { entity: 'contacts', rows: [...rows, { first_name: 'X', last_name: 'Y', company: 'Nessuna' }, { last_name: 'Z' }], commit: true }));
  assert.equal(r.errorCount, 2);
  assert.deepEqual(r.errors.map((e) => e.row), [4, 5]);
  assert.match(r.errors[0].error, /Azienda "Nessuna" non trovata/);
  assert.match(r.errors[1].error, /Nome è obbligatorio/);
  assert.equal(ok(admin.call('contacts.list')).length, 0);
  // Importazione vera.
  r = ok(admin.call('import.run', { entity: 'contacts', rows, commit: true }));
  assert.equal(r.imported, 2);
  const list = ok(admin.call('contacts.list'));
  assert.equal(list.length, 2);
  const luca = list.find((c) => c.first_name === 'Luca');
  assert.equal(luca.company_name, 'Rossi Srl');
  assert.equal(JSON.parse(luca.custom)[prio.id ?? prio], 'Alta');
  assert.deepEqual(errors, []);
});

test('import articoli: codici duplicati nel file rifiutati, numeri e tipi convertiti', () => {
  const { admin } = seed();
  const r = ok(admin.call('import.run', { entity: 'products', commit: true, rows: [
    { code: 'A1', name: 'Vite', price: 0.5, kind: 'stock' }, { code: 'S1', name: 'Assistenza', kind: 'service', price: '45.00' }, { code: 'a1', name: 'Doppione' }] }));
  assert.equal(r.errorCount, 1);
  assert.match(r.errors[0].error, /Codice articolo già usato/);
  ok(admin.call('import.run', { entity: 'products', commit: true, rows: [{ code: 'A1', name: 'Vite', price: 0.5 }, { code: 'S1', name: 'Assistenza', kind: 'service', price: '45.00' }] }));
  const p = ok(admin.call('products.list'));
  assert.deepEqual(p.map((x) => [x.code, x.kind, x.price, x.unit]), [['A1', 'stock', 0.5, 'pz'], ['S1', 'service', 45, 'h']]);
});

test('import: permessi e limiti', () => {
  const { admin, mario } = seed();
  ko(mario.call('import.run', { entity: 'products', rows: [{ code: 'X', name: 'X' }], commit: true }), /permessi/);
  ko(admin.call('import.run', { entity: 'users', rows: [{}] }), /Sezione/);
  ko(admin.call('import.run', { entity: 'companies', rows: [] }), /non contiene righe/);
  // Le opportunità importate da un utente sono sue, anche se il file indica altro.
  ok(admin.call('companies.save', { name: 'Beta Spa' }));
  ok(mario.call('import.run', { entity: 'opportunities', commit: true, rows: [{ title: 'Rinnovo', company: 'Beta Spa', stage: 'proposal', amount: '1200.50', owner_id: 1 }] })).imported === 1 || assert.fail('import opportunità');
  const o = ok(mario.call('opportunities.list'))[0];
  assert.equal(o.owner_name, 'Mario');
});

test('viste: solo amministratore, valgono per tutti tramite config.get', () => {
  const { admin, mario } = seed();
  ko(mario.call('views.save', { table: 'companies', columns: ['name'] }), /amministratori/);
  ko(admin.call('views.save', { table: 'companies', columns: [] }), /almeno una colonna/);
  ok(admin.call('views.save', { table: 'companies', columns: ['city', 'name'], sort: { key: 'city', dir: 'desc' } }));
  assert.deepEqual(ok(mario.call('config.get')).views.companies, { columns: ['city', 'name'], sort: { key: 'city', dir: 'desc' } });
  ok(admin.call('views.save', { table: 'companies', reset: true }));
  assert.deepEqual(ok(mario.call('config.get')).views, {});
});

test('export .xlsx riletto: stessi valori, numeri come numeri', async () => {
  // Stesse chiamate ExcelJS di src/xlsx.js (downloadXlsx/readSheet), senza il browser.
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('LibreCRM');
  const data = [['Codice', 'Prezzo'], ['A1', 0.5], ['S1', 45]];
  data.forEach((r) => ws.addRow(r));
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await wb.xlsx.writeBuffer());
  const out = [];
  back.worksheets[0].eachRow((r) => out.push([r.getCell(1).value, r.getCell(2).value]));
  assert.deepEqual(out, data);
});

test('export .xlsx riletto: tipi delle celle e formattazione condizionale (uuid di ExcelJS)', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('LibreCRM');
  const day = new Date(Date.UTC(2026, 11, 1));
  const row = ['Testo àè', 12.75, -3, 0, true, day, { formula: 'B1*2', result: 25.5 }, { text: 'Sito', hyperlink: 'https://example.org' }];
  ws.addRow(row);
  // Le barre dei dati sono regole "estese": ExcelJS genera il loro identificativo con uuid.v4().
  ws.addConditionalFormatting({ ref: 'B1:B1', rules: [{ type: 'dataBar', cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF638EC6' } }] });
  const buf = await wb.xlsx.writeBuffer();
  const sheetXml = await (await JSZip.loadAsync(buf)).file('xl/worksheets/sheet1.xml').async('string');
  assert.match(sheetXml, /<x14:id>\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}<\/x14:id>/, 'identificativo v4 della regola');
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf);
  const r = back.worksheets[0].getRow(1);
  const vals = row.map((_, i) => r.getCell(i + 1).value);
  assert.deepEqual(vals, row);
  assert.deepEqual(vals.slice(0, 6).map((x) => typeof x), ['string', 'number', 'number', 'number', 'boolean', 'object']);
  assert.ok(vals[5] instanceof Date);
  assert.equal(back.worksheets[0].conditionalFormattings[0].rules[0].type, 'dataBar');
});
