import { useEffect, useState } from 'react';
import { system } from '../api';
import { Field, run, toast, useForm } from '../ui';

const ENGINES = [
  { id: 'postgres', label: 'PostgreSQL', port: 5432, versions: 'versioni 12 e successive' },
  { id: 'mysql', label: 'MySQL / MariaDB', port: 3306, versions: 'MySQL 8.0.13+ o MariaDB 10.4+' },
  { id: 'mssql', label: 'Microsoft SQL Server', port: 1433, versions: 'versioni 2017 e successive' },
];
const EMPTY = { engine: 'postgres', host: '127.0.0.1', port: '', database: 'librecrm', user: 'librecrm', password: '', ssl: false };

// Dati di connessione a un server database, con prova della connessione.
function ServerForm({ v, bind, setV }) {
  const eng = ENGINES.find((e) => e.id === v.engine);
  const [tested, setTested] = useState(null);
  const test = () => run(async () => {
    const r = await system('dbTest', v);
    setTested(r);
    toast(`Connessione riuscita: ${r.version}`);
  });
  return (
    <>
      <div className="form-grid">
        <Field label="Tipo di database">
          <select value={v.engine} onChange={(e) => { setV({ ...v, engine: e.target.value, port: '' }); setTested(null); }}>
            {ENGINES.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </Field>
        <Field label="Server (nome o indirizzo IP)"><input {...bind('host')} autoComplete="off" /></Field>
        <Field label="Porta"><input type="number" min="1" max="65535" placeholder={String(eng.port)} {...bind('port')} /></Field>
        <Field label="Nome del database"><input {...bind('database')} autoComplete="off" /></Field>
        <Field label="Utente"><input {...bind('user')} autoComplete="off" /></Field>
        <Field label="Password"><input type="password" {...bind('password')} autoComplete="new-password" /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={!!v.ssl} onChange={(e) => setV({ ...v, ssl: e.target.checked })} /> Connessione cifrata (TLS) con certificato verificato</label>
      <p className="hint">{eng.label}: {eng.versions}. Usa un database vuoto e un utente dedicati a LibreCRM, con il permesso di creare tabelle. La password viene salvata cifrata con la chiave del database.</p>
      <div className="row">
        <button type="button" className="btn" onClick={test}>Prova connessione</button>
        {tested && <span className="hint">✓ {tested.version}{tested.empty ? ' · database vuoto' : tested.schemaVersion ? ' · database di LibreCRM esistente' : ' · contiene altre tabelle'}</span>}
      </div>
    </>
  );
}

// Primo avvio del server: dove salvare i dati.
export function DatabaseSetup({ canInstallPg, onDone }) {
  const [mode, setMode] = useState('sqlite');
  const [v, bind, setV] = useForm(EMPTY);
  const [busy, setBusy] = useState('');
  const [installed, setInstalled] = useState(null);
  const confirm = () => run(async () => {
    setBusy('Preparazione del database…');
    try { await system('dbChoose', mode === 'sqlite' ? { engine: 'sqlite' } : v); onDone(); } finally { setBusy(''); }
  });
  const installPg = () => run(async () => {
    setBusy('Download e installazione di PostgreSQL: può richiedere alcuni minuti. Conferma la richiesta di Windows quando compare.');
    try { setInstalled(await system('pgInstall')); } finally { setBusy(''); }
  });
  if (installed) {
    return (
      <div className="login-bg"><div className="login-card wide">
        <div className="logo big">L</div>
        <h1>PostgreSQL installato</h1>
        <p className="muted">LibreCRM usa un utente e un database dedicati (librecrm). Questa è la password dell'amministratore di PostgreSQL (utente postgres): conservala, non verrà più mostrata.</p>
        <div className="recovery-key"><code>{installed.superPassword}</code></div>
        <button className="btn primary block" onClick={onDone}>Continua</button>
      </div></div>
    );
  }
  return (
    <div className="login-bg">
      <form className="login-card wide" onSubmit={(e) => { e.preventDefault(); confirm(); }}>
        <div className="logo big">L</div>
        <h1>Dove salvare i dati</h1>
        <p className="muted">Scegli il database di LibreCRM. Potrai spostare i dati su un server database anche in seguito, dalle Impostazioni.</p>
        <div className="choice-list">
          <label className={`choice ${mode === 'sqlite' ? 'on' : ''}`}>
            <input type="radio" checked={mode === 'sqlite'} onChange={() => setMode('sqlite')} />
            <span><b>Database cifrato su questo computer</b> (consigliato)<br /><small>Nessun programma in più. Cifratura AES-256, backup automatici a ogni avvio.</small></span>
          </label>
          <label className={`choice ${mode === 'server' ? 'on' : ''}`}>
            <input type="radio" checked={mode === 'server'} onChange={() => setMode('server')} />
            <span><b>Server database</b>: PostgreSQL, MySQL/MariaDB o SQL Server<br /><small>Per integrare altri software aziendali o usare l'infrastruttura esistente.</small></span>
          </label>
        </div>
        {mode === 'server' && <ServerForm v={v} bind={bind} setV={setV} />}
        {mode === 'server' && canInstallPg && (
          <div className="card pad soft">
            <b>Non hai un server database?</b>
            <p className="hint">LibreCRM può installare PostgreSQL su questo computer: scarica l'installer ufficiale (circa 350 MB), ne verifica la firma digitale e crea un utente e un database dedicati.</p>
            <button type="button" className="btn" disabled={!!busy} onClick={installPg}>Installa PostgreSQL su questo server</button>
          </div>
        )}
        {busy && <div className="alert info">{busy}</div>}
        <button className="btn primary block" disabled={!!busy}>{mode === 'sqlite' ? 'Usa il database cifrato' : 'Usa questo server database'}</button>
      </form>
    </div>
  );
}

// Impostazioni (amministratore): database in uso e spostamento dei dati su un server database.
export function DatabaseSettings() {
  const [info, setInfo] = useState(null);
  const [moving, setMoving] = useState(false);
  const [v, bind, setV] = useForm(EMPTY);
  useEffect(() => { system('dbInfo').then(setInfo).catch(() => {}); }, []);
  if (!info) return null;
  const migrate = () => run(async () => {
    if (!window.confirm('Spostare tutti i dati sul server database indicato? LibreCRM verrà riavviato. Il database cifrato attuale resta come copia nella cartella dati.')) return;
    await system('dbMigrate', v);
  });
  return (
    <div className="card pad">
      <h3>Database</h3>
      {info.engine === 'sqlite' ? (
        <p className="hint">In uso: <b>{info.label}</b>.</p>
      ) : (
        <p className="hint">In uso: <b>{info.label}</b> · server <code>{info.host}{info.port ? `:${info.port}` : ''}</code> · database <code>{info.database}</code> · utente <code>{info.user}</code>{info.fromEnv && ' (da LIBRECRM_DB_URL)'}.
          I backup si fanno con gli strumenti del server database (pg_dump, mysqldump, backup di SQL Server).</p>
      )}
      {info.engine === 'sqlite' && !info.headless && !moving && <button className="btn ghost" onClick={() => setMoving(true)}>Sposta i dati su un server database…</button>}
      {moving && (
        <>
          <ServerForm v={v} bind={bind} setV={setV} />
          <div className="row right">
            <button className="btn ghost" onClick={() => setMoving(false)}>Annulla</button>
            <button className="btn primary" onClick={migrate}>Sposta i dati e riavvia</button>
          </div>
        </>
      )}
    </div>
  );
}
