import { useEffect, useState } from 'react';
import { call, can, eur, fmtDate } from '../api';
import { Badge, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, useForm, useLoad } from '../ui';

const hrs = (h) => `${Number(h || 0).toLocaleString('it-IT', { maximumFractionDigits: 2 })} h`;

// Modale generico di anagrafica postvendita (matricola o contratto): salva, elimina, rispetta i permessi del modulo.
function RecordForm({ module, method, title, item, onClose, onSaved, children }) {
  const canSave = can(module, item.id ? 'edit' : 'create');
  const save = () => run(() => call(`${method}.save`, item), 'Salvato').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog('Eliminare definitivamente?')) run(() => call(`${method}.delete`, { id: item.id }), 'Eliminato').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={title} onClose={onClose} width={720}
      footer={<>{item.id && can(module, 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button>{canSave && <button className="btn primary" onClick={save}>Salva</button>}</>}>
      <fieldset disabled={!canSave} className="plain"><div className="form-grid">{children}</div></fieldset>
    </Modal>
  );
}

function useCompanies() {
  const [companies] = useLoad('companies.list');
  return companies || [];
}

function AssetForm({ asset, onClose, onSaved }) {
  const [v, bind] = useForm(asset);
  const companies = useCompanies();
  const [products, setProducts] = useState([]);
  useEffect(() => { if (can('products')) call('products.list').then(setProducts).catch(() => {}); }, []);
  return (
    <RecordForm module="assets" method="assets" title={v.id ? `Matricola ${asset.serial}` : 'Nuova matricola'} item={v} onClose={onClose} onSaved={onSaved}>
      <Field label="Matricola *"><input {...bind('serial')} autoFocus /></Field>
      <Field label="Cliente *"><select {...bind('company_id')}><option value="">— seleziona —</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Descrizione *" wide><input {...bind('description')} placeholder="Es. Caldaia 24kW" /></Field>
      {products.length > 0 && <Field label="Articolo"><select {...bind('product_id')}><option value="">—</option>{products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>}
      <Field label="Data di vendita"><input type="date" {...bind('sale_date')} /></Field>
      <Field label="Fine garanzia"><input type="date" {...bind('warranty_end')} /></Field>
      <Field label="Note" wide><textarea rows="2" {...bind('notes')} /></Field>
    </RecordForm>
  );
}

export function Assets() {
  const [rows, reload] = useLoad('assets.list');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const list = rows && rows.filter((r) => matches(r, q));
  return (
    <>
      <PageHead title="Matricole e garanzie" subtitle="Apparecchi venduti ai clienti, con la scadenza della garanzia">
        <Search value={q} onChange={setQ} />
        {can('assets', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuova matricola</button>}
      </PageHead>
      <Table name="assets" title="Matricole" rows={list} onRow={setEdit} empty="Nessuna matricola registrata."
        columns={[
          { key: 'serial', label: 'Matricola', render: (r) => <b>{r.serial}</b> },
          { key: 'description', label: 'Descrizione' },
          { key: 'company_name', label: 'Cliente' },
          { key: 'sale_date', label: 'Venduta il', render: (r) => fmtDate(r.sale_date) },
          { key: 'warranty_end', label: 'Garanzia', render: (r) => (r.warranty_end ? <Badge color={r.in_warranty ? 'green' : 'red'}>{r.in_warranty ? 'fino al' : 'scaduta il'} {fmtDate(r.warranty_end)}</Badge> : '—') },
          { key: 'tickets_count', label: 'Ticket', right: true },
        ]} />
      {edit && <AssetForm asset={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}

function ContractForm({ contract, onClose, onSaved }) {
  const [v, bind] = useForm(contract);
  const companies = useCompanies();
  return (
    <RecordForm module="contracts" method="contracts" title={v.id ? `Contratto: ${contract.name}` : 'Nuovo contratto di assistenza'} item={v} onClose={onClose} onSaved={onSaved}>
      <Field label="Nome *" wide><input {...bind('name')} autoFocus placeholder="Es. Manutenzione annuale 2026" /></Field>
      <Field label="Cliente *" wide><select {...bind('company_id')}><option value="">— seleziona —</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Inizio *"><input type="date" {...bind('start_date')} /></Field>
      <Field label="Fine *"><input type="date" {...bind('end_date')} /></Field>
      <Field label="Ore incluse (vuoto = illimitate)"><input type="number" min="0" step="0.5" {...bind('hours_included')} /></Field>
      <Field label="Importo €"><input type="number" min="0" step="0.01" {...bind('amount')} /></Field>
      <Field label="Note" wide><textarea rows="2" {...bind('notes')} /></Field>
    </RecordForm>
  );
}

export function Contracts() {
  const [rows, reload] = useLoad('contracts.list');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const list = rows && rows.filter((r) => matches(r, q));
  return (
    <>
      <PageHead title="Contratti di assistenza" subtitle="Ore incluse e ore consumate dagli interventi nel periodo del contratto">
        <Search value={q} onChange={setQ} />
        {can('contracts', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuovo contratto</button>}
      </PageHead>
      <Table name="contracts" title="Contratti" rows={list} onRow={setEdit} empty="Nessun contratto."
        columns={[
          { key: 'name', label: 'Contratto', render: (r) => <b>{r.name}</b> },
          { key: 'company_name', label: 'Cliente' },
          { key: 'period', label: 'Periodo', render: (r) => `${fmtDate(r.start_date)} – ${fmtDate(r.end_date)}` },
          { key: 'hours', label: 'Ore', right: true, render: (r) => {
            const over = r.hours_included != null && r.hours_used > r.hours_included;
            return <span className={over ? 'stock-low' : ''}>{hrs(r.hours_used)}{r.hours_included != null ? ` / ${hrs(r.hours_included)}` : ''}</span>;
          } },
          { key: 'amount', label: 'Importo', right: true, render: (r) => eur(r.amount) },
          { key: 'active', label: 'Stato', render: (r) => <Badge color={r.active ? 'green' : 'gray'}>{r.active ? 'Attivo' : r.start_date > new Date().toLocaleDateString('sv-SE') ? 'Futuro' : 'Scaduto'}</Badge> },
        ]} />
      {edit && <ContractForm contract={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
