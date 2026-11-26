import { useState } from 'react';
import { SHIP_STATUS, call, can, fmtDate } from '../api';
import { Badge, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, useForm, useLoad } from '../ui';

export function ShipmentForm({ shipment, onClose, onSaved }) {
  const [v, bind] = useForm(shipment);
  const save = () => run(() => call('shipments.save', v), 'Spedizione salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare la spedizione ${v.number}?`)) run(() => call('shipments.delete', { id: v.id }), 'Spedizione eliminata').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.id ? `Spedizione ${v.number}` : 'Nuova spedizione'} onClose={onClose}
      footer={<>
        {v.id && v.status === 'prepared' && can('shipments', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        <span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        {can('shipments', v.id ? 'edit' : 'create') && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      <div className="form-grid">
        <Field label="Stato">
          <select {...bind('status')}>{Object.entries(SHIP_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
        <Field label="Corriere"><input {...bind('carrier')} placeholder="Es. BRT, GLS, DHL" /></Field>
        <Field label="Numero tracking"><input {...bind('tracking_number')} /></Field>
        <Field label="Colli"><input type="number" min="0" {...bind('packages')} /></Field>
        <Field label="Peso (kg)"><input type="number" min="0" step="0.01" {...bind('weight')} /></Field>
        <Field label="Data spedizione"><input type="date" {...bind('ship_date')} /></Field>
        <Field label="Data consegna"><input type="date" {...bind('delivered_date')} /></Field>
        <Field label="Indirizzo di consegna *" wide><textarea rows="2" {...bind('address')} /></Field>
        <Field label="Note" wide><textarea rows="2" {...bind('notes')} /></Field>
      </div>
      <p className="hint">Quando la spedizione passa a “Spedita”, l'ordine collegato viene impostato su “Spedito”.</p>
    </Modal>
  );
}

export default function Shipments({ go }) {
  const [rows, reload] = useLoad('shipments.list');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  return (
    <>
      <PageHead title="Spedizioni" subtitle="Documenti di trasporto collegati agli ordini">
        <Search value={q} onChange={setQ} />
      </PageHead>
      <p className="hint">Le spedizioni si creano dall'ordine (pulsante “Nuova spedizione”).</p>
      <Table name="shipments" title="Spedizioni" rows={rows && rows.filter((r) => matches(r, q))} onRow={setEdit} empty="Nessuna spedizione."
        columns={[
          { key: 'number', label: 'DDT', render: (r) => <b>{r.number}</b> },
          { key: 'order_number', label: 'Ordine', render: (r) => <a className="link" onClick={(e) => { e.stopPropagation(); go('order', r.order_id); }}>{r.order_number}</a> },
          { key: 'company_name', label: 'Cliente' },
          { key: 'carrier', label: 'Corriere' },
          { key: 'tracking_number', label: 'Tracking' },
          { key: 'ship_date', label: 'Spedita il', render: (r) => fmtDate(r.ship_date) },
          { key: 'delivered_date', label: 'Consegnata il', render: (r) => fmtDate(r.delivered_date) },
          { key: 'status', label: 'Stato', render: (r) => <Badge color={SHIP_STATUS[r.status][1]}>{SHIP_STATUS[r.status][0]}</Badge> },
        ]} />
      {edit && <ShipmentForm shipment={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
