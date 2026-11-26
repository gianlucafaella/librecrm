'use strict';

// Errore "previsto": il messaggio viene mostrato all'utente così com'è.
class AppError extends Error {}

const fail = (msg) => { throw new AppError(msg); };

function text(v, label, { required = false, max = 500 } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' && typeof v !== 'number') fail(`${label}: valore non valido`);
  v = String(v).trim();
  if (required && !v) fail(`${label} è obbligatorio`);
  if (v.length > max) fail(`${label}: massimo ${max} caratteri`);
  return v || null;
}

function number(v, label, { required = false, min = -Infinity, max = Infinity, int = false } = {}) {
  if (v === '' || v === undefined || v === null) {
    if (required) fail(`${label} è obbligatorio`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) fail(`${label}: numero non valido`);
  if (int && !Number.isInteger(n)) fail(`${label}: deve essere un numero intero`);
  if (n < min || n > max) fail(`${label}: valore fuori intervallo`);
  return n;
}

function date(v, label, { required = false } = {}) {
  const s = text(v, label, { required, max: 10 });
  if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) fail(`${label}: data non valida`);
  if (s && Number.isNaN(Date.parse(s))) fail(`${label}: data non valida`);
  return s;
}

function email(v, label) {
  const s = text(v, label, { max: 200 });
  if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(`${label}: indirizzo non valido`);
  return s;
}

function oneOf(v, label, values) {
  if (!values.includes(v)) fail(`${label}: valore non valido`);
  return v;
}

function id(v, label, { required = true } = {}) {
  return number(v, label, { required, min: 1, int: true });
}

module.exports = { AppError, fail, text, number, date, email, oneOf, id };
