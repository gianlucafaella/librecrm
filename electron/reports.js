'use strict';
// Modelli di stampa (report PDF) disegnati dall'amministratore: blocchi posizionati in millimetri su una pagina A4.
// Il layout è JSON: { blocks: [{ type, x, y, w, h, ...stile }] }. I blocchi sotto la tabella righe la seguono
// (si spostano in basso se le righe sono tante e continuano nelle pagine successive).
const { titleOf } = require('./pdf');

const PAGE = { w: 210, h: 297 };
const TYPES = ['text', 'image', 'items', 'totals', 'line', 'box'];
const COLUMNS = { description: 'Descrizione', quantity: 'Q.tà', unit_price: 'Prezzo', discount: 'Sconto', vat_rate: 'IVA', total: 'Importo' };
const IMAGE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' }).format(n || 0);
const num = (n) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 4 }).format(n || 0);
const dt = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');

// Campi utilizzabili nei blocchi di testo come {{chiave}}.
const FIELDS = [
  ['doc.title', 'Titolo del documento', (d) => titleOf(d)],
  ['doc.number', 'Numero', (d) => d.number],
  ['doc.date', 'Data', (d) => dt(d.date)],
  ['doc.due_date', 'Scadenza / validità / consegna', (d) => dt(d.due_date)],
  ['doc.payment_terms', 'Pagamento', (d) => d.payment_terms],
  ['doc.notes', 'Note', (d) => d.notes],
  ['doc.parent', 'Documento di riferimento', (d) => (d.parent ? d.parent.number : '')],
  ['doc.subtotal', 'Imponibile', (d) => eur(d.subtotal)],
  ['doc.vat_total', 'IVA', (d) => eur(d.vat_total)],
  ['doc.total', 'Totale', (d) => eur(d.total)],
  ['customer.name', 'Cliente/fornitore: ragione sociale', (d) => d.company?.name],
  ['customer.address', 'Cliente: indirizzo', (d) => d.company?.address],
  ['customer.city', 'Cliente: CAP, città e provincia', (d) => { const c = d.company || {}; return [c.zip, c.city, c.province && `(${c.province})`].filter(Boolean).join(' '); }],
  ['customer.vat_number', 'Cliente: partita IVA', (d) => d.company?.vat_number],
  ['customer.tax_code', 'Cliente: codice fiscale', (d) => d.company?.tax_code],
  ['customer.email', 'Cliente: e-mail', (d) => d.company?.email],
  ['customer.phone', 'Cliente: telefono', (d) => d.company?.phone],
  ['company.name', 'Mia azienda: ragione sociale', (d, s) => s.company_name],
  ['company.address', 'Mia azienda: indirizzo', (d, s) => s.company_address],
  ['company.vat', 'Mia azienda: partita IVA', (d, s) => s.company_vat],
  ['company.email', 'Mia azienda: e-mail', (d, s) => s.company_email],
  ['company.phone', 'Mia azienda: telefono', (d, s) => s.company_phone],
  ['company.iban', 'Mia azienda: IBAN', (d, s) => s.company_iban],
  ['page.today', 'Data di stampa', () => dt(new Date().toISOString())],
];
const FIELD_MAP = Object.fromEntries(FIELDS.map(([k, , f]) => [k, f]));

function fill(text, doc, s) {
  return esc(text).replace(/\{\{\s*([a-z_.]+)\s*\}\}/g, (m, k) => (FIELD_MAP[k] ? esc(FIELD_MAP[k](doc, s) ?? '') : m)).replace(/\n/g, '<br>');
}

