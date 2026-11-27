import { useEffect, useRef, useState } from 'react';
import { DOC_STATUS, PRIORITY, SHIP_STATUS, STAGES, TICKET_STATUS, can, docType, eur, fmtDate, getConfig, lineNet, parseCustom, partyLabel, stageOf, todayISO, totals } from '../../src/api';
import { call } from './net';
import { deviceInfo, gpsFix, openDataUrl, printHtml } from './device';
import { removeQueued, retry, submit, useSync } from './offline';
import { Badge, CustomFields, CustomValues, Empty, Field, Search, Segmented, Sheet, matches, run, toast, useForm, useLoad } from './ui';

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

// ---------------- Documenti ----------------
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + n); return t.toLocaleDateString('sv-SE'); };
const fileSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`);
const readFile = (f) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error(`Impossibile leggere ${f.name}`)); r.readAsDataURL(f); });

// Scelta dell'articolo per una riga: elenco filtrato dalla ricerca. Pannello sopra il modulo, senza voce nella cronologia.
function ProductPick({ products, purchase, onPick, onClose }) {
  const [q, setQ] = useState('');
  const list = products.filter((p) => p.active && matches(p, q)).slice(0, 100);
  return (
    <div className="sheet">
      <header className="bar"><button className="back" onClick={onClose} aria-label="Indietro">‹</button><h2>Scegli articolo</h2><span className="bar-space" /></header>
      <div className="sheet-body">
        <Search value={q} onChange={setQ} />
        {!list.length && <Empty>Nessun articolo.</Empty>}
        <div className="list">
          {list.map((p) => (
            <div key={p.id} className="row" onClick={() => onPick(p)}>
              <div className="grow"><b>{p.code}</b><small>{p.name}</small></div>
              <div className="r"><b>{eur(purchase ? p.cost : p.price)}</b></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DocForm({ doc, onClose, onSaved }) {
  const t = docType(doc.type);
  const purchase = t.direction === 'purchase';
  const [v, bind, setV] = useForm({ ...doc, custom: parseCustom(doc.custom) });
  const [companies] = useLoad('companies.list');
  const [products] = useLoad(can('products') ? 'products.list' : null);
  const [pick, setPick] = useState(null); // indice della riga che sceglie l'articolo
  const setItems = (fn) => setV((d) => ({ ...d, items: fn(d.items) }));
  const setItem = (n, k) => (e) => setItems((items) => items.map((it, i) => (i === n ? { ...it, [k]: e.target.value } : it)));
  const addItem = () => setItems((items) => [...items, { description: '', quantity: 1, unit_price: 0, discount: 0, vat_rate: items.at(-1)?.vat_rate ?? 22 }]);
  const choose = (p) => { setItems((items) => items.map((it, i) => (i === pick ? { ...it, product_id: p.id, description: p.name, unit_price: purchase ? p.cost : p.price, vat_rate: p.vat_rate } : it))); setPick(null); };
  const save = () => run(async () => { const r = await call('documents.save', v); onSaved(r.id); }, `${t.name} salvato`);
  const tot = totals(v.items);
  const parties = (companies || []).filter((c) => String(c.id) === String(v.company_id) || c.kind === 'both' || c.kind === (purchase ? 'supplier' : 'customer'));
  return (
    <Sheet title={v.id ? `Modifica ${v.number}` : `Nuovo: ${t.name}`} onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        <Field label={`${partyLabel(v.type)} *`}>
          <select {...bind('company_id')}><option value="">— seleziona —</option>{parties.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </Field>
        <Field label="Data *"><input type="date" {...bind('date')} /></Field>
        <Field label={t.model === 'invoice' ? 'Scadenza' : t.model === 'quote' ? 'Valido fino al' : 'Consegna'}><input type="date" {...bind('due_date')} /></Field>
        <Field label="Pagamento"><input {...bind('payment_terms')} /></Field>
        <CustomFields entity="documents" docType={v.type} value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
      </div>
      <h3 className="section">Righe</h3>
      {v.items.map((it, n) => (
        <div key={n} className="card doc-item">
          <div className="spread"><b>Riga {n + 1}</b><button className="icon" onClick={() => setItems((items) => items.filter((_, i) => i !== n))} aria-label={`Elimina riga ${n + 1}`}>✕</button></div>
          {products && <button className="btn small block" onClick={() => setPick(n)}>{it.product_id ? 'Cambia articolo' : 'Scegli articolo'}</button>}
          <Field label="Descrizione"><input value={it.description} onChange={setItem(n, 'description')} /></Field>
          <div className="grid2">
            <Field label="Quantità"><input type="number" inputMode="decimal" step="any" value={it.quantity} onChange={setItem(n, 'quantity')} /></Field>
            <Field label="Prezzo (€)"><input type="number" inputMode="decimal" step="any" value={it.unit_price} onChange={setItem(n, 'unit_price')} /></Field>
            <Field label="Sconto %"><input type="number" inputMode="decimal" step="any" value={it.discount || ''} onChange={setItem(n, 'discount')} /></Field>
            <Field label="IVA %"><input type="number" inputMode="decimal" step="any" value={it.vat_rate} onChange={setItem(n, 'vat_rate')} /></Field>
          </div>
        </div>
      ))}
      <button className="btn block" onClick={addItem}>+ Riga</button>
      <div className="card totals">
        <div><span>Imponibile</span><b>{eur(tot.subtotal)}</b></div>
        <div><span>IVA</span><b>{eur(tot.vat_total)}</b></div>
        <div className="grand"><span>Totale</span><b>{eur(tot.total)}</b></div>
      </div>
      <div className="form"><Field label="Note"><textarea rows="3" {...bind('notes')} /></Field></div>
      {pick != null && <ProductPick products={products || []} purchase={purchase} onPick={choose} onClose={() => setPick(null)} />}
    </Sheet>
  );
}

// Allegati del documento (se la causale li ammette): apertura con l'app del telefono, aggiunta con il permesso di modifica.
function DocAttachments({ id, canEdit }) {
  const [list, reload] = useLoad('attachments.list', { document_id: id });
  const input = useRef(null);
  const open = (a) => run(async () => { const f = await call('attachments.get', { id: a.id }); await openDataUrl(f.name, f.data); });
  const add = (files) => run(async () => {
    for (const f of files) {
      if (f.size > 10 * 1024 * 1024) throw new Error(`${f.name}: massimo 10 MB`);
      await call('attachments.add', { document_id: id, name: f.name, data: await readFile(f) });
    }
    reload();
  }, files.length === 1 ? 'Allegato aggiunto' : 'Allegati aggiunti');
  return (
    <>
      <div className="spread"><h3 className="section">Allegati{list?.length ? ` (${list.length})` : ''}</h3>
        {canEdit && <><button className="btn small" onClick={() => input.current.click()}>+ Allegato</button>
          <input ref={input} type="file" multiple hidden aria-label="Aggiungi allegato" onChange={(e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) add(fs); }} /></>}
      </div>
      {list && !list.length && <Empty>Nessun allegato.</Empty>}
      <div className="list">
        {(list || []).map((a) => (
          <div key={a.id} className="row" onClick={() => open(a)}>
            <div className="grow"><b>📎 {a.name}</b><small>{fileSize(a.size)} · {fmtDate(a.created_at)}</small></div>
            <span className="chev">›</span>
          </div>
        ))}
      </div>
    </>
  );
}


function StatusBadge({ doc }) {
  const model = docType(doc.type).model;
  if (model === 'invoice' && doc.status === 'issued' && doc.due_date && doc.due_date < todayISO()) return <Badge color="red">Scaduta</Badge>;
  const [l, c] = DOC_STATUS[model][doc.status] || [doc.status, 'gray'];
  return <Badge color={c}>{l}</Badge>;
}

function DocDetail({ id, onClose, onChanged, onOpen }) {
  const [d, reload] = useLoad('documents.get', { id });
  const [edit, setEdit] = useState(false);
  if (edit) return <DocForm doc={d} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); onChanged(); }} />;
  const canEdit = d && can(d.type, 'edit');
  const targets = d && d.status !== 'cancelled' ? docType(d.type).converts_to.filter((c) => can(c, 'create')) : [];
  const pdf = () => run(async () => { const r = await call('documents.html', { id }); await printHtml(r.html, r.filename); });
  const convert = (target) => run(async () => { const r = await call('documents.convert', { id, target }); onChanged(); onOpen(target, r.id); }, `${docType(target).name}: documento creato`);
  return (
    <Sheet title={d ? `${docType(d.type).name} ${d.number}` : 'Documento'} onClose={onClose} action={d?.editable && canEdit && <button className="bar-action" onClick={() => setEdit(true)}>Modifica</button>}>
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
          <div className="doc-actions">
            <button className="btn" onClick={pdf}>PDF / Stampa</button>
            {targets.map((c) => <button key={c} className="btn" onClick={() => convert(c)}>Crea {docType(c).name.toLowerCase()}</button>)}
          </div>
          {d.attachments_allowed && <DocAttachments id={id} canEdit={canEdit} />}
        </>
      )}
    </Sheet>
  );
}

export function Documents() {
  const types = getConfig().docTypes.map((t) => t.code).filter((t) => can(t));
  const [type, setType] = useState(types[0]);
  const [rows, reload] = useLoad('documents.list', { type });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [form, setForm] = useState(null);
  const t = docType(type);
  // Nuovo documento con i valori predefiniti del server (IVA, validità del preventivo, pagamento).
  const create = () => run(async () => {
    const s = await call('settings.get');
    const date = todayISO();
    setForm({ type, date, due_date: t.model === 'quote' ? addDays(date, Number(s.quote_validity_days ?? 30)) : '', payment_terms: s.default_payment_terms || '',
      company_id: '', notes: '', custom: {}, items: [{ description: '', quantity: 1, unit_price: 0, discount: 0, vat_rate: Number(s.default_vat ?? 22) }] });
  });
  const openDoc = (target, docId) => { setType(target); setOpen(docId); };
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
      {t.direct && can(type, 'create') && <Fab onClick={create} />}
      {open && <DocDetail key={open} id={open} onClose={() => setOpen(null)} onChanged={reload} onOpen={openDoc} />}
      {form && <DocForm doc={form} onClose={() => setForm(null)} onSaved={(newId) => { setForm(null); reload(); setOpen(newId); }} />}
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

// Foto certificata: scatto dalla fotocamera, poi posizione GPS con l'ora del satellite (funziona anche senza rete).
// Data, ora, coordinate e telefono sono impressi sull'immagine; il server registra gli stessi dati e li firma all'arrivo.
const MAX_SIDE = 1600;
const stampTime = (iso) => new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'medium' });

function stamp(ctx, w, h, lines) {
  const size = Math.max(14, Math.round(w / 45)), pad = Math.round(size / 2);
  const boxH = lines.length * (size + pad / 2) + pad * 1.5;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(0, h - boxH, w, boxH);
  ctx.fillStyle = '#fff';
  ctx.font = `${size}px sans-serif`;
  ctx.textBaseline = 'top';
  lines.forEach((l, n) => ctx.fillText(l, pad, h - boxH + pad + n * (size + pad / 2), w - 2 * pad));
}

function PhotoCamera({ ticketNumber, onPhoto, onClose }) {
  const video = useRef(null);
  const device = useRef(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [shot, setShot] = useState(null); // ultima foto scattata: si continua solo premendo "Scatta un'altra foto"
  const [count, setCount] = useState(0);
  useEffect(() => {
    let stream = null, stopped = false;
    deviceInfo().then((d) => { device.current = d; }).catch(() => {});
    gpsFix(); // accende il GPS in anticipo: al momento dello scatto la posizione arriva prima
    if (!navigator.mediaDevices) setError('Fotocamera non disponibile su questo dispositivo.');
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((st) => { stream = st; if (stopped) { st.getTracks().forEach((t) => t.stop()); return; } video.current.srcObject = st; video.current.play().catch(() => {}); })
      .catch(() => setError('Fotocamera non disponibile. Consenti l\'accesso alla fotocamera nelle impostazioni del telefono.'));
    return () => { stopped = true; if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, []);
  const shoot = async () => {
    const v = video.current;
    if (!v?.videoWidth || busy) return;
    const takenAt = new Date().toISOString();
    const k = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
    const ctx = c.getContext('2d');
    ctx.drawImage(v, 0, 0, c.width, c.height);
    setBusy('Attendo la posizione GPS…');
    const gps = await gpsFix();
    const dev = device.current || await deviceInfo().catch(() => ({}));
    stamp(ctx, c.width, c.height, [
      gps ? `${stampTime(gps.time)} (ora GPS)` : `${stampTime(takenAt)} (ora del telefono)`,
      gps ? `${gps.lat.toFixed(6)}, ${gps.lon.toFixed(6)}${gps.accuracy != null ? ` ± ${Math.round(gps.accuracy)} m` : ''}${gps.mock ? ' · POSIZIONE SIMULATA' : ''}` : 'Posizione GPS non disponibile',
      [ticketNumber, dev.manufacturer, dev.model].filter(Boolean).join(' · '),
    ]);
    const image = c.toDataURL('image/jpeg', 0.8);
    onPhoto({ image, gps, device: dev, taken_at: takenAt });
    setShot(image); setCount((n) => n + 1);
    setBusy('');
    if (!gps) toast('Foto senza posizione: attiva la localizzazione per le prossime', 'error');
  };
  return (
    <div className="scanner">
      <video ref={video} playsInline muted />
      {shot && <img className="shot-preview" src={shot} alt={`Foto ${count}`} />}
      <p>{error || busy || (shot ? `Foto ${count} salvata nell'intervento.` : 'Inquadra e scatta: data, ora e posizione vengono impresse sulla foto.')}</p>
      {shot
        ? <button type="button" className="btn primary block" onClick={() => setShot(null)}>📷 Scatta un'altra foto</button>
        : <button type="button" className="btn primary block" disabled={!!error || !!busy} onClick={shoot}>Scatta</button>}
      <button type="button" className="btn block" disabled={!!busy} onClick={onClose}>Fine</button>
    </div>
  );
}

