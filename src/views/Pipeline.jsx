import { useState } from 'react';
import { STAGES, call, can, eur, fmtDate } from '../api';
import { PageHead, run, useLoad } from '../ui';
import { OpportunityForm } from './Opportunities';

// Vista Kanban: trascina una card su un'altra colonna per cambiare fase.
export default function Pipeline({ user, go }) {
  const [rows, reload] = useLoad('opportunities.list');
  const [edit, setEdit] = useState(null);
  const [over, setOver] = useState(null);

  const drop = (stage, e) => {
    setOver(null);
    const id = Number(e.dataTransfer.getData('text/plain'));
    const o = rows.find((r) => r.id === id);
    if (o && o.stage !== stage) run(() => call('opportunities.setStage', { id, stage })).then(reload);
  };

  return (
    <>
      <PageHead title="Pipeline" subtitle="Trascina le opportunità tra le fasi">
        {can('opportunities', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuova opportunità</button>}
      </PageHead>
      <div className="kanban">
        {STAGES.map((s) => {
          const items = (rows || []).filter((r) => r.stage === s.id);
          return (
            <div key={s.id} className={`kcol ${over === s.id ? 'over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={() => setOver(null)} onDrop={(e) => drop(s.id, e)}>
              <div className="kcol-head" style={{ '--c': s.color }}>
                <b>{s.label}</b><span>{items.length}</span>
                <small>{eur(items.reduce((a, r) => a + r.amount, 0))}</small>
              </div>
              {items.map((o) => (
                <div key={o.id} className="kcard" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', String(o.id))} onClick={() => setEdit(o)}>
                  <b>{o.title}</b>
                  <small>{o.company_name}</small>
                  <div className="kcard-foot"><span>{eur(o.amount)}</span><span>{o.expected_close ? fmtDate(o.expected_close) : ''}</span></div>
                  {can('opportunities', 'all') && <small className="owner">{o.owner_name}</small>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {edit && <OpportunityForm opp={edit} user={user} go={go} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
