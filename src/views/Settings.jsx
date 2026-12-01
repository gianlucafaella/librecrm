import { useEffect, useState } from 'react';
import { call, system } from '../api';
import { Field, PageHead, run, toast, useForm } from '../ui';
import { DatabaseSettings } from './Database';

function CompanySettings() {
  const [v, bind, setV] = useForm(null);
  const [info, setInfo] = useState(null);
  useEffect(() => {
    call('settings.get').then((s) => setV({ default_vat: 22, quote_validity_days: 30, company_regime: 'RF01', ...s }));
    system('info').then(setInfo).catch(() => {});
  }, []); // eslint-disable-line
  if (!v) return null;
  const save = () => run(() => call('settings.save', v), 'Impostazioni salvate');
  // Logo: letto nel browser come data URL; il server controlla formato e dimensione.
  const pickLogo = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!['image/png', 'image/jpeg'].includes(f.type)) return toast('Il logo deve essere PNG o JPG', 'error');
    if (f.size > 512 * 1024) return toast('Il logo deve pesare al massimo 512 KB', 'error');
    const r = new FileReader();
    r.onload = () => setV({ ...v, company_logo: r.result });
    r.readAsDataURL(f);
  };
  const backup = () => run(async () => { const f = await system('backup'); toast(`Backup creato: ${f.split(/[\\/]/).pop()}`); });
  return (
    <>
      <div className="card pad">
        <h3>Dati della tua azienda</h3>
        <p className="hint">Compaiono nell'intestazione dei documenti in PDF e nel file XML della fattura elettronica.</p>
        <div className="logo-pick">
          {v.company_logo ? <img src={v.company_logo} alt="Logo dell'azienda" /> : <div className="logo-empty">Nessun logo</div>}
          <label className="btn">Scegli logo…<input type="file" accept="image/png,image/jpeg" onChange={pickLogo} hidden /></label>
          {v.company_logo && <button className="btn ghost" onClick={() => setV({ ...v, company_logo: '' })}>Rimuovi</button>}
          <span className="hint">PNG o JPG, massimo 512 KB. Compare in alto a sinistra nei PDF.</span>
        </div>
        <div className="form-grid">
          <Field label="Ragione sociale"><input {...bind('company_name')} /></Field>
          <Field label="Partita IVA"><input {...bind('company_vat')} /></Field>
          <Field label="Codice fiscale"><input {...bind('company_tax_code')} /></Field>
          <Field label="Regime fiscale (FatturaPA)"><select {...bind('company_regime')}>
            {['RF01', 'RF02', 'RF04', 'RF05', 'RF06', 'RF07', 'RF08', 'RF09', 'RF10', 'RF11', 'RF12', 'RF13', 'RF14', 'RF15', 'RF16', 'RF17', 'RF18', 'RF19', 'RF20']
              .map((r) => <option key={r} value={r}>{r}{r === 'RF01' ? ' – Ordinario' : r === 'RF19' ? ' – Forfettario' : ''}</option>)}
          </select></Field>
          <Field label="Indirizzo (via e numero)" wide><input {...bind('company_address')} /></Field>
          <Field label="CAP"><input {...bind('company_zip')} maxLength="5" /></Field>
          <Field label="Città"><input {...bind('company_city')} /></Field>
          <Field label="Provincia (sigla)"><input {...bind('company_province')} maxLength="2" /></Field>
          <Field label="Email"><input {...bind('company_email')} /></Field>
          <Field label="Telefono"><input {...bind('company_phone')} /></Field>
          <Field label="IBAN (per le fatture)" wide><input {...bind('company_iban')} /></Field>
        </div>
        <h3>Valori predefiniti documenti</h3>
        <div className="form-grid">
          <Field label="Aliquota IVA predefinita (%)"><input type="number" min="0" max="100" {...bind('default_vat')} /></Field>
          <Field label="Validità preventivo (giorni)"><input type="number" min="1" max="365" {...bind('quote_validity_days')} /></Field>
          <Field label="Condizioni di pagamento predefinite" wide><input {...bind('default_payment_terms')} placeholder="Es. Bonifico bancario 30 gg d.f." /></Field>
        </div>
        <div className="right"><button className="btn primary" onClick={save}>Salva impostazioni</button></div>
      </div>
      <div className="card pad">
        <h3>Cartella dati e backup</h3>
        <p className="hint">Il database (cifrato) e i backup si trovano in: {info ? <code>{info.dataDir}</code> : '…'}{info && <> · versione {info.version}</>}</p>
        <p className="hint">Un backup automatico viene creato a ogni avvio (vengono conservati gli ultimi 10). I backup sono cifrati con la stessa chiave del database. Cambiando cartella, database e chiave vengono copiati nella nuova posizione e LibreCRM si riavvia.</p>
        <div className="row">
          <button className="btn" onClick={backup}>Esegui backup ora</button>
          {!info?.headless && <button className="btn ghost" onClick={() => run(() => system('openBackups'))}>Apri cartella backup</button>}
          {!info?.headless && <button className="btn ghost" onClick={() => run(() => system('changeDataDir'))}>Cambia cartella dati…</button>}
        </div>
      </div>
    </>
  );
}

