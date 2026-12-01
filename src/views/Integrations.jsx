import { useEffect, useState } from 'react';
import { call, fmtDate, system } from '../api';
import { Badge, Field, Modal, Table, confirmDialog, run, toast, useForm, useLoad } from '../ui';

const ACTIONS = { view: 'Lettura', create: 'Creazione', edit: 'Modifica', delete: 'Eliminazione' };
const when = (s) => (s ? `${fmtDate(s)} ${s.slice(11, 16)}` : '—');
const copy = (text) => navigator.clipboard.writeText(text).then(() => toast('Copiato negli appunti'));

// Segreto mostrato una sola volta (chiave API o segreto del webhook).
function OneTime({ title, label, value, hint, onClose }) {
  return (
    <Modal title={title} onClose={onClose} width={560} footer={<button className="btn primary" onClick={onClose}>Ho salvato il valore</button>}>
      <p className="hint">{hint}</p>
      <Field label={label}><input readOnly value={value} onFocus={(e) => e.target.select()} /></Field>
      <button className="btn" onClick={() => copy(value)}>Copia</button>
    </Modal>
  );
}

// ---------- Chiavi API ----------
function KeyEditor({ value, meta, onClose, onSaved }) {
  const [v, bind, setV] = useForm(value || { name: '', scopes: {}, ip_allow: '', rate_limit: 120, expires_at: '', active: true });
  const toggle = (mod, act) => (e) => setV({ ...v, scopes: { ...v.scopes, [mod]: { ...(v.scopes[mod] || {}), [act]: e.target.checked } } });
  const save = () => run(async () => {
    const r = await call(v.id ? 'apikeys.update' : 'apikeys.create', v);
    onSaved(v.id ? null : r.token);
  });
  return (
    <Modal title={v.id ? `Chiave ${v.name}` : 'Nuova chiave API'} onClose={onClose} width={760}
      footer={<><button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>{v.id ? 'Salva' : 'Crea chiave'}</button></>}>
      <div className="form-grid">
        <Field label="Nome (software che la usa)"><input {...bind('name')} placeholder="Es. Gestionale contabile" autoFocus /></Field>
        <Field label="Richieste al minuto"><input type="number" min="1" max="10000" {...bind('rate_limit')} /></Field>
        <Field label="IP ammessi (vuoto = tutti)"><input {...bind('ip_allow')} placeholder="192.168.1.10, 10.0.0.0/8" /></Field>
        <Field label="Scadenza (facoltativa)"><input type="date" {...bind('expires_at')} /></Field>
      </div>
      {v.id && <label className="check"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Chiave attiva</label>}
      <h4>Aree consentite</h4>
      <table className="perm-table">
        <thead><tr><th>Area</th>{Object.values(ACTIONS).map((l) => <th key={l}>{l}</th>)}<th title="Anche i record degli altri utenti">Di tutti</th></tr></thead>
        <tbody>{meta.modules.map((m) => (
          <tr key={m.id}>
            <td>{m.label}</td>
            {Object.keys(ACTIONS).map((a) => <td key={a}><input type="checkbox" aria-label={`${m.label} ${ACTIONS[a]}`} checked={!!v.scopes[m.id]?.[a]} onChange={toggle(m.id, a)} /></td>)}
            <td>{m.owned ? <input type="checkbox" aria-label={`${m.label} di tutti`} checked={!!v.scopes[m.id]?.all} onChange={toggle(m.id, 'all')} /> : <span className="muted">condiviso</span>}</td>
          </tr>))}
        </tbody>
      </table>
      <p className="hint">Le funzioni di amministrazione (utenti, configurazione, chiavi) non sono mai disponibili tramite API.</p>
    </Modal>
  );
}

