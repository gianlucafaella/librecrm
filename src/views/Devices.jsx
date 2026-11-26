import { useEffect, useState } from 'react';
import { fmtDate, system } from '../api';
import { Badge, Field, PageHead, Table, confirmDialog, run, toast, useForm } from '../ui';

function NetworkCard({ net, setNet }) {
  const [port, setPort] = useState(String(net.port));
  const apply = (enabled) => run(async () => { const r = await system('network', { enabled, port }); setNet(r); if (r.error) throw new Error(r.error); },
    enabled ? 'Accesso dai client attivato' : 'Accesso dai client disattivato');
  return (
    <div className="card pad">
      <h3>Accesso dai client</h3>
      <p className="hint">Permette ai PC con LibreCRM Client e all'app Android di collegarsi a questo server. La connessione è cifrata (HTTPS) e ogni dispositivo deve essere abbinato. Il PC deve restare acceso con LibreCRM aperto.</p>
      <div className="row">
        <label className="check"><input type="checkbox" checked={net.enabled} disabled={net.headless} onChange={(e) => apply(e.target.checked)} /> Attiva accesso dai client</label>
        <Field label="Porta"><input type="number" min="1024" max="65535" value={port} onChange={(e) => setPort(e.target.value)} style={{ width: 110 }} disabled={net.enabled} /></Field>
      </div>
      {net.running && (
        <div className="info" style={{ marginTop: 14 }}>
          Indirizzi di questo server: {net.addresses.length ? net.addresses.map((a) => <code key={a} style={{ marginLeft: 6 }}>{a}:{net.port}{net.vpnAddresses.includes(a) ? ' (VPN)' : ''}</code>) : 'nessuna rete rilevata'}
          <br />Impronta del certificato: <code>{net.shortFingerprint}</code> · sessioni attive: {net.sessions}
        </div>
      )}
      {net.error && <div className="alert" style={{ marginTop: 14 }}>{net.error}</div>}
      {net.headless
        ? <p className="hint" style={{ marginTop: 14 }}>Server Linux: l'accesso dai client è sempre attivo. Porta e indirizzi annunciati ai dispositivi si impostano nel docker-compose (<code>LIBRECRM_PORT</code>, <code>LIBRECRM_HOSTS</code>). Non aprire la porta sul router: da fuori ufficio usa la VPN.</p>
        : <p className="hint" style={{ marginTop: 14 }}>Alla prima attivazione Windows può chiedere di consentire LibreCRM nel firewall: scegli solo le reti private. Per collegarti da fuori ufficio usa una VPN (Tailscale/Headscale): non aprire la porta sul router.</p>}
    </div>
  );
}

// Accesso da fuori ufficio: la VPN Tailscale/Headscale dà al server un indirizzo 100.x.y.z (rilevato da solo)
// e, con MagicDNS, un nome. Gli indirizzi finiscono nel QR: i dispositivi passano da soli tra rete locale e VPN.
function RemoteCard({ net, setNet }) {
  const [hosts, setHosts] = useState((net.hosts || []).filter((h) => !net.addresses.includes(h)).join(', '));
  const save = () => run(async () => setNet(await system('networkHosts', { hosts })), 'Indirizzi salvati');
  return (
    <div className="card pad">
      <h3>Accesso da fuori ufficio (VPN)</h3>
      {net.vpnAddresses.length
        ? <div className="info">VPN Tailscale/Headscale attiva su questo server: <code>{net.vpnAddresses.join(', ')}</code></div>
        : <p className="hint">Nessuna VPN rilevata. Installa Tailscale su questo PC e sui dispositivi, collegati alla stessa rete Tailscale (o al tuo server Headscale) e riapri questa pagina. Guida: <code>docs/RETE-REMOTA.md</code>.</p>}
      <div className="row">
        <Field label="Altri nomi del server (es. nome MagicDNS)"><input value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder="ufficio.tail1234.ts.net" style={{ minWidth: 320 }} /></Field>
        <button className="btn" onClick={save}>Salva</button>
      </div>
      <p className="hint">I dispositivi abbinati provano gli indirizzi in ordine (rete locale, VPN, nomi) e usano il primo che risponde con il certificato di questo server.</p>
    </div>
  );
}

