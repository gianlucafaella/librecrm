import { useEffect, useState } from 'react';
import { DOC_STATUS, VAT_NATURES, call, can, docType, eur, fmtDate, lineNet, parseCustom, partyLabel, system, todayISO, totals } from '../api';
import { Badge, CustomFields, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, toast, toastError, useLoad } from '../ui';
import { ShipmentForm } from './Shipments';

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
  const setItem = (n, k) => (e) => setV({ ...v, items: v.items.map((it, i) => (i === n ? { ...it, [k]: e.target.value } : it)) });
  // Scelta di un articolo di magazzino: descrizione, prezzo (costo negli acquisti) e IVA dall'anagrafica.
  const pickProduct = (n) => (e) => {
    const p = products.find((x) => String(x.id) === e.target.value);
    setV({ ...v, items: v.items.map((it, i) => (i !== n ? it : p
      ? { ...it, product_id: p.id, description: p.name, unit_price: t.direction === 'purchase' ? p.cost : p.price, vat_rate: p.vat_rate }
      : { ...it, product_id: null })) });
  };
  const xml = () => run(async () => { const f = await system('xml', { id }); if (f) toast('File XML salvato'); });
  const addItem = () => setV({ ...v, items: [...v.items, { description: '', quantity: 1, unit_price: 0, discount: 0, vat_rate: v.items.at(-1)?.vat_rate ?? 22 }] });
  const delItem = (n) => setV({ ...v, items: v.items.filter((_, i) => i !== n) });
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
        {id && t.model === 'order' && t.direction !== 'purchase' && doc.status !== 'cancelled' && can('shipments', 'create') && <button className="btn" onClick={() => setShip({ order_id: id, address: shipAddress, status: 'prepared' })}>Nuova spedizione</button>}
        {id && targets.map((c) => <button key={c} className="btn" onClick={() => convert(c)}>Crea {docType(c).name.toLowerCase()}</button>)}
        {!ro && can(type, id ? 'edit' : 'create') && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      {ro && <div className="info">Documento in sola lettura nello stato attuale.</div>}
      {doc.paid_date && <div className="info">{t.direction === 'purchase' ? 'Pagata' : 'Incassata'} il {fmtDate(doc.paid_date)}{doc.payment_method ? ` · ${doc.payment_method}` : ''}</div>}
      {(doc.parent || doc.children.length > 0 || doc.shipments.length > 0) && (
        <div className="links">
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
      </div>
      <CustomFields entity="documents" docType={t.code} value={v.custom} disabled={ro} onChange={(c) => setV({ ...v, custom: c })} />
      <table className="items">
        <thead><tr>{products.length > 0 && <th>Articolo</th>}<th>Descrizione</th><th className="r">Q.tà</th><th className="r">Prezzo €</th><th className="r">Sconto %</th><th className="r">IVA %</th><th className="r">Importo</th><th /></tr></thead>
        <tbody>
          {v.items.map((it, n) => (
            <tr key={n}>
              {products.length > 0 && <td className="item-product">
                <select value={it.product_id ?? ''} onChange={pickProduct(n)} disabled={ro} aria-label="Articolo">
                  <option value="">— libero —</option>
                  {products.filter((p) => p.active || p.id === it.product_id).map((p) => <option key={p.id} value={p.id}>{p.code}{p.kind === 'service' ? ' (servizio)' : p.kind === 'sale' ? ' (vendita)' : ''}</option>)}
                </select>
              </td>}
              <td><textarea rows="1" value={it.description} onChange={setItem(n, 'description')} disabled={ro} placeholder="Descrizione prodotto o servizio" /></td>
              <td><input type="number" min="0" step="any" value={it.quantity} onChange={setItem(n, 'quantity')} disabled={ro} /></td>
              <td><input type="number" min="0" step="0.01" value={it.unit_price} onChange={setItem(n, 'unit_price')} disabled={ro} /></td>
              <td><input type="number" min="0" max="100" step="any" value={it.discount} onChange={setItem(n, 'discount')} disabled={ro} /></td>
              <td><input type="number" min="0" max="100" step="any" value={it.vat_rate} onChange={setItem(n, 'vat_rate')} disabled={ro} />
                {Number(it.vat_rate) === 0 && <select className="nature" value={it.vat_nature || ''} onChange={setItem(n, 'vat_nature')} disabled={ro} aria-label="Natura IVA" title="Natura IVA (obbligatoria per la fattura elettronica)">
                  <option value="">Natura…</option>
                  {Object.entries(VAT_NATURES).map(([k, l]) => <option key={k} value={k} title={l}>{k}</option>)}
                </select>}
              </td>
              <td className="r"><b>{eur(lineNet(it))}</b></td>
              <td>{!ro && v.items.length > 1 && <button className="icon-btn" title="Rimuovi riga" onClick={() => delItem(n)}>✕</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!ro && <button className="btn ghost small" onClick={addItem}>+ Aggiungi riga</button>}
      <div className="doc-bottom">
        <Field label="Note"><textarea rows="3" value={v.notes || ''} onChange={set('notes')} disabled={ro} /></Field>
        <div className="totals">
          <div><span>Imponibile</span><b>{eur(tot.subtotal)}</b></div>
          <div><span>IVA</span><b>{eur(tot.vat_total)}</b></div>
          <div className="grand"><span>Totale</span><b>{eur(tot.total)}</b></div>
        </div>
      </div>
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
      <Table rows={list} onRow={(r) => setOpen({ id: r.id })} empty={`Nessun documento "${t.name}".`}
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
