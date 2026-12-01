import { useEffect, useState } from 'react';
import { call, can, getConfig, setConfig, setPerms, system } from './api';
import { Overlays, toastError } from './ui';
import { THEMES, getTheme, setTheme } from './theme';
import Login, { Pair, Unlock } from './views/Login';
import { DatabaseSetup } from './views/Database';
import Dashboard from './views/Dashboard';
import Pipeline from './views/Pipeline';
import Opportunities from './views/Opportunities';
import Companies from './views/Companies';
import Contacts from './views/Contacts';
import Documents from './views/Documents';
import Shipments from './views/Shipments';
import Products from './views/Products';
import Accounting from './views/Accounting';
import Tickets from './views/Tickets';
import { Assets, Contracts } from './views/Aftersales';
import Users from './views/Users';
import Devices from './views/Devices';
import Customize from './views/Customize';
import Settings from './views/Settings';
import Pos from './views/Pos';
import Warehouses from './views/Warehouses';
import Extended from './views/Extended';

const I = (d) => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
const DOC_ICON = I('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5');
// perm: modulo richiesto in "view" per mostrare la voce; admin: solo area di configurazione (server).
// Le voci dei documenti vengono dalle sezioni e dalle causali definite dall'amministratore (config.get).
const NAV_START = [
  { group: 'Vendite' },
  { id: 'dashboard', label: 'Dashboard', icon: I('M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z') },
  { id: 'pipeline', label: 'Pipeline', perm: 'opportunities', icon: I('M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v6h-4z') },
  { id: 'opportunities', label: 'Opportunità', perm: 'opportunities', icon: I('M12 2l3 7h7l-5.5 4.5L18 21l-6-4-6 4 1.5-7.5L2 9h7z') },
  { group: 'Anagrafiche' },
  { id: 'companies', label: 'Aziende', perm: 'companies', icon: I('M3 21h18M5 21V7l7-4 7 4v14M9 9h1M14 9h1M9 13h1M14 13h1M9 17h1M14 17h1') },
  { id: 'contacts', label: 'Contatti', perm: 'contacts', icon: I('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8') },
];
const ICONS = {
  quote: DOC_ICON,
  order: I('M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0'),
  invoice: I('M4 2v20l3-2 3 2 3-2 3 2 3-2 1 1V2l-1 1-3-2-3 2-3-2-3 2-3-2zM8 8h8M8 12h8M8 16h5'),
};
const NAV_END = [
  { group: 'Logistica' },
  { id: 'shipments', label: 'Spedizioni', perm: 'shipments', icon: I('M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5') },
  { id: 'pos', label: 'Cassa', perm: 'pos', icon: I('M3 7h18v13H3zM7 7V4h10v3M7 12h4M7 16h2M15 12h2M15 16h2') },
  { id: 'products', label: 'Articoli e servizi', perm: 'products', icon: I('M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8') },
  { id: 'warehouses', label: 'Magazzini', perm: 'products', icon: I('M3 21V8l9-5 9 5v13M7 21v-8h10v8M7 17h10') },
  { group: 'Postvendita' },
  { id: 'tickets', label: 'Ticket', perm: 'tickets', icon: I('M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4zM13 5v2M13 11v2M13 17v2') },
  { id: 'assets', label: 'Matricole e garanzie', perm: 'assets', icon: I('M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4') },
  { id: 'contracts', label: 'Contratti assistenza', perm: 'contracts', icon: I('M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11') },
  { group: 'Amministrazione' },
  { id: 'accounting', label: 'Contabilità', perm: 'accounting', icon: I('M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6') },
  { group: 'Configurazione', admin: true },
  { id: 'users', label: 'Utenti e permessi', admin: true, icon: I('M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1') },
  { id: 'customize', label: 'Causali e campi', admin: true, icon: I('M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6') },
  { id: 'extended', label: 'Funzioni estese', admin: true, icon: I('M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5-6.5 4.5 2-7.5L2 9h7z') },
  { id: 'devices', label: 'Rete e dispositivi', admin: true, icon: I('M2 4h20v12H2zM8 20h8M12 16v4') },
  { group: 'Account' },
  { id: 'settings', label: 'Impostazioni', icon: I('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 8.6 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3 14.1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 8.6a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9 4.6V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1.3') },
];