function PairingCard({ net, onPaired }) {
  const [v, bind] = useForm({ kind: 'desktop', name: '' });
  const [pc, setPc] = useState(null);
  const create = () => run(async () => setPc(await system('pairing', v)));
  return (
    <div className="card pad">
      <h3>Abbina un nuovo dispositivo</h3>
      <div className="row">
        <Field label="Tipo"><select {...bind('kind')}><option value="desktop">PC client (Windows)</option><option value="mobile">Telefono (app Android)</option></select></Field>
        <Field label="Nome (facoltativo)"><input {...bind('name')} placeholder="es. PC Mario, Telefono Anna" /></Field>
        <button className="btn primary" onClick={create} disabled={!net.running}>Genera codice</button>
      </div>
      {!net.running && <p className="hint">Attiva prima l'accesso dai client.</p>}
      {pc && (
        <div className="info" style={{ marginTop: 14 }}>
          <div className="pairing-qr">
            <img src={pc.qr} alt="QR di abbinamento" width="200" height="200" />
            <div>
              <p><b>Telefono:</b> nell'app tocca <i>Scansiona QR</i>. <b>PC client:</b> incolla il link nel campo dell'indirizzo.</p>
              <div className="row"><input id="pair-link" className="link" readOnly value={pc.link} onFocus={(e) => e.target.select()} />
                <button className="btn small" onClick={() => { const i = document.getElementById('pair-link'); i.select(); document.execCommand('copy'); toast('Link copiato'); }}>Copia link</button></div>
            </div>
          </div>
          <p>Oppure inserisci a mano:</p>
          <div className="pairing">
            <span>Indirizzo del server</span><span>{pc.addresses.map((a) => <code key={a} style={{ marginRight: 8 }}>{a}:{pc.port}</code>)}</span>
            <span>Impronta</span><code>{pc.shortFingerprint}</code>
            <span>Codice</span><code>{pc.code}</code>
          </div>
          <p className="hint" style={{ marginTop: 8 }}>Il codice vale una sola volta ed entro il {new Date(pc.expires).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}.</p>
          <button className="btn small ghost" onClick={() => { setPc(null); onPaired(); }}>Fatto</button>
        </div>
      )}
    </div>
  );
}

export default function Devices() {
  const [net, setNet] = useState(null);
  const [rows, setRows] = useState(null);
  const reload = () => system('devices').then(setRows).catch(() => setRows([]));
  useEffect(() => { system('info').then((i) => setNet(i.network)).catch(() => {}); reload(); }, []);
  const revoke = async (d) => {
    if (await confirmDialog(`Revocare l'accesso a "${d.name}"? Il dispositivo verrà disconnesso subito e dovrà essere abbinato di nuovo.`)) {
      run(() => system('revokeDevice', { id: d.id }), 'Dispositivo revocato').then(reload);
    }
  };
  return (
    <>
      <PageHead title="Rete e dispositivi" subtitle="Client Windows e telefoni abbinati a questo server" />
      <div className="stack">
        {net && <NetworkCard net={net} setNet={setNet} />}
        {net && <RemoteCard net={net} setNet={setNet} />}
        {net && <PairingCard net={net} onPaired={reload} />}
        <div className="card pad">
          <h3>Dispositivi abbinati</h3>
          <Table rows={rows} empty="Nessun dispositivo abbinato."
            columns={[
              { key: 'name', label: 'Nome', render: (r) => <b>{r.name}</b> },
              { key: 'kind', label: 'Tipo', render: (r) => (r.kind === 'mobile' ? 'Telefono' : 'PC client') },
              { key: 'created_at', label: 'Abbinato il', render: (r) => fmtDate(r.created_at) },
              { key: 'last_seen', label: 'Ultimo accesso', render: (r) => (r.last_seen ? fmtDate(r.last_seen) : '—') },
              { key: 'revoked', label: 'Stato', render: (r) => <Badge color={r.revoked ? 'red' : 'green'}>{r.revoked ? 'Revocato' : 'Attivo'}</Badge> },
              { key: 'id', label: '', render: (r) => (!r.revoked && <button className="btn small danger ghost" onClick={(e) => { e.stopPropagation(); revoke(r); }}>Revoca</button>) },
            ]} />
        </div>
      </div>
    </>
  );
}
