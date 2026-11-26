import { useState } from 'react';
import { call, parsePairLink, system } from '../api';
import { Field, toast, useForm } from '../ui';

function Card({ title, subtitle, children, onSubmit, wide }) {
  return (
    <div className="login-bg">
      <form className={`login-card ${wide ? 'wide' : ''}`} onSubmit={(e) => { e.preventDefault(); onSubmit && onSubmit(); }}>
        <div className="logo big">L</div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
        {children}
      </form>
    </div>
  );
}

// Esegue fn mostrando l'errore nel riquadro; ritorna il risultato o undefined.
function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (fn) => {
    setError(''); setBusy(true);
    try { return await fn(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return { error, busy, act, setError };
}

const Alert = ({ error }) => error ? <div className="alert">{error}</div> : null;

// Secondo fattore: attivazione (QR + primo codice) o verifica a ogni accesso.
function TwoFactor({ mfa, onDone }) {
  const [code, setCode] = useState('');
  const { error, busy, act } = useAction();
  const enroll = mfa.mfa === 'enroll';
  const submit = () => act(async () => {
    const r = await call(enroll ? 'auth.enroll2fa' : 'auth.verify2fa', { code });
    if (r.recoveryCodesLeft != null) toast(`Codice di recupero usato: te ne restano ${r.recoveryCodesLeft}`, r.recoveryCodesLeft < 3 ? 'error' : 'success');
    onDone(r);
  });
  return (
    <Card wide={enroll} title={enroll ? 'Attiva la verifica in due passaggi' : 'Verifica in due passaggi'} onSubmit={submit}
      subtitle={enroll ? 'Gli amministratori accedono sempre con un codice dal telefono.' : 'Inserisci il codice a 6 cifre della tua app di autenticazione.'}>
      {enroll && (
        <div className="mfa-setup">
          <img src={mfa.qr} alt="QR code per l'app di autenticazione" width="180" height="180" />
          <ol className="hint">
            <li>Apri un'app di autenticazione (Aegis, FreeOTP, Google o Microsoft Authenticator).</li>
            <li>Inquadra il QR code, oppure inserisci a mano questa chiave: <code className="secret">{mfa.secret}</code></li>
            <li>Scrivi qui sotto il codice a 6 cifre che compare nell'app.</li>
          </ol>
        </div>
      )}
      <Field label={enroll ? 'Codice dall\'app' : 'Codice (o codice di recupero)'}>
        <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="one-time-code" inputMode={enroll ? 'numeric' : 'text'} />
      </Field>
      <Alert error={error} />
      <button className="btn primary block" disabled={busy || !code}>{busy ? 'Verifica…' : 'Conferma'}</button>
    </Card>
  );
}

function RecoveryCodes({ codes, onDone }) {
  const [saved, setSaved] = useState(false);
  return (
    <Card wide title="Codici di recupero" subtitle="Ti servono se perdi il telefono. Ogni codice vale una sola volta e non verrà più mostrato." onSubmit={onDone}>
      <div className="codes">{codes.map((c) => <code key={c}>{c}</code>)}</div>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> Li ho stampati o salvati in un posto sicuro</label>
      <button className="btn primary block" disabled={!saved}>Continua</button>
    </Card>
  );
}

export default function Login({ needsSetup, recoveryKey, server, onDone, onForget }) {
  const [step, setStep] = useState(needsSetup && recoveryKey ? 'recoveryKey' : 'account');
  const [mfa, setMfa] = useState(null);
  const [codes, setCodes] = useState(null);
  const [keySaved, setKeySaved] = useState(false);
  const [v, bind] = useForm({ username: '', password: '', full_name: '', confirm: '' });
  const { error, busy, act, setError } = useAction();

  const afterAuth = (r) => {
    if (r.mfa) { setMfa(r); setStep('mfa'); return; }
    if (r.recoveryCodes) { setCodes(r.recoveryCodes); setStep('codes'); return; }
    onDone();
  };
  const submit = () => {
    if (needsSetup && v.password !== v.confirm) return setError('Le password non coincidono');
    act(async () => afterAuth(await call(needsSetup ? 'auth.setup' : 'auth.login', v)));
  };

  if (step === 'recoveryKey') {
    return (
      <Card wide title="Benvenuto in LibreCRM" subtitle="Il database è cifrato. Questa è la chiave di recupero: serve per aprire i dati su un altro computer o dopo una reinstallazione del sistema." onSubmit={() => setStep('account')}>
        <div className="recovery-key"><code>{recoveryKey}</code></div>
        <p className="hint">Stampala o salvala in un posto sicuro, lontano da questo computer. Senza la chiave di recupero, se il computer si guasta i dati non si possono recuperare. Verrà mostrata solo durante la configurazione iniziale.</p>
        <label className="check"><input type="checkbox" checked={keySaved} onChange={(e) => setKeySaved(e.target.checked)} /> Ho salvato la chiave di recupero</label>
        <button className="btn primary block" disabled={!keySaved}>Continua</button>
      </Card>
    );
  }
  if (step === 'mfa') return <TwoFactor mfa={mfa} onDone={afterAuth} />;
  if (step === 'codes') return <RecoveryCodes codes={codes} onDone={onDone} />;

  return (
    <Card title={needsSetup ? 'Crea l\'amministratore' : 'Accedi a LibreCRM'} onSubmit={submit}
      subtitle={needsSetup ? 'Questo account gestirà utenti, permessi e dispositivi.' : server ? `Server ${server.host}:${server.port}` : 'Inserisci le tue credenziali.'}>
      {needsSetup && <Field label="Nome e cognome"><input {...bind('full_name')} autoFocus /></Field>}
      <Field label="Nome utente"><input {...bind('username')} autoFocus={!needsSetup} autoComplete="username" /></Field>
      <Field label="Password"><input type="password" {...bind('password')} autoComplete={needsSetup ? 'new-password' : 'current-password'} /></Field>
      {needsSetup && <Field label="Ripeti password"><input type="password" {...bind('confirm')} autoComplete="new-password" /></Field>}
      {needsSetup && <p className="hint">Almeno 8 caratteri, con lettere e numeri. Al passo successivo attiverai la verifica in due passaggi.</p>}
      <Alert error={error} />
      <button className="btn primary block" disabled={busy}>{busy ? 'Attendere…' : needsSetup ? 'Crea account' : 'Accedi'}</button>
      {server && <button type="button" className="btn ghost block" onClick={onForget}>Scollega da questo server</button>}
    </Card>
  );
}

// Server: la chiave del database non è leggibile (PC o utente Windows diverso) → chiave di recupero.
export function Unlock({ reason, onDone }) {
  const [key, setKey] = useState('');
  const { error, busy, act } = useAction();
  return (
    <Card wide title="Database bloccato" subtitle={reason} onSubmit={() => act(async () => { await system('unlock', { recoveryKey: key }); onDone(); })}>
      <p className="hint">Inserisci la chiave di recupero ricevuta durante la configurazione iniziale (13 gruppi di 4 caratteri). Dopo lo sblocco la chiave verrà protetta di nuovo su questo computer.</p>
      <Field label="Chiave di recupero"><textarea rows="3" value={key} onChange={(e) => setKey(e.target.value)} autoFocus spellCheck="false" /></Field>
      <Alert error={error} />
      <button className="btn primary block" disabled={busy || !key}>{busy ? 'Verifica…' : 'Sblocca'}</button>
    </Card>
  );
}

// Client: abbinamento al server con i dati mostrati dall'amministratore (Configurazione → Dispositivi).
export function Pair({ onDone }) {
  const [v, bind] = useForm({ address: '', fingerprint: '', code: '', name: '' });
  const { error, busy, act } = useAction();
  let link = null, linkError = null;
  try { link = parsePairLink(v.address); } catch (e) { linkError = e.message; }
  return (
    <Card wide title="Collega LibreCRM al server" subtitle="Chiedi all'amministratore di generare un codice per “PC client” dal server." onSubmit={() => act(async () => { await system('pair', link ? { ...link, name: v.name } : v); onDone(); })}>
      <Field label="Indirizzo del server o link di abbinamento"><input {...bind('address')} placeholder="es. 192.168.1.20:8787 oppure librecrm://pair?…" autoFocus spellCheck="false" /></Field>
      {!link && <Field label="Impronta del server"><input {...bind('fingerprint')} placeholder="XXXX-XXXX-XXXX-XXXX" spellCheck="false" /></Field>}
      {!link && <Field label="Codice di abbinamento"><input {...bind('code')} placeholder="0000-0000" inputMode="numeric" /></Field>}
      {link && <p className="hint">Link valido: {link.hosts.length} indirizzi del server (rete locale e VPN), impronta e codice inclusi.</p>}
      <Field label="Nome di questo PC (facoltativo)"><input {...bind('name')} placeholder="es. PC Amministrazione" /></Field>
      <p className="hint">L'impronta garantisce che ti stai collegando proprio al tuo server: se non corrisponde, la connessione viene interrotta.</p>
      <Alert error={error || linkError} />
      <button className="btn primary block" disabled={busy || !!linkError || !v.address || (!link && (!v.fingerprint || !v.code))}>{busy ? 'Collegamento…' : 'Collega'}</button>
    </Card>
  );
}
