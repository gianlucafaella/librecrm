import { useState } from 'react';
import { COMPANY_KINDS, STAGES, call, can, fieldsFor } from './api';
import { Field, Modal, run } from './ui';
import { readSheet } from './xlsx';

// Campi importabili per sezione. opts = valori ammessi { codice: etichetta }: nel file vanno bene entrambi.
const PRODUCT_KINDS = { stock: 'Articolo di magazzino', sale: 'Articolo di vendita', service: 'Servizio' };
const ENTITIES = {
  companies: { title: 'aziende', fields: [
    ['name', 'Ragione sociale', { req: true }], ['kind', 'Tipo', { opts: COMPANY_KINDS }], ['vat_number', 'Partita IVA'], ['tax_code', 'Codice fiscale'],
    ['address', 'Indirizzo'], ['zip', 'CAP'], ['city', 'Città'], ['province', 'Provincia'], ['country', 'Nazione'], ['sdi_code', 'Codice destinatario SDI'],
    ['pec', 'PEC'], ['email', 'Email'], ['phone', 'Telefono'], ['website', 'Sito web'], ['industry', 'Settore'], ['notes', 'Note']] },
  contacts: { title: 'contatti', fields: [
    ['first_name', 'Nome', { req: true }], ['last_name', 'Cognome', { req: true }], ['company', 'Azienda (ragione sociale)'],
    ['job_title', 'Ruolo'], ['email', 'Email'], ['phone', 'Telefono'], ['notes', 'Note']] },
  products: { title: 'articoli', fields: [
    ['code', 'Codice', { req: true }], ['name', 'Descrizione', { req: true }], ['kind', 'Tipo', { opts: PRODUCT_KINDS }], ['unit', 'Unità di misura'],
    ['barcode', 'Codice a barre'], ['category', 'Categoria'], ['price', 'Prezzo', { num: true }], ['cost', 'Costo', { num: true }],
    ['vat_rate', 'IVA %', { num: true }], ['min_stock', 'Scorta minima', { num: true }], ['notes', 'Note']] },
  opportunities: { title: 'opportunità', fields: [
    ['title', 'Titolo', { req: true }], ['company', 'Azienda (ragione sociale)', { req: true }], ['stage', 'Fase', { opts: Object.fromEntries(STAGES.map((s) => [s.id, s.label])) }],
    ['amount', 'Valore', { num: true }], ['probability', 'Probabilità', { num: true }], ['expected_close', 'Chiusura prevista', { date: true }],
    ['source', 'Origine'], ['notes', 'Note']] },
};

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9àèéìòù]/g, '');

function fieldList(entity) {
  const base = ENTITIES[entity].fields.map(([key, label, o = {}]) => ({ key, label, ...o }));
  const custom = fieldsFor(entity).map((f) => ({ key: `custom.${f.id}`, label: f.label, req: f.required && f.kind !== 'bool',
    num: f.kind === 'number', date: f.kind === 'date', bool: f.kind === 'bool' }));
  return [...base, ...custom];
}

// Valore del foglio → valore atteso dal server.
function convert(f, x) {
  if (x === '' || x == null) return null;
  if (f.opts) {
    const s = norm(x);
    return Object.entries(f.opts).find(([k, l]) => norm(k) === s || norm(l) === s)?.[0] ?? String(x);
  }
  if (f.num && typeof x === 'string') { const t = x.replace(/[€%\s]/g, ''); return t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t; }
  if (f.date && typeof x === 'string') { const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(x.trim()); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : x; }
  if (f.bool) return ['sì', 'si', 'x', '1', 'true', 'vero'].includes(String(x).trim().toLowerCase());
  return x;
}

// Pulsante "Importa": file → mappatura colonne → verifica → importazione (tutto o niente).
export function ImportButton({ entity, onDone }) {
  const [open, setOpen] = useState(false);
  if (!can(entity, 'create')) return null;
  return <>
    <button className="btn ghost" onClick={() => setOpen(true)}>Importa</button>
    {open && <ImportDialog entity={entity} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onDone(); }} />}
  </>;
}

function ImportDialog({ entity, onClose, onDone }) {
  const fields = fieldList(entity);
  const [sheet, setSheet] = useState(null);
  const [map, setMap] = useState({});
  const [check, setCheck] = useState(null);

  const load = (file) => file && run(async () => {
    const s = await readSheet(file);
    setSheet(s); setCheck(null);
    // Abbinamento automatico per nome di colonna (etichetta o nome tecnico del campo).
    setMap(Object.fromEntries(fields.map((f) => [f.key, s.headers.findIndex((h) => norm(h) === norm(f.label) || norm(h) === norm(f.key))]).filter(([, i]) => i >= 0)));
  });
  const rows = () => sheet.rows.map((r) => Object.fromEntries(fields.filter((f) => map[f.key] >= 0).map((f) => [f.key, convert(f, r[map[f.key]])])));
  const missing = fields.filter((f) => f.req && !(map[f.key] >= 0));
  const send = (commit) => run(async () => {
    const res = await call('import.run', { entity, rows: rows(), commit });
    setCheck(res);
    if (res.imported) onDone();
  }, commit ? `${sheet.rows.length} righe importate` : null);

  return (
    <Modal title={`Importa ${ENTITIES[entity].title}`} onClose={onClose} width={720}
      footer={<>
        <span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        {sheet && <button className="btn" disabled={missing.length > 0} onClick={() => send(false)}>Verifica</button>}
        {sheet && <button className="btn primary" disabled={!check || check.errorCount > 0} onClick={() => send(true)}>Importa {sheet.rows.length} righe</button>}
      </>}>
      <Field label="File Excel (.xlsx) o CSV, con i nomi delle colonne nella prima riga">
        <input type="file" accept=".xlsx,.csv" onChange={(e) => load(e.target.files[0])} />
      </Field>
      {sheet && <>
        <p className="muted">{sheet.rows.length} righe trovate. Scegli quale colonna del file va in ogni campo (* obbligatorio).</p>
        <div className="import-map">
          {fields.map((f) => (
            <Field key={f.key} label={f.label + (f.req ? ' *' : '')}>
              <select value={map[f.key] ?? -1} onChange={(e) => { setMap((m) => ({ ...m, [f.key]: Number(e.target.value) })); setCheck(null); }}>
                <option value={-1}>— non importare —</option>
                {sheet.headers.map((h, i) => <option key={i} value={i}>{h || `Colonna ${i + 1}`}</option>)}
              </select>
            </Field>))}
        </div>
        {missing.length > 0 && <p className="muted">Manca la colonna per: {missing.map((f) => f.label).join(', ')}.</p>}
        {check && (check.errorCount
          ? <div className="import-errors"><b>{check.errorCount} righe con errori: nessuna riga è stata salvata.</b>
              {check.errors.map((e) => <div key={e.row}>Riga {e.row}: {e.error}</div>)}</div>
          : !check.imported && <p><b>Verifica superata:</b> tutte le {check.total} righe sono valide.</p>)}
      </>}
    </Modal>
  );
}
