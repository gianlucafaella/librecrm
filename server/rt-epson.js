'use strict';
// Connettore per i registratori telematici Epson (FP-81 RT, FP-90 RT…) tramite il servizio ePOS-Print "fpmate.cgi"
// sulla rete locale. Il documento commerciale e la chiusura giornaliera (Z) li emette e li trasmette il registratore:
// LibreCRM invia solo i comandi.
//
// Formato preso dalla documentazione Epson ("ePOS Fiscal Print Solution Development Guide") come la riporta la libreria
// open source fiscal-printer (MIT, github.com/lyancoder/fiscal-printer). Da verificare su un registratore reale:
// separatore decimale (virgola), codici paymentType e reparti IVA configurati sul registratore.
const http = require('http');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (n, d = 2) => Number(n).toFixed(d).replace('.', ',');
const qtyStr = (n) => (Number.isInteger(Number(n)) ? String(n) : num(n, 3));
const attrs = (o) => Object.entries(o).map(([k, v]) => `${k}="${esc(v)}"`).join(' ');
const envelope = (body) => `<?xml version="1.0" encoding="utf-8"?>\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${body}</s:Body></s:Envelope>`;

// Codici di pagamento di printRecTotal: 0 contanti, 2 carta/elettronico.
const PAYMENT_TYPE = { cash: 0, card: 2 };
// Reparti predefiniti per aliquota IVA: vanno allineati alla programmazione del registratore.
const DEFAULT_DEPARTMENTS = { 22: 1, 10: 2, 5: 3, 4: 4, 0: 5 };

// receipt: { items: [{ description, quantity, unit_price (IVA inclusa), discount %, vat_rate }], discount (€ sul totale),
//            payments: [{ method, amount }] }
function receiptXml(receipt, departments = DEFAULT_DEPARTMENTS) {
  const dep = (rate) => departments[String(Number(rate))] ?? departments[Number(rate)] ?? 1;
  const op = { operator: 1 };
  let x = `<printerFiscalReceipt><beginFiscalReceipt ${attrs(op)}/>`;
  for (const i of receipt.items) {
    x += `<printRecItem ${attrs({ ...op, description: i.description.slice(0, 38), quantity: qtyStr(i.quantity), unitPrice: num(i.unit_price), department: dep(i.vat_rate), justification: 1 })}/>`;
    const off = Math.round(i.quantity * i.unit_price * (i.discount || 0)) / 100;
    // Sconto sull'ultimo articolo (adjustmentType 0 = sconto sull'articolo).
    if (off > 0) x += `<printRecItemAdjustment ${attrs({ ...op, description: `Sconto ${i.discount}%`, adjustmentType: 0, amount: num(off), department: dep(i.vat_rate), justification: 1 })}/>`;
  }
  // Sconto sul subtotale stampato (adjustmentType 1).
  if (receipt.discount > 0) x += `<printRecSubtotalAdjustment ${attrs({ ...op, description: 'Sconto', adjustmentType: 1, amount: num(receipt.discount), justification: 1 })}/>`;
  x += `<printRecSubtotal ${attrs({ ...op, option: 1 })}/>`;
  for (const p of receipt.payments) {
    x += `<printRecTotal ${attrs({ ...op, description: p.method === 'cash' ? 'CONTANTI' : 'PAGAMENTO ELETTRONICO', payment: num(p.tendered ?? p.amount), paymentType: PAYMENT_TYPE[p.method] ?? 0, index: 1, justification: 1 })}/>`;
  }
  return envelope(`${x}<endFiscalReceipt ${attrs(op)}/></printerFiscalReceipt>`);
}

const zReportXml = () => envelope(`<printerFiscalReport><printZReport ${attrs({ operator: 1, timeout: 6000 })}/></printerFiscalReport>`);

// <response success="true" code="" status="…"><addInfo>…<fiscalReceiptNumber>12</fiscalReceiptNumber>…</addInfo></response>
// Il prefisso dell'envelope cambia tra modelli (s:, soapenv:): si legge solo l'elemento response.
function parseResponse(xml) {
  const m = /<response\b([^>]*?)\/?>([\s\S]*?)(<\/response>|$)/.exec(String(xml));
  if (!m) return { ok: false, code: 'RISPOSTA_NON_VALIDA', info: {} };
  const at = (n) => (new RegExp(`\\b${n}="([^"]*)"`).exec(m[1]) || [])[1] || '';
  const info = {};
  for (const [, k, v] of (m[2] || '').matchAll(/<(\w+)>([^<]*)<\/\1>/g)) info[k] = v;
  return { ok: at('success') === 'true', code: at('code'), status: at('status'), info };
}

function send({ host, devid }, xml, timeoutMs = 20000) {
  if (!host) return Promise.reject(new Error('Indirizzo del registratore non configurato'));
  const [h, port] = String(host).split(':');
  const path = `/cgi-bin/fpmate.cgi?devid=${encodeURIComponent(devid || 'local_printer')}&timeout=${Math.max(1000, timeoutMs - 2000)}`;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: h, port: Number(port) || 80, path, method: 'POST', timeout: timeoutMs,
      headers: { 'Content-Type': 'text/xml;charset=utf-8', 'Content-Length': Buffer.byteLength(xml) } }, (res) => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
      res.on('end', () => resolve(parseResponse(b)));
    });
    req.on('timeout', () => req.destroy(new Error('Il registratore non risponde')));
    req.on('error', (e) => reject(new Error(`Registratore non raggiungibile (${e.message})`)));
    req.end(xml);
  });
}

module.exports = { receiptXml, zReportXml, parseResponse, send, DEFAULT_DEPARTMENTS };
