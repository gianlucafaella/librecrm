import { useCallback, useEffect, useState } from 'react';
import { SessionExpired, Unpaired } from './net';
import { load } from './offline';
import { fieldsFor } from '../../src/api';

// Notifiche brevi
let pushToast = () => {};
export function Toasts() {
  const [list, setList] = useState([]);
  pushToast = (message, kind) => {
    const id = Math.random();
    setList((l) => [...l, { id, message, kind }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'error' ? 5000 : 2500);
  };
  return <div className="toasts">{list.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>)}</div>;
}
export const toast = (m, kind = 'success') => pushToast(m, kind);

export function handleError(e) {
  if (e instanceof SessionExpired) { window.dispatchEvent(new Event('crm-expired')); return; }
  if (e instanceof Unpaired) { window.dispatchEvent(new Event('crm-unpaired')); toast(e.message, 'error'); return; }
  toast(e.message || String(e), 'error');
}

export function useLoad(method, payload) {
  const key = JSON.stringify(payload ?? null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    if (!method) { setLoading(false); return Promise.resolve(); }
    setLoading(true);
    return load(method, payload).then(setData).catch(handleError).finally(() => setLoading(false));
  }, [method, key]); // eslint-disable-line
  useEffect(() => { reload(); }, [reload]);
  return [data, reload, loading];
}

export async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); return true; } catch (e) { handleError(e); return false; }
}

// Pannello a schermo intero (dettaglio / modifica) con pulsante indietro.
export function Sheet({ title, onClose, action, children }) {
  useEffect(() => {
    // Il tasto "indietro" di Android chiude il pannello invece di uscire dall'app.
    history.pushState({ sheet: true }, '');
    const onPop = () => onClose();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []); // eslint-disable-line
  const back = () => history.back();
  return (
    <div className="sheet">
      <header className="bar"><button className="back" onClick={back} aria-label="Indietro">‹</button><h2>{title}</h2>{action || <span className="bar-space" />}</header>
      <div className="sheet-body">{children}</div>
    </div>
  );
}

export const Field = ({ label, children }) => <label className="field"><span>{label}</span>{children}</label>;
export const Badge = ({ color = 'gray', children }) => <span className={`badge ${color}`}>{children}</span>;
export const Empty = ({ children }) => <div className="empty">{children}</div>;
export const Search = ({ value, onChange }) => <input className="search" type="search" placeholder="Cerca…" value={value} onChange={(e) => onChange(e.target.value)} />;
export const matches = (row, q) => !q || Object.values(row).some((v) => typeof v === 'string' && v.toLowerCase().includes(q.toLowerCase()));

export function Segmented({ value, onChange, options }) {
  return <div className="segmented">{options.map(([k, l]) => <button key={k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>;
}

export function useForm(initial) {
  const [v, setV] = useState(initial);
  const bind = (name) => ({ value: v[name] ?? '', onChange: (e) => setV((x) => ({ ...x, [name]: e.target.value })) });
  return [v, bind, setV];
}

// Campi personalizzati definiti dall'amministratore (stessa logica del desktop).
export function CustomFields({ entity, docType = null, value, onChange }) {
  const set = (id, x) => onChange({ ...value, [id]: x });
  return fieldsFor(entity, docType).map((f) => {
    const val = value?.[f.id] ?? '';
    if (f.kind === 'bool') return <label key={f.id} className="field check"><input type="checkbox" checked={val === true} onChange={(e) => set(f.id, e.target.checked)} /><span>{f.label}</span></label>;
    const label = f.label + (f.required ? ' *' : '');
    if (f.kind === 'select') return <Field key={f.id} label={label}><select value={val} onChange={(e) => set(f.id, e.target.value)}><option value="">—</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select></Field>;
    const type = { number: 'number', date: 'date' }[f.kind] || 'text';
    return <Field key={f.id} label={label}><input type={type} inputMode={f.kind === 'number' ? 'decimal' : undefined} value={val} onChange={(e) => set(f.id, e.target.value)} /></Field>;
  });
}

// Valori dei campi personalizzati in sola lettura (dettagli).
export function CustomValues({ entity, docType = null, value }) {
  return fieldsFor(entity, docType).filter((f) => value?.[f.id] !== undefined).map((f) => {
    const x = value[f.id];
    return [<dt key={'t' + f.id}>{f.label}</dt>, <dd key={'d' + f.id}>{x === true ? 'Sì' : f.kind === 'date' ? x.split('-').reverse().join('/') : String(x)}</dd>];
  });
}
