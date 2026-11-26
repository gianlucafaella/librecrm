// Lettura e scrittura di fogli Excel (.xlsx con ExcelJS, incluso nell'app: funziona senza internet) e CSV.
const loadExcel = () => import('exceljs').then((m) => m.default || m);

// Valore di una cella ExcelJS → stringa, numero o data ISO.
function cellValue(x) {
  if (x == null) return '';
  if (x instanceof Date) return x.toISOString().slice(0, 10);
  if (typeof x === 'object') {
    if ('result' in x) return cellValue(x.result); // formula
    if (x.richText) return x.richText.map((t) => t.text).join('');
    if ('text' in x) return String(x.text); // link
    return '';
  }
  return x;
}

// CSV con separatore ";" o "," (rilevato dalla prima riga) e campi tra virgolette.
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// → { headers: [..], rows: [[..], ..] } senza le righe vuote.
export async function readSheet(file) {
  let grid;
  if (/\.csv$/i.test(file.name)) grid = parseCsv(await file.text());
  else {
    const ExcelJS = await loadExcel();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('Il file non contiene fogli');
    grid = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      const out = [];
      for (let c = 1; c <= ws.columnCount; c++) out.push(cellValue(r.getCell(c).value));
      grid.push(out);
    });
  }
  grid = grid.filter((r) => r.some((x) => String(x).trim() !== ''));
  if (grid.length < 2) throw new Error('Il file deve avere una riga di intestazione e almeno una riga di dati');
  return { headers: grid[0].map((h) => String(h).trim()), rows: grid.slice(1) };
}

// Scarica un .xlsx con intestazione in grassetto e colonne larghe quanto il contenuto.
export async function downloadXlsx(filename, headers, rows) {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('LibreCRM');
  ws.addRow(headers).font = { bold: true };
  rows.forEach((r) => ws.addRow(r));
  ws.columns.forEach((col, i) => { col.width = Math.min(60, Math.max(10, ...[headers[i], ...rows.map((r) => r[i])].map((x) => String(x ?? '').length + 2))); });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