// Controllo del layout ricevuto dal designer: valori fuori misura o sconosciuti vengono scartati.
function cleanLayout(layout, fail) {
  const src = typeof layout === 'string' ? JSON.parse(layout) : layout;
  if (!src || !Array.isArray(src.blocks)) fail('Modello non valido');
  if (src.blocks.length > 200) fail('Troppi blocchi nel modello (massimo 200)');
  const n = (x, min, max, d) => (Number.isFinite(Number(x)) ? Math.min(max, Math.max(min, Math.round(Number(x) * 10) / 10)) : d);
  const col = (c) => (COLOR.test(c || '') ? c : null);
  const blocks = src.blocks.map((b) => {
    if (!TYPES.includes(b.type)) fail(`Tipo di blocco sconosciuto: ${b.type}`);
    const o = { type: b.type, x: n(b.x, 0, PAGE.w, 10), y: n(b.y, 0, PAGE.h, 10), w: n(b.w, 1, PAGE.w, 50), h: n(b.h, 0.2, PAGE.h, 10) };
    o.size = n(b.size, 6, 48, 10);
    o.bold = !!b.bold;
    o.italic = !!b.italic;
    o.align = ['left', 'center', 'right'].includes(b.align) ? b.align : 'left';
    o.color = col(b.color) || '#1e293b';
    o.bg = col(b.bg);
    o.border = col(b.border);
    if (b.type === 'text') o.text = String(b.text ?? '').slice(0, 4000);
    if (b.type === 'image') {
      o.src = b.src === 'logo' ? 'logo' : IMAGE.test(b.src || '') ? b.src : 'logo';
      if (o.src.length > 1024 * 1024) fail('Immagine troppo grande (massimo 700 KB)');
    }
    if (b.type === 'items') {
      o.columns = (Array.isArray(b.columns) ? b.columns : Object.keys(COLUMNS)).filter((c) => COLUMNS[c]);
      if (!o.columns.length) fail('La tabella righe deve avere almeno una colonna');
      o.head = col(b.head) || '#4f46e5';
    }
    return o;
  });
  if (blocks.filter((b) => b.type === 'items').length > 1) fail('Il modello può avere una sola tabella righe');
  return { blocks };
}

function blockHtml(b, doc, s, top) {
  const style = [`left:${b.x}mm`, `top:${b.y - top}mm`, `width:${b.w}mm`, `font-size:${b.size}pt`, `color:${b.color}`, `text-align:${b.align}`,
    b.bold && 'font-weight:700', b.italic && 'font-style:italic', b.bg && `background:${b.bg}`, b.border && `border:0.3mm solid ${b.border}`].filter(Boolean);
  if (b.type !== 'text' && b.type !== 'totals') style.push(`height:${b.h}mm`);
  else style.push(`min-height:${b.h}mm`);
  const css = style.join(';');
  if (b.type === 'line') return `<div class="b" style="left:${b.x}mm;top:${b.y - top}mm;width:${b.w}mm;height:${b.h}mm;background:${b.color}"></div>`;
  if (b.type === 'box') return `<div class="b" style="${css};border-radius:2mm"></div>`;
  if (b.type === 'text') return `<div class="b t" style="${css}">${fill(b.text, doc, s)}</div>`;
  if (b.type === 'image') {
    const src = b.src === 'logo' ? s.company_logo : b.src;
    return IMAGE.test(src || '') ? `<div class="b" style="${css}"><img src="${src}" alt=""></div>` : '';
  }
  if (b.type === 'totals') {
    return `<table class="b tot" style="${css}"><tr><td>Imponibile</td><td class="r">${eur(doc.subtotal)}</td></tr><tr><td>IVA</td><td class="r">${eur(doc.vat_total)}</td></tr>
      <tr class="grand"><td>Totale</td><td class="r">${eur(doc.total)}</td></tr></table>`;
  }
  return '';
}

