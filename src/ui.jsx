import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { call, fieldsFor } from './api';

// ---------- Notifiche e conferme globali (piccolo store senza librerie) ----------
let state = { toasts: [], confirm: null };
const listeners = new Set();
const emit = (patch) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };

export function toast(message, kind = 'success') {
  const id = Math.random();
  emit({ toasts: [...state.toasts, { id, message, kind }] });
  setTimeout(() => emit({ toasts: state.toasts.filter((t) => t.id !== id) }), kind === 'error' ? 6000 : 3000);
}
export const toastError = (e) => toast(e?.message || String(e), 'error');

export const confirmDialog = (message, { danger = true, okLabel = 'Conferma' } = {}) =>
  new Promise((resolve) => emit({ confirm: { message, danger, okLabel, resolve } }));

export function Overlays() {
  const s = useSyncExternalStore(subscribe, () => state);
  const close = (v) => { s.confirm.resolve(v); emit({ confirm: null }); };
  return (
    <>
      <div className="toasts">{s.toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>)}</div>
      {s.confirm && (
        <Modal title="Conferma" onClose={() => close(false)} width={420}
          footer={<><button className="btn ghost" onClick={() => close(false)}>Annulla</button>
            <button className={`btn ${s.confirm.danger ? 'danger' : 'primary'}`} autoFocus onClick={() => close(true)}>{s.confirm.okLabel}</button></>}>
          <p>{s.confirm.message}</p>
        </Modal>
      )}
    </>
  );
}

// ---------- Caricamento dati ----------
export function useLoad(method, payload) {
  const key = JSON.stringify(payload ?? null);
  const [data, setData] = useState(null);
  const reload = useCallback(() => call(method, payload).then(setData).catch(toastError), [method, key]); // eslint-disable-line
  useEffect(() => { reload(); }, [reload]);
  return [data, reload];
}

export function useForm(initial) {
  const [values, setValues] = useState(initial);
  const bind = (name, type) => ({
    name,
    value: values[name] ?? '',
    onChange: (e) => setValues((v) => ({ ...v, [name]: type === 'checkbox' ? e.target.checked : e.target.value })),
  });
  return [values, bind, setValues];
}

// ---------- Componenti ----------
export function Modal({ title, children, footer, onClose, width = 640 }) {
  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width }}>
        <div className="modal-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Chiudi">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export const Field = ({ label, children, wide }) => <label className={`field ${wide ? 'wide' : ''}`}><span>{label}</span>{children}</label>;

// Campi personalizzati definiti dall'amministratore per una scheda; value = { idCampo: valore }.
export function CustomFields({ entity, docType, value, onChange, disabled }) {
  const fields = fieldsFor(entity, docType);
  if (!fields.length) return null;
  const set = (id, x) => onChange({ ...value, [id]: x });
  return (
    <div className="form-grid custom-fields">
      {fields.map((f) => {
        const label = f.label + (f.required ? ' *' : '');
        const val = value?.[f.id] ?? '';
        if (f.kind === 'bool') {
          return <label key={f.id} className="field check"><input type="checkbox" checked={val === true} disabled={disabled} onChange={(e) => set(f.id, e.target.checked)} /><span>{f.label}</span></label>;
        }
        if (f.kind === 'select') {
          return <Field key={f.id} label={label}><select value={val} disabled={disabled} onChange={(e) => set(f.id, e.target.value)}>
            <option value="">—</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>;
        }
        const type = { number: 'number', date: 'date' }[f.kind] || 'text';
        return <Field key={f.id} label={label}><input type={type} step={f.kind === 'number' ? 'any' : undefined} value={val} disabled={disabled} onChange={(e) => set(f.id, e.target.value)} /></Field>;
      })}
    </div>
  );
}

export const Badge =({ color = 'gray', children }) => <span className={`badge ${color}`}>{children}</span>;

export function PageHead({ title, subtitle, children }) {
  return <div className="page-head"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div><div className="actions">{children}</div></div>;
}

export const Search = ({ value, onChange }) => (
  <input className="search" placeholder="Cerca…" value={value} onChange={(e) => onChange(e.target.value)} />
);

// Filtro testuale generico su tutti i campi stringa di una riga.
export const matches = (row, q) => !q || Object.values(row).some((v) => typeof v === 'string' && v.toLowerCase().includes(q.toLowerCase()));

export function Table({ columns, rows, onRow, empty = 'Nessun elemento' }) {
  if (!rows) return <div className="card empty">Caricamento…</div>;
  if (!rows.length) return <div className="card empty">{empty}</div>;
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.right ? 'r' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'clickable' : ''}>
            {columns.map((c) => <td key={c.key} className={c.right ? 'r' : ''}>{c.render ? c.render(r) : r[c.key]}</td>)}
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}

// Esegue un'azione asincrona mostrando l'esito; ritorna true se riuscita.
export async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); return true; } catch (e) { toastError(e); return false; }
}
