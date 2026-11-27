import { useEffect, useState } from 'react';
import { call } from '../api';
import { Modal, run } from '../ui';
import { saveDataUrl } from './Attachments';

const dt = (s) => (s ? new Date(s).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'medium' }) : '—');
const coord = (g) => (g ? `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}${g.accuracy != null ? ` (± ${Math.round(g.accuracy)} m)` : ''}` : 'non disponibile');

// Foto certificate di un intervento: anteprime di tutte le foto, immagine scelta, dati registrati dal server e verifica della firma.
export default function PhotoViewer({ photos, onClose }) {
  const [n, setN] = useState(0);
  const [all, setAll] = useState([]);
  useEffect(() => { run(async () => setAll(await Promise.all(photos.map((ph) => call('interventions.photo', { id: ph.id }))))); }, []); // eslint-disable-line
  const p = all[n];
  const m = p?.meta;
  return (
    <Modal title={`Foto certificata ${n + 1} di ${photos.length}`} onClose={onClose} width={860}
      footer={<>
        <button className="btn ghost" disabled={n === 0} onClick={() => setN(n - 1)}>‹ Precedente</button>
        <button className="btn ghost" disabled={n === photos.length - 1} onClick={() => setN(n + 1)}>Successiva ›</button>
        <span className="spacer" />
        {p && <button className="btn" onClick={() => saveDataUrl(`${m.ticket.replace(/[^A-Za-z0-9-]+/g, '_')}_foto_${p.id}.jpg`, p.image)}>Scarica foto</button>}
        <button className="btn primary" onClick={onClose}>Chiudi</button>
      </>}>
      {!p ? <p className="muted">Caricamento…</p> : <>
        <div className="photo-strip">
          {all.map((x, k) => <button key={x.id} type="button" className={k === n ? 'on' : ''} onClick={() => setN(k)} title={`Foto ${k + 1}`}>
            <img src={x.image} alt={`Anteprima foto ${k + 1}`} /></button>)}
        </div>
        <img className="photo-full" src={p.image} alt={`Foto ${p.id}`} />
        <p className={p.valid ? 'sig-ok' : 'sig-ko'}>{p.valid
          ? `✓ Firma valida: foto e dati non modificati dopo la ricezione (chiave del server ${p.key})`
          : '✗ Firma NON valida: la foto o i dati sono stati modificati dopo la ricezione'}</p>
        <dl className="photo-meta">
          <dt>Ricevuta dal server</dt><dd>{dt(m.received_at)}{m.offline ? ' · scattata senza rete, inviata dopo' : ''}</dd>
          <dt>Ora GPS (satellite)</dt><dd>{dt(m.gps?.time)}</dd>
          <dt>Ora del telefono</dt><dd>{dt(m.taken_at)}{m.clock_warning ? ` · ⚠ differisce di ${m.clock_skew_s} s dall'ora GPS` : ''}</dd>
          <dt>Posizione</dt><dd>{coord(m.gps)}{m.gps?.mock ? ' · ⚠ posizione simulata sul telefono' : ''}{m.gps?.provider ? ` · ${m.gps.provider}` : ''}</dd>
          <dt>Tecnico</dt><dd>{m.user}</dd>
          <dt>Ticket</dt><dd>{m.ticket}</dd>
          <dt>Dispositivo</dt><dd>{[m.device.manufacturer, m.device.model, m.device.os].filter(Boolean).join(' · ') || '—'}</dd>
          <dt>ID dispositivo</dt><dd>{m.device.id || '—'}{m.device.app ? ` · app ${m.device.app}` : ''}</dd>
          <dt>IP del telefono</dt><dd>{m.device.ips.join(', ') || '—'}</dd>
          <dt>IP visto dal server</dt><dd>{m.remote_ip || '—'}</dd>
          <dt>Impronta SHA-256</dt><dd><code>{m.sha256}</code></dd>
        </dl>
      </>}
    </Modal>
  );
}
