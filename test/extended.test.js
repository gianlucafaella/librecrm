'use strict';
// Funzioni estese: aree disattivabili, chiavi API e webhook, modelli di report PDF.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const totp = require('../server/totp');

const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const ko = (r, re) => { assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r.error; };

function seed() {
  const db = openDatabase(':memory:');
  const api = createApi(db);
  const en = ok(api.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' }));
  ok(api.call('auth.enroll2fa', { code: totp.codeAt(en.secret.replace(/\s/g, ''), totp.currentStep()) }));
  ok(api.call('users.save', { username: 'mario', full_name: 'Mario', password: 'Mario2026', role: 'sales' }));
  const session = { userId: null, channel: 'desktop' };
  const m = (method, payload) => api.call(method, payload, session);
  ok(m('auth.login', { username: 'mario', password: 'Mario2026' }));
  return { db, api, admin: (method, payload) => api.call(method, payload), m };
}

test('aree: disattivate per tutti (anche admin), dati conservati, riattivabili', () => {
  const { admin, m } = seed();
  const areas = ok(admin('areas.list'));
  assert.ok(areas.find((a) => a.id === 'opportunities' && !a.disabled));
  assert.ok(areas.find((a) => a.id === 'companies').required);
  const cliente = ok(admin('companies.save', { name: 'Rossi Srl' })).id;
  ok(m('opportunities.save', { title: 'Impianto', company_id: cliente, amount: 1000, stage: 'prospect' }));

  ok(admin('areas.save', { disabled: ['opportunities', 'pos'] }));
  ko(m('opportunities.list'), /permessi/);
  ko(admin('opportunities.list'), /permessi/);
  const st = ok(m('auth.status'));
  assert.equal(st.permissions.opportunities.view, false);
  assert.equal(st.permissions.companies.view, true);
  assert.equal(ok(admin('auth.status')).permissions.pos.view, false);
  ok(m('companies.list'));

  ko(admin('areas.save', { disabled: ['companies'] }), /Aziende/);
  ko(admin('areas.save', { disabled: ['inesistente'] }), /sconosciuta/);
  ko(m('areas.save', { disabled: [] }), /amministratori|server/);

  ok(admin('areas.save', { disabled: [] }));
  assert.equal(ok(m('opportunities.list')).length, 1);
});

// Richiesta HTTPS al server (certificato autofirmato del server di prova).
function req(port, method, path, { token, body, headers = {} } = {}) {
  const https = require('https');
  const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
  return new Promise((ok, ko) => {
    const r = https.request({ host: '127.0.0.1', port, method, path, rejectUnauthorized: false,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* vuoto */ } ok({ status: res.statusCode, body: j }); });
    });
    r.on('error', ko);
    r.end(data);
  });
}

