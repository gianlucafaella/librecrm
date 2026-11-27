import { useEffect, useState } from 'react';
import { PRIORITY, TICKET_STATUS, call, can, fmtDate, todayISO } from '../api';
import { Badge, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, toastError, useForm, useLoad } from '../ui';
import PhotoViewer from './Photos';

const hrs = (h) => `${Number(h || 0).toLocaleString('it-IT', { maximumFractionDigits: 2 })} h`;
const loadIf = (ok, method) => (ok ? call(method) : Promise.resolve([]));

// Garanzia della matricola e ore del contratto: si vedono subito aprendo il ticket.
function Coverage({ t }) {
  return (
    <div className="links">
      {t.asset && <Badge color={t.asset.in_warranty ? 'green' : 'red'}>Matricola {t.asset.serial}: {t.asset.in_warranty ? `in garanzia fino al ${fmtDate(t.asset.warranty_end)}` : 'fuori garanzia'}</Badge>}
      {t.contract && <Badge color={t.contract.active ? 'green' : 'red'}>
        {t.contract.name}: {t.contract.active ? 'attivo' : 'scaduto'}{t.contract.hours_included != null ? ` · ${hrs(t.contract.hours_used)} su ${hrs(t.contract.hours_included)}` : ''}
      </Badge>}
      {t.kind === 'rma' && t.product && <Badge color={t.received_at ? 'green' : 'amber'}>Reso {t.quantity} {t.product.unit} {t.product.code}: {t.received_at ? `rientrato il ${fmtDate(t.received_at)}` : 'da ricevere'}</Badge>}
    </div>
  );
}

function InterventionForm({ ticketId, item, onClose, onSaved }) {
  const [v, bind] = useForm({ date: todayISO(), hours: 1, description: '', billable: false, ...item, billable: !!item.billable });
  const save = () => run(() => call('interventions.save', { ...v, ticket_id: ticketId }), 'Intervento salvato').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog('Eliminare questo intervento?')) run(() => call('interventions.delete', { id: v.id }), 'Intervento eliminato').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.id ? 'Modifica intervento' : 'Nuovo intervento'} onClose={onClose} width={520}
      footer={<>{v.id && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <div className="form-grid">
        <Field label="Data *"><input type="date" {...bind('date')} /></Field>
        <Field label="Ore *"><input type="number" min="0.25" max="24" step="0.25" {...bind('hours')} /></Field>
        <Field label="Lavoro svolto *" wide><textarea rows="4" {...bind('description')} autoFocus /></Field>
        <label className="field check wide"><input type="checkbox" {...bind('billable', 'checkbox')} checked={!!v.billable} /><span>Da fatturare</span></label>
      </div>
    </Modal>
  );
}

