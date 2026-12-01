'use strict';

const TITLES = { quote: 'Preventivo', order: 'Conferma d\'ordine', invoice: 'Fattura' };
// Causali di sistema: titoli storici; causali dell'amministratore: il loro nome.
const titleOf = (doc) => TITLES[doc.type] || doc.type_name || 'Documento';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' }).format(n || 0);
const num = (n) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 4 }).format(n || 0);
const dt = (s) => (s ? s.split('-').reverse().join('/') : '');

function documentHtml(doc, s) {
  // Modello disegnato in Funzioni estese → Modelli di stampa (electron/reports.js)
  if (doc.print_template) return require('./reports').renderReport(doc.print_template, doc, s);
  const c = doc.company || {};
  const rows = doc.items.map((i) => {
    const net = Math.round(i.quantity * i.unit_price * (1 - i.discount / 100) * 100) / 100;
    return `<tr><td>${esc(i.description).replace(/\n/g, '<br>')}</td><td class="r">${num(i.quantity)}</td><td class="r">${eur(i.unit_price)}</td>
      <td class="r">${i.discount ? num(i.discount) + '%' : ''}</td><td class="r">${num(i.vat_rate)}%</td><td class="r">${eur(net)}</td></tr>`;
  }).join('');
  const model = doc.model || doc.type;
  const dueLabel = { quote: 'Valido fino al', order: 'Consegna prevista', invoice: 'Scadenza' }[model];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font-family:Segoe UI,Arial,sans-serif;color:#1e293b;font-size:12px;margin:32px}
    .head{display:flex;justify-content:space-between;border-bottom:3px solid #4f46e5;padding-bottom:16px}
    h1{color:#4f46e5;margin:0;font-size:24px} .muted{color:#64748b}
    .boxes{display:flex;gap:24px;margin:20px 0} .box{flex:1;background:#f1f5f9;border-radius:8px;padding:12px}
    table{width:100%;border-collapse:collapse;margin-top:12px} th{background:#4f46e5;color:#fff;text-align:left;padding:8px}
    td{padding:8px;border-bottom:1px solid #e2e8f0;vertical-align:top} .r{text-align:right}
    .tot{width:280px;margin-left:auto;margin-top:16px} .tot td{border:none;padding:4px 8px} .grand td{font-size:15px;font-weight:700;border-top:2px solid #1e293b}
    .notes{margin-top:24px;white-space:pre-wrap} .logo{display:block;max-height:64px;max-width:220px;margin-bottom:8px}
  </style></head><body>
  <div class="head"><div>${/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(s.company_logo || '') ? `<img class="logo" src="${s.company_logo}" alt="">` : ''}<h1>${esc(s.company_name || 'La mia azienda')}</h1>
    <div class="muted">${esc(s.company_address)}<br>${s.company_vat ? 'P.IVA ' + esc(s.company_vat) : ''}<br>${esc(s.company_email)} ${esc(s.company_phone)}</div></div>
    <div style="text-align:right"><h1>${esc(titleOf(doc))}</h1><div style="font-size:14px"><b>N. ${esc(doc.number)}</b></div>
    <div>Data: ${dt(doc.date)}</div>${doc.due_date ? `<div>${dueLabel}: ${dt(doc.due_date)}</div>` : ''}
    ${doc.parent ? `<div class="muted">Rif. ${esc(doc.parent.number)}</div>` : ''}</div></div>
  <div class="boxes"><div class="box"><div class="muted">${doc.direction === 'purchase' ? 'Fornitore' : 'Cliente'}</div><b>${esc(c.name)}</b><br>${esc(c.address)}<br>
    ${esc([c.zip, c.city, c.province && '(' + c.province + ')'].filter(Boolean).join(' '))}<br>
    ${c.vat_number ? 'P.IVA ' + esc(c.vat_number) : ''} ${c.tax_code ? ' C.F. ' + esc(c.tax_code) : ''}</div>
    <div class="box"><div class="muted">Pagamento</div>${esc(doc.payment_terms || '-')}
    ${model === 'invoice' && doc.direction !== 'purchase' && s.company_iban ? '<br>IBAN: ' + esc(s.company_iban) : ''}</div></div>
  <table><thead><tr><th>Descrizione</th><th class="r">Q.tà</th><th class="r">Prezzo</th><th class="r">Sconto</th><th class="r">IVA</th><th class="r">Importo</th></tr></thead>
  <tbody>${rows}</tbody></table>
  <table class="tot"><tr><td>Imponibile</td><td class="r">${eur(doc.subtotal)}</td></tr><tr><td>IVA</td><td class="r">${eur(doc.vat_total)}</td></tr>
  <tr class="grand"><td>Totale</td><td class="r">${eur(doc.total)}</td></tr></table>
  ${doc.notes ? `<div class="notes"><b>Note</b><br>${esc(doc.notes)}</div>` : ''}
  ${model === 'invoice' && doc.direction !== 'purchase' ? '<p class="muted" style="margin-top:32px">Documento di cortesia: non sostituisce la fattura elettronica trasmessa allo SdI.</p>' : ''}
  </body></html>`;
}

module.exports = { documentHtml, titleOf };