test('API REST: chiave con aree consentite, limiti, IP, revoca, OpenAPI', async () => {
  const { db, api, admin } = seed();
  const { createNetServer, ensureTls } = require('../server/net');
  const net = createNetServer({ api, db, tls: ensureTls(db) });
  const PORT = 19000 + Math.floor(Math.random() * 1000);
  await net.start(PORT, '127.0.0.1');
  try {
    ko(admin('apikeys.create', { name: 'ERP', ip_allow: 'non-un-ip' }), /IP ammessi/);
    const scopes = { companies: { view: true, create: true, edit: true }, opportunities: { view: true, all: true } };
    const { id, token } = ok(admin('apikeys.create', { name: 'ERP', scopes, rate_limit: 30 }));
    assert.match(token, /^lcrm_[a-f0-9]{8}_[a-f0-9]{48}$/);
    assert.ok(!JSON.stringify(ok(admin('apikeys.list'))).includes(token.split('_')[2]), 'il segreto non viene più mostrato');

    assert.equal((await req(PORT, 'GET', '/api/v1/companies')).status, 401);
    assert.equal((await req(PORT, 'GET', '/api/v1/companies', { token: token.slice(0, -1) + (token.endsWith('0') ? '1' : '0') })).status, 401);
    const created = await req(PORT, 'POST', '/api/v1/companies', { token, body: { name: 'Da ERP Srl', city: 'Torino' } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const cid = created.body.data.id;
    assert.equal((await req(PORT, 'GET', `/api/v1/companies/${cid}`, { token })).body.data.name, 'Da ERP Srl');
    assert.equal((await req(PORT, 'PUT', `/api/v1/companies/${cid}`, { token, body: { name: 'Da ERP Spa', city: 'Torino' } })).status, 200);
    assert.ok((await req(PORT, 'GET', '/api/v1/companies', { token })).body.data.some((c) => c.name === 'Da ERP Spa'));
    assert.equal((await req(PORT, 'DELETE', `/api/v1/companies/${cid}`, { token })).status, 403, 'eliminazione non concessa');
    assert.equal((await req(PORT, 'GET', '/api/v1/products', { token })).status, 403, 'area non concessa');
    assert.equal((await req(PORT, 'POST', '/api/v1/call/users.save', { token, body: { username: 'x' } })).status, 404, 'funzioni di amministrazione escluse');
    assert.equal((await req(PORT, 'POST', '/api/v1/call/auth.status', { token, body: {} })).status, 404);
    assert.equal((await req(PORT, 'GET', '/api/v1/opportunities', { token })).status, 200);
    assert.equal((await req(PORT, 'POST', '/api/v1/companies', { token, body: '[1]' })).status, 400);

    // Area spenta: anche la chiave non la vede
    ok(admin('areas.save', { disabled: ['opportunities'] }));
    assert.equal((await req(PORT, 'GET', '/api/v1/opportunities', { token })).status, 403);
    ok(admin('areas.save', { disabled: [] }));

    const spec = (await req(PORT, 'GET', '/api/v1/openapi.json')).body;
    assert.equal(spec.openapi, '3.0.3');
    assert.ok(spec.paths['/api/v1/companies'].post && spec.paths['/api/v1/companies/{id}'].get);
    assert.ok(!Object.keys(spec.paths).some((p) => /users|auth\.|apikeys/.test(p)));

    // IP non ammesso, poi limite di richieste
    ok(admin('apikeys.update', { id, name: 'ERP', scopes, ip_allow: '10.0.0.0/8', rate_limit: 30 }));
    assert.equal((await req(PORT, 'GET', '/api/v1/companies', { token })).status, 403);
    ok(admin('apikeys.update', { id, name: 'ERP', scopes, ip_allow: '127.0.0.1, 192.168.0.0/16', rate_limit: 3 }));
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await req(PORT, 'GET', '/api/v1/companies', { token })).status);
    assert.ok(codes.includes(429), codes.join(','));

    const log = ok(admin('apikeys.log', { key_id: id }));
    assert.ok(log.length >= 10 && log.some((l) => l.status === 429));
    ok(admin('apikeys.update', { id, name: 'ERP', scopes, active: false }));
    assert.match((await req(PORT, 'GET', '/api/v1/companies', { token })).body.error, /revocata/);
    ok(admin('apikeys.delete', { id }));
    assert.equal(ok(admin('apikeys.list')).length, 0);
  } finally { await net.stop(); }
});

