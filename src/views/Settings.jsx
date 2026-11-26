import { useEffect, useState } from 'react';
import { call, system } from '../api';
import { Field, PageHead, run, toast, useForm } from '../ui';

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

export default function Settings({ adminArea }) {
  return (
    <>
      <PageHead title="Impostazioni" subtitle={adminArea ? 'Profilo, azienda e backup' : 'Il tuo profilo'} />
      <div className="stack">
        <ChangePassword />
        {adminArea && <CompanySettings />}
      </div>
    </>
  );
}
