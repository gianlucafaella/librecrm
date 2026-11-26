import { useEffect, useState } from 'react';
import { call, can, eur, fmtDate } from '../api';
import { Badge, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, toastError, useForm, useLoad } from '../ui';
import { ImportButton } from '../Importer';

const KINDS = { stock: 'Articolo di magazzino', sale: 'Articolo di vendita', service: 'Servizio' };
const KIND_SHORT = { stock: 'Magazzino', sale: 'Vendita', service: 'Servizio' };
const qty = (n) => Number(n || 0).toLocaleString('it-IT', { maximumFractionDigits: 3 });

// Scheda articolo: anagrafica, giacenza, movimenti e rettifica manuale.
function ProductForm({ product, onClose, onSaved, go }) {
  const [v, bind, setV] = useForm({ kind: 'stock', unit: 'pz', vat_rate: 22, price: 0, cost: 0, min_stock: 0, active: true, ...product, active: product.active !== 0 });
  const [detail, setDetail] = useState(null);
  const [adj, bindAdj, setAdj] = useForm({ quantity: '', reason: '', warehouse_id: 1 });
  const [tr, bindTr, setTr] = useForm({ quantity: '', from_id: 1, to_id: '' });
  const [whs] = useLoad('warehouses.list');
  const [locs] = useLoad('locations.list');
  const active = (whs || []).filter((w) => w.active);
  const multi = active.length > 1;
  const whSelect = (b) => <select {...b}>{active.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>;
  const load = () => product.id && call('products.get', { id: product.id }).then(setDetail).catch(toastError);
  useEffect(() => { load(); }, []); // eslint-disable-line
  const canEdit = can('products', v.id ? 'edit' : 'create');
  const isStock = v.kind === 'stock';

  const save = () => run(() => call('products.save', v), 'Articolo salvato').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare l'articolo "${v.code}"?`)) run(() => call('products.delete', { id: v.id }), 'Articolo eliminato').then((ok) => ok && onSaved());
  };
  const adjust = () => run(() => call('stock.adjust', { product_id: v.id, ...adj }), 'Movimento registrato').then((ok) => { if (ok) { setAdj((a) => ({ ...a, quantity: '', reason: '' })); load(); } });
  const setLocation = (warehouse_id, location_id) => run(() => call('products.setLocation', { product_id: v.id, warehouse_id, location_id: location_id || null }), 'Ubicazione aggiornata').then((ok) => ok && load());
  const transfer = () => run(() => call('stock.transfer', { product_id: v.id, ...tr }), 'Trasferimento registrato').then((ok) => { if (ok) { setTr((t) => ({ ...t, quantity: '' })); load(); } });

  return (
    <Modal title={v.id ? `${KINDS[product.kind]} ${product.code}` : 'Nuovo articolo o servizio'} onClose={onClose} width={820}
      footer={<>{v.id && can('products', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Chiudi</button>{canEdit && <button className="btn primary" onClick={save}>Salva</button>}</>}>
      <div className="form-grid four">
        <Field label="Tipo *"><select {...bind('kind')} disabled={!canEdit}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Codice *"><input {...bind('code')} autoFocus={!v.id} disabled={!canEdit} /></Field>
        <Field label="Descrizione *" wide><input {...bind('name')} disabled={!canEdit} /></Field>
        <Field label="Unità di misura"><input {...bind('unit')} maxLength="10" placeholder={v.kind === 'service' ? 'h' : 'pz'} disabled={!canEdit} /></Field>
        <Field label="Codice a barre"><input {...bind('barcode')} maxLength="50" disabled={!canEdit} /></Field>
        <Field label="Categoria"><input {...bind('category')} maxLength="60" disabled={!canEdit} /></Field>
        <Field label="Prezzo di vendita €"><input type="number" min="0" step="0.01" {...bind('price')} disabled={!canEdit} /></Field>
        <Field label="Costo d'acquisto €"><input type="number" min="0" step="0.01" {...bind('cost')} disabled={!canEdit} /></Field>
        <Field label="IVA %"><input type="number" min="0" max="100" {...bind('vat_rate')} disabled={!canEdit} /></Field>
        {isStock && <Field label="Scorta minima"><input type="number" min="0" step="any" {...bind('min_stock')} disabled={!canEdit} /></Field>}
        <Field label="Note" wide><input {...bind('notes')} disabled={!canEdit} /></Field>
        <label className="field check"><input type="checkbox" {...bind('active', 'checkbox')} checked={!!v.active} disabled={!canEdit} /><span>Attivo</span></label>
      </div>
      {detail && detail.kind === 'stock' && <>
        <div className="section-head"><h2>Giacenza: <span className={detail.stock < detail.min_stock ? 'stock-low' : ''}>{qty(detail.stock)} {detail.unit}</span></h2></div>
        {multi && <div className="stock-chips">{detail.stockBy.map((w) => <Badge key={w.warehouse_id} color={w.stock < 0 ? 'red' : 'gray'}>{w.name}: {qty(w.stock)}</Badge>)}</div>}
        {(locs || []).length > 0 && (
          <div className="loc-pick">
            {detail.stockBy.filter((w) => (locs || []).some((l) => l.warehouse_id === w.warehouse_id)).map((w) => (
              <Field key={w.warehouse_id} label={`Ubicazione${multi ? ` · ${w.name}` : ''}`}>
                <select value={w.location_id ?? ''} disabled={!can('products', 'edit')} onChange={(e) => setLocation(w.warehouse_id, e.target.value)}>
                  <option value="">— nessuna —</option>
                  {locs.filter((l) => l.warehouse_id === w.warehouse_id && (l.active || l.id === w.location_id)).map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}
                </select>
              </Field>))}
          </div>)}
        {can('products', 'edit') && (
          <div className="row adjust">
            {multi && <Field label="Magazzino">{whSelect(bindAdj('warehouse_id'))}</Field>}
            <Field label="Rettifica (+ carico, − scarico)"><input type="number" step="any" {...bindAdj('quantity')} placeholder="Es. -2" /></Field>
            <Field label="Motivo"><input {...bindAdj('reason')} placeholder="Es. Inventario, merce danneggiata" /></Field>
            <button className="btn" onClick={adjust} disabled={!adj.quantity || !adj.reason}>Registra movimento</button>
          </div>
        )}
        {can('products', 'edit') && multi && (
          <div className="row adjust">
            <Field label="Trasferisci quantità"><input type="number" min="0" step="any" {...bindTr('quantity')} /></Field>
            <Field label="Da">{whSelect(bindTr('from_id'))}</Field>
            <Field label="A"><select {...bindTr('to_id')}><option value="">—</option>{active.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
            <button className="btn" onClick={transfer} disabled={!tr.quantity || !tr.to_id}>Trasferisci</button>
          </div>
        )}
        <Table rows={detail.moves} empty="Nessun movimento."
          onRow={(m) => m.document_id && go && go(m.doc_type, m.document_id)}
          columns={[
            { key: 'date', label: 'Data', render: (m) => fmtDate(m.date) },
            { key: 'reason', label: 'Causale', render: (m) => m.reason },
            ...(multi ? [{ key: 'warehouse_name', label: 'Magazzino' }] : []),
            { key: 'quantity', label: 'Quantità', right: true, render: (m) => <b style={{ color: m.quantity < 0 ? 'var(--danger)' : 'inherit' }}>{m.quantity > 0 ? '+' : ''}{qty(m.quantity)}</b> },
            { key: 'user_name', label: 'Utente' },
          ]} />
      </>}
    </Modal>
  );
}

export default function Products({ go }) {
  const [rows, reload] = useLoad('products.list');
  const [q, setQ] = useState('');
  const [low, setLow] = useState(false);
  const [kind, setKind] = useState('');
  const [edit, setEdit] = useState(null);
  const list = rows && rows.filter((r) => matches(r, q) && (!kind || r.kind === kind) && (!low || (r.kind === 'stock' && r.active && r.stock < r.min_stock)));
  const value = (list || []).reduce((a, r) => a + (r.kind === 'stock' ? Math.max(r.stock, 0) * r.cost : 0), 0);
  return (
    <>
      <PageHead title="Articoli e servizi" subtitle={list ? `${list.length} ${list.length === 1 ? "voce" : "voci"} · valore del magazzino a costo ${eur(value)}` : ''}>
        <Search value={q} onChange={setQ} />
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Tipo" style={{ width: "auto" }}><option value="">Tutti i tipi</option>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <label className="check"><input type="checkbox" checked={low} onChange={(e) => setLow(e.target.checked)} /> Sotto scorta</label>
        <ImportButton entity="products" onDone={reload} />
        {can('products', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuovo</button>}
      </PageHead>
      <Table name="products" title="Articoli" rows={list} onRow={setEdit} empty="Nessun articolo o servizio."
        columns={[
          { key: 'code', label: 'Codice', render: (r) => <b>{r.code}</b> },
          { key: 'name', label: 'Descrizione', render: (r) => <>{r.name} {!r.active && <Badge>disattivato</Badge>}</> },
          { key: 'kind', label: 'Tipo', render: (r) => <Badge color={r.kind === 'stock' ? 'blue' : r.kind === 'service' ? 'green' : 'gray'}>{KIND_SHORT[r.kind]}</Badge> },
          { key: 'category', label: 'Categoria' },
          { key: 'price', label: 'Prezzo', right: true, render: (r) => eur(r.price) },
          { key: 'cost', label: 'Costo', right: true, render: (r) => eur(r.cost) },
          { key: 'stock', label: 'Giacenza', right: true, render: (r) => r.kind === 'stock' ? <span className={r.stock < r.min_stock ? 'stock-low' : ''}>{qty(r.stock)} {r.unit}</span> : '—' },
          { key: 'min_stock', label: 'Scorta min.', right: true, render: (r) => r.kind === 'stock' ? qty(r.min_stock) : '—' },
        ]} />
      {edit && <ProductForm product={edit} go={go} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