// Foto a schermo intero: quelle appena scattate (immagine già sul telefono) o quelle registrate dal server (per id).
function PhotoGallery({ photos, start = 0, onClose }) {
  const [n, setN] = useState(start);
  const [p, setP] = useState(null);
  const cur = photos[n];
  useEffect(() => {
    if (cur.image) { setP(cur); return; }
    setP(null);
    call('interventions.photo', { id: cur.id }).then(setP).catch((e) => { toast(e.message, 'error'); onClose(); });
  }, [n]); // eslint-disable-line
  const m = p?.meta;
  return (
    <div className="gallery">
      <div className="gallery-img">{p ? <img src={p.image} alt={`Foto ${n + 1}`} /> : <p>Caricamento…</p>}</div>
      <p><b>Foto {n + 1} di {photos.length}</b>{m ? <><br />{stampTime(m.gps?.time || m.taken_at)}{m.gps ? ` · ${m.gps.lat.toFixed(5)}, ${m.gps.lon.toFixed(5)}` : ' · senza posizione'}<br />
        <span className={p.valid ? 'sig-ok' : 'sig-ko'}>{p.valid ? '✓ Firma valida' : '✗ Firma NON valida'}</span></> : null}</p>
      <div className="gallery-nav">
        <button type="button" className="btn" disabled={n === 0} onClick={() => setN(n - 1)}>‹ Precedente</button>
        <button type="button" className="btn" disabled={n === photos.length - 1} onClick={() => setN(n + 1)}>Successiva ›</button>
      </div>
      <button type="button" className="btn primary block" onClick={onClose}>Chiudi</button>
    </div>
  );
}

