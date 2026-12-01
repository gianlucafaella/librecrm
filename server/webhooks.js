'use strict';
// Webhook in uscita: ogni modifica riuscita (salvataggio, eliminazione, cambio di stato) diventa un evento
// "<area>.created|updated|deleted". Le consegne sono in coda nel database (tabella webhook_deliveries), firmate
// con HMAC-SHA256 e ritentate con attese crescenti se il destinatario non risponde con 2xx.
const http = require('http');
const https = require('https');
const crypto = require('crypto');

// Metodi che si possono chiamare con una chiave API: quelli legati ai permessi di un'area, più due letture.
const API_SELF = ['config.get', 'dashboard.summary'];
const apiAllowed = (name, m) => !m.admin && !m.public && (!!m.perm || API_SELF.includes(name));

const CREATE_VERBS = ['convert', 'fromOpportunity', 'sell'];
const UPDATE_VERBS = ['setStage', 'setStatus', 'setPaid', 'receive', 'addPhoto', 'adjust', 'transfer', 'move', 'void', 'setLocation', 'picked'];
const RESOURCE_ALIAS = { accounting: 'documents', terminal: 'stock', pos: 'receipts' };

// Nome dell'evento per un metodo (null = nessun evento).
function eventFor(name, m, p) {
  if (!m.perm) return null;
  const [res, verb] = name.split('.');
  const r = RESOURCE_ALIAS[res] || (['fromOpportunity', 'convert'].includes(verb) ? 'documents' : res);
  if (verb === 'save') return `${r}.${p && p.id ? 'updated' : 'created'}`;
  if (verb === 'delete') return `${r}.deleted`;
  if (CREATE_VERBS.includes(verb)) return `${r}.created`;
  if (UPDATE_VERBS.includes(verb)) return `${r}.updated`;
  return null;
}

// Eventi disponibili, ricavati dai metodi registrati (per l'interfaccia di configurazione).
function eventList(describe) {
  const set = new Set();
  for (const m of describe()) {
    const ev = eventFor(m.name, m, {});
    if (!ev) continue;
    const r = ev.split('.')[0];
    if (/\.(save)$/.test(m.name)) { set.add(`${r}.created`); set.add(`${r}.updated`); } else set.add(ev);
  }
  return [...set].sort();
}

function enqueue(db, name, m, p, data) {
  const event = eventFor(name, m, p);
  if (!event) return;
  const hooks = db.prepare('SELECT id, events FROM webhooks WHERE active=1').all()
    .filter((h) => { try { const e = JSON.parse(h.events); return e.includes('*') || e.includes(event); } catch { return false; } });
  if (!hooks.length) return;
  const id = data && typeof data === 'object' && data.id != null ? data.id : p && p.id != null ? p.id : null;
  const payload = JSON.stringify({ event, method: name, id, at: new Date().toISOString() });
  const ins = db.prepare('INSERT INTO webhook_deliveries (webhook_id, event, payload, next_at) VALUES (?,?,?,?)');
  for (const h of hooks) ins.run(h.id, event, payload, 0);
}

const sign = (secret, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

// Attese dopo ogni tentativo fallito: 1 min, 5 min, 30 min, 2 h, 6 h, poi la consegna resta "failed".
const BACKOFF_MS = [60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3, 6 * 3600e3];
const TIMEOUT_MS = 10000;

function post(url, body, headers) {
  return new Promise((ok) => {
    let u;
    try { u = new URL(url); } catch { return ok({ error: 'Indirizzo non valido' }); }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) return ok({ error: 'Protocollo non ammesso' });
    const req = lib.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'LibreCRM-Webhook', ...headers }, timeout: TIMEOUT_MS }, (res) => {
      res.resume();
      res.on('end', () => ok({ code: res.statusCode }));
    });
    req.on('timeout', () => req.destroy(new Error('Tempo scaduto')));
    req.on('error', (e) => ok({ error: e.message }));
    req.end(body);
  });
}

async function deliver(db, d) {
  const h = db.prepare('SELECT * FROM webhooks WHERE id=?').get(d.webhook_id);
  if (!h) return;
  const r = await post(h.url, d.payload, { 'X-LibreCRM-Event': d.event, 'X-LibreCRM-Delivery': String(d.id), 'X-LibreCRM-Signature': sign(h.secret, d.payload) });
  const attempts = d.attempts + 1;
  if (r.code >= 200 && r.code < 300) {
    db.prepare("UPDATE webhook_deliveries SET status='ok', attempts=?, response_code=?, error=NULL, delivered_at=CURRENT_TIMESTAMP WHERE id=?").run(attempts, r.code, d.id);
  } else {
    const failed = attempts > BACKOFF_MS.length;
    db.prepare('UPDATE webhook_deliveries SET status=?, attempts=?, response_code=?, error=?, next_at=? WHERE id=?')
      .run(failed ? 'failed' : 'pending', attempts, r.code || null, r.error || `Risposta HTTP ${r.code}`, failed ? 0 : Date.now() + BACKOFF_MS[attempts - 1], d.id);
  }
}

// Una passata della coda (anche dai test). Restituisce il numero di consegne tentate.
async function tick(db) {
  const due = db.prepare("SELECT * FROM webhook_deliveries WHERE status='pending' AND next_at<=? ORDER BY id LIMIT 20").all(Date.now());
  for (const d of due) await deliver(db, d);
  // registro: si tengono gli ultimi 30 giorni
  db.prepare("DELETE FROM webhook_deliveries WHERE status<>'pending' AND created_at < ?").run(new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 19).replace('T', ' '));
  return due.length;
}

function startWorker(db, { onError = () => {}, intervalMs = 5000 } = {}) {
  let busy = false;
  const t = setInterval(() => {
    if (busy) return;
    busy = true;
    tick(db).catch((e) => onError('webhooks', e)).finally(() => { busy = false; });
  }, intervalMs);
  t.unref();
  return { stop: () => clearInterval(t) };
}

module.exports = { apiAllowed, eventFor, eventList, enqueue, tick, startWorker, sign, BACKOFF_MS };