export default function App() {
  const [boot, setBoot] = useState(null); // { mode: 'server'|'client', locked, paired, recoveryKey, server }
  const [status, setStatus] = useState(null);
  // nav.open = id di un record da aprire subito nella vista di destinazione
  const [nav, setNav] = useState({ view: 'dashboard', open: null });
  const go = (view, open = null) => setNav({ view, open });

  const refresh = () => call('auth.status').then(async (s) => {
    setPerms(s.permissions, s.adminArea);
    if (s.user) setConfig(await call('config.get'));
    setStatus(s);
  }).catch((e) => { toastError(e); setStatus({ user: null, error: true }); });
  const start = () => system('startup').then((b) => {
    setBoot(b); setStatus(null);
    if (!b.locked && (b.mode === 'server' || b.paired)) refresh();
  }).catch(toastError);
  useEffect(() => { start(); }, []);
  const forget = () => system('forget').then(start).catch(toastError);

  if (!boot) return <div className="splash">LibreCRM</div>;
  if (boot.chooseDb) return <><DatabaseSetup canInstallPg={boot.canInstallPg} onDone={start} /><Overlays /></>;
  if (boot.locked) return <><Unlock reason={boot.lockReason} onDone={start} /><Overlays /></>;
  if (boot.mode === 'client' && !boot.paired) return <><Pair onDone={start} /><Overlays /></>;
  if (!status) return <div className="splash">LibreCRM</div>;
  if (!status.user) {
    return <><Login needsSetup={status.needsSetup} recoveryKey={boot.recoveryKey} server={boot.server} onDone={start} onForget={forget} /><Overlays /></>;
  }

  const cfg = getConfig();
  const NAV = [
    ...NAV_START,
    ...cfg.sections.flatMap((sec) => [
      { group: sec.name },
      ...cfg.docTypes.filter((t) => t.section_id === sec.id).map((t) => ({ id: t.code, label: t.plural, perm: t.code, doc: true, icon: ICONS[t.model] || DOC_ICON })),
    ]),
    ...NAV_END,
  ];

  const user = status.user;
  const visible = (n) => (n.admin ? status.adminArea : !n.perm || can(n.perm));
  const props = { user, go, openId: nav.open };
  const views = {
    dashboard: <Dashboard {...props} />,
    pipeline: <Pipeline {...props} />,
    opportunities: <Opportunities {...props} />,
    companies: <Companies {...props} />,
    contacts: <Contacts {...props} />,
    shipments: <Shipments {...props} />,
    products: <Products {...props} />,
    warehouses: <Warehouses {...props} />,
    pos: <Pos {...props} />,
    accounting: <Accounting {...props} />,
    tickets: <Tickets {...props} />,
    assets: <Assets {...props} />,
    contracts: <Contracts {...props} />,
    users: <Users {...props} />,
    devices: <Devices {...props} />,
    customize: <Customize {...props} onChanged={refresh} />,
    extended: <Extended {...props} onChanged={refresh} />,
    settings: <Settings {...props} adminArea={status.adminArea} />,
  };
  const current = NAV.find((n) => n.id === nav.view);
  const items = NAV.filter(visible).filter((n, i, arr) => !n.group || (arr[i + 1] && !arr[i + 1].group));

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><div className="logo">L</div><div><b>LibreCRM</b><small>{boot.mode === 'server' ? 'Server' : `Client · ${boot.server.host}`}</small></div></div>
        <nav>
          {items.map((n, i) => n.group
            ? <div key={'g-' + i} className="nav-group">{n.group}</div>
            : <button key={n.id} className={`nav-item ${nav.view === n.id ? 'active' : ''}`} onClick={() => go(n.id)}>{n.icon}<span>{n.label}</span></button>)}
        </nav>
        <div className="me">
          <div className="avatar">{user.full_name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()}</div>
          <div className="me-info"><b>{user.full_name}</b><small>{user.role === 'admin' ? 'Amministratore' : 'Utente'}</small></div>
          <ThemeButton />
          <button className="icon-btn light" title="Esci" onClick={() => call('auth.logout').then(() => { go('dashboard'); setPerms(null); setStatus({ needsSetup: false, user: null }); })}>⏻</button>
        </div>
      </aside>
      <main className="content">{current && visible(current) ? (current.doc ? <Documents key={current.id} type={current.id} {...props} /> : views[nav.view]) : views.dashboard}</main>
      <Overlays />
    </div>
  );
}

// Tema dell'interfaccia su questo computer: chiaro → scuro → come il sistema.
const NEXT_THEME = { light: 'dark', dark: 'system', system: 'light' };
const THEME_ICON = { light: '☀', dark: '☾', system: '◐' };
function ThemeButton() {
  const [t, setT] = useState(getTheme());
  const next = () => { setTheme(NEXT_THEME[t]); setT(NEXT_THEME[t]); };
  return <button className="icon-btn light" title={`Tema: ${THEMES[t].toLowerCase()} (clic per cambiare)`} aria-label="Cambia tema" onClick={next}>{THEME_ICON[t]}</button>;
}