function ChangePassword() {
  const [v, bind, setV] = useForm({ current: '', next: '', confirm: '' });
  const save = () => {
    if (v.next !== v.confirm) return toast('Le nuove password non coincidono', 'error');
    run(() => call('auth.changePassword', v), 'Password aggiornata').then((ok) => ok && setV({ current: '', next: '', confirm: '' }));
  };
  return (
    <div className="card pad">
      <h3>Cambia la tua password</h3>
      <div className="form-grid three">
        <Field label="Password attuale"><input type="password" {...bind('current')} autoComplete="current-password" /></Field>
        <Field label="Nuova password"><input type="password" {...bind('next')} autoComplete="new-password" /></Field>
        <Field label="Ripeti nuova password"><input type="password" {...bind('confirm')} autoComplete="new-password" /></Field>
      </div>
      <div className="right"><button className="btn primary" onClick={save} disabled={!v.current || !v.next}>Aggiorna password</button></div>
    </div>
  );
}

// Intermediario per lo SdI: le credenziali restano sul server e non vengono più mostrate.
function SdiSettings() {
  const [v, bind, setV] = useForm({ provider: 'manual', env: 'test' });
  const [configured, setConfigured] = useState(false);
  useEffect(() => { call('sdi.get').then((c) => { setV({ provider: c.provider, env: c.env, username: c.username }); setConfigured(c.configured); }).catch(() => {}); }, []); // eslint-disable-line
  const keep = configured ? ' (impostata: lascia vuoto per non cambiarla)' : '';
  const save = () => run(() => call('sdi.save', v), 'Intermediario salvato').then((ok) => ok && setConfigured(v.provider !== 'manual'));
  return (
    <div className="card">
      <h2>Fatturazione elettronica</h2>
      <p className="muted">Con un intermediario le fatture partono dal pulsante "Invia allo SdI" del documento; senza, scarichi l'XML e lo carichi tu sul portale dell'Agenzia delle Entrate.</p>
      <div className="form-grid">
        <Field label="Intermediario"><select {...bind('provider')}>
          <option value="manual">Nessuno (invio manuale dell'XML)</option><option value="aruba">Aruba Fatturazione Elettronica</option><option value="openapi">OpenAPI SDI</option></select></Field>
        {v.provider !== 'manual' && <Field label="Ambiente"><select {...bind('env')}><option value="test">Prova (demo / sandbox)</option><option value="prod">Reale</option></select></Field>}
        {v.provider === 'aruba' && <>
          <Field label="Utente API Aruba"><input {...bind('username')} autoComplete="off" /></Field>
          <Field label={`Password${keep}`}><input type="password" {...bind('password')} autoComplete="new-password" /></Field>
        </>}
        {v.provider === 'openapi' && <Field label={`Token OpenAPI (dalla console openapi.com, ambito SDI)${keep}`} wide><input type="password" {...bind('token')} autoComplete="off" /></Field>}
      </div>
      {v.provider === 'aruba' && <p className="muted">Aruba diventa il trasmittente: LibreCRM mette il suo codice (01879020517) come IdTrasmittente dell'XML.</p>}
      {v.provider === 'openapi' && <p className="muted">Prima del primo invio l'azienda va registrata su OpenAPI; per ricevere le fatture passive registra il codice destinatario indicato da OpenAPI sul sito dell'Agenzia delle Entrate.</p>}
      <div className="right"><button className="btn primary" onClick={save}>Salva</button></div>
    </div>
  );
}

// Aggiornamenti firmati: il server verifica firma, integrità e versione, poi fa il backup e installa.
function UpdateSettings() {
  const [keys, setKeys] = useState([]);
  const [pkg, setPkg] = useState(null);
  const [k, bindK, setK] = useForm({ name: '', key: '' });
  const load = () => call('updates.keys').then(setKeys).catch(() => {});
  useEffect(() => { load(); }, []);
  const check = () => run(async () => { setPkg(null); setPkg(await system('updateCheck')); });
  const install = () => run(async () => { const r = await system('updateInstall'); setPkg(null); toast(`Backup ${r.backup} creato: installazione della versione ${r.version}, LibreCRM si riavvia`); });
  const addKey = () => run(() => call('updates.addKey', k), 'Chiave autorizzata').then((ok) => { if (ok) { setK({ name: '', key: '' }); load(); } });
  const removeKey = (key) => run(() => call('updates.removeKey', { key }), 'Chiave rimossa').then(load);
  return (
    <div className="card pad">
      <h3>Aggiornamenti</h3>
      <p className="hint">Carica un pacchetto di aggiornamento firmato (.exe per Windows, .zip per Linux). Viene installato solo se è firmato da una chiave autorizzata ed è più recente della versione in uso; prima dell'installazione viene creato un backup. LibreCRM non scarica nulla da Internet.</p>
      <div className="row"><button className="btn" onClick={check}>Scegli pacchetto…</button></div>
      {pkg && <div className="card pad">
        <p><b>Versione {pkg.version}</b> · firmata da {pkg.publisher ? 'Editore LibreCRM' : 'chiave aggiunta da te'} (<code>{pkg.signer}</code>) · {String(pkg.created || '').slice(0, 10)}</p>
        {pkg.notes && <p className="hint">{pkg.notes}</p>}
        <div className="row"><button className="btn primary" onClick={install}>Esegui backup e installa</button><button className="btn ghost" onClick={() => setPkg(null)}>Annulla</button></div>
      </div>}
      <h3>Chiavi autorizzate</h3>
      <table className="table"><tbody>{keys.map((x) => (
        <tr key={x.key}><td>{x.name}</td><td><code>{x.fingerprint}</code></td>
          <td className="right">{!x.publisher && <button className="btn ghost" onClick={() => removeKey(x.key)}>Rimuovi</button>}</td></tr>))}</tbody></table>
      <p className="hint">Per installare versioni modificate da te: crea una chiave con <code>node scripts/update-keygen.js</code> e incolla qui la chiave pubblica.</p>
      <div className="form-grid">
        <Field label="Nome"><input {...bindK('name')} placeholder="Es. Versione interna" /></Field>
        <Field label="Chiave pubblica (base64)" wide><input {...bindK('key')} autoComplete="off" /></Field>
      </div>
      <div className="right"><button className="btn" onClick={addKey}>Autorizza chiave</button></div>
    </div>
  );
}

export default function Settings({ adminArea }) {
  return (
    <>
      <PageHead title="Impostazioni" subtitle={adminArea ? 'Profilo, azienda e backup' : 'Il tuo profilo'} />
      <div className="stack">
        <ChangePassword />
        {adminArea && <CompanySettings />}
        {adminArea && <DatabaseSettings />}
        {adminArea && <SdiSettings />}
        {adminArea && <UpdateSettings />}
      </div>
    </>
  );
}
