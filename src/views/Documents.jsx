import { useEffect, useState } from 'react';
import { DOC_STATUS, SDI_STATUS, call, can, docType, eur, fmtDate, parseCustom, partyLabel, system, todayISO, totals } from '../api';
import { Badge, CustomFields, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, toast, toastError, useLoad } from '../ui';
import { ShipmentForm } from './Shipments';
import ItemsTable from './Items';
import Attachments from './Attachments';

const addDays = (d, n) => { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + n); return t.toLocaleDateString('sv-SE'); };
// Stati, scadenze e regole dipendono dal modello della causale (preventivo, ordine, fattura).
const DUE_LABEL = { quote: 'Valido fino al', order: 'Consegna prevista', invoice: 'Scadenza pagamento' };
const statuses = (type) => DOC_STATUS[docType(type).model];

export function StatusBadge({ type, doc }) {
  if (docType(type).model === 'invoice' && doc.status === 'issued' && doc.due_date && doc.due_date < todayISO()) return <Badge color="red">Scaduta</Badge>;
  const [label, color] = statuses(type)[doc.status] || [doc.status, 'gray'];
  return <Badge color={color}>{label}</Badge>;
}

function DocumentEditor({ type, id, onClose, onChanged, openDoc }) {
  const t = docType(type);
  const [doc, setDoc] = useState(null);
  const [v, setV] = useState(null);
  const [companies] = useLoad('companies.list');
  const [whs] = useLoad('warehouses.list');
  const [ship, setShip] = useState(null);
  const [products, setProducts] = useState([]);
  useEffect(() => { if (can('products')) call('products.list').then(setProducts).catch(toastError); }, []);

  async function load() {
    try {
      if (id) {
        const d = await call('documents.get', { id });
        setDoc(d); setV({ ...d, custom: parseCustom(d.custom) });
      } else {
        const s = await call('settings.get');
        const date = todayISO();
        const vat = Number(s.default_vat ?? 22);
        setDoc({ type, editable: true, items: [], children: [], shipments: [] });
        setV({ type, date, due_date: addDays(date, Number(s.quote_validity_days ?? 30)), payment_terms: s.default_payment_terms || '',
          company_id: '', notes: '', custom: {}, items: [{ description: '', quantity: 1, unit_price: 0, discount: 0, vat_rate: vat }] });
      }
    } catch (e) { toastError(e); onClose(); }
  }
  useEffect(() => { load(); }, [id]); // eslint-disable-line
  if (!v) return null;

  const ro = !doc.editable;
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const xml = () => run(async () => { const f = await system('xml', { id }); if (f) toast('File XML salvato'); });
  const sdiSend = async () => {
    if (!(await confirmDialog(`Inviare la fattura ${doc.number} allo SdI tramite l'intermediario?`, { danger: false, okLabel: 'Invia' }))) return;
    run(() => call('sdi.send', { id }), "Fattura inviata all'intermediario").then((ok) => ok && load());
  };
  const sdiRefresh = () => run(async () => { const r = await call('sdi.refresh', { id }); toast(`Stato SdI: ${SDI_STATUS[r.status][0]}`, r.ok ? 'success' : 'error'); load(); });
  const tot = totals(v.items);

  const save = () => run(async () => {
    const r = await call('documents.save', v);
    onChanged();
    if (!id) openDoc(type, r.id); else load();
  }, 'Documento salvato');

  const setStatus = async (status) => {
    if (['cancelled', 'rejected'].includes(status) && !(await confirmDialog(`Confermi il cambio di stato in "${statuses(type)[status][0]}"?`))) return;
    if (await run(() => call('documents.setStatus', { id, status }), 'Stato aggiornato')) { load(); onChanged(); }
  };

  const targets = t.converts_to.filter((c) => can(c, 'create'));
  const convert = async (target) => {
    const label = `Crea ${docType(target).name.toLowerCase()}`;
    if (doc.editable && !(await run(() => call('documents.save', v)))) return;
    if (!(await confirmDialog(`${label} da ${doc.number}? Le righe verranno copiate.`, { danger: false, okLabel: label }))) return;
    run(async () => { const r = await call('documents.convert', { id, target }); onChanged(); openDoc(target, r.id); }, `${docType(target).name}: documento creato`);
  };

  const remove = async () => {
    if (await confirmDialog(`Eliminare definitivamente ${doc.number}?`)) {
      if (await run(() => call('documents.delete', { id }), 'Documento eliminato')) { onChanged(); onClose(); }
    }
  };

  const pdf = () => run(async () => { const f = await system('pdf', { id }); if (f) toast('PDF salvato'); });

  const company = (companies || []).find((c) => String(c.id) === String(v.company_id));
  const shipAddress = company ? [company.address, [company.zip, company.city, company.province].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '';

  return (
    <Modal width={1000} onClose={onClose}
      title={<>{t.name} {doc.number || '(nuovo)'} {doc.status && <StatusBadge type={type} doc={doc} />}</>}
      footer={<>
        {id && t.model !== 'invoice' && can(type, 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        {id && <select className="filter" value={doc.status} disabled={!can(type, 'edit')} onChange={(e) => setStatus(e.target.value)} title="Cambia stato">
          {Object.entries(statuses(type)).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>}
        <span className="spacer" />
        {id && <button className="btn" onClick={pdf}>Esporta PDF</button>}
        {id && t.fpa_type && t.direction === 'sale' && doc.status !== 'cancelled' && <button className="btn" onClick={xml}>XML FatturaPA</button>}
        {id && doc.sdi_status && <Badge color={SDI_STATUS[doc.sdi_status][1]}>SdI: {SDI_STATUS[doc.sdi_status][0]}</Badge>}
        {id && doc.sdi_ref && <button className="btn ghost" onClick={sdiRefresh}>Aggiorna stato SdI</button>}
        {id && t.fpa_type && t.direction === 'sale' && doc.status !== 'cancelled' && can(type, 'edit') && (!doc.sdi_ref || ['rejected', 'error'].includes(doc.sdi_status))
          && <button className="btn" onClick={sdiSend}>Invia allo SdI</button>}
        {id && t.model === 'order' && t.direction !== 'purchase' && doc.status !== 'cancelled' && can('shipments', 'create') && <button className="btn" onClick={() => setShip({ order_id: id, address: shipAddress, status: 'prepared' })}>Nuova spedizione</button>}
        {id && targets.map((c) => <button key={c} className="btn" onClick={() => convert(c)}>Crea {docType(c).name.toLowerCase()}</button>)}
        {!ro && can(type, id ? 'edit' : 'create') && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      {ro && <div className="info">Documento in sola lettura nello stato attuale.</div>}
      {doc.paid_date && <div className="info">{t.direction === 'purchase' ? 'Pagata' : 'Incassata'} il {fmtDate(doc.paid_date)}{doc.payment_method ? ` · ${doc.payment_method}` : ''}</div>}
      {(doc.opportunity || doc.parent || doc.children.length > 0 || doc.shipments.length > 0) && (
        <div className="links">
          {doc.opportunity && <button className="chip" onClick={() => openDoc('opportunities', doc.opportunity.id)}>← Opportunità {doc.opportunity.title}</button>}
          {doc.parent && <button className="chip" onClick={() => openDoc(doc.parent.type, doc.parent.id)}>← {docType(doc.parent.type).name} {doc.parent.number}</button>}
          {doc.children.map((c) => <button key={c.id} className="chip" onClick={() => openDoc(c.type, c.id)}>→ {docType(c.type).name} {c.number}</button>)}
          {doc.shipments.map((s) => <button key={s.id} className="chip" onClick={() => setShip(s)}>🚚 {s.number}</button>)}
        </div>
      )}
      <div className="form-grid four">
        <Field label={`${partyLabel(type)} *`} wide>
          <select value={v.company_id ?? ''} onChange={set('company_id')} disabled={ro}>
            <option value="">— seleziona —</option>
            {(companies || []).filter((c) => String(c.id) === String(v.company_id) || c.kind === 'both' || c.kind === (t.direction === 'purchase' ? 'supplier' : 'customer'))
              .map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Data *"><input type="date" value={v.date || ''} onChange={set('date')} disabled={ro || !!id} /></Field>
        <Field label={DUE_LABEL[t.model]}><input type="date" value={v.due_date || ''} onChange={set('due_date')} disabled={ro} /></Field>
        <Field label="Condizioni di pagamento" wide><input value={v.payment_terms || ''} onChange={set('payment_terms')} disabled={ro} placeholder="Es. Bonifico 30 gg data fattura" /></Field>
        {(whs || []).filter((w) => w.active).length > 1 && (
          <Field label="Magazzino"><select value={v.warehouse_id || 1} onChange={set('warehouse_id')} disabled={ro}>
            {whs.filter((w) => w.active || w.id === v.warehouse_id).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>)}
      </div>
      <CustomFields entity="documents" docType={t.code} value={v.custom} disabled={ro} onChange={(c) => setV({ ...v, custom: c })} />
      <ItemsTable items={v.items} onChange={(items) => setV({ ...v, items })} products={products} ro={ro} purchase={t.direction === 'purchase'} />
      <div className="doc-bottom">
        <Field label="Note"><textarea rows="3" value={v.notes || ''} onChange={set('notes')} disabled={ro} /></Field>
        <div className="totals">
          <div><span>Imponibile</span><b>{eur(tot.subtotal)}</b></div>
          <div><span>IVA</span><b>{eur(tot.vat_total)}</b></div>
          <div className="grand"><span>Totale</span><b>{eur(tot.total)}</b></div>
        </div>
      </div>
      {id && doc.attachments_allowed && <Attachments documentId={id} canEdit={can(type, 'edit')} />}
      {ship && <ShipmentForm shipment={ship} onClose={() => setShip(null)} onSaved={() => { setShip(null); load(); onChanged(); }} />}
    </Modal>
  );
}

export default function Documents({ type, go, openId }) {
  const t = docType(type);
  const [rows, reload] = useLoad('documents.list', { type });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(openId ? { id: openId } : null);
  useEffect(() => { if (openId) setOpen({ id: openId }); }, [openId]);

  // Collegamenti tra documenti: stesso tipo → riapre qui, tipo diverso → cambia sezione.
  const openDoc = (t, id) => (t === type ? setOpen({ id }) : go(t, id));
  const list = rows && rows.filter((r) => matches(r, q) && (!status || r.status === status));
  const sum = (list || []).reduce((a, r) => a + (r.status === 'cancelled' ? 0 : r.total), 0);

  return (
    <>
      <PageHead title={t.plural} subtitle={list ? `${list.length} documenti · ${eur(sum)}` : ''}>
        <Search value={q} onChange={setQ} />
        <select className="filter" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Tutti gli stati</option>
          {Object.entries(statuses(type)).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {t.direct && can(type, 'create') && <button className="btn primary" onClick={() => setOpen({ id: null })}>+ Nuovo</button>}
      </PageHead>
      {!t.direct && <p className="hint">{t.plural}: si creano da un altro documento con il pulsante “Crea {t.name.toLowerCase()}”.</p>}
      <Table name={`documents.${t.code}`} title={t.plural} rows={list} onRow={(r) => setOpen({ id: r.id })} empty={`Nessun documento "${t.name}".`}
        columns={[
          { key: 'number', label: 'Numero', render: (r) => <b>{r.number}</b> },
          { key: 'date', label: 'Data', render: (r) => fmtDate(r.date) },
          { key: 'company_name', label: partyLabel(type) },
          { key: 'parent_number', label: 'Origine' },
          { key: 'due_date', label: DUE_LABEL[t.model], render: (r) => fmtDate(r.due_date) },
          { key: 'total', label: 'Totale', right: true, render: (r) => <b>{eur(r.total)}</b> },
          { key: 'status', label: 'Stato', render: (r) => <StatusBadge type={type} doc={r} /> },
          { key: 'owner_name', label: 'Responsabile' },
        ]} />
      {open && <DocumentEditor key={open.id ?? 'new'} type={type} id={open.id} openDoc={openDoc} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}