function ApiKeys() {
  const [keys, reload] = useLoad('apikeys.list');
  const [meta] = useLoad('apikeys.meta');
  const [edit, setEdit] = useState(null);
  const [token, setToken] = useState(null);
  const [logFor, setLogFor] = useState(null);
  const [info, setInfo] = useState(null);
  useEffect(() => { system('info').then(setInfo).catch(() => {}); }, []);
  const net = info?.network;
  const base = net ? `https://${(net.addresses && net.addresses[0]) || 'server'}:${net.port}/api/v1` : null;
  const remove = (k) => run(async () => {
    if (!(await confirmDialog(`Eliminare la chiave "${k.name}"? I software che la usano non potranno più accedere.`))) return;
    await call('apikeys.delete', { id: k.id }); reload();
  }, 'Chiave eliminata');
  if (!meta) return null;
  return (
    <div className="card pad">
      <div className="row between"><h3>API REST</h3><button className="btn primary" onClick={() => setEdit({})}>Nuova chiave</button></div>
      <p className="hint">Gli altri software aziendali leggono e scrivono i dati con una chiave, sulla stessa porta HTTPS dei client
        {net && !net.running && <b> (ora spenta: attivala in Rete e dispositivi)</b>}.
        Indirizzo: <code>{base || '…'}</code> · documentazione: <code>/api/v1/openapi.json</code> · intestazione <code>Authorization: Bearer &lt;chiave&gt;</code>.
        Il certificato è autofirmato: nel software esterno indica l'impronta mostrata in Rete e dispositivi.</p>
      <Table rows={keys} empty="Nessuna chiave: creane una per ogni software da collegare" onRow={(k) => setEdit(k)} columns={[
        { key: 'name', label: 'Nome' },
        { key: 'prefix', label: 'Chiave', render: (k) => <code>lcrm_{k.prefix}_…</code> },
        { key: 'scopes', label: 'Aree', render: (k) => Object.entries(k.scopes).filter(([, p]) => p.view).map(([id]) => meta.modules.find((m) => m.id === id)?.label || id).join(', ') || '—' },
        { key: 'last_used_at', label: 'Ultimo uso', render: (k) => when(k.last_used_at) },
        { key: 'calls', label: 'Chiamate', right: true },
        { key: 'active', label: 'Stato', render: (k) => (k.active ? (k.expires_at && k.expires_at < new Date().toISOString().slice(0, 10) ? <Badge color="amber">Scaduta</Badge> : <Badge color="green">Attiva</Badge>) : <Badge>Revocata</Badge>) },
        { key: 'act', label: '', render: (k) => <span className="row" onClick={(e) => e.stopPropagation()}>
          <button className="btn ghost small" onClick={() => setLogFor(k)}>Registro</button>
          <button className="btn ghost small" onClick={() => remove(k)}>Elimina</button></span> },
      ]} />
      {edit && <KeyEditor value={edit.id ? edit : null} meta={meta} onClose={() => setEdit(null)} onSaved={(t) => { setEdit(null); reload(); if (t) setToken(t); else toast('Chiave aggiornata'); }} />}
      {token && <OneTime title="Chiave API creata" label="Chiave" value={token} onClose={() => setToken(null)}
        hint="Copiala ora nel software da collegare: per sicurezza non verrà più mostrata. Se la perdi, elimina la chiave e creane una nuova." />}
      {logFor && <CallLog k={logFor} onClose={() => setLogFor(null)} />}
    </div>
  );
}

function CallLog({ k, onClose }) {
  const [rows] = useLoad('apikeys.log', { key_id: k.id });
  return (
    <Modal title={`Registro chiamate — ${k.name}`} onClose={onClose} width={820}>
      <Table rows={rows} empty="Nessuna chiamata" columns={[
        { key: 'at', label: 'Quando', render: (r) => when(r.at) },
        { key: 'method', label: 'Metodo' },
        { key: 'route', label: 'Percorso', render: (r) => <code>{r.route}</code> },
        { key: 'status', label: 'Esito', render: (r) => <Badge color={r.status < 300 ? 'green' : r.status < 500 ? 'amber' : 'red'}>{r.status}</Badge> },
        { key: 'ip', label: 'IP' },
        { key: 'ms', label: 'ms', right: true },
      ]} />
    </Modal>
  );
}

// ---------- Webhook ----------
const EVENT_ACTIONS = { created: 'creato', updated: 'modificato', deleted: 'eliminato' };

function HookEditor({ value, events, labels, onClose, onSaved }) {
  const [v, bind, setV] = useForm(value || { name: '', url: 'https://', events: [], active: true });
  const all = v.events.includes('*');
  const groups = [...new Set(events.map((e) => e.split('.')[0]))];
  const toggle = (ev) => (e) => setV({ ...v, events: e.target.checked ? [...v.events, ev] : v.events.filter((x) => x !== ev) });
  const save = () => run(async () => { const r = await call('webhooks.save', v); onSaved(r.secret || null); });
  return (
    <Modal title={v.id ? `Webhook ${v.name}` : 'Nuovo webhook'} onClose={onClose} width={720}
      footer={<><button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>{v.id ? 'Salva' : 'Crea webhook'}</button></>}>
      <div className="form-grid">
        <Field label="Nome"><input {...bind('name')} placeholder="Es. Avvisi al gestionale" autoFocus /></Field>
        <Field label="Indirizzo (URL) del software che riceve" wide><input {...bind('url')} /></Field>
      </div>
      {v.id && <label className="check"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Webhook attivo</label>}
      <h4>Eventi</h4>
      <label className="check"><input type="checkbox" checked={all} onChange={(e) => setV({ ...v, events: e.target.checked ? ['*'] : [] })} /> Tutti gli eventi</label>
      {!all && (
        <table className="perm-table">
          <thead><tr><th>Area</th>{Object.values(EVENT_ACTIONS).map((l) => <th key={l}>{l}</th>)}</tr></thead>
          <tbody>{groups.map((g) => (
            <tr key={g}><td>{labels[g] || g}</td>
              {Object.keys(EVENT_ACTIONS).map((a) => <td key={a}>{events.includes(`${g}.${a}`) && <input type="checkbox" aria-label={`${g}.${a}`} checked={v.events.includes(`${g}.${a}`)} onChange={toggle(`${g}.${a}`)} />}</td>)}
            </tr>))}
          </tbody>
        </table>
      )}
      <p className="hint">A ogni evento LibreCRM invia una richiesta POST con <code>{'{ event, method, id, at }'}</code>, firmata nell'intestazione <code>X-LibreCRM-Signature</code> (HMAC-SHA256 del corpo con il segreto del webhook). Se il destinatario non risponde con 2xx si riprova dopo 1 min, 5 min, 30 min, 2 h e 6 h.</p>
    </Modal>
  );
}

