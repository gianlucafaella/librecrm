import { useState } from 'react';
import { adminArea, call } from '../api';
import { Badge, Field, Modal, PageHead, confirmDialog, run, useForm, useLoad } from '../ui';

// Struttura del magazzino: magazzini e ubicazioni a livelli (es. Zona A › Scaffale 3 › Ripiano 2).
// Modifiche solo dall'amministratore sul server; gli altri utenti con accesso agli articoli la consultano.
function WarehouseForm({ item, onClose, onSaved }) {
  const [v, bind] = useForm({ active: true, ...item, active: item.active !== 0 });
  const save = () => run(() => call('warehouses.save', v), 'Magazzino salvato').then((ok) => ok && onSaved());
  return (
    <Modal title={v.id ? 'Modifica magazzino' : 'Nuovo magazzino'} onClose={onClose} width={420}
      footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <Field label="Nome del magazzino"><input {...bind('name')} autoFocus placeholder="Es. Furgone, Sede di Roma" /></Field>
      {v.id !== 1 && <label className="field check"><input type="checkbox" {...bind('active', 'checkbox')} checked={!!v.active} /><span>Attivo</span></label>}
    </Modal>
  );
}

function LocationForm({ item, parent, onClose, onSaved }) {
  const [v, bind] = useForm({ active: true, ...item, active: item.active !== 0 });
  const save = () => run(() => call('locations.save', v), 'Ubicazione salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare l'ubicazione "${item.path}"?`)) run(() => call('locations.delete', { id: v.id }), 'Ubicazione eliminata').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.id ? `Ubicazione ${item.path}` : parent ? `Nuova ubicazione in ${parent.path}` : 'Nuova ubicazione'} onClose={onClose} width={460}
      footer={<>{v.id && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <Field label="Nome"><input {...bind('name')} autoFocus maxLength="40" placeholder={parent ? 'Es. Scaffale 3, Ripiano 2' : 'Es. Zona A, Corridoio 1'} /></Field>
      {v.id && <label className="field check"><input type="checkbox" {...bind('active', 'checkbox')} checked={!!v.active} /><span>Attiva (si può assegnare agli articoli)</span></label>}
    </Modal>
  );
}

export default function Warehouses() {
  const [whs, reloadWhs] = useLoad('warehouses.list');
  const [locs, reloadLocs] = useLoad('locations.list');
  const [sel, setSel] = useState(1);
  const [edit, setEdit] = useState(null); // { kind: 'warehouse'|'location', item, parent }
  const admin = adminArea();
  const wh = (whs || []).find((w) => w.id === sel) || (whs || [])[0];
  const list = (locs || []).filter((l) => wh && l.warehouse_id === wh.id);
  const done = () => { setEdit(null); reloadWhs(); reloadLocs(); };
  return (
    <>
      <PageHead title="Magazzini" subtitle="Magazzini e ubicazioni: zone, scaffali, ripiani. L'ubicazione di ogni articolo si sceglie nella sua scheda.">
        {admin && <button className="btn primary" onClick={() => setEdit({ kind: 'warehouse', item: {} })}>+ Nuovo magazzino</button>}
      </PageHead>
      {!admin && <p className="hint">La struttura del magazzino si modifica dalla finestra del server, con un account amministratore.</p>}
      <div className="wh-layout">
        <div className="card wh-list">
          {(whs || []).map((w) => (
            <button key={w.id} className={`wh-item ${wh && w.id === wh.id ? 'on' : ''}`} onClick={() => setSel(w.id)}>
              <b>{w.name}</b>
              <span>{w.id === 1 && <Badge>principale</Badge>} {!w.active && <Badge>disattivato</Badge>} <small>{(locs || []).filter((l) => l.warehouse_id === w.id).length} ubicazioni</small></span>
            </button>
          ))}
        </div>
        <div className="card wh-tree">
          {wh && <div className="section-head"><h2>{wh.name}</h2><div className="actions">
            {admin && <button className="btn ghost" onClick={() => setEdit({ kind: 'warehouse', item: wh })}>Rinomina</button>}
            {admin && <button className="btn" onClick={() => setEdit({ kind: 'location', item: { warehouse_id: wh.id }, parent: null })}>+ Ubicazione</button>}
          </div></div>}
          {wh && !list.length && <p className="muted">Nessuna ubicazione. {admin ? 'Aggiungi le zone, poi dentro ogni zona scaffali e ripiani.' : ''}</p>}
          {list.map((l) => (
            <div key={l.id} className={`loc-row ${l.active ? '' : 'off'}`} style={{ paddingLeft: 12 + (l.depth - 1) * 24 }}>
              <span className="loc-name">{l.depth > 1 && <span className="muted">└ </span>}<b>{l.name}</b> {!l.active && <Badge>disattivata</Badge>}</span>
              <small className="muted">{l.path}</small>
              {admin && <span className="loc-actions">
                {l.depth < 6 && <button className="btn ghost small" onClick={() => setEdit({ kind: 'location', item: { warehouse_id: wh.id, parent_id: l.id }, parent: l })}>+ Dentro</button>}
                <button className="btn ghost small" onClick={() => setEdit({ kind: 'location', item: l })}>Modifica</button>
              </span>}
            </div>
          ))}
        </div>
      </div>
      {edit?.kind === 'warehouse' && <WarehouseForm item={edit.item} onClose={() => setEdit(null)} onSaved={done} />}
      {edit?.kind === 'location' && <LocationForm item={edit.item} parent={edit.parent} onClose={() => setEdit(null)} onSaved={done} />}
    </>
  );
}
