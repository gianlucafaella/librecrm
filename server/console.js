'use strict';
// Console web locale del server headless (Linux/Docker): la stessa interfaccia della finestra del server Windows,
// servita in HTTP solo su loopback (o pubblicata da Docker su 127.0.0.1). Da un altro PC si usa un tunnel SSH.
// Difese: Host e Origin solo locali (anti DNS rebinding / CSRF), header X-LibreCRM obbligatorio, cookie HttpOnly
// SameSite=Strict, token rinnovato al login, limite ai tentativi falliti.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BODY = 16 * 1024 * 1024; // allegati dei documenti (10 MB) in base64
const MAX_UPDATE = 300 * 1024 * 1024; // pacchetto di aggiornamento (solo amministratore, verificato dal server)
const IDLE_MS = 30 * 60 * 1000;
const SWEEP_MS = 60 * 1000; // pulizia periodica delle sessioni scadute
const FAIL_WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILS = 10;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-store',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PDF_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const AUTH_METHODS = new Set(['auth.login', 'auth.verify2fa', 'auth.setup', 'auth.enroll2fa']);

// system(action, payload, session) → { ok, data|error }; documentHtml(doc, settings) → HTML del PDF.
function createConsole({ api, getApi = () => api, distDir, system, documentHtml }) {
  const sessions = new Map(); // token → { userId, channel: 'server', last }
  let fails = [];
  let server = null;
  let sweeper = null;
  let uploading = false; // un solo caricamento alla volta: memoria massima MAX_UPDATE

  const newToken = () => crypto.randomBytes(32).toString('hex');
  const cookie = (t) => `lcs=${t}; HttpOnly; SameSite=Strict; Path=/`;

  // Cerca la sessione del cookie senza crearne: le richieste anonime usano una sessione temporanea non salvata.
  function findSession(req) {
    const m = /(?:^|;\s*)lcs=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    const s = m && sessions.get(m[1]);
    if (s && Date.now() - s.last < IDLE_MS) { s.last = Date.now(); return { token: m[1], s }; }
    if (s) sessions.delete(m[1]);
    return null;
  }
  const anonymous = () => ({ userId: null, channel: 'server', last: Date.now() });

  function sweep(now = Date.now()) {
    for (const [t, s] of sessions) if (now - s.last >= IDLE_MS) sessions.delete(t);
  }

  function send(res, status, body, headers = {}) {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { ...SECURITY, 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers });
    res.end(data);
  }

  function serveStatic(req, res, url) {
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(distDir, rel);
    if (!file.startsWith(path.resolve(distDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Non trovato');
    let data = fs.readFileSync(file);
    // La CSP dell'app desktop vieta ogni connessione; la console comunica con sé stessa.
    if (rel === 'index.html') data = data.toString('utf8').replace("connect-src 'none'", "connect-src 'self'");
    res.writeHead(200, { ...SECURITY, 'Cache-Control': rel === 'index.html' ? 'no-store' : 'max-age=3600', 'Content-Security-Policy': CSP, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  }

  function tooManyFails() {
    const now = Date.now();
    fails = fails.filter((t) => now - t < FAIL_WINDOW_MS);
    return fails.length >= MAX_FAILS;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    // Solo nomi locali: blocca pagine esterne che puntano un loro dominio a 127.0.0.1 (DNS rebinding).
    if (!LOCAL_HOST.test(req.headers.host || '')) return send(res, 421, 'Console disponibile solo da localhost');

    if (req.method === 'GET' && url.pathname === '/console/pdf') {
      const found = findSession(req);
      const s = found ? found.s : anonymous();
      const a = getApi();
      if (!a) return send(res, 423, 'Database bloccato');
      const doc = a.call('documents.get', { id: Number(url.searchParams.get('id')) }, s);
      if (!doc.ok) return send(res, 403, doc.error);
      const html = documentHtml(doc.data, a.call('settings.get', null, s).data || {});
      res.writeHead(200, { ...SECURITY, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PDF_CSP });
      return res.end(html);
    }
    if (req.method === 'GET') return serveStatic(req, res, url);
    if (req.method !== 'POST' || !['/console/api', '/console/system', '/console/update'].includes(url.pathname)) return send(res, 404, { ok: false, error: 'Non trovato' });

    // CSRF: Origin uguale all'host locale e header personalizzato (impossibile da un altro sito senza preflight).
    const origin = req.headers.origin;
    if ((origin && origin !== `http://${req.headers.host}`) || req.headers['x-librecrm'] !== '1') return send(res, 403, { ok: false, error: 'Richiesta non consentita' });

    const found = findSession(req);
    const s = found ? found.s : anonymous();
    if (url.pathname === '/console/update') {
      // Autorizzazione prima di leggere il corpo: stessa regola di updateCheck (sessione di un amministratore).
      const allowed = await system('updateAllowed', null, s);
      if (!allowed.ok) return send(res, 403, allowed);
      if (Number(req.headers['content-length']) > MAX_UPDATE) return send(res, 413, { ok: false, error: 'Pacchetto troppo grande' });
      if (uploading) return send(res, 429, { ok: false, error: 'Caricamento già in corso: riprova tra poco' });
      uploading = true;
      try {
        const chunks = [];
        let n = 0;
        // Se il client si disconnette l'iterazione si interrompe con un errore e i dati letti vengono rilasciati.
        for await (const c of req) { n += c.length; if (n > MAX_UPDATE) return send(res, 413, { ok: false, error: 'Pacchetto troppo grande' }); chunks.push(c); }
        return send(res, 200, await system('updateCheck', { data: Buffer.concat(chunks) }, s));
      } finally { uploading = false; }
    }
    let body = '';
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) return send(res, 413, { ok: false, error: 'Richiesta troppo grande' }); body += c; }
    let msg;
    try { msg = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: 'JSON non valido' }); }

    const headers = {};
    if (url.pathname === '/console/system') {
      return send(res, 200, await system(String(msg.action || ''), msg.payload, s));
    }

    const method = String(msg.method || '');
    const a = getApi();
    if (!a) return send(res, 200, { ok: false, error: 'Database bloccato: inserisci la chiave di recupero' }, headers);
    if (AUTH_METHODS.has(method) && tooManyFails()) return send(res, 429, { ok: false, error: 'Troppi tentativi falliti: riprova tra qualche minuto' }, headers);
    const r = await a.call(method, msg.payload, s);
    if (AUTH_METHODS.has(method) && !r.ok) fails.push(Date.now());
    // Si salva una sessione solo se contiene un utente o un accesso 2FA in attesa (logout o attesa scaduta la rimuovono).
    const active = !!(s.userId || s.pending);
    const rotate = AUTH_METHODS.has(method) && r.ok && active;
    if (found && (!active || rotate)) sessions.delete(found.token);
    if (rotate) {
      // Nuovo token dopo l'autenticazione (niente fissazione della sessione).
      const t = newToken();
      sessions.set(t, s);
      headers['Set-Cookie'] = cookie(t);
    }
    return send(res, 200, r, headers);
  }

  return {
    start: (port, host) => new Promise((resolve, reject) => {
      server = http.createServer((req, res) => handle(req, res).catch(() => send(res, 500, { ok: false, error: 'Errore imprevisto' })));
      server.headersTimeout = 15000; server.requestTimeout = 10 * 60 * 1000;
      server.once('error', reject);
      sweeper = setInterval(sweep, SWEEP_MS);
      sweeper.unref();
      server.listen(port, host, () => resolve(server.address().port));
    }),
    stop: () => new Promise((resolve) => { clearInterval(sweeper); if (!server) return resolve(); server.close(() => resolve()); server.closeAllConnections(); server = null; }),
    // Per i test: numero di sessioni salvate e pulizia a un istante dato.
    sessionCount: () => sessions.size,
    sweep,
  };
}

module.exports = { createConsole };
