'use strict';
// API REST per i software aziendali, sulla stessa porta HTTPS dei client (/api/v1/...).
// Autenticazione: "Authorization: Bearer lcrm_<prefisso>_<segreto>" (chiave creata dall'amministratore).
// Ogni chiave ha aree e azioni consentite, IP ammessi, limite di richieste al minuto e scadenza facoltativa.
//
//   GET    /api/v1/<area>          → <area>.list   (parametri della query come filtri)
//   GET    /api/v1/<area>/<id>     → <area>.get
//   POST   /api/v1/<area>          → <area>.save   (nuovo)
//   PUT    /api/v1/<area>/<id>     → <area>.save   (modifica; anche PATCH)
//   DELETE /api/v1/<area>/<id>     → <area>.delete
//   POST   /api/v1/call/<metodo>   → qualsiasi metodo consentito (es. documents.convert)
//   GET    /api/v1/openapi.json    → descrizione OpenAPI 3 (senza chiave)
const crypto = require('crypto');
const { apiAllowed } = require('./webhooks');

const MAX_BODY = 16 * 1024 * 1024;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function newKey() {
  const prefix = crypto.randomBytes(4).toString('hex');
  const secret = crypto.randomBytes(24).toString('hex');
  const token = `lcrm_${prefix}_${secret}`;
  return { prefix, token, hash: sha256(token) };
}

// IP singoli o reti IPv4 in notazione CIDR (es. 192.168.1.0/24), separati da virgole.
function ipAllowed(list, ip) {
  if (!list || !String(list).trim()) return true;
  const addr = String(ip || '').replace(/^::ffff:/, '');
  const toInt = (a) => a.split('.').reduce((n, x) => (n << 8) + Number(x), 0) >>> 0;
  return String(list).split(/[\s,;]+/).filter(Boolean).some((rule) => {
    if (!rule.includes('/')) return rule === addr;
    const [net, bits] = rule.split('/');
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(addr) || !/^\d+\.\d+\.\d+\.\d+$/.test(net)) return false;
    const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return (toInt(addr) & mask) === (toInt(net) & mask);
  });
}