function itemsHtml(b, doc) {
  const cell = (i, c) => {
    if (c === 'description') return esc(i.description).replace(/\n/g, '<br>');
    if (c === 'quantity') return num(i.quantity);
    if (c === 'unit_price') return eur(i.unit_price);
    if (c === 'discount') return i.discount ? `${num(i.discount)}%` : '';
    if (c === 'vat_rate') return `${num(i.vat_rate)}%`;
    return eur(Math.round(i.quantity * i.unit_price * (1 - i.discount / 100) * 100) / 100);
  };
  const cls = (c) => (c === 'description' ? '' : ' class="r"');
  return `<table class="items" style="margin-left:${b.x}mm;width:${b.w}mm;font-size:${b.size}pt;color:${b.color}">
    <thead><tr>${b.columns.map((c) => `<th${cls(c)} style="background:${b.head}">${COLUMNS[c]}</th>`).join('')}</tr></thead>
    <tbody>${(doc.items || []).map((i) => `<tr>${b.columns.map((c) => `<td${cls(c)}>${cell(i, c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function renderReport(layout, doc, s = {}) {
  const { blocks } = cleanLayout(layout, (m) => { throw new Error(m); });
  const items = blocks.find((b) => b.type === 'items');
  const cut = items ? items.y + items.h : Infinity;
  const before = blocks.filter((b) => b !== items && b.y < cut);
  const after = blocks.filter((b) => b !== items && b.y >= cut);
  const layer = (list, top, height) => `<div class="layer" style="height:${height}mm">${list.map((b) => blockHtml(b, doc, s, top)).join('')}</div>`;
  const afterH = after.length ? Math.max(...after.map((b) => b.y + b.h)) - cut : 0;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page{size:A4;margin:0} body{margin:0;font-family:Segoe UI,Arial,sans-serif;color:#1e293b}
    .layer{position:relative;width:${PAGE.w}mm} .b{position:absolute;box-sizing:border-box;overflow:hidden}
    .t{padding:0.5mm 1mm;line-height:1.3;white-space:normal} .b img{width:100%;height:100%;object-fit:contain;object-position:left top}
    table{border-collapse:collapse} .items th{color:#fff;text-align:left;padding:1.8mm 2mm} .items td{padding:1.8mm 2mm;border-bottom:0.2mm solid #e2e8f0;vertical-align:top}
    .items tr{page-break-inside:avoid} .r{text-align:right} .tot td{padding:1mm 2mm} .tot .grand td{font-weight:700;border-top:0.4mm solid currentColor}
  </style></head><body>
  ${items ? `${layer(before, 0, items.y)}${itemsHtml(items, doc)}${layer(after, cut, afterH)}` : layer(blocks, 0, PAGE.h - 1)}
  </body></html>`;
}

// Documento fittizio per l'anteprima nel designer.
function sampleDoc() {
  const items = [
    { description: 'Consulenza tecnica\nAnalisi e progettazione', quantity: 8, unit_price: 65, discount: 0, vat_rate: 22 },
    { description: 'Materiale di installazione', quantity: 3, unit_price: 120, discount: 10, vat_rate: 22 },
  ];
  return { type: 'quote', type_name: 'Preventivo', model: 'quote', number: 'PRV-2026-0001', date: new Date().toISOString().slice(0, 10), due_date: null,
    payment_terms: 'Bonifico bancario 30 gg', notes: 'Note di esempio', subtotal: 844, vat_total: 185.68, total: 1029.68, items, parent: null,
    company: { name: 'Cliente di esempio Srl', address: 'Via Roma 1', zip: '20100', city: 'Milano', province: 'MI', vat_number: '01234567890', email: 'info@esempio.it' } };
}

// Modello iniziale proposto nel designer: simile al documento standard.
function defaultLayout() {
  return { blocks: [
    { type: 'image', src: 'logo', x: 12, y: 10, w: 50, h: 16 },
    { type: 'text', x: 12, y: 27, w: 100, h: 8, size: 16, bold: true, color: '#4f46e5', text: '{{company.name}}' },
    { type: 'text', x: 12, y: 35, w: 100, h: 16, size: 9, color: '#64748b', text: '{{company.address}}\nP.IVA {{company.vat}}\n{{company.email}} {{company.phone}}' },
    { type: 'text', x: 120, y: 12, w: 78, h: 24, size: 11, align: 'right', text: '{{doc.title}}\nN. {{doc.number}}\nData: {{doc.date}}' },
    { type: 'line', x: 12, y: 54, w: 186, h: 0.8, color: '#4f46e5' },
    { type: 'text', x: 12, y: 60, w: 90, h: 26, size: 10, bg: '#f1f5f9', text: 'Cliente\n{{customer.name}}\n{{customer.address}}\n{{customer.city}}\nP.IVA {{customer.vat_number}}' },
    { type: 'text', x: 108, y: 60, w: 90, h: 26, size: 10, bg: '#f1f5f9', text: 'Pagamento\n{{doc.payment_terms}}' },
    { type: 'items', x: 12, y: 92, w: 186, h: 10, size: 9 },
    { type: 'totals', x: 128, y: 106, w: 70, h: 18, size: 10 },
    { type: 'text', x: 12, y: 130, w: 186, h: 10, size: 9, text: '{{doc.notes}}' },
  ] };
}

module.exports = { renderReport, cleanLayout, defaultLayout, sampleDoc, FIELDS: FIELDS.map(([key, label]) => ({ key, label })), COLUMNS, TYPES, PAGE };
