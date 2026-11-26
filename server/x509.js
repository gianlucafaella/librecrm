'use strict';
// Certificato TLS autofirmato del server (ECDSA P-256), generato con il solo modulo crypto di Node.
// I client non si fidano di una CA: confrontano l'impronta SHA-256 del certificato (pinning).
const crypto = require('crypto');

// --- Codifica DER minima ---
function len(n) {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 255);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const set = (...items) => tlv(0x31, Buffer.concat(items));
function oid(s) {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (const n of p.slice(2)) {
    const b = [n & 127];
    for (let x = n >> 7; x > 0; x >>= 7) b.unshift(0x80 | (x & 127));
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const utcTime = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

// Ritorna { cert, key } in PEM. Validità 10 anni (UTCTime vale fino al 2049).
function createSelfSigned(commonName = 'LibreCRM Server', years = 10) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f; // intero positivo
  const name = seq(set(seq(oid('2.5.4.3'), utf8(commonName))));
  const from = new Date(Date.now() - 24 * 3600 * 1000);
  const to = new Date(from); to.setFullYear(to.getFullYear() + years);
  const tbs = seq(
    tlv(0x02, serial), ECDSA_SHA256, name, seq(utcTime(from), utcTime(to)), name,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const pem = (label, buf) => `-----BEGIN ${label}-----\n${buf.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
  return { cert: pem('CERTIFICATE', der), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// Impronta SHA-256 in esadecimale minuscolo, senza separatori.
const fingerprint = (certPem) => new crypto.X509Certificate(certPem).fingerprint256.replace(/:/g, '').toLowerCase();

// Impronta breve per l'abbinamento (primi 80 bit, base32, gruppi di 4): si digita a mano sul telefono.
function shortFingerprint(hexFp) {
  const { base32 } = require('./totp');
  return base32(Buffer.from(hexFp, 'hex').subarray(0, 10)).match(/.{4}/g).join('-');
}

module.exports = { createSelfSigned, fingerprint, shortFingerprint };
