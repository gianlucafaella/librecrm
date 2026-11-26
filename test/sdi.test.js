'use strict';
// Fase 7 (blocco J): invio allo SdI tramite Aruba e OpenAPI (server finti con le risposte documentate).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');
const sdi = require('../server/sdi');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };

function seed() {
  const db = openDatabase(':memory:');
  const errors = [];
  const mk = () => createApi(db, { onError: (n, e) => errors.push([n, e]) });
  const admin = mk();
  const en = ok(admin.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(admin.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  ok(admin.call('settings.save', { company_name: 'Demo Srl', company_vat: 'IT 09876543210', company_address: 'Via Verdi 2', company_zip: '10100', company_city: 'Torino', company_province: 'TO', default_vat: 22, quote_validity_days: 30 }));
  const cliente = ok(admin.call('companies.save', { name: 'Rossi Srl', vat_number: '01234567890', address: 'Via Roma 1', zip: '20100', city: 'Milano', province: 'MI', sdi_code: 'ABC1234' })).id;
  const q = ok(admin.call('documents.save', { type: 'quote', company_id: cliente, date: '2026-05-01', items: [{ description: 'Consulenza', quantity: 1, unit_price: 100, vat_rate: 22 }] })).id;
  const ft = ok(admin.call('documents.convert', { id: ok(admin.call('documents.convert', { id: q })).id })).id;
  return { db, admin, ft, errors };
}

// Server finto: risponde come Aruba (auth + ws) o OpenAPI, registra le richieste.
function fake(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body: b }); const [st, body] = handler(req, b); res.statusCode = st; res.end(typeof body === 'string' ? body : JSON.stringify(body)); });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` })));
}

test('Aruba: login, invio con IdTrasmittente Aruba, stato, fatture passive, credenziali mai restituite', async () => {
  const { admin, ft, errors } = seed();
  let status = 'Inviata';
  const xmlIn = '<FatturaElettronica>passiva</FatturaElettronica>';
  const f = await fake((req, b) => {
    if (req.url === '/auth/signin') return /password=segreta/.test(b) ? [200, { access_token: 'TK', expires_in: 1800 }] : [400, { error: 'invalid_grant' }];
    if (req.headers.authorization !== 'Bearer TK') return [401, {}];
    if (req.url === '/services/invoice/upload') return [200, { errorCode: '0000', errorDescription: 'Operazione effettuata', uploadFileName: 'IT01879020517_abc.xml.p7m' }];
    if (req.url.startsWith('/services/invoice/out/getByFilename')) return [200, { invoices: [{ status, statusDescription: null }] }];
    if (req.url.startsWith('/services/invoice/in/findByUsername')) return [200, { content: [{ filename: 'IT111_1.xml', sender: { description: 'Fornitore Spa', vatCode: '111' }, invoices: [{ number: '7', invoiceDate: '2026-05-02T00:00:00' }] }] }];
    if (req.url.startsWith('/services/invoice/in/getByFilename')) return [200, { file: Buffer.from(xmlIn).toString('base64') }];
    return [404, {}];
  });
  sdi.BASES.aruba.test = { auth: f.url, ws: f.url };
  try {
    ko(await admin.call('sdi.send', { id: ft }), /Nessun intermediario/);
    ok(admin.call('sdi.save', { provider: 'aruba', username: 'api_user', password: 'segreta' }));
    assert.deepEqual(ok(admin.call('sdi.get')), { provider: 'aruba', env: 'test', username: 'api_user', configured: true });
    const s = ok(await admin.call('sdi.send', { id: ft }));
    assert.equal(s.ref, 'IT01879020517_abc.xml.p7m');
    const up = f.seen.find((x) => x.url === '/services/invoice/upload');
    const sent = Buffer.from(JSON.parse(up.body).dataFile, 'base64').toString('utf8');
    assert.match(sent, /<IdTrasmittente><IdPaese>IT<\/IdPaese><IdCodice>01879020517<\/IdCodice><\/IdTrasmittente>/);
    assert.match(sent, /<CedentePrestatore>[\s\S]*09876543210/); // il cedente resta l'azienda
    ko(await admin.call('sdi.send', { id: ft }), /già inviata/);
    status = 'Consegnata';
    assert.deepEqual(ok(await admin.call('sdi.refresh', { id: ft })), { status: 'delivered', message: 'Consegnata', ok: true });
    assert.equal(ok(admin.call('documents.get', { id: ft })).sdi_status, 'delivered');
    assert.equal(f.seen.filter((x) => x.url === '/auth/signin').length, 1); // token riusato
    assert.deepEqual(ok(await admin.call('sdi.sync', {})), { found: 1, added: 1 });
    assert.deepEqual(ok(await admin.call('sdi.sync', {})), { found: 1, added: 0 }); // niente doppioni
    const inbox = ok(admin.call('sdi.inbox'));
    assert.equal(inbox[0].sender_name, 'Fornitore Spa');
    assert.equal(ok(admin.call('sdi.inboxXml', { id: inbox[0].id })).xml, xmlIn);
    // Password sbagliata: errore leggibile.
    ok(admin.call('sdi.save', { provider: 'aruba', username: 'api_user', password: 'sbagliata' }));
    ko(await admin.call('sdi.refresh', { id: ft }), /Intermediario: errore 400 \(|credenziali/);
  } finally { f.srv.close(); }
  assert.deepEqual(errors, []);
});

test('OpenAPI: invio XML, stato da marking, scarto e nuovo invio, errori', async () => {
  const { admin, ft } = seed();
  let marking = 'rejected';
  const f = await fake((req) => {
    if (req.headers.authorization !== 'Bearer tok-123') return [401, {}];
    if (req.method === 'POST' && req.url === '/invoices') return req.headers['content-type'] === 'application/xml' ? [200, { data: { uuid: `u-${Date.now()}` }, success: true }] : [415, {}];
    if (req.url.startsWith('/invoices/')) return [200, { data: { marking }, success: true }];
    if (req.url.startsWith('/invoices?type=1')) return [200, { data: [], success: true }];
    return [404, {}];
  });
  sdi.BASES.openapi.test = f.url;
  try {
    ok(admin.call('sdi.save', { provider: 'openapi', token: 'tok-123' }));
    assert.equal(ok(admin.call('sdi.get')).configured, true);
    const s = ok(await admin.call('sdi.send', { id: ft }));
    assert.match(s.ref, /^u-/);
    assert.match(f.seen[0].body, /<FormatoTrasmissione>FPR12<\/FormatoTrasmissione>/);
    assert.equal(ok(await admin.call('sdi.refresh', { id: ft })).status, 'rejected');
    ok(await admin.call('sdi.send', { id: ft })); // scartata: si può correggere e reinviare
    marking = 'DELIVERED';
    assert.equal(ok(await admin.call('sdi.refresh', { id: ft })).status, 'delivered');
    assert.deepEqual(ok(await admin.call('sdi.sync', { days: 7 })), { found: 0, added: 0 });
    ok(admin.call('sdi.save', { provider: 'openapi', token: 'altro' }));
    ko(await admin.call('sdi.refresh', { id: ft }), /credenziali non valide/);
  } finally { f.srv.close(); }
  ok(admin.call('sdi.save', { provider: 'openapi', env: 'test' })); // token mantenuto se non reinserito
  ko(admin.call('sdi.save', { provider: 'aruba' }), /Utente API/);
});
