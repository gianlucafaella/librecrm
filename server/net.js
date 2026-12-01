'use strict';
// Server HTTPS per i client Windows e l'app Android (rete locale o tailnet Tailscale/Headscale).
// Solo moduli integrati di Node.
//
// Sicurezza:
// - TLS con certificato autofirmato del server; i client lo riconoscono dall'impronta (pinning), non da una CA.
// - Ogni dispositivo va abbinato dall'amministratore con un codice monouso (10 minuti): riceve un token di dispositivo
//   (X-Device-Token), revocabile. Senza token valido nessuna chiamata arriva ai servizi.
// - Dopo il login ogni dispositivo ha la propria sessione (Authorization: Bearer), legata a quel dispositivo.
// - Il canale della sessione ('desktop' o 'mobile') decide quali permessi dell'utente valgono.
//   L'area di configurazione (metodi admin) non è mai raggiungibile dalla rete.
// - Richieste dai browser (header Origin) rifiutate: i client legittimi non sono pagine web.
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const { fingerprint, shortFingerprint } = require('./x509');
const { qrSvgDataUrl } = require('./qr');

const SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
const PAIRING_MS = 10 * 60 * 1000;
const MAX_BODY = 16 * 1024 * 1024; // allegati (10 MB) e foto in base64
const IP_FAIL_LIMIT = 10, IP_FAIL_WINDOW = 5 * 60 * 1000;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
}

// Indirizzi Tailscale/Headscale: spazio 100.64.0.0/10 (CGNAT) assegnato ai nodi della tailnet.
const isVpnAddress = (a) => { const m = /^100\.(\d+)\./.exec(a); return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127; };

// Elenco degli indirizzi con cui i dispositivi possono raggiungere il server: prima la rete locale,
// poi la VPN, poi i nomi aggiunti dall'amministratore (es. nome MagicDNS). Il client li prova in quest'ordine.
// auto=false (Docker): gli IP del container non servono ai dispositivi, valgono solo i nomi configurati.
function serverHosts(extra = [], auto = true) {
  const ips = auto ? lanAddresses() : [];
  const list = [...ips.filter((a) => !isVpnAddress(a)), ...ips.filter(isVpnAddress), ...extra];
  return [...new Set(list.map((h) => String(h).trim()).filter(Boolean))];
}

// Link di abbinamento (anche come QR): indirizzi, porta, impronta SHA-256 completa del certificato, codice monouso.
const pairingLink = ({ hosts, port, fingerprint: f, code }) =>
  `librecrm://pair?h=${hosts.map(encodeURIComponent).join(',')}&p=${port}&f=${f}&c=${String(code).replace(/\D/g, '')}`;