function createRestApi({ api, db, onError = () => {} }) {
  const hits = new Map(); // id chiave → istanti delle richieste dell'ultimo minuto
  const lastUse = new Map();
  const keyByPrefix = db.prepare('SELECT * FROM api_keys WHERE prefix=?');
  const logCall = db.prepare('INSERT INTO api_log (key_id, method, route, status, ip, ms) VALUES (?,?,?,?,?,?)');
  let calls = 0;
  let names = null;
  const has = (n) => (names || (names = new Set(api.describe().map((m) => m.name)))).has(n);

  function send(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  }

  // Chiave → { key, error, status }
  function authenticate(req, ip) {
    const m = /^Bearer (lcrm_([a-f0-9]{8})_[a-f0-9]{48})$/.exec(req.headers.authorization || '');
    if (!m) return { status: 401, error: 'Chiave API mancante o non valida' };
    const key = keyByPrefix.get(m[2]);
    const a = key ? Buffer.from(key.key_hash, 'hex') : Buffer.alloc(32);
    const b = Buffer.from(sha256(m[1]), 'hex');
    if (!key || !crypto.timingSafeEqual(a, b)) return { status: 401, error: 'Chiave API mancante o non valida' };
    if (!key.active) return { status: 401, error: 'Chiave API revocata', keyId: key.id };
    if (key.expires_at && key.expires_at < new Date().toISOString().slice(0, 10)) return { status: 401, error: 'Chiave API scaduta', keyId: key.id };
    if (!ipAllowed(key.ip_allow, ip)) return { status: 403, error: 'Indirizzo IP non ammesso per questa chiave', keyId: key.id };
    const now = Date.now();
    const list = (hits.get(key.id) || []).filter((t) => now - t < 60000);
    if (list.length >= key.rate_limit) { hits.set(key.id, list); return { status: 429, error: 'Troppe richieste: riprova tra un minuto', keyId: key.id }; }
    list.push(now);
    hits.set(key.id, list);
    if (now - (lastUse.get(key.id) || 0) > 60000) { lastUse.set(key.id, now); db.prepare('UPDATE api_keys SET last_used_at=CURRENT_TIMESTAMP WHERE id=?').run(key.id); }
    return { key };
  }

  // Utente "virtuale" della chiave: permessi = aree della chiave; i record creati risultano dell'amministratore che l'ha creata.
  const apiUser = (key) => ({
    id: key.created_by, username: `api:${key.prefix}`, full_name: `API ${key.name}`, role: 'sales', active: 1,
    permissions: JSON.stringify({ desktop: JSON.parse(key.scopes || '{}'), mobile: {} }),
  });

  function route(method, parts, query, body) {
    if (parts[0] === 'call' && parts[1] && method === 'POST') return { name: parts[1], payload: body };
    const [res, id, extra] = parts;
    if (!res || extra || !/^[a-z_]+$/.test(res)) return null;
    if (method === 'GET' && id && !has(`${res}.get`)) return { name: `${res}.list`, payload: query, pick: id }; // dettaglio dall'elenco
    if (method === 'GET') return id ? { name: `${res}.get`, payload: { ...query, id } } : { name: `${res}.list`, payload: query };
    if (method === 'POST' && !id) return { name: `${res}.save`, payload: { ...body, id: undefined } };
    if ((method === 'PUT' || method === 'PATCH') && id) return { name: `${res}.save`, payload: { ...body, id } };
    if (method === 'DELETE' && id) return { name: `${res}.delete`, payload: { id } };
    return null;
  }

  function openapi() {
    const paths = {};
    const methods = api.describe().filter((m) => apiAllowed(m.name, m));
    const names = new Set(methods.map((m) => m.name));
    const resources = [...new Set(methods.map((m) => m.name.split('.')[0]))].sort();
    const op = (summary, extra = {}) => ({ summary, tags: [summary.split(' ')[0]], responses: { 200: { description: '{ ok: true, data }' }, 400: { description: '{ ok: false, error }' } }, ...extra });
    const body = { requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } };
    const idParam = { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }] };
    for (const r of resources) {
      const coll = {}, item = {};
      if (names.has(`${r}.list`)) coll.get = op(`${r} elenco`);
      if (names.has(`${r}.save`)) { coll.post = op(`${r} nuovo`, body); item.put = op(`${r} modifica`, { ...body, ...idParam }); }
      if (names.has(`${r}.get`) || names.has(`${r}.list`)) item.get = op(`${r} dettaglio`, idParam);
      if (names.has(`${r}.delete`)) item.delete = op(`${r} eliminazione`, idParam);
      if (Object.keys(coll).length) paths[`/api/v1/${r}`] = coll;
      if (Object.keys(item).length) paths[`/api/v1/${r}/{id}`] = item;
    }
    for (const m of methods) paths[`/api/v1/call/${m.name}`] = { post: op(`${m.name.split('.')[0]} ${m.name}`, { ...body, description: m.perm && m.perm !== 'dynamic' ? `Permesso: ${m.perm}` : 'Permesso secondo il tipo di record' }) };
    return {
      openapi: '3.0.3',
      info: { title: 'LibreCRM API', version: require('../package.json').version, description: 'Risposte sempre nel formato { ok, data } oppure { ok: false, error }. Le chiavi si creano in Funzioni estese → API e webhook.' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
      security: [{ bearer: [] }],
      paths,
    };
  }

  // req già con URL che inizia per /api/v1/
  function handle(req, res) {
    const started = Date.now();
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const url = new URL(req.url, 'https://localhost');
    const parts = url.pathname.replace(/^\/api\/v1\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    if (req.method === 'GET' && parts.join('/') === 'openapi.json') return send(res, 200, openapi());
    let keyId = null;
    const done = (status, body) => {
      send(res, status, body);
      try {
        logCall.run(keyId, req.method, url.pathname.slice(0, 200), status, ip, Date.now() - started);
        if (++calls % 500 === 0) { // si tengono le ultime 20.000 chiamate
          const max = db.prepare('SELECT MAX(id) n FROM api_log').get().n || 0;
          db.prepare('DELETE FROM api_log WHERE id <= ?').run(max - 20000);
        }
      } catch (e) { onError('api_log', e); }
    };
    const auth = authenticate(req, ip);
    keyId = auth.keyId || null;
    if (!auth.key) return done(auth.status, { ok: false, error: auth.error });
    keyId = auth.key.id;
    let raw = '', size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else raw += c; });
    req.on('end', async () => {
      try {
        let body = {};
        if (raw.trim()) { try { body = JSON.parse(raw); } catch { return done(400, { ok: false, error: 'JSON non valido' }); } }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return done(400, { ok: false, error: 'Il corpo deve essere un oggetto JSON' });
        const r = route(req.method, parts, Object.fromEntries(url.searchParams), body);
        if (!r) return done(404, { ok: false, error: 'Percorso non trovato' });
        let out = await api.call(r.name, r.payload, { apiUser: apiUser(auth.key), channel: 'api', ip });
        if (out.ok && r.pick) {
          const row = Array.isArray(out.data) ? out.data.find((x) => String(x.id) === String(r.pick)) : null;
          out = row ? { ok: true, data: row } : { ok: false, error: 'Record non trovato' };
          if (!row) return done(404, out);
        }
        if (!out.ok && /^Operazione non disponibile/.test(out.error)) return done(404, out);
        if (!out.ok && /permessi/.test(out.error)) return done(403, out);
        return done(out.ok ? 200 : 400, out);
      } catch (e) {
        onError('restapi', e);
        done(500, { ok: false, error: 'Errore imprevisto' });
      }
    });
  }

  return { handle, openapi };
}

module.exports = { createRestApi, newKey, ipAllowed, sha256 };