// L'intervento e le sue foto passano dalla coda: senza rete restano sul telefono e partono al ritorno della connessione.
function InterventionForm({ ticket, onClose, onSaved }) {
  const [v, bind] = useForm({ date: todayISO(), hours: 1, description: '', billable: false });
  const [photos, setPhotos] = useState([]);
  const [cam, setCam] = useState(false);
  const [view, setView] = useState(null);
  const save = () => run(async () => {
    const r = await submit('interventions.save', { ...v, ticket_id: ticket.id });
    let sent = r.sent;
    for (const p of photos) sent = (await submit('interventions.addPhoto', { intervention_ref: r.uuid, ...p })).sent && sent;
    toast(sent ? 'Intervento registrato' : 'Senza rete: intervento salvato sul telefono, verrà inviato appena possibile');
    onSaved();
  });
  return (
    <Sheet title="Nuovo intervento" onClose={onClose} action={<button className="bar-action" onClick={save}>Salva</button>}>
      <div className="form">
        <Field label="Data"><input type="date" {...bind('date')} /></Field>
        <Field label="Ore"><input type="number" inputMode="decimal" min="0.25" max="24" step="0.25" {...bind('hours')} /></Field>
        <Field label="Lavoro svolto *"><textarea rows="5" {...bind('description')} /></Field>
        <label className="field check"><input type="checkbox" {...bind('billable', 'checkbox')} checked={!!v.billable} /><span>Da fatturare</span></label>
      </div>
      <div className="spread"><h3 className="section">Foto certificate{photos.length ? ` (${photos.length})` : ''}</h3>
        {photos.length < 30 && <button className="btn small" onClick={() => setCam(true)}>📷 Scatta foto</button>}</div>
      <div className="thumbs">
        {photos.map((p, n) => (
          <div key={n} className="thumb">
            <img src={p.image} alt={`Foto ${n + 1}`} onClick={() => setView(n)} />
            <button className="icon" onClick={() => setPhotos(photos.filter((_, i) => i !== n))} aria-label={`Togli foto ${n + 1}`}>✕</button>
          </div>
        ))}
      </div>
      {cam && <PhotoCamera ticketNumber={ticket.number} onPhoto={(p) => setPhotos((l) => [...l, p])} onClose={() => setCam(false)} />}
      {view != null && <PhotoGallery photos={photos} start={view} onClose={() => setView(null)} />}
    </Sheet>
  );
}

