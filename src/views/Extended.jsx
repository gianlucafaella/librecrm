import { useEffect, useState } from 'react';
import { call } from '../api';
import { PageHead, run } from '../ui';
import Integrations from './Integrations';
import ReportDesigner from './ReportDesigner';

// Aree del programma: quelle spente spariscono da menu, permessi, app e API per tutti gli utenti. I dati restano.
function Areas({ onChanged }) {
  const [areas, setAreas] = useState(null);
  useEffect(() => { call('areas.list').then(setAreas); }, []);
  if (!areas) return null;
  const toggle = (id) => setAreas(areas.map((a) => (a.id === id ? { ...a, disabled: !a.disabled } : a)));
  const save = () => run(async () => {
    await call('areas.save', { disabled: areas.filter((a) => a.disabled).map((a) => a.id) });
    onChanged && onChanged();
  }, 'Aree aggiornate');
  return (
    <div className="card pad">
      <h3>Aree del programma</h3>
      <p className="hint">Spegni le aree che non servono alla tua azienda: spariscono dai menu, dai permessi, dall'app Android e dalle API, per tutti gli utenti. I dati già inseriti restano e tornano visibili riattivando l'area.</p>
      <div className="area-grid">
        {areas.map((a) => (
          <label key={a.id} className={`check area ${a.disabled ? 'off' : ''}`} title={a.required ? 'Necessaria a tutte le altre aree' : ''}>
            <input type="checkbox" checked={!a.disabled} disabled={a.required} onChange={() => toggle(a.id)} aria-label={a.label} />
            <span>{a.label}{a.required && <small> · sempre attiva</small>}</span>
          </label>
        ))}
      </div>
      <div className="right"><button className="btn primary" onClick={save}>Salva aree</button></div>
    </div>
  );
}

const TABS = [
  { id: 'areas', label: 'Aree' },
  { id: 'api', label: 'API e webhook' },
  { id: 'reports', label: 'Modelli di stampa' },
];

export default function Extended({ onChanged }) {
  const [tab, setTab] = useState('areas');
  return (
    <>
      <PageHead title="Funzioni estese" subtitle="Aree attive, integrazioni con altri software e modelli di stampa" />
      <div className="tabs">
        {TABS.map((t) => <button key={t.id} type="button" className={`btn small ${tab === t.id ? 'primary' : 'ghost'}`} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      <div className="stack">
        {tab === 'areas' && <Areas onChanged={onChanged} />}
        {tab === 'api' && <Integrations />}
        {tab === 'reports' && <ReportDesigner />}
      </div>
    </>
  );
}
