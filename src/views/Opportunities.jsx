import { useEffect, useState } from 'react';
import { STAGES, call, can, eur, fmtDate, parseCustom, stageOf } from '../api';
import { Badge, CustomFields, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, useForm, useLoad } from '../ui';

export function OpportunityForm({ opp, user, onClose, onSaved, go }) {
  const [v, bind, setV] = useForm({ stage: 'prospect', amount: 0, ...opp, custom: parseCustom(opp.custom) });
  const [companies] = useLoad('companies.list');
  const [contacts] = useLoad('contacts.list');
  const [users] = useLoad('users.options');
  const isAdmin = can('opportunities', 'all'); // chi vede tutte le opportunità può assegnarle
  const companyContacts = (contacts || []).filter((c) => String(c.company_id) === String(v.company_id));

  const save = () => run(() => call('opportunities.save', v), 'Opportunità salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare l'opportunità "${v.title}"?`)) run(() => call('opportunities.delete', { id: v.id }), 'Opportunità eliminata').then((ok) => ok && onSaved());
  };
  const makeQuote = () => run(async () => {
    await call('opportunities.save', v);
    const r = await call('documents.fromOpportunity', { id: v.id });
    go('quote', r.id);
  }, 'Preventivo creato');

  return (
    <Modal title={v.id ? 'Modifica opportunità' : 'Nuova opportunità'} onClose={onClose} width={720}
      footer={<>
        {v.id && can('opportunities', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        <span className="spacer" />
        {v.id && !['won', 'lost'].includes(opp.stage) && can('quote', 'create') && <button className="btn" onClick={makeQuote}>Crea preventivo</button>}
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        {can('opportunities', v.id ? 'edit' : 'create') && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      <div className="form-grid">
        <Field label="Titolo *" wide><input {...bind('title')} autoFocus placeholder="Es. Fornitura 50 licenze" /></Field>
        <Field label="Azienda *">
          <select {...bind('company_id')} onChange={(e) => setV({ ...v, company_id: e.target.value, contact_id: '' })}>
            <option value="">— seleziona —</option>
            {(companies || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Contatto">
          <select {...bind('contact_id')}>
            <option value="">— nessuno —</option>
            {companyContacts.map((c) => <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>)}
          </select>
        </Field>
        <Field label="Valore (€)"><input type="number" min="0" step="0.01" {...bind('amount')} /></Field>
        <Field label="Fase">
          <select {...bind('stage')} onChange={(e) => setV({ ...v, stage: e.target.value, probability: '' })}>
            {STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </Field>
        <Field label="Probabilità (%)"><input type="number" min="0" max="100" {...bind('probability')} placeholder="automatica" /></Field>
        <Field label="Chiusura prevista"><input type="date" {...bind('expected_close')} /></Field>
        <Field label="Origine">
          <select {...bind('source')}>
            <option value="">—</option>
            {['Sito web', 'Passaparola', 'Fiera', 'Campagna email', 'Telefonata', 'Cliente esistente', 'Altro'].map((s) => <option key={s}>{s}</option>)}
          </select>
        </Field>
        {isAdmin && (
          <Field label="Responsabile">
            <select {...bind('owner_id')}>
              <option value="">Io</option>
              {(users || []).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
            </select>
          </Field>
        )}
        {v.stage === 'lost' && <Field label="Motivo della perdita" wide><input {...bind('lost_reason')} /></Field>}
        <Field label="Note" wide><textarea rows="4" {...bind('notes')} /></Field>
      </div>
      <CustomFields entity="opportunities" value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
    </Modal>
  );
}

export default function Opportunities({ user, go, openId }) {
  const [rows, reload] = useLoad('opportunities.list');
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('');
  const [edit, setEdit] = useState(null);

  useEffect(() => { if (openId && rows) setEdit(rows.find((r) => r.id === openId) || null); }, [openId, rows]);

  const list = rows && rows.filter((r) => matches(r, q) && (!stage || r.stage === stage));
  return (
    <>
      <PageHead title="Opportunità" subtitle={rows ? `${rows.length} totali` : ''}>
        <Search value={q} onChange={setQ} />
        <select className="filter" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">Tutte le fasi</option>
          {STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        {can('opportunities', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuova opportunità</button>}
      </PageHead>
      <Table rows={list} onRow={setEdit} empty="Nessuna opportunità. Creane una con “+ Nuova opportunità”."
        columns={[
          { key: 'title', label: 'Titolo', render: (r) => <b>{r.title}</b> },
          { key: 'company_name', label: 'Azienda' },
          { key: 'stage', label: 'Fase', render: (r) => <span className="stage-dot" style={{ '--c': stageOf(r.stage).color }}>{stageOf(r.stage).label}</span> },
          { key: 'amount', label: 'Valore', right: true, render: (r) => eur(r.amount) },
          { key: 'probability', label: 'Prob.', right: true, render: (r) => `${r.probability}%` },
          { key: 'expected_close', label: 'Chiusura', render: (r) => fmtDate(r.expected_close) },
          { key: 'owner_name', label: 'Responsabile', render: (r) => <Badge>{r.owner_name}</Badge> },
        ]} />
      {edit && <OpportunityForm opp={edit} user={user} go={go} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
