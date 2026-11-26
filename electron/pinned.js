'use strict';
// Richieste HTTPS verso il server LibreCRM con certificato "pinnato".
// Il client si fida solo del certificato salvato all'abbinamento (confronto dell'impronta SHA-256), non delle CA.
const https = require('https');
const tls = require('tls');
const crypto = require('crypto');

const fpOf = (der) => crypto.createHash('sha256').update(der).digest('hex');
const toPem = (der) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function shortFp(hexFp) {
  let bits = 0, value = 0, out = '';
  for (const b of Buffer.from(hexFp, 'hex').subarray(0, 10)) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out.match(/.{4}/g).join('-');
}
const normShort = (s) => String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '');

// Abbinamento, passo 1: legge il certificato del server e lo accetta solo se l'impronta coincide con quella
// mostrata sul server: breve (digitata) o completa (link/QR). Nessun dato viene inviato prima di questo controllo.
const matches = (fp, expected) => (/^[0-9a-f]{64}$/i.test(String(expected)) ? fp === String(expected).toLowerCase() : normShort(shortFp(fp)) === normShort(expected));
function fetchServerCert({ host, port }, expected, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, rejectUnauthorized: false, servername: undefined, timeout }, () => {
      const der = sock.getPeerCertificate().raw;
      sock.end();
      if (!der) return reject(new Error('Il server non ha presentato un certificato'));
      const fp = fpOf(der);
      if (!matches(fp, expected)) {
        return reject(new Error('L\'impronta del server non corrisponde: connessione interrotta (possibile intercettazione o indirizzo sbagliato)'));
      }
      resolve({ cert: toPem(der), fingerprint: fp });
    });
    sock.on('timeout', () => { sock.destroy(); reject(new Error('Server non raggiungibile (tempo scaduto)')); });
    sock.on('error', (e) => reject(new Error(`Server non raggiungibile (${e.code || e.message})`)));
  });
}

// POST JSON verso il server pinnato. Ritorna il corpo JSON della risposta ({ ok, data | error }).
// Errore con notSent = true se la connessione non si è mai aperta: la richiesta non è partita e si può
// riprovare su un altro indirizzo del server senza rischio di eseguirla due volte.
const CONNECT_MS = 6000;
function pinnedPost({ host, port, cert, fingerprint }, path, body, headers = {}, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    let connected = false;
    const fail = (e) => { const err = e; err.notSent = !connected; reject(err); };
    const req = https.request({
      host, port, path, method: 'POST', timeout,
      ca: cert,
      checkServerIdentity: (_h, c) => (fpOf(c.raw) === fingerprint ? undefined : new Error('Certificato del server cambiato')),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers },
    }, (res) => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { out += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, ...JSON.parse(out) }); } catch { reject(new Error('Risposta non valida dal server')); }
      });
    });
    req.on('socket', (s) => { if (!s.connecting) connected = true; else s.once('connect', () => { connected = true; }); });
    const ct = setTimeout(() => { if (!connected) req.destroy(new Error('Server non raggiungibile (tempo scaduto)')); }, CONNECT_MS);
    req.on('close', () => clearTimeout(ct));
    req.on('timeout', () => req.destroy(new Error('Server non raggiungibile (tempo scaduto)')));
    req.on('error', (e) => fail(/certificat|self.signed|cambiato/i.test(e.message)
      ? new Error('Il certificato del server non corrisponde a quello abbinato: connessione rifiutata')
      : new Error(/tempo scaduto/.test(e.message) ? e.message : `Server non raggiungibile (${e.code || e.message})`)));
    req.end(data);
  });
}

module.exports = { fetchServerCert, pinnedPost, shortFp };
