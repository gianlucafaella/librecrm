import { useState } from 'react';
import { DOC_STATUS, PRIORITY, SHIP_STATUS, STAGES, TICKET_STATUS, can, docType, eur, fmtDate, getConfig, lineNet, parseCustom, partyLabel, stageOf, todayISO } from '../../src/api';
import { call } from './net';
import { THEMES, getTheme, setTheme } from '../../src/theme';
import { Badge, CustomFields, CustomValues, Empty, Field, Search, Segmented, Sheet, matches, run, useForm, useLoad } from './ui';

export const Header = ({ title, sub, children }) => <header className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children}</header>;
const Fab = ({ onClick }) => <button className="fab" onClick={onClick} aria-label="Nuovo">+</button>;
export const Loading = ({ data }) => (data ? null : <Empty>Caricamento…</Empty>);
const mapsUrl = (c) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([c.address, c.zip, c.city, c.province].filter(Boolean).join(' '));

// ---------------- Home ----------------
export function Home({ user, go }) {
  const [d, reload] = useLoad('dashboard.summary');
  if (!d) return <><Header title={`Ciao, ${user.full_name.split(' ')[0]}`} /><Loading /></>;
  const open = d.byStage.filter((s) => !['won', 'lost'].includes(s.stage));
  const sum = (k) => open.reduce((a, s) => a + s[k], 0);
  const won = d.byStage.find((s) => s.stage === 'won')?.count || 0, lost = d.byStage.find((s) => s.stage === 'lost')?.count || 0;
  const unpaid = d.docs.filter((x) => x.type === 'invoice' && x.status === 'issued').reduce((a, x) => a + x.total, 0);
  return (
    <>
      <Header title={`Ciao, ${user.full_name.split(' ')[0]}`} sub={can('opportunities', 'all') ? 'Tutta l\'azienda' : 'La tua panoramica'}>
        <button className="icon" onClick={reload} aria-label="Aggiorna">⟳</button>
      </Header>
      <div className="kpis">
        <div className="kpi indigo" onClick={() => go('opps')}><span>Pipeline aperta</span><b>{eur(sum('amount'))}</b><small>{sum('count')} opportunità</small></div>
        <div className="kpi violet"><span>Ponderato</span><b>{eur(sum('weighted'))}</b><small>per probabilità</small></div>
        <div className="kpi sky" onClick={() => go('docs')}><span>Fatturato anno</span><b>{eur(d.invoicedYear)}</b><small>{new Date().getFullYear()}</small></div>
        <div className={`kpi ${d.overdue.count ? 'red' : 'green'}`} onClick={() => go('docs')}><span>Da incassare</span><b>{eur(unpaid)}</b><small>{d.overdue.count ? `${d.overdue.count} scadute` : `${won} vinte · ${lost} perse`}</small></div>
      </div>
      <h3 className="section">Prossime chiusure</h3>
      {d.upcoming.length === 0 && <Empty>Nessuna opportunità aperta.</Empty>}
      <div className="list">
        {d.upcoming.map((o) => (
          <div key={o.id} className="row" onClick={() => go('opps')}>
            <div className="grow"><b>{o.title}</b><small>{o.company_name}</small></div>
            <div className="r"><b>{eur(o.amount)}</b><small>{o.expected_close ? fmtDate(o.expected_close) : 'senza data'}</small></div>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------- Opportunità ----------------
function OppForm({ opp, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ stage: 'prospect', amount: '', ...opp, custom: parseCustom(opp.custom) });
  const [companies] = useLoad('companies.list');
  const [contacts] = useLoad('contacts.list');
  const save = () => run(() => call('opportunities.save', v), 'Opportunità salvata').then((ok) => ok && onSaved());
  return (
    <Sheet title={v.id ? 'Modifica opportunità' : 'Nuova opportunità'} onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        <Field label="Titolo *"><input {...bind('title')} /></Field>
        <Field label="Azienda *">
          <select value={v.company_id ?? ''} onChange={(e) => setV({ ...v, company_id: e.target.value, contact_id: '' })}>
            <option value="">— seleziona —</option>
            {(companies || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Contatto">
          <select {...bind('contact_id')}>
            <option value="">— nessuno —</option>
            {(contacts || []).filter((c) => String(c.company_id) === String(v.company_id)).map((c) => <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>)}
          </select>
        </Field>
        <Field label="Valore (€)"><input type="number" inputMode="decimal" min="0" step="0.01" {...bind('amount')} /></Field>
        <Field label="Fase">
          <select value={v.stage} onChange={(e) => setV({ ...v, stage: e.target.value, probability: '' })}>
            {STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </Field>
        <Field label="Chiusura prevista"><input type="date" {...bind('expected_close')} /></Field>
        {v.stage === 'lost' && <Field label="Motivo della perdita"><input {...bind('lost_reason')} /></Field>}
        <Field label="Note"><textarea rows="4" {...bind('notes')} /></Field>
        <CustomFields entity="opportunities" value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
      </div>
    </Sheet>
  );
}

function OppDetail({ opp, onClose, onChanged }) {
  const [edit, setEdit] = useState(false);
  const [stage, setStage] = useState(opp.stage);
  const move = (s) => run(async () => { await call('opportunities.setStage', { id: opp.id, stage: s }); setStage(s); onChanged(); }, 'Fase aggiornata');
  if (edit) return <OppForm opp={{ ...opp, stage }} onClose={() => setEdit(false)} onSaved={() => { onChanged(); onClose(); }} />;
  return (
    <Sheet title="Opportunità" onClose={onClose} action={<button className="bar-action" onClick={() => setEdit(true)}>Modifica</button>}>
      <div className="card">
        <h2>{opp.title}</h2>
        <p className="muted">{opp.company_name}{opp.contact_name ? ` · ${opp.contact_name}` : ''}</p>
        <div className="big">{eur(opp.amount)}</div>
        <dl>
          <dt>Chiusura prevista</dt><dd>{fmtDate(opp.expected_close) || '—'}</dd>
          <dt>Responsabile</dt><dd>{opp.owner_name}</dd>
          {opp.source && <><dt>Origine</dt><dd>{opp.source}</dd></>}
        </dl>
        {opp.notes && <p className="notes">{opp.notes}</p>}
      </div>
      <h3 className="section">Fase</h3>
      <div className="stages">
        {STAGES.map((s) => <button key={s.id} className={stage === s.id ? 'on' : ''} style={{ '--c': s.color }} onClick={() => stage !== s.id && move(s.id)}>{s.label}</button>)}
      </div>
    </Sheet>
  );
}

export function Opportunities() {
  const [rows, reload] = useLoad('opportunities.list');
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('open');
  const [open, setOpen] = useState(null);
  const [creating, setCreating] = useState(false);
  const list = (rows || []).filter((r) => matches(r, q) && (stage === 'all' || (stage === 'open' ? !['won', 'lost'].includes(r.stage) : r.stage === stage)));
  return (
    <>
      <Header title="Opportunità" sub={rows ? `${list.length} · ${eur(list.reduce((a, r) => a + r.amount, 0))}` : ''} />
      <Search value={q} onChange={setQ} />
      <div className="chips">
        {[['open', 'Aperte'], ['all', 'Tutte'], ...STAGES.map((s) => [s.id, s.label])].map(([k, l]) => <button key={k} className={stage === k ? 'on' : ''} onClick={() => setStage(k)}>{l}</button>)}
      </div>
      <Loading data={rows} />
      {rows && !list.length && <Empty>Nessuna opportunità.</Empty>}
      <div className="list">
        {list.map((o) => (
          <div key={o.id} className="row" onClick={() => setOpen(o)}>
            <i className="dot" style={{ background: stageOf(o.stage).color }} />
            <div className="grow"><b>{o.title}</b><small>{o.company_name} · {stageOf(o.stage).label}</small></div>
            <div className="r"><b>{eur(o.amount)}</b><small>{o.probability}%</small></div>
          </div>
        ))}
      </div>
      {can('opportunities', 'create') && <Fab onClick={() => setCreating(true)} />}
      {open && <OppDetail opp={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {creating && <OppForm opp={{}} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
    </>
  );
}

// ---------------- Clienti (aziende e contatti) ----------------
function CompanyForm({ company, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ country: 'Italia', ...company, custom: parseCustom(company.custom) });
  const save = () => run(() => call('companies.save', v), 'Azienda salvata').then((ok) => ok && onSaved());
  const f = (k, l, t = 'text', im) => <Field label={l}><input type={t} inputMode={im} {...bind(k)} /></Field>;
  return (
    <Sheet title={v.id ? 'Modifica azienda' : 'Nuova azienda'} onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        {f('name', 'Ragione sociale *')}{f('vat_number', 'Partita IVA')}{f('phone', 'Telefono', 'tel')}{f('email', 'Email', 'email')}
        {f('address', 'Indirizzo')}{f('zip', 'CAP', 'text', 'numeric')}{f('city', 'Città')}{f('province', 'Provincia')}{f('website', 'Sito web', 'url')}{f('industry', 'Settore')}
        <Field label="Note"><textarea rows="3" {...bind('notes')} /></Field>
        <CustomFields entity="companies" value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
      </div>
    </Sheet>
  );
}

function ContactForm({ contact, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ ...contact, custom: parseCustom(contact.custom) });
  const [companies] = useLoad('companies.list');
  const save = () => run(() => call('contacts.save', v), 'Contatto salvato').then((ok) => ok && onSaved());
  return (
    <Sheet title={v.id ? 'Modifica contatto' : 'Nuovo contatto'} onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        <Field label="Nome *"><input {...bind('first_name')} /></Field>
        <Field label="Cognome *"><input {...bind('last_name')} /></Field>
        <Field label="Azienda"><select {...bind('company_id')}><option value="">— nessuna —</option>{(companies || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Ruolo"><input {...bind('job_title')} /></Field>
        <Field label="Telefono"><input type="tel" {...bind('phone')} /></Field>
        <Field label="Email"><input type="email" {...bind('email')} /></Field>
        <Field label="Note"><textarea rows="3" {...bind('notes')} /></Field>
        <CustomFields entity="contacts" value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
      </div>
    </Sheet>
  );
}

const Actions = ({ phone, email, map, web }) => (
  <div className="actions">
    {phone && <a className="act" href={`tel:${phone.replace(/\s+/g, '')}`}>📞<span>Chiama</span></a>}
    {email && <a className="act" href={`mailto:${email}`}>✉️<span>Email</span></a>}
    {map && <a className="act" href={map} target="_blank" rel="noreferrer">📍<span>Mappa</span></a>}
    {web && <a className="act" href={/^https?:/i.test(web) ? web : 'https://' + web} target="_blank" rel="noreferrer">🌐<span>Sito</span></a>}
  </div>
);

function CompanyDetail({ company, contacts, onClose, onChanged }) {
  const [edit, setEdit] = useState(false);
  if (edit) return <CompanyForm company={company} onClose={() => setEdit(false)} onSaved={() => { onChanged(); onClose(); }} />;
  const people = contacts.filter((c) => c.company_id === company.id);
  return (
    <Sheet title="Azienda" onClose={onClose} action={<button className="bar-action" onClick={() => setEdit(true)}>Modifica</button>}>
      <div className="card">
        <h2>{company.name}</h2>
        <p className="muted">{[company.address, company.zip, company.city, company.province].filter(Boolean).join(', ') || 'Indirizzo non indicato'}</p>
        <Actions phone={company.phone} email={company.email} map={company.address || company.city ? mapsUrl(company) : null} web={company.website} />
        <dl>
          {company.vat_number && <><dt>P.IVA</dt><dd>{company.vat_number}</dd></>}
          {company.industry && <><dt>Settore</dt><dd>{company.industry}</dd></>}
          <dt>Opportunità aperte</dt><dd>{company.open_opps}</dd>
        </dl>
        {company.notes && <p className="notes">{company.notes}</p>}
      </div>
      <h3 className="section">Contatti ({people.length})</h3>
      <div className="list">
        {people.map((c) => (
          <div key={c.id} className="row">
            <div className="grow"><b>{c.first_name} {c.last_name}</b><small>{c.job_title || c.email || ''}</small></div>
            {c.phone && <a className="mini" href={`tel:${c.phone.replace(/\s+/g, '')}`}>📞</a>}
            {c.email && <a className="mini" href={`mailto:${c.email}`}>✉️</a>}
          </div>
        ))}
      </div>
    </Sheet>
  );
}

function ContactDetail({ contact, onClose, onChanged }) {
  const [edit, setEdit] = useState(false);
  if (edit) return <ContactForm contact={contact} onClose={() => setEdit(false)} onSaved={() => { onChanged(); onClose(); }} />;
  return (
    <Sheet title="Contatto" onClose={onClose} action={<button className="bar-action" onClick={() => setEdit(true)}>Modifica</button>}>
      <div className="card">
        <h2>{contact.first_name} {contact.last_name}</h2>
        <p className="muted">{[contact.job_title, contact.company_name].filter(Boolean).join(' · ')}</p>
        <Actions phone={contact.phone} email={contact.email} />
        <dl>
          {contact.phone && <><dt>Telefono</dt><dd>{contact.phone}</dd></>}
          {contact.email && <><dt>Email</dt><dd>{contact.email}</dd></>}
        </dl>
        {contact.notes && <p className="notes">{contact.notes}</p>}
      </div>
    </Sheet>
  );
}

export function Clients() {
  const [seg, setSeg] = useState(can('companies') ? 'companies' : 'contacts');
  const [companies, reloadC] = useLoad(can('companies') ? 'companies.list' : null);
  const [contacts, reloadP] = useLoad(can('contacts') ? 'contacts.list' : null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [creating, setCreating] = useState(false);
  const reload = () => { reloadC(); reloadP(); };
  const rows = seg === 'companies' ? companies : contacts;
  const list = (rows || []).filter((r) => matches(r, q));
  return (
    <>
      <Header title="Clienti" />
      <Segmented value={seg} onChange={(s) => { setSeg(s); setQ(''); }} options={[['companies', 'Aziende'], ['contacts', 'Contatti']].filter(([k]) => can(k))} />
      <Search value={q} onChange={setQ} />
      <Loading data={rows} />
      {rows && !list.length && <Empty>Nessun risultato.</Empty>}
      <div className="list">
        {list.map((r) => (seg === 'companies'
          ? <div key={r.id} className="row" onClick={() => setOpen(r)}><div className="avatar">{r.name[0]}</div><div className="grow"><b>{r.name}</b><small>{r.city || r.email || ''}</small></div>{r.open_opps > 0 && <Badge color="violet">{r.open_opps}</Badge>}</div>
          : <div key={r.id} className="row" onClick={() => setOpen(r)}><div className="avatar">{r.first_name[0]}{r.last_name[0]}</div><div className="grow"><b>{r.first_name} {r.last_name}</b><small>{r.company_name || r.job_title || ''}</small></div></div>))}
      </div>
      {can(seg, 'create') && <Fab onClick={() => setCreating(true)} />}
      {open && seg === 'companies' && <CompanyDetail company={open} contacts={contacts || []} onClose={() => setOpen(null)} onChanged={reload} />}
      {open && seg === 'contacts' && <ContactDetail contact={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {creating && seg === 'companies' && <CompanyForm company={{}} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
      {creating && seg === 'contacts' && <ContactForm contact={{}} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
    </>
  );
}

// ---------------- Documenti (sola consultazione) ----------------
function StatusBadge({ doc }) {
  const model = docType(doc.type).model;
  if (model === 'invoice' && doc.status === 'issued' && doc.due_date && doc.due_date < todayISO()) return <Badge color="red">Scaduta</Badge>;
  const [l, c] = DOC_STATUS[model][doc.status] || [doc.status, 'gray'];
  return <Badge color={c}>{l}</Badge>;
}

function DocDetail({ id, onClose }) {
  const [d] = useLoad('documents.get', { id });
  return (
    <Sheet title={d ? `${docType(d.type).name} ${d.number}` : 'Documento'} onClose={onClose}>
      {!d ? <Empty>Caricamento…</Empty> : (
        <>
          <div className="card">
            <div className="spread"><h2>{d.company.name}</h2><StatusBadge doc={d} /></div>
            <dl>
              <dt>Data</dt><dd>{fmtDate(d.date)}</dd>
              {d.direction === 'purchase' && <><dt>{partyLabel(d.type)}</dt><dd>{d.company.name}</dd></>}
              {d.due_date && <><dt>{d.model === 'invoice' ? 'Scadenza' : d.model === 'quote' ? 'Valido fino al' : 'Consegna'}</dt><dd>{fmtDate(d.due_date)}</dd></>}
              {d.payment_terms && <><dt>Pagamento</dt><dd>{d.payment_terms}</dd></>}
              {d.parent && <><dt>Origine</dt><dd>{docType(d.parent.type).name} {d.parent.number}</dd></>}
              <CustomValues entity="documents" value={parseCustom(d.custom)} />
            </dl>
          </div>
          <h3 className="section">Righe</h3>
          <div className="list">
            {d.items.map((i, n) => (
              <div key={n} className="row">
                <div className="grow"><b>{i.description}</b><small>{i.quantity} × {eur(i.unit_price)}{i.discount ? ` −${i.discount}%` : ''} · IVA {i.vat_rate}%</small></div>
                <div className="r"><b>{eur(lineNet(i))}</b></div>
              </div>
            ))}
          </div>
          <div className="card totals">
            <div><span>Imponibile</span><b>{eur(d.subtotal)}</b></div>
            <div><span>IVA</span><b>{eur(d.vat_total)}</b></div>
            <div className="grand"><span>Totale</span><b>{eur(d.total)}</b></div>
          </div>
          {d.shipments.length > 0 && <>
            <h3 className="section">Spedizioni</h3>
            <div className="list">{d.shipments.map((s) => <div key={s.id} className="row"><div className="grow"><b>{s.number}</b><small>{[s.carrier, s.tracking_number].filter(Boolean).join(' · ')}</small></div><Badge color={SHIP_STATUS[s.status][1]}>{SHIP_STATUS[s.status][0]}</Badge></div>)}</div>
          </>}
          <p className="hint">I documenti si creano e modificano da LibreCRM sul PC.</p>
        </>
      )}
    </Sheet>
  );
}

export function Documents() {
  const types = getConfig().docTypes.map((t) => t.code).filter((t) => can(t));
  const [type, setType] = useState(types[0]);
  const [rows] = useLoad('documents.list', { type });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const list = (rows || []).filter((r) => matches(r, q));
  return (
    <>
      <Header title="Documenti" sub={rows ? `${list.length} · ${eur(list.reduce((a, r) => a + (r.status === 'cancelled' ? 0 : r.total), 0))}` : ''} />
      {types.length <= 3
        ? <Segmented value={type} onChange={(t) => { setType(t); setQ(''); }} options={types.map((k) => [k, docType(k).plural])} />
        : <select className="doc-type" aria-label="Tipo di documento" value={type} onChange={(e) => { setType(e.target.value); setQ(''); }}>{types.map((k) => <option key={k} value={k}>{docType(k).plural}</option>)}</select>}
      <Search value={q} onChange={setQ} />
      <Loading data={rows} />
      {rows && !list.length && <Empty>Nessun documento.</Empty>}
      <div className="list">
        {list.map((r) => (
          <div key={r.id} className="row" onClick={() => setOpen(r.id)}>
            <div className="grow"><b>{r.number}</b><small>{r.company_name} · {fmtDate(r.date)}</small></div>
            <div className="r"><b>{eur(r.total)}</b><StatusBadge doc={r} /></div>
          </div>
        ))}
      </div>
      {open && <DocDetail id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

// ---------------- Assistenza (ticket e interventi, per i tecnici) ----------------
const STATUS_COLOR = { blue: '#0ea5e9', amber: '#f59e0b', violet: '#8b5cf6', green: '#10b981', gray: '#64748b' };
const hrs = (h) => `${Number(h || 0).toLocaleString('it-IT', { maximumFractionDigits: 2 })} h`;

function TicketForm({ ticket, onClose, onSaved }) {
  const [v, bind] = useForm({ kind: 'support', priority: 'normal', ...ticket });
  const [companies] = useLoad('companies.list');
  const save = () => run(() => call('tickets.save', v), 'Ticket salvato').then((ok) => ok && onSaved());
  return (
    <Sheet title={v.id ? 'Modifica ticket' : 'Nuovo ticket'} onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        <Field label="Cliente *"><select {...bind('company_id')}><option value="">— seleziona —</option>{(companies || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Oggetto *"><input {...bind('subject')} /></Field>
        <Field label="Priorità"><select {...bind('priority')}>{Object.entries(PRIORITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Descrizione del problema"><textarea rows="4" {...bind('description')} /></Field>
      </div>
    </Sheet>
  );
}

function InterventionForm({ ticketId, onClose, onSaved }) {
  const [v, bind] = useForm({ date: todayISO(), hours: 1, description: '', billable: false });
  const save = () => run(() => call('interventions.save', { ...v, ticket_id: ticketId }), 'Intervento registrato').then((ok) => ok && onSaved());
  return (
    <Sheet title="Nuovo intervento" onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        <Field label="Data"><input type="date" {...bind('date')} /></Field>
        <Field label="Ore"><input type="number" inputMode="decimal" min="0.25" max="24" step="0.25" {...bind('hours')} /></Field>
        <Field label="Lavoro svolto *"><textarea rows="5" {...bind('description')} /></Field>
        <label className="field check"><input type="checkbox" {...bind('billable', 'checkbox')} checked={!!v.billable} /><span>Da fatturare</span></label>
      </div>
    </Sheet>
  );
}

function TicketDetail({ id, onClose, onChanged }) {
  const [t, reload] = useLoad('tickets.get', { id });
  const [mode, setMode] = useState(null); // 'edit' | 'intervention'
  const refresh = () => { reload(); onChanged(); };
  if (mode === 'edit') return <TicketForm ticket={t} onClose={() => setMode(null)} onSaved={() => { setMode(null); refresh(); }} />;
  if (mode === 'intervention') return <InterventionForm ticketId={id} onClose={() => setMode(null)} onSaved={() => { setMode(null); refresh(); }} />;
  const closed = t?.status === 'closed';
  const editable = t && !closed && can('tickets', 'edit');
  const move = (s) => run(() => call('tickets.setStatus', { id, status: s }), 'Stato aggiornato').then((ok) => ok && refresh());
  return (
    <Sheet title={t ? t.number : 'Ticket'} onClose={onClose} action={editable && <button className="bar-action" onClick={() => setMode('edit')}>Modifica</button>}>
      {!t ? <Empty>Caricamento…</Empty> : <>
        <div className="card">
          <h2>{t.subject}</h2>
          <p className="muted">{t.company.name}{t.contact ? ` · ${t.contact.first_name} ${t.contact.last_name}` : ''}</p>
          <div className="spread"><Badge color={PRIORITY[t.priority][1]}>Priorità {PRIORITY[t.priority][0].toLowerCase()}</Badge><span className="muted">{t.owner_name}</span></div>
          <dl>
            {(t.contact?.phone || t.company.phone) && <><dt>Telefono</dt><dd><a href={`tel:${t.contact?.phone || t.company.phone}`}>{t.contact?.phone || t.company.phone}</a></dd></>}
            {t.company.address && <><dt>Indirizzo</dt><dd><a href={mapsUrl(t.company)} target="_blank" rel="noreferrer">{[t.company.address, t.company.city].filter(Boolean).join(', ')}</a></dd></>}
            {t.asset && <><dt>Matricola</dt><dd>{t.asset.serial} · <b style={{ color: t.asset.in_warranty ? '#15803d' : '#b91c1c' }}>{t.asset.in_warranty ? `in garanzia fino al ${fmtDate(t.asset.warranty_end)}` : 'fuori garanzia'}</b></dd></>}
            {t.contract && <><dt>Contratto</dt><dd>{t.contract.name} · {t.contract.active ? 'attivo' : 'scaduto'}{t.contract.hours_included != null ? ` · ${hrs(t.contract.hours_used)} su ${hrs(t.contract.hours_included)}` : ''}</dd></>}
          </dl>
          {t.description && <p className="notes">{t.description}</p>}
          {t.resolution && <p className="notes"><b>Soluzione:</b> {t.resolution}</p>}
        </div>
        <h3 className="section">Stato</h3>
        <div className="stages">
          {Object.entries(TICKET_STATUS).map(([k, [l, c]]) => <button key={k} className={t.status === k ? 'on' : ''} style={{ '--c': STATUS_COLOR[c] }}
            disabled={!can('tickets', 'edit')} onClick={() => t.status !== k && move(k)}>{l}</button>)}
        </div>
        <div className="spread"><h3 className="section">Interventi · {hrs(t.interventions.reduce((a, i) => a + i.hours, 0))}</h3>
          {editable && <button className="btn small" onClick={() => setMode('intervention')}>+ Intervento</button>}</div>
        {!t.interventions.length && <Empty>Nessun intervento.</Empty>}
        <div className="list">
          {t.interventions.map((i) => (
            <div key={i.id} className="row">
              <div className="grow"><b>{fmtDate(i.date)} · {i.user_name}</b><small>{i.description}</small></div>
              <div className="r"><b>{hrs(i.hours)}</b>{i.billable ? <small>da fatturare</small> : null}</div>
            </div>
          ))}
        </div>
      </>}
    </Sheet>
  );
}

export function Tickets() {
  const [rows, reload] = useLoad('tickets.list');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('active');
  const [open, setOpen] = useState(null);
  const [creating, setCreating] = useState(false);
  const list = (rows || []).filter((r) => matches(r, q) && (filter === 'all' || !['resolved', 'closed'].includes(r.status)));
  return (
    <>
      <Header title="Assistenza" sub={rows ? `${list.length} ticket` : ''} />
      <Search value={q} onChange={setQ} />
      <div className="chips">
        {[['active', 'Da gestire'], ['all', 'Tutti']].map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
      <Loading data={rows} />
      {rows && !list.length && <Empty>Nessun ticket.</Empty>}
      <div className="list">
        {list.map((r) => (
          <div key={r.id} className="row" onClick={() => setOpen(r.id)}>
            <i className="dot" style={{ background: STATUS_COLOR[PRIORITY[r.priority][1]] || '#64748b' }} />
            <div className="grow"><b>{r.subject}</b><small>{r.number} · {r.company_name}</small></div>
            <div className="r"><Badge color={TICKET_STATUS[r.status][1]}>{TICKET_STATUS[r.status][0]}</Badge><small>{hrs(r.hours)}</small></div>
          </div>
        ))}
      </div>
      {can('tickets', 'create') && <Fab onClick={() => setCreating(true)} />}
      {open && <TicketDetail id={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {creating && <TicketForm ticket={{}} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
    </>
  );
}

// ---------------- Altro ----------------
export function More({ user, server, onLogout, onForget }) {
  const [ships] = useLoad(can('shipments') ? 'shipments.list' : null);
  const [products] = useLoad(can('products') ? 'products.list' : null);
  const [pq, setPq] = useState('');
  const stockList = (products || []).filter((x) => x.active && x.kind === 'stock' && matches(x, pq));
  return (
    <>
      <Header title="Altro" />
      <div className="card">
        <div className="spread"><div><h2>{user.full_name}</h2><p className="muted">{user.role === 'admin' ? 'Amministratore' : 'Utente'} · {user.username}</p></div></div>
        <dl><dt>Server</dt><dd>{server.host}:{server.port}</dd><dt>Connessione</dt><dd>HTTPS, certificato verificato</dd></dl>
        <button className="btn danger block" onClick={onLogout}>Esci</button>
        <button className="btn ghost block" onClick={onForget}>Scollega questo telefono</button>
      </div>
      <h3 className="section">Tema</h3>
      <ThemePick />
      {can('shipments') && <h3 className="section">Spedizioni</h3>}
      {can('shipments') && <Loading data={ships} />}
      {ships && !ships.length && <Empty>Nessuna spedizione.</Empty>}
      <div className="list">
        {(ships || []).map((s) => (
          <div key={s.id} className="row">
            <div className="grow"><b>{s.number} · {s.company_name}</b><small>{[s.carrier, s.tracking_number, s.ship_date && fmtDate(s.ship_date)].filter(Boolean).join(' · ')}</small></div>
            <Badge color={SHIP_STATUS[s.status][1]}>{SHIP_STATUS[s.status][0]}</Badge>
          </div>
        ))}
      </div>
      {can('products') && <h3 className="section">Magazzino</h3>}
      {can('products') && <><Search value={pq} onChange={setPq} /><Loading data={products} /></>}
      {products && !stockList.length && <Empty>Nessun articolo.</Empty>}
      <div className="list">
        {stockList.slice(0, 100).map((x) => (
          <div key={x.id} className="row">
            <div className="grow"><b>{x.code}</b><small>{x.name} · {eur(x.price)}</small></div>
            <div className="r"><b className={x.stock < x.min_stock ? 'low' : ''}>{Number(x.stock).toLocaleString('it-IT', { maximumFractionDigits: 3 })} {x.unit}</b></div>
          </div>
        ))}
      </div>
    </>
  );
}

function ThemePick() {
  const [t, setT] = useState(getTheme());
  return (
    <div className="theme-pick">
      {Object.entries(THEMES).map(([k, l]) => <button key={k} className={t === k ? 'on' : ''} onClick={() => { setTheme(k); setT(k); }}>{l}</button>)}
    </div>
  );
}
