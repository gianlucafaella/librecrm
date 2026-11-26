import { useState } from 'react';
import { call } from '../api';
import { Badge, Field, Modal, PageHead, Table, confirmDialog, run, useForm, useLoad } from '../ui';

const ACTION_LABELS = { view: 'Vedere', create: 'Creare', edit: 'Modificare', delete: 'Eliminare' };
const CHANNEL_LABELS = { desktop: 'PC (server e client Windows)', mobile: 'App Android' };

// Modelli rapidi applicati a un canale.
function preset(meta, kind) {
  return Object.fromEntries(meta.modules.map((m) => {
    const full = kind === 'full';
    return [m.id, { view: true, create: full, edit: full, delete: full, all: full || kind === 'readAll' }];
  }));
}

function PermissionsEditor({ meta, value, onChange }) {
  const [channel, setChannel] = useState('desktop');
  const perms = value[channel];
  const toggle = (mod, act) => (e) => {
    const p = { ...perms[mod], [act]: e.target.checked };
    if (act === 'view' && !e.target.checked) Object.assign(p, { create: false, edit: false, delete: false });
    if (act !== 'view' && act !== 'all' && e.target.checked) p.view = true;
    onChange({ ...value, [channel]: { ...perms, [mod]: p } });
  };
  const apply = (kind) => onChange({ ...value, [channel]: kind === 'default' ? meta.defaults[channel] : preset(meta, kind) });
  return (
    <div className="subsection">
      <h4>Permessi</h4>
      <div className="tabs">
        {Object.entries(CHANNEL_LABELS).map(([k, l]) => <button key={k} type="button" className={`btn small ${channel === k ? 'primary' : 'ghost'}`} onClick={() => setChannel(k)}>{l}</button>)}
      </div>
      <table className="perm-table">
        <thead><tr><th>Modulo</th>{meta.actions.map((a) => <th key={a}>{ACTION_LABELS[a]}</th>)}<th title="Vede e gestisce anche i record degli altri utenti">Di tutti</th></tr></thead>
        <tbody>
          {meta.modules.map((m) => (
            <tr key={m.id}>
              <td>{m.label}</td>
              {meta.actions.map((a) => <td key={a}><input type="checkbox" aria-label={`${m.label} ${ACTION_LABELS[a]}`} checked={!!perms[m.id]?.[a]} onChange={toggle(m.id, a)} /></td>)}
              <td>{m.owned ? <input type="checkbox" aria-label={`${m.label} di tutti`} checked={!!perms[m.id]?.all} onChange={toggle(m.id, 'all')} /> : <span className="muted">condiviso</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 10 }}>
        <span className="hint">Modelli:</span>
        <button type="button" className="btn small ghost" onClick={() => apply('default')}>Commerciale</button>
        <button type="button" className="btn small ghost" onClick={() => apply('readOwn')}>Sola lettura (propri)</button>
        <button type="button" className="btn small ghost" onClick={() => apply('readAll')}>Sola lettura (tutti)</button>
        <button type="button" className="btn small ghost" onClick={() => apply('full')}>Completo</button>
      </div>
      <p className="hint">“Di tutti”: senza la spunta l'utente vede solo i record di cui è responsabile. Aziende e contatti sono condivisi.</p>
    </div>
  );
}

function UserForm({ u, meta, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ role: 'sales', active: true, ...u, permissions: u.permissions || meta.defaults });
  const [newPw, setNewPw] = useState('');
  const save = () => run(() => call('users.save', v), 'Utente salvato').then((ok) => ok && onSaved());
  const reset = () => run(() => call('users.resetPassword', { id: v.id, password: newPw }), 'Password reimpostata').then((ok) => ok && setNewPw(''));
  const reset2fa = async () => {
    if (await confirmDialog(`Azzerare la verifica in due passaggi di ${v.full_name}? Al prossimo accesso dovrà configurarla di nuovo.`)) {
      run(() => call('users.reset2fa', { id: v.id }), 'Verifica in due passaggi azzerata').then((ok) => ok && onSaved());
    }
  };
  return (
    <Modal title={v.id ? 'Modifica utente' : 'Nuovo utente'} onClose={onClose} width={760}
      footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <div className="form-grid">
        <Field label="Nome e cognome *"><input {...bind('full_name')} autoFocus /></Field>
        <Field label="Nome utente *"><input {...bind('username')} disabled={!!v.id} /></Field>
        <Field label="Email"><input type="email" {...bind('email')} /></Field>
        <Field label="Ruolo">
          <select {...bind('role')}><option value="sales">Utente</option><option value="admin">Amministratore</option></select>
        </Field>
        {!v.id && <Field label="Password iniziale *" wide><input type="password" {...bind('password')} autoComplete="new-password" /></Field>}
        {v.id && <label className="check"><input type="checkbox" checked={!!v.active} {...{ onChange: bind('active', 'checkbox').onChange }} /> Account attivo</label>}
      </div>
      {v.role === 'admin'
        ? <p className="info" style={{ marginTop: 14 }}>L'amministratore ha tutti i permessi, accede sempre con la verifica in due passaggi e può configurare LibreCRM solo da questo server.</p>
        : <>
          <p className="info" style={{ marginTop: 14 }}>Gli utenti non amministratori accedono con nome utente e password, senza verifica in due passaggi.
            Per un operatore che usa il telefono come terminale di magazzino basta concedere “Magazzino rapido (telefono)” nella colonna Android.</p>
          <PermissionsEditor meta={meta} value={v.permissions} onChange={(permissions) => setV({ ...v, permissions })} />
        </>}
      {v.id && (
        <div className="subsection">
          <h4>Sicurezza</h4>
          <div className="row">
            <input type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="Nuova password" autoComplete="new-password" />
            <button className="btn" onClick={reset} disabled={!newPw}>Reimposta password</button>
            {u.totp_enabled && <button className="btn ghost" onClick={reset2fa}>Azzera 2FA</button>}
          </div>
        </div>
      )}
      <p className="hint">Password: almeno 8 caratteri con lettere e numeri.</p>
    </Modal>
  );
}

export default function Users() {
  const [rows, reload] = useLoad('users.list');
  const [meta] = useLoad('users.meta');
  const [edit, setEdit] = useState(null);
  return (
    <>
      <PageHead title="Utenti e permessi" subtitle="Account che possono accedere a LibreCRM dal server, dai client e dall'app Android">
        <button className="btn primary" onClick={() => setEdit({})} disabled={!meta}>+ Nuovo utente</button>
      </PageHead>
      <Table rows={rows} onRow={setEdit}
        columns={[
          { key: 'full_name', label: 'Nome', render: (r) => <b>{r.full_name}</b> },
          { key: 'username', label: 'Nome utente' },
          { key: 'email', label: 'Email' },
          { key: 'role', label: 'Ruolo', render: (r) => <Badge color={r.role === 'admin' ? 'violet' : 'blue'}>{r.role === 'admin' ? 'Amministratore' : 'Utente'}</Badge> },
          { key: 'totp_enabled', label: '2FA', render: (r) => (r.role === 'admin' ? <Badge color={r.totp_enabled ? 'green' : 'amber'}>{r.totp_enabled ? 'Attiva' : 'Da attivare'}</Badge> : '') },
          { key: 'active', label: 'Stato', render: (r) => <Badge color={r.active ? 'green' : 'red'}>{r.active ? 'Attivo' : 'Disattivato'}</Badge> },
        ]} />
      {edit && meta && <UserForm u={edit} meta={meta} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