function Webhooks() {
  const [hooks, reload] = useLoad('webhooks.list');
  const [events] = useLoad('webhooks.events');
  const [meta] = useLoad('apikeys.meta');
  const [edit, setEdit] = useState(null);
  const [secret, setSecret] = useState(null);
  const [log, setLog] = useState(null);
  if (!events || !meta) return null;
  const labels = Object.fromEntries([...meta.modules.map((m) => [m.id, m.label]), ['documents', 'Documenti'], ['stock', 'Magazzino'], ['receipts', 'Scontrini'], ['interventions', 'Interventi'], ['attachments', 'Allegati'], ['locations', 'Ubicazioni'], ['warehouses', 'Magazzini']]);
  const test = (h) => run(async () => { await call('webhooks.test', { id: h.id }); }, 'Evento di prova in coda: controlla le consegne tra qualche secondo');
  const remove = (h) => run(async () => {
    if (!(await confirmDialog(`Eliminare il webhook "${h.name}" e il registro delle consegne?`))) return;
    await call('webhooks.delete', { id: h.id }); reload();
  }, 'Webhook eliminato');
  return (
    <div className="card pad">
      <div className="row between"><h3>Webhook</h3><button className="btn primary" onClick={() => setEdit({})}>Nuovo webhook</button></div>
      <p className="hint">Avvisano un altro software quando in LibreCRM si crea, modifica o elimina qualcosa (con l'id del record: i dettagli si leggono con le API).</p>
      <Table rows={hooks} empty="Nessun webhook" onRow={(h) => setEdit(h)} columns={[
        { key: 'name', label: 'Nome' },
        { key: 'url', label: 'Indirizzo', render: (h) => <code>{h.url}</code> },
        { key: 'events', label: 'Eventi', render: (h) => (h.events.includes('*') ? 'Tutti' : `${h.events.length}`) },
        { key: 'pending', label: 'In coda', right: true },
        { key: 'failed', label: 'Fallite', right: true, render: (h) => (h.failed ? <Badge color="red">{h.failed}</Badge> : 0) },
        { key: 'active', label: 'Stato', render: (h) => (h.active ? <Badge color="green">Attivo</Badge> : <Badge>Spento</Badge>) },
        { key: 'act', label: '', render: (h) => <span className="row" onClick={(e) => e.stopPropagation()}>
          <button className="btn ghost small" onClick={() => test(h)}>Prova</button>
          <button className="btn ghost small" onClick={() => setLog(h)}>Consegne</button>
          <button className="btn ghost small" onClick={() => remove(h)}>Elimina</button></span> },
      ]} />
      {edit && <HookEditor value={edit.id ? edit : null} events={events} labels={labels} onClose={() => setEdit(null)}
        onSaved={(s) => { setEdit(null); reload(); if (s) setSecret(s); else toast('Webhook aggiornato'); }} />}
      {secret && <OneTime title="Webhook creato" label="Segreto per verificare la firma" value={secret} onClose={() => setSecret(null)}
        hint="Inseriscilo nel software che riceve gli avvisi per verificare che arrivino da LibreCRM. Non verrà più mostrato." />}
      {log && <Deliveries hook={log} onClose={() => { setLog(null); reload(); }} />}
    </div>
  );
}

function Deliveries({ hook, onClose }) {
  const [rows, reload] = useLoad('webhooks.deliveries', { webhook_id: hook.id });
  const retry = (d) => run(async () => { await call('webhooks.retry', { id: d.id }); reload(); }, 'Consegna rimessa in coda');
  const STATUS = { ok: ['Consegnata', 'green'], pending: ['In coda', 'blue'], failed: ['Fallita', 'red'] };
  return (
    <Modal title={`Consegne — ${hook.name}`} onClose={onClose} width={860} footer={<button className="btn" onClick={reload}>Aggiorna</button>}>
      <Table rows={rows} empty="Nessuna consegna" columns={[
        { key: 'created_at', label: 'Evento del', render: (d) => when(d.created_at) },
        { key: 'event', label: 'Evento', render: (d) => <code>{d.event}</code> },
        { key: 'status', label: 'Stato', render: (d) => <Badge color={STATUS[d.status][1]}>{STATUS[d.status][0]}</Badge> },
        { key: 'attempts', label: 'Tentativi', right: true },
        { key: 'response_code', label: 'Risposta', render: (d) => d.error || d.response_code || '—' },
        { key: 'act', label: '', render: (d) => d.status === 'failed' && <button className="btn ghost small" onClick={() => retry(d)}>Riprova</button> },
      ]} />
    </Modal>
  );
}

export default function Integrations() {
  return <><ApiKeys /><Webhooks /></>;
}
