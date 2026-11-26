import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { can, getConfig, parsePairLink, setConfig, setPerms } from '../../src/api';
import { call, forget, getPairing, hasToken, login, logout, pair } from './net';
import { Field, Toasts, handleError } from './ui';
import { clearAll, clearCache, load, startSync, useSync } from './offline';
import { Clients, Documents, Home, More, Opportunities, Tickets } from './screens';
import { Terminal } from './terminal';

// [id, etichetta, icona, visibile?]. In basso le prime MAIN_TABS visibili; le altre aree sono nella scheda Altro.
const MAIN_TABS = 4;
const TABS = [
  ['home', 'Home', 'M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z', () => true],
  ['opps', 'Opportunità', 'M12 2l3 7h7l-5.5 4.5L18 21l-6-4-6 4 1.5-7.5L2 9h7z', () => can('opportunities')],
  ['clients', 'Clienti', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8', () => can('companies') || can('contacts')],
  ['docs', 'Documenti', 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5', () => getConfig().docTypes.some((t) => can(t.code))],
  ['tickets', 'Assistenza', 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z', () => can('tickets')],
  ['stock', 'Magazzino', 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8', () => can('terminal')],
];
const MORE = ['more', 'Altro', 'M5 12h.01M12 12h.01M19 12h.01'];
const Icon = ({ d }) => <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = (fn) => async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await fn(); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return { busy, error, submit };
}

// Scansione del QR di abbinamento con la fotocamera (WebView + jsQR, nessun servizio esterno).
function QrScanner({ onResult, onClose }) {
  const video = useRef(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stream = null, raf = 0, stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const tick = () => {
      if (stopped) return;
      const v = video.current;
      if (v && v.readyState >= 2 && v.videoWidth) {
        const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
        canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (qr && /^librecrm:\/\/pair\?/i.test(qr.data)) { stopped = true; onResult(qr.data); return; }
      }
      raf = requestAnimationFrame(tick);
    };
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((st) => { stream = st; if (stopped) return; video.current.srcObject = st; video.current.play().catch(() => {}); tick(); })
      .catch(() => setError('Fotocamera non disponibile. Consenti l\'accesso alla fotocamera nelle impostazioni del telefono, oppure inserisci i dati a mano.'));
    if (!navigator.mediaDevices) setError('Fotocamera non disponibile su questo dispositivo.');
    return () => { stopped = true; cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line
  return (
    <div className="scanner">
      <video ref={video} playsInline muted />
      <div className="scanner-frame" />
      <p>{error || 'Inquadra il QR mostrato sul server in “Rete e dispositivi”.'}</p>
      <button type="button" className="btn block" onClick={onClose}>Annulla</button>
    </div>
  );
}

function Pair({ onDone }) {
  const [v, setV] = useState({ address: '', fingerprint: '', code: '', name: '' });
  const [scan, setScan] = useState(false);
  const f = (k) => ({ value: v[k], onChange: (e) => setV({ ...v, [k]: e.target.value }) });
  const { busy, error, submit } = useSubmit();
  let link = null, linkError = '';
  try { link = parsePairLink(v.address); } catch (e) { linkError = e.message; }
  if (scan) return <QrScanner onClose={() => setScan(false)} onResult={(text) => { setScan(false); setV((x) => ({ ...x, address: text })); }} />;
  return (
    <form className="auth" onSubmit={submit(async () => { await pair(v); onDone(); })}>
      <div className="logo">L</div>
      <h1>Collega LibreCRM</h1>
      <p>Chiedi all'amministratore un codice per <b>Telefono</b> (sul server: Rete e dispositivi), poi scansiona il QR oppure inserisci i dati a mano.</p>
      <button type="button" className="btn primary block" onClick={() => setScan(true)}>Scansiona QR</button>
      <Field label="Indirizzo del server o link"><input {...f('address')} placeholder="Es. 192.168.1.10:8787" inputMode="url" autoCapitalize="none" autoCorrect="off" /></Field>
      {link
        ? <p className="ok">QR letto: {link.hosts.length} indirizzi del server (ufficio e VPN), impronta e codice inclusi.</p>
        : <>
          <Field label="Impronta del server"><input {...f('fingerprint')} placeholder="XXXX-XXXX-XXXX-XXXX" autoCapitalize="characters" autoCorrect="off" /></Field>
          <Field label="Codice di abbinamento"><input {...f('code')} placeholder="0000-0000" inputMode="numeric" /></Field>
        </>}
      <Field label="Nome del telefono (facoltativo)"><input {...f('name')} placeholder="Es. Telefono Mario" /></Field>
      {(error || linkError) && <div className="alert">{error || linkError}</div>}
      <button className="btn primary block" disabled={busy || !!linkError || !v.address || (!link && (!v.fingerprint || !v.code))}>{busy ? 'Collegamento…' : 'Collega'}</button>
    </form>
  );
}

function Login({ server, onDone, onForget }) {
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState(false);
  const { busy, error, submit } = useSubmit();
  const doLogin = submit(async () => {
    const r = await login(u, p);
    if (r.mfa === 'enroll') { await logout(); throw new Error('Attiva prima la verifica in due passaggi accedendo dal server.'); }
    if (r.mfa) { setMfa(true); return; }
    onDone();
  });
  const doVerify = submit(async () => { await call('auth.verify2fa', { code }); onDone(); });
  if (mfa) {
    return (
      <form className="auth" onSubmit={doVerify}>
        <div className="logo">L</div>
        <h1>Verifica in due passaggi</h1>
        <p>Inserisci il codice a 6 cifre della tua app di autenticazione.</p>
        <p className="hint">La verifica è richiesta solo agli amministratori. Per un operatore che usa il telefono come terminale di magazzino crea un utente normale con il permesso “Magazzino rapido (telefono)”: accede con nome utente e password.</p>
        <Field label="Codice"><input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus /></Field>
        {error && <div className="alert">{error}</div>}
        <button className="btn primary block" disabled={busy || !code}>{busy ? 'Verifica…' : 'Conferma'}</button>
      </form>
    );
  }
  return (
    <form className="auth" onSubmit={doLogin}>
      <div className="logo">L</div>
      <h1>Accedi a LibreCRM</h1>
      <p>Server {server.host}:{server.port}</p>
      <Field label="Nome utente"><input value={u} onChange={(e) => setU(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="username" /></Field>
      <Field label="Password"><input type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" /></Field>
      {error && <div className="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || !u || !p}>{busy ? 'Accesso…' : 'Accedi'}</button>
      <button type="button" className="btn ghost block" onClick={onForget}>Scollega da questo server</button>
    </form>
  );
}

export default function App() {
  const [server, setServer] = useState(getPairing());
  const [user, setUser] = useState(undefined); // undefined = verifica in corso
  const [tab, setTab] = useState('home');

  const sync = useSync();
  // Senza rete l'app riparte dall'ultimo stato salvato sul telefono (utente, permessi, configurazione).
  const loadStatus = () => load('auth.status').then(async (s) => { setPerms(s.permissions); if (s.user) setConfig(await load('config.get')); startSync(s.user?.id || null); setUser(s.user); }).catch((e) => { setUser(null); handleError(e); });
  const signedOut = () => { startSync(null); clearCache(); setPerms(null); setUser(null); };
  const unpair = () => { forget(); startSync(null); clearAll(); setPerms(null); setUser(undefined); setServer(null); };
  useEffect(() => {
    const expired = () => { startSync(null); setPerms(null); setUser(null); };
    window.addEventListener('crm-expired', expired);
    window.addEventListener('crm-unpaired', unpair);
    return () => { window.removeEventListener('crm-expired', expired); window.removeEventListener('crm-unpaired', unpair); };
  }, []);
  useEffect(() => {
    if (!server) return;
    if (!hasToken()) { setUser(null); return; }
    loadStatus();
  }, [server]);

  let content;
  if (!server) content = <Pair onDone={() => setServer(getPairing())} />;
  else if (user === undefined) content = <div className="splash">LibreCRM</div>;
  else if (!user) content = <Login server={server} onDone={() => { setTab('home'); loadStatus(); }} onForget={unpair} />;
  else {
    const props = { user, go: setTab };
    const visible = TABS.filter((t) => t[3]());
    const tabs = [...visible.slice(0, MAIN_TABS), MORE];
    const areas = visible.slice(MAIN_TABS);
    const current = areas.some((a) => a[0] === tab) ? 'more' : tab;
    content = (
      <div className="app">
        {!sync.online && <div className="offline-bar">Senza connessione al server · dati salvati sul telefono{sync.queue.length ? ` · ${sync.queue.length} da inviare` : ''}</div>}
        <main>
          {tab === 'home' && <Home {...props} />}
          {tab === 'opps' && <Opportunities {...props} />}
          {tab === 'clients' && <Clients {...props} />}
          {tab === 'docs' && <Documents {...props} />}
          {tab === 'tickets' && <Tickets {...props} />}
          {tab === 'stock' && <Terminal {...props} />}
          {tab === 'more' && <More {...props} areas={areas} server={server} onForget={async () => { await logout(); unpair(); }} onLogout={async () => { await logout(); signedOut(); }} />}
        </main>
        <nav className="tabs">
          {tabs.map(([id, label, d]) => (
            <button key={id} className={current === id ? 'on' : ''} onClick={() => setTab(id)}>
              <Icon d={d} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </div>
    );
  }
  return <>{content}<Toasts /></>;
}