function TicketDetail({ id, onClose, onChanged }) {
  const [t, reload] = useLoad('tickets.get', { id });
  const [mode, setMode] = useState(null); // 'edit' | 'intervention'
  const [gallery, setGallery] = useState(null);
  const { queue } = useSync();
  const waiting = queue.filter((x) => x.method === 'interventions.save' && x.payload.ticket_id === id);
  const waitingPhotos = (uuid) => queue.filter((x) => x.method === 'interventions.addPhoto' && x.payload.intervention_ref === uuid).length;
  const refresh = () => { reload(); onChanged(); };
  if (mode === 'edit') return <TicketForm ticket={t} onClose={() => setMode(null)} onSaved={() => { setMode(null); refresh(); }} />;
  if (mode === 'intervention') return <InterventionForm ticket={t} onClose={() => setMode(null)} onSaved={() => { setMode(null); refresh(); }} />;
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
        {!t.interventions.length && !waiting.length && <Empty>Nessun intervento.</Empty>}
        <div className="list">
          {waiting.map((x) => (
            <div key={x.uuid} className="row pending">
              <div className="grow"><b>{fmtDate(x.payload.date)} · da inviare{x.error ? ' · errore' : ''}</b><small>{x.error || x.payload.description}</small></div>
              <div className="r"><b>{hrs(x.payload.hours)}</b>{waitingPhotos(x.uuid) ? <small>📷 {waitingPhotos(x.uuid)}</small> : null}</div>
            </div>
          ))}
          {t.interventions.map((i) => (
            <div key={i.id} className="row">
              <div className="grow"><b>{fmtDate(i.date)} · {i.user_name}</b><small>{i.description}</small>
                {i.photos?.length ? <button type="button" className="btn small photo-btn" onClick={() => setGallery(i.photos)}>📷 Vedi foto ({i.photos.length})</button> : null}</div>
              <div className="r"><b>{hrs(i.hours)}</b>{i.billable ? <small>da fatturare</small> : null}</div>
            </div>
          ))}
        </div>
        {gallery && <PhotoGallery photos={gallery} onClose={() => setGallery(null)} />}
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
const QUEUE_LABEL = { 'interventions.save': 'Intervento', 'interventions.addPhoto': 'Foto intervento', 'terminal.move': 'Movimento di magazzino' };

export function More({ user, server, areas, go, onLogout, onForget }) {
  const sync = useSync();
  const [ships] = useLoad(can('shipments') ? 'shipments.list' : null);
  const [products] = useLoad(can('products') ? 'products.list' : null);
  const [pq, setPq] = useState('');
  const stockList = (products || []).filter((x) => x.active && x.kind === 'stock' && matches(x, pq));
  return (
    <>
      <Header title="Altro" />
      {areas.length > 0 && <div className="areas">
        {areas.map(([id, label, d]) => (
          <button key={id} onClick={() => go(id)}>
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
            <span>{label}</span>
          </button>
        ))}
      </div>}
      <div className="card">
        <div className="spread"><div><h2>{user.full_name}</h2><p className="muted">{user.role === 'admin' ? 'Amministratore' : 'Utente'} · {user.username}</p></div></div>
        <dl><dt>Server</dt><dd>{server.host}:{server.port}</dd><dt>Connessione</dt><dd>HTTPS, certificato verificato</dd></dl>
        <button className="btn danger block" onClick={onLogout}>Esci</button>
        <button className="btn ghost block" onClick={onForget}>Scollega questo telefono</button>
      </div>
      <h3 className="section">Sincronizzazione</h3>
      <div className="card">
        <div className="spread"><span>{sync.online ? 'Collegato al server' : 'Senza connessione al server'}{' · '}{sync.queue.length ? `${sync.queue.length} da inviare` : 'tutto inviato'}</span>
          {sync.queue.length > 0 && <button className="btn small" onClick={() => retry()}>Invia ora</button>}</div>
        {sync.errors.map((x) => (
          <div key={x.seq} className="row">
            <div className="grow"><b>{QUEUE_LABEL[x.method]} non accettato</b><small>{x.error}</small></div>
            <button className="btn small ghost" onClick={() => removeQueued(x.seq)}>Elimina</button>
          </div>
        ))}
      </div>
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