test('webhook: eventi in coda, firma HMAC, nuovi tentativi, prova', async () => {
  const http = require('http');
  const crypto = require('crypto');
  const wh = require('../server/webhooks');
  const { db, admin, m } = seed();
  const got = [];
  let fail = true;
  const srv = http.createServer((rq, rs) => {
    let s = '';
    rq.on('data', (c) => { s += c; });
    rq.on('end', () => { got.push({ headers: rq.headers, body: s }); rs.writeHead(fail ? 500 : 204); rs.end(); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/hook`;
  try {
    const events = ok(admin('webhooks.events'));
    assert.ok(events.includes('companies.created') && events.includes('documents.deleted') && events.includes('opportunities.updated'));
    ko(admin('webhooks.save', { name: 'X', url: 'ftp://x', events: ['companies.created'] }), /https/);
    ko(admin('webhooks.save', { name: 'X', url, events: ['nessuno.creato'] }), /sconosciuto/);
    const { id, secret } = ok(admin('webhooks.save', { name: 'Gestionale', url, events: ['companies.created', 'opportunities.updated'] }));
    assert.match(secret, /^[a-f0-9]{48}$/);

    const cid = ok(m('companies.save', { name: 'Evento Srl' })).id;
    ok(m('companies.save', { id: cid, name: 'Evento Srl 2' })); // companies.updated: non sottoscritto
    ko(m('companies.save', { name: '' })); // errore: nessun evento
    assert.equal(db.prepare('SELECT COUNT(*) n FROM webhook_deliveries').get().n, 1);

    assert.equal(await wh.tick(db), 1);
    assert.equal(got.length, 1);
    const body = JSON.parse(got[0].body);
    assert.equal(body.event, 'companies.created');
    assert.equal(body.id, cid);
    assert.equal(got[0].headers['x-librecrm-event'], 'companies.created');
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(got[0].body).digest('hex');
    assert.equal(got[0].headers['x-librecrm-signature'], expected);
    let d = ok(admin('webhooks.deliveries'))[0];
    assert.equal(d.status, 'pending');
    assert.equal(d.response_code, 500);
    assert.equal(await wh.tick(db), 0, 'nuovo tentativo solo dopo l\'attesa');

    // Destinatario di nuovo raggiungibile: tentativo successivo riuscito
    fail = false;
    db.prepare('UPDATE webhook_deliveries SET next_at=0').run();
    await wh.tick(db);
    d = ok(admin('webhooks.deliveries'))[0];
    assert.equal(d.status, 'ok');
    assert.equal(d.attempts, 2);

    // Dopo tutti i tentativi la consegna risulta fallita; "Riprova" la rimette in coda
    fail = true;
    ok(admin('webhooks.test', { id }));
    for (let i = 0; i <= wh.BACKOFF_MS.length; i++) { db.prepare("UPDATE webhook_deliveries SET next_at=0 WHERE status='pending'").run(); await wh.tick(db); }
    const ping = ok(admin('webhooks.deliveries')).find((x) => x.event === 'ping');
    assert.equal(ping.status, 'failed');
    assert.equal(ok(admin('webhooks.list'))[0].failed, 1);
    ok(admin('webhooks.retry', { id: ping.id }));
    fail = false;
    await wh.tick(db);
    assert.equal(ok(admin('webhooks.deliveries')).find((x) => x.id === ping.id).status, 'ok');

    ok(admin('webhooks.save', { id, name: 'Gestionale', url, events: ['companies.created'], active: false }));
    ok(m('companies.save', { name: 'Webhook spento' }));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM webhook_deliveries WHERE status='pending'").get().n, 0);
    ok(admin('webhooks.delete', { id }));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM webhook_deliveries').get().n, 0);
  } finally { srv.close(); }
});

test('modelli di stampa: salvataggio, validazione, collegamento alla causale, PDF', () => {
  const { admin, m } = seed();
  const meta = ok(admin('reports.meta'));
  assert.ok(meta.areas.some((a) => a.id === 'invoice') && meta.fields.some((f) => f.key === 'customer.name'));
  ko(admin('reports.save', { name: 'X', area: 'inesistente', layout: meta.defaultLayout }), /documento/);
  ko(admin('reports.save', { name: 'X', area: 'quote', layout: { blocks: [{ type: 'script' }] } }), /sconosciuto/);
  ko(admin('reports.save', { name: 'X', area: 'quote', layout: 'non json' }), /non valido/);
  ko(m('reports.list'), /amministratori|server/);

  const layout = { blocks: [
    { type: 'text', x: 10, y: 10, w: 100, h: 10, text: 'OFFERTA {{doc.number}} per {{customer.name}} <b>', size: 99, color: 'red' },
    { type: 'items', x: 10, y: 40, w: 190, h: 10, columns: ['description', 'total', 'boh'] },
    { type: 'totals', x: 130, y: 55, w: 70, h: 18 },
  ] };
  const { id } = ok(admin('reports.save', { name: 'Offerta', area: 'quote', layout, is_default: true }));
  const saved = ok(admin('reports.get', { id }));
  assert.equal(saved.layout.blocks[0].size, 48, 'dimensione limitata');
  assert.equal(saved.layout.blocks[0].color, '#1e293b', 'colore non valido scartato');
  assert.deepEqual(saved.layout.blocks[1].columns, ['description', 'total']);
  assert.match(ok(admin('reports.preview', { layout })).html, /Cliente di esempio Srl/);

  const cliente = ok(admin('companies.save', { name: 'Bianchi & C.' })).id;
  const items = [{ description: 'Pompa', quantity: 2, unit_price: 50, discount: 0, vat_rate: 22 }];
  const q = ok(admin('documents.save', { type: 'quote', company_id: cliente, date: '2026-12-01', items }));
  const html = ok(admin('documents.html', { id: q.id })).html;
  assert.match(html, /OFFERTA PRV/);
  assert.match(html, /Bianchi &amp; C\./);
  assert.ok(html.includes('&lt;b&gt;') && !html.includes('<b>'), 'testo sempre escapato');
  assert.ok(!/Q\.tà/.test(html), 'solo le colonne scelte');

  // Senza modello predefinito: documento standard
  ok(admin('reports.save', { id, name: 'Offerta', area: 'quote', layout, is_default: false }));
  assert.ok(!/OFFERTA/.test(ok(admin('documents.html', { id: q.id })).html));
  // Modello per tutti i documenti; quello della causale ha la precedenza
  const all = ok(admin('reports.save', { name: 'Generico', area: '*', layout: { blocks: [{ type: 'text', x: 0, y: 0, w: 50, h: 5, text: 'GENERICO' }] }, is_default: true })).id;
  assert.match(ok(admin('documents.html', { id: q.id })).html, /GENERICO/);
  ok(admin('reports.save', { id, name: 'Offerta', area: 'quote', layout, is_default: true }));
  assert.match(ok(admin('documents.html', { id: q.id })).html, /OFFERTA/);
  ok(admin('reports.delete', { id: all }));
  assert.equal(ok(admin('reports.list')).length, 1);
});
