import { useRef } from 'react';
import { call, fmtDate } from '../api';
import { confirmDialog, run, useLoad } from '../ui';

const MAX = 10 * 1024 * 1024;
const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`);
const readFile = (f) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error(`Impossibile leggere ${f.name}`)); r.readAsDataURL(f); });

// Scarica un file ricevuto come data URL (finestra del server, client Windows e console web).
export function saveDataUrl(name, dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: /data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Allegati del documento: ammessi o no dalla causale; aggiunta ed eliminazione con il permesso di modifica.
export default function Attachments({ documentId, canEdit }) {
  const [list, reload] = useLoad('attachments.list', { document_id: documentId });
  const input = useRef(null);
  const add = (files) => run(async () => {
    for (const f of files) {
      if (f.size > MAX) throw new Error(`${f.name}: massimo 10 MB`);
      await call('attachments.add', { document_id: documentId, name: f.name, data: await readFile(f) });
    }
    reload();
  }, files.length === 1 ? 'Allegato aggiunto' : 'Allegati aggiunti');
  const open = (a) => run(async () => { const f = await call('attachments.get', { id: a.id }); saveDataUrl(f.name, f.data); });
  const remove = async (a) => {
    if (await confirmDialog(`Eliminare l'allegato "${a.name}"?`)) run(() => call('attachments.delete', { id: a.id }), 'Allegato eliminato').then((ok) => ok && reload());
  };
  return (
    <div className="attachments">
      <div className="section-head"><h2>Allegati{list?.length ? ` (${list.length})` : ''}</h2>
        {canEdit && <><button className="btn ghost small" onClick={() => input.current.click()}>+ Aggiungi file</button>
          <input ref={input} type="file" multiple hidden onChange={(e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) add(fs); }} /></>}
      </div>
      {list && !list.length && <p className="muted">Nessun allegato.</p>}
      {(list || []).map((a) => (
        <div key={a.id} className="attach-row">
          <span className="grow" title={a.name}>📎 {a.name}</span>
          <small className="muted">{size(a.size)} · {fmtDate(a.created_at)}{a.user_name ? ` · ${a.user_name}` : ''}</small>
          <button className="btn ghost small" onClick={() => open(a)}>Scarica</button>
          {canEdit && <button className="icon-btn" title="Elimina" onClick={() => remove(a)}>✕</button>}
        </div>
      ))}
    </div>
  );
}
