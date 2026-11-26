import { useEffect, useState } from 'react';
import { STAGES, call, can, docType, eur, fmtDate, getConfig, parseCustom, stageOf, totals } from '../api';
import { Badge, CustomFields, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, toastError, useForm, useLoad } from '../ui';
import { ImportButton } from '../Importer';
import ItemsTable from './Items';

export function OpportunityForm({ opp, user, onClose, onSaved, go }) {
  const [v, bind, setV] = useForm({ stage: 'prospect', amount: 0, ...opp, custom: parseCustom(opp.custom) });
  const [companies] = useLoad('companies.list');
  const [contacts] = useLoad('contacts.list');
  const [users] = useLoad('users.options');
  const isAdmin = can('opportunities', 'all'); // chi vede tutte le opportunità può assegnarle
  const companyContacts = (contacts || []).filter((c) => String(c.company_id) === String(v.company_id));
  const [products, setProducts] = useState([]);
  useEffect(() => { if (can('products')) call('products.list').then(setProducts).catch(toastError); }, []);
  const [docs, setDocs] = useState([]);
  useEffect(() => {
    if (opp.id) call('opportunities.get', { id: opp.id }).then((o) => { setV((x) => ({ ...x, items: o.items })); setDocs(o.documents); }).catch(toastError);
    else setV((x) => ({ ...x, items: [] }));
  }, []); // eslint-disable-line
  // Causali di vendita (preventivo o ordine) che l'utente può creare dall'opportunità.
  const targets = getConfig().docTypes.filter((t) => t.direction === 'sale' && ['quote', 'order'].includes(t.model) && can(t.code, 'create'));
  const items = v.items || [];
  const hasItems = items.length > 0;

  const save = () => run(() => call('opportunities.save', v), 'Opportunità salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare l'opportunità "${v.title}"?`)) run(() => call('opportunities.delete', { id: v.id }), 'Opportunità eliminata').then((ok) => ok && onSaved());
  };
  const makeDoc = (type) => run(async () => {
    await call('opportunities.save', v);
    const r = await call('documents.fromOpportunity', { id: v.id, type });
    go(type, r.id);
  }, `${docType(type).name} creato`);

  return (
    <Modal title={v.id ? 'Modifica opportunità' : 'Nuova opportunità'} onClose={onClose} width={1000}
      footer={<>
        {v.id && can('opportunities', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        <span className="spacer" />
        {v.id && !['won', 'lost'].includes(opp.stage) && targets.map((t) => <button key={t.code} className="btn" onClick={() => makeDoc(t.code)}>Crea {t.name.toLowerCase()}</button>)}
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
        <Field label="Valore (€)"><input type="number" min="0" step="0.01" {...bind('amount')} disabled={hasItems} title={hasItems ? 'Calcolato dalle righe' : undefined}
          value={hasItems ? totals(items).subtotal : v.amount ?? ''} /></Field>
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
      <div className="section-head"><h2>Righe</h2><span className="muted">Articoli e servizi proposti: passano nel preventivo o nell'ordine. Senza righe si usa il valore.</span></div>
      <ItemsTable items={items} onChange={(it) => setV((x) => ({ ...x, items: it }))} products={products} allowEmpty />
      {docs.length > 0 && <div className="links">{docs.map((d) => <button key={d.id} className="chip" onClick={() => go(d.type, d.id)}>→ {docType(d.type).name} {d.number} · {eur(d.total)}</button>)}</div>}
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
        <ImportButton entity="opportunities" onDone={reload} />
        {can('opportunities', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuova opportunità</button>}
      </PageHead>
      <Table name="opportunities" title="Opportunità" rows={list} onRow={setEdit} empty="Nessuna opportunità. Creane una con “+ Nuova opportunità”."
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
