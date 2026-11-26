import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { adminArea, call, fieldsFor, getConfig, setConfig } from './api';
import { downloadXlsx } from './xlsx';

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
  const reload = useCallback(() => (method ? call(method, payload).then(setData).catch(toastError) : Promise.resolve()), [method, key]); // eslint-disable-line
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

// Testo semplice di una cella resa in JSX (per export e ordinamento).
const plain = (n) => (n == null || typeof n === 'boolean' ? '' : Array.isArray(n) ? n.map(plain).join('')
  : typeof n === 'object' ? plain(n.props?.children) : String(n));
const cellText = (c, r) => (c.render ? plain(c.render(r)) : r[c.key] ?? '');
// Valore per l'export: i numeri restano numeri (Excel li somma), il resto come appare a video.
const cellExport = (c, r) => (typeof r[c.key] === 'number' ? r[c.key] : cellText(c, r));

// name = identificativo della tabella: abilita l'export Excel e la vista scelta dall'amministratore (colonne, ordine, ordinamento).
export function Table({ name, title, columns: all, rows, onRow, empty = 'Nessun elemento' }) {
  const [editView, setEditView] = useState(false);
  const [, refresh] = useState(0);
  const view = name ? getConfig().views?.[name] : null;
  const picked = view ? view.columns.map((k) => all.find((c) => c.key === k)).filter(Boolean) : [];
  const columns = picked.length ? picked : all;
  let list = rows;
  const sortCol = view?.sort && all.find((c) => c.key === view.sort.key);
  if (rows && sortCol) {
    const val = (r) => (typeof r[sortCol.key] === 'number' ? r[sortCol.key] : cellText(sortCol, r));
    const dir = view.sort.dir === 'desc' ? -1 : 1;
    list = [...rows].sort((a, b) => {
      const x = val(a), y = val(b);
      return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'it', { numeric: true }));
    });
  }
  const exportXlsx = () => run(() => downloadXlsx(`${title || name}.xlsx`, columns.map((c) => c.label), list.map((r) => columns.map((c) => cellExport(c, r)))));
  const tools = name && (
    <div className="table-tools">
      {list?.length > 0 && <button className="btn ghost small" onClick={exportXlsx}>Esporta Excel</button>}
      {adminArea() && <button className="btn ghost small" onClick={() => setEditView(true)} title="Colonne e ordinamento per tutti gli utenti">Colonne</button>}
      {editView && <ViewEditor name={name} all={all} view={view} onClose={() => setEditView(false)} onSaved={() => { setEditView(false); refresh((n) => n + 1); }} />}
    </div>
  );
  if (!list) return <div className="card empty">Caricamento…</div>;
  if (!list.length) return <>{tools}<div className="card empty">{empty}</div></>;
  return (
    <>{tools}
    <div className="card table-wrap">
      <table className="table">
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.right ? 'r' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>{list.map((r) => (
          <tr key={r.id} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'clickable' : ''}>
            {columns.map((c) => <td key={c.key} className={c.right ? 'r' : ''}>{c.render ? c.render(r) : r[c.key]}</td>)}
          </tr>))}
        </tbody>
      </table>
    </div></>
  );
}

// Vista di una tabella, valida per tutti gli utenti (solo amministratore, dalla finestra del server).
function ViewEditor({ name, all, view, onClose, onSaved }) {
  const [cols, setCols] = useState(() => {
    const on = view?.columns?.filter((k) => all.some((c) => c.key === k)) || all.map((c) => c.key);
    return [...on.map((k) => ({ key: k, on: true })), ...all.filter((c) => !on.includes(c.key)).map((c) => ({ key: c.key, on: false }))];
  });
  const [sort, setSort] = useState(view?.sort || { key: '', dir: 'asc' });
  const label = (k) => all.find((c) => c.key === k)?.label;
  const move = (i, d) => setCols((a) => { const b = [...a]; [b[i], b[i + d]] = [b[i + d], b[i]]; return b; });
  const save = (payload) => run(async () => { await call('views.save', { table: name, ...payload }); setConfig({ ...getConfig(), views: (await call('config.get')).views }); }, 'Vista salvata').then((ok) => ok && onSaved());
  return (
    <Modal title="Colonne della tabella" onClose={onClose} width={480}
      footer={<>
        <button className="btn ghost" onClick={() => save({ reset: true })}>Ripristina</button>
        <span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        <button className="btn primary" onClick={() => save({ columns: cols.filter((c) => c.on).map((c) => c.key), sort: sort.key ? sort : null })}>Salva per tutti</button>
      </>}>
      <p className="muted">Colonne visibili, ordine e ordinamento predefinito valgono per tutti gli utenti.</p>
      <div className="view-cols">
        {cols.map((c, i) => (
          <div key={c.key} className="view-col">
            <label className="field check"><input type="checkbox" checked={c.on} onChange={(e) => setCols((a) => a.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} /><span>{label(c.key)}</span></label>
            <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Su">↑</button>
            <button className="icon-btn" disabled={i === cols.length - 1} onClick={() => move(i, 1)} aria-label="Giù">↓</button>
          </div>))}
      </div>
      <div className="form-grid">
        <Field label="Ordina per"><select value={sort.key} onChange={(e) => setSort((s) => ({ ...s, key: e.target.value }))}>
          <option value="">Come arrivano dal server</option>{all.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
        <Field label="Verso"><select value={sort.dir} onChange={(e) => setSort((s) => ({ ...s, dir: e.target.value }))}>
          <option value="asc">Crescente</option><option value="desc">Decrescente</option></select></Field>
      </div>
    </Modal>
  );
}

// Esegue un'azione asincrona mostrando l'esito; ritorna true se riuscita.
export async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); return true; } catch (e) { toastError(e); return false; }
}