function TicketEditor({ id, onClose, onChanged }) {
  const [t, setT] = useState(null);
  const [v, setV] = useState(null);
  const [lists, setLists] = useState(null);
  const [interv, setInterv] = useState(null);
  const [photos, setPhotos] = useState(null);

  async function load() {
    try {
      const [companies, contacts, assets, contracts, products, assignees] = await Promise.all([
        call('companies.list'), loadIf(can('contacts'), 'contacts.list'), loadIf(can('assets'), 'assets.list'),
        loadIf(can('contracts'), 'contracts.list'), loadIf(can('products'), 'products.list'), call('tickets.assignees'),
      ]);
      setLists({ companies, contacts, assets, contracts, products, assignees });
      if (id) { const d = await call('tickets.get', { id }); setT(d); setV(d); } else { setT({ status: 'open', interventions: [] }); setV({ kind: 'support', priority: 'normal', company_id: '' }); }
    } catch (e) { toastError(e); onClose(); }
  }
  useEffect(() => { load(); }, [id]); // eslint-disable-line
  if (!v || !lists) return null;

  const closed = t.status === 'closed';
  const ro = closed || !can('tickets', id ? 'edit' : 'create');
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const forCompany = (rows) => rows.filter((r) => String(r.company_id) === String(v.company_id));
  const save = () => run(async () => { const r = await call('tickets.save', v); onChanged(); if (!id) onClose(r.id); else load(); }, 'Ticket salvato');
  const setStatus = async (status) => {
    let resolution;
    if (['resolved', 'closed'].includes(status)) resolution = v.resolution || '';
    if (await run(() => call('tickets.setStatus', { id, status, resolution }), 'Stato aggiornato')) { load(); onChanged(); }
  };
  const receive = async () => {
    if (await confirmDialog(`Registrare il rientro a magazzino di ${v.quantity} ${t.product.unit} ${t.product.code}?`, { danger: false, okLabel: 'Merce ricevuta' })) {
      if (await run(() => call('tickets.receive', { id }), 'Merce rientrata a magazzino')) { load(); onChanged(); }
    }
  };
  const remove = async () => {
    if (await confirmDialog(`Eliminare il ticket ${t.number}?`)) if (await run(() => call('tickets.delete', { id }), 'Ticket eliminato')) { onChanged(); onClose(); }
  };
  const total = t.interventions.reduce((a, i) => a + i.hours, 0);

  return (
    <Modal width={960} onClose={() => onClose()}
      title={<>{id ? t.number : 'Nuovo ticket'} {id && <Badge color={TICKET_STATUS[t.status][1]}>{TICKET_STATUS[t.status][0]}</Badge>}</>}
      footer={<>
        {id && can('tickets', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        {id && <select className="filter" value={t.status} disabled={!can('tickets', 'edit')} onChange={(e) => setStatus(e.target.value)} title="Cambia stato">
          {Object.entries(TICKET_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>}
        <span className="spacer" />
        {id && t.kind === 'rma' && t.product_id && !t.received_at && !closed && can('tickets', 'edit') && <button className="btn" onClick={receive}>Merce ricevuta</button>}
        {!ro && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      {closed && <div className="info">Ticket chiuso il {fmtDate(t.closed_at)}: per modificarlo riaprilo dal menu dello stato.</div>}
      {id && <Coverage t={t} />}
      <div className="form-grid four">
        <Field label="Tipo"><select value={v.kind} onChange={set('kind')} disabled={ro || !!t.received_at}><option value="support">Assistenza</option><option value="rma">Reso (RMA)</option></select></Field>
        <Field label="Cliente *" wide>
          <select value={v.company_id ?? ''} onChange={(e) => setV({ ...v, company_id: e.target.value, contact_id: '', asset_id: '', contract_id: '' })} disabled={ro}>
            <option value="">— seleziona —</option>
            {lists.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Priorità"><select value={v.priority} onChange={set('priority')} disabled={ro}>{Object.entries(PRIORITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Oggetto *" wide><input value={v.subject || ''} onChange={set('subject')} disabled={ro} autoFocus={!id} /></Field>
        <Field label="Assegnato a"><select value={v.owner_id ?? ''} onChange={set('owner_id')} disabled={ro}>
          {!v.owner_id && <option value="">Me stesso</option>}
          {lists.assignees.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          {v.owner_id && !lists.assignees.some((u) => String(u.id) === String(v.owner_id)) && <option value={v.owner_id}>{t.owner_name}</option>}
        </select></Field>
        <Field label="Contatto"><select value={v.contact_id ?? ''} onChange={set('contact_id')} disabled={ro}>
          <option value="">—</option>{forCompany(lists.contacts).map((c) => <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>)}
        </select></Field>
        {can('assets') && <Field label="Matricola"><select value={v.asset_id ?? ''} onChange={set('asset_id')} disabled={ro}>
          <option value="">—</option>{forCompany(lists.assets).map((a) => <option key={a.id} value={a.id}>{a.serial} · {a.description}</option>)}
        </select></Field>}
        {can('contracts') && <Field label="Contratto"><select value={v.contract_id ?? ''} onChange={set('contract_id')} disabled={ro}>
          <option value="">—</option>{forCompany(lists.contracts).map((c) => <option key={c.id} value={c.id}>{c.name}{c.active ? '' : ' (scaduto)'}</option>)}
        </select></Field>}
        {v.kind === 'rma' && <>
          <Field label="Articolo reso"><select value={v.product_id ?? ''} onChange={set('product_id')} disabled={ro || !!t.received_at}>
            <option value="">—</option>{lists.products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </select></Field>
          <Field label="Quantità"><input type="number" min="0" step="any" value={v.quantity ?? ''} onChange={set('quantity')} disabled={ro || !!t.received_at} /></Field>
        </>}
        <Field label="Descrizione del problema" wide><textarea rows="3" value={v.description || ''} onChange={set('description')} disabled={ro} /></Field>
        <Field label="Soluzione" wide><textarea rows="2" value={v.resolution || ''} onChange={set('resolution')} disabled={ro} placeholder="Salvata quando il ticket diventa Risolto o Chiuso" /></Field>
      </div>
      {id && <>
        <div className="section-head"><h2>Interventi · {hrs(total)}</h2>
          {!closed && can('tickets', 'edit') && <button className="btn" onClick={() => setInterv({})}>+ Intervento</button>}</div>
        <Table rows={t.interventions} onRow={closed ? undefined : setInterv} empty="Nessun intervento registrato."
          columns={[
            { key: 'date', label: 'Data', render: (i) => fmtDate(i.date) },
            { key: 'user_name', label: 'Tecnico' },
            { key: 'description', label: 'Lavoro svolto' },
            { key: 'hours', label: 'Ore', right: true, render: (i) => hrs(i.hours) },
            { key: 'billable', label: '', render: (i) => (i.billable ? <Badge color="amber">da fatturare</Badge> : '') },
            { key: 'photos', label: 'Foto', render: (i) => (i.photos?.length ? <button className="btn small" onClick={(e) => { e.stopPropagation(); setPhotos(i.photos); }}>📷 Vedi foto ({i.photos.length})</button> : '') },
          ]} />
      </>}
      {photos && <PhotoViewer photos={photos} onClose={() => setPhotos(null)} />}
      {interv && <InterventionForm ticketId={id} item={interv} onClose={() => setInterv(null)} onSaved={() => { setInterv(null); load(); onChanged(); }} />}
    </Modal>
  );
}

export default function Tickets() {
  const [rows, reload] = useLoad('tickets.list');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [open, setOpen] = useState(null);
  const list = rows && rows.filter((r) => matches(r, q) && (status === 'all' || (status === 'active' ? !['resolved', 'closed'].includes(r.status) : r.status === status)));
  return (
    <>
      <PageHead title="Ticket" subtitle={list ? `${list.length} ticket` : ''}>
        <Search value={q} onChange={setQ} />
        <select className="filter" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filtro stato">
          <option value="active">Da gestire</option><option value="all">Tutti</option>
          {Object.entries(TICKET_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {can('tickets', 'create') && <button className="btn primary" onClick={() => setOpen({ id: null })}>+ Nuovo ticket</button>}
      </PageHead>
      <Table name="tickets" title="Ticket" rows={list} onRow={(r) => setOpen({ id: r.id })} empty="Nessun ticket."
        columns={[
          { key: 'number', label: 'Numero', render: (r) => <b>{r.number}</b> },
          { key: 'created_at', label: 'Aperto il', render: (r) => fmtDate(r.created_at) },
          { key: 'company_name', label: 'Cliente' },
          { key: 'subject', label: 'Oggetto' },
          { key: 'serial', label: 'Matricola' },
          { key: 'priority', label: 'Priorità', render: (r) => <Badge color={PRIORITY[r.priority][1]}>{PRIORITY[r.priority][0]}</Badge> },
          { key: 'status', label: 'Stato', render: (r) => <Badge color={TICKET_STATUS[r.status][1]}>{TICKET_STATUS[r.status][0]}</Badge> },
          { key: 'hours', label: 'Ore', right: true, render: (r) => hrs(r.hours) },
          { key: 'owner_name', label: 'Assegnato a' },
        ]} />
      {open && <TicketEditor key={open.id ?? 'new'} id={open.id} onChanged={reload} onClose={(newId) => setOpen(newId ? { id: newId } : null)} />}
    </>
  );
}