function createNetServer({ api, db, tls, onError = () => {}, extraHosts = () => [], autoHosts = true }) {
  const hostList = () => serverHosts(extraHosts(), autoHosts);
  const sessions = new Map(); // token → { userId, channel, deviceId, last, pending }
  const pairings = new Map(); // sha256(codice) → { kind, name, createdBy, expires }
  const rest = require('./restapi').createRestApi({ api, db, onError });
  const ipFails = new Map(); // ip → [timestamp]
  const seen = new Map(); // deviceId → ultimo aggiornamento di last_seen
  const fp = fingerprint(tls.cert);
  let server = null, port = null, lastError = null;

  const deviceByToken = db.prepare('SELECT * FROM devices WHERE token_hash=? AND revoked=0');
  const touch = db.prepare('UPDATE devices SET last_seen=CURRENT_TIMESTAMP WHERE id=?');

  function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  }

  function failCount(ip, add) {
    const now = Date.now();
    const list = (ipFails.get(ip) || []).filter((t) => now - t < IP_FAIL_WINDOW);
    if (add) list.push(now);
    ipFails.set(ip, list);
    return list.length;
  }

  function device(req) {
    const t = req.headers['x-device-token'];
    if (typeof t !== 'string' || !/^[a-f0-9]{64}$/.test(t)) return null;
    const d = deviceByToken.get(sha256(t));
    if (d && Date.now() - (seen.get(d.id) || 0) > 60000) { seen.set(d.id, Date.now()); touch.run(d.id); }
    return d || null;
  }

  function session(req, dev) {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    const s = m && sessions.get(m[1]);
    if (!s || s.deviceId !== dev.id) return { token: null, s: null };
    if (Date.now() - s.last > SESSION_IDLE_MS) { sessions.delete(m[1]); return { token: null, s: null }; }
    s.last = Date.now();
    return { token: m[1], s };
  }

  function handlePair(req, res, msg) {
    const ip = req.socket.remoteAddress;
    if (failCount(ip) >= IP_FAIL_LIMIT) return send(res, 429, { ok: false, error: 'Troppi tentativi da questo dispositivo. Riprova tra qualche minuto.' });
    const code = String((msg && msg.code) || '').replace(/\D/g, '');
    const key = sha256(code);
    const p = pairings.get(key);
    if (!p || p.expires < Date.now()) {
      pairings.delete(key);
      failCount(ip, true);
      return send(res, 200, { ok: false, error: 'Codice di abbinamento non valido o scaduto' });
    }
    if (msg.kind && msg.kind !== p.kind) {
      return send(res, 200, { ok: false, error: p.kind === 'mobile' ? 'Questo codice è per un telefono: genera un codice per "PC client"' : 'Questo codice è per un PC client: genera un codice per "Telefono"' });
    }
    pairings.delete(key); // monouso
    const token = crypto.randomBytes(32).toString('hex');
    const name = String((msg && msg.name) || p.name || '').slice(0, 100) || p.name;
    const r = db.prepare('INSERT INTO devices (name, kind, token_hash, created_by) VALUES (?,?,?,?)').run(name, p.kind, sha256(token), p.createdBy);
    db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id) VALUES (?,?,?,?)').run(p.createdBy, 'pair', 'device', r.lastInsertRowid);
    return send(res, 200, { ok: true, data: { token, kind: p.kind, name, hosts: hostList() } });
  }

  async function handleApi(req, res, msg) {
    const dev = device(req);
    if (!dev) return send(res, 401, { ok: false, error: 'Dispositivo non abbinato o revocato. Ripeti l\'abbinamento.' });
    const method = String(msg && msg.method);
    const ip = req.socket.remoteAddress;
    const channel = dev.kind;
    const { token, s } = session(req, dev);

    if (method === 'auth.login') {
      if (failCount(ip) >= IP_FAIL_LIMIT) return send(res, 429, { ok: false, error: 'Troppi tentativi da questo dispositivo. Riprova tra qualche minuto.' });
      const fresh = { userId: null, channel, deviceId: dev.id, last: Date.now() };
      const r = api.call('auth.login', msg.payload, fresh);
      if (!r.ok) { failCount(ip, true); return send(res, 200, r); }
      if (token) sessions.delete(token);
      const newToken = crypto.randomBytes(32).toString('hex');
      sessions.set(newToken, fresh);
      return send(res, 200, { ok: true, data: { ...r.data, token: newToken } });
    }
    if (method === 'auth.logout') {
      if (token) { api.call('auth.logout', null, s); sessions.delete(token); }
      return send(res, 200, { ok: true, data: true });
    }
    const sess = s || { userId: null, channel, deviceId: dev.id };
    sess.ip = String(ip || '').replace(/^::ffff:/, ''); // registrato con le foto certificate
    const r = await api.call(method, msg.payload, sess);
    if (/^auth\.(verify2fa|enroll2fa)$/.test(method) && !r.ok) failCount(ip, true);
    return send(res, 200, r);
  }

  function handler(req, res) {
    try {
      if (req.headers.origin) return send(res, 403, { ok: false, error: 'Origine non ammessa' });
      if (/^\/api\/v1(\/|$)/.test(req.url)) return rest.handle(req, res); // API REST per altri software (chiavi API)
      if (req.method !== 'POST' || !['/api', '/pair'].includes(req.url)) return send(res, 404, { ok: false, error: 'Non trovato' });
      let body = '', size = 0;
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else body += c; });
      req.on('end', () => {
        try {
          let msg;
          try { msg = JSON.parse(body); } catch { return send(res, 400, { ok: false, error: 'Richiesta non valida' }); }
          if (req.url === '/pair') return handlePair(req, res, msg);
          return handleApi(req, res, msg).catch((e) => { onError('net', e); send(res, 500, { ok: false, error: 'Errore imprevisto' }); });
        } catch (e) {
          onError('net', e);
          send(res, 500, { ok: false, error: 'Errore imprevisto' });
        }
      });
    } catch (e) {
      onError('net', e);
      try { send(res, 500, { ok: false, error: 'Errore imprevisto' }); } catch { /* risposta già inviata */ }
    }
  }

  return {
    start(p, host = '0.0.0.0') {
      return new Promise((resolve) => {
        if (server) return resolve(this.status());
        lastError = null;
        const srv = https.createServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, handler);
        srv.requestTimeout = 60000; // allegati fino a 10 MB anche su reti lente (VPN, telefono)
        srv.once('error', (e) => {
          lastError = e.code === 'EADDRINUSE' ? `La porta ${p} è già usata da un altro programma` : e.message;
          onError('net.listen', e);
          resolve(this.status());
        });
        srv.listen(p, host, () => { server = srv; port = p; resolve(this.status()); });
      });
    },
    stop() {
      return new Promise((resolve) => {
        sessions.clear();
        if (!server) return resolve(this.status());
        server.close(() => resolve(this.status()));
        server.closeAllConnections();
        server = null;
      });
    },
    status: () => ({
      running: !!server, port, addresses: autoHosts ? lanAddresses() : [], vpnAddresses: autoHosts ? lanAddresses().filter(isVpnAddress) : [], hosts: hostList(),
      error: lastError, sessions: sessions.size,
      fingerprint: fp, shortFingerprint: shortFingerprint(fp),
    }),

    // Codice monouso a 8 cifre, valido 10 minuti, per abbinare un nuovo client.
    createPairing({ kind, name, createdBy }) {
      if (!['desktop', 'mobile'].includes(kind)) throw new Error('Tipo di dispositivo non valido');
      const code = String(crypto.randomInt(0, 1e8)).padStart(8, '0');
      const expires = Date.now() + PAIRING_MS;
      pairings.set(sha256(code), { kind, name: String(name || (kind === 'mobile' ? 'Telefono' : 'PC client')).slice(0, 100), createdBy, expires });
      const link = pairingLink({ hosts: hostList(), port, fingerprint: fp, code });
      return { code: code.replace(/(\d{4})/, '$1-'), expires, shortFingerprint: shortFingerprint(fp), link, qr: qrSvgDataUrl(link) };
    },
    devices: () => db.prepare(`SELECT d.id, d.name, d.kind, d.revoked, d.created_at, d.last_seen, u.full_name created_by_name
      FROM devices d LEFT JOIN users u ON u.id=d.created_by ORDER BY d.revoked, d.id DESC`).all(),
    revokeDevice(id, byUserId) {
      const r = db.prepare('UPDATE devices SET revoked=1 WHERE id=? AND revoked=0').run(id);
      for (const [t, s] of sessions) if (s.deviceId === id) sessions.delete(t);
      if (r.changes) db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id) VALUES (?,?,?,?)').run(byUserId, 'revoke', 'device', id);
      return r.changes > 0;
    },
  };
}

// Certificato del server: creato al primo avvio e conservato nel database cifrato (tabella server_secrets).
function ensureTls(db) {
  const get = (k) => db.prepare('SELECT value FROM server_secrets WHERE key=?').get(k)?.value;
  if (!get('tls_cert') || !get('tls_key')) {
    const { createSelfSigned } = require('./x509');
    const { cert, key } = createSelfSigned();
    const put = db.prepare('INSERT OR REPLACE INTO server_secrets (key, value) VALUES (?,?)');
    db.transaction(() => { put.run('tls_cert', cert); put.run('tls_key', key); })();
  }
  return { cert: get('tls_cert'), key: get('tls_key') };
}

module.exports = { createNetServer, ensureTls, serverHosts, isVpnAddress, pairingLink };
