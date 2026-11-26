'use strict';
// TOTP (RFC 6238, SHA-1, 6 cifre, 30 s): compatibile con Google Authenticator, Aegis, FreeOTP, Microsoft Authenticator.
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP);
const newSecret = () => base32(crypto.randomBytes(20));

// Accetta il passo attuale ±1 (orologi non perfettamente allineati). Ritorna il passo usato, o null.
// lastStep impedisce di riutilizzare lo stesso codice (replay).
function verify(secret, code, lastStep = 0, now = Date.now()) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const s = currentStep(now);
  for (const st of [s - 1, s, s + 1]) {
    if (st <= (lastStep || 0)) continue;
    const a = Buffer.from(codeAt(secret, st)), b = Buffer.from(String(code));
    if (crypto.timingSafeEqual(a, b)) return st;
  }
  return null;
}

const otpauthUri = (secret, account, issuer = 'LibreCRM') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;

module.exports = { base32, unbase32, codeAt, currentStep, newSecret, verify, otpauthUri };
