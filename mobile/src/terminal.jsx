import { useEffect, useRef, useState } from 'react';
import { Offline, call } from './net';
import { submit } from './offline';
import { Badge, Empty, Field, Segmented, Sheet, matches, run, useLoad } from './ui';
import { Header, Loading } from './screens';

// Magazzino rapido: il telefono come terminale di magazzino.
// Codici a barre: fotocamera (BarcodeDetector di Android, sul telefono e senza internet) oppure lettore
// laser/Bluetooth, che si comporta come una tastiera e scrive il codice seguito da Invio nel campo "Codice".
const OPS = [['in', 'Carico'], ['out', 'Scarico'], ['transfer', 'Trasf.'], ['count', 'Invent.'], ['pick', 'Prelievo']];
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'qr_code'];
const qty = (n) => Number(n || 0).toLocaleString('it-IT', { maximumFractionDigits: 3 });
const beep = () => { try { navigator.vibrate?.(60); } catch { /* facoltativo */ } };

function BarcodeCamera({ onCode, onClose }) {
  const video = useRef(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stream = null, timer = 0, stopped = false;
    if (!('BarcodeDetector' in window)) { setError('Questo telefono non legge i codici a barre con la fotocamera: usa un lettore o scrivi il codice.'); return undefined; }
    const tick = async () => {
      if (stopped) return;
      try {
        const v = video.current;
        if (v && v.readyState >= 2) {
          const [hit] = await detector.detect(v);
          if (hit && !stopped) { stopped = true; beep(); onCode(hit.rawValue); return; }
        }
      } catch { /* fotogramma non leggibile: si riprova */ }
      timer = setTimeout(tick, 150);
    };
    let detector;
    window.BarcodeDetector.getSupportedFormats()
      .then((supported) => { detector = new window.BarcodeDetector({ formats: FORMATS.filter((f) => supported.includes(f)) }); })
      .then(() => navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }))
      .then((st) => { stream = st; if (stopped) return; video.current.srcObject = st; video.current.play().catch(() => {}); tick(); })
      .catch(() => setError('Fotocamera non disponibile. Consenti l\'accesso nelle impostazioni del telefono, oppure scrivi il codice.'));
    return () => { stopped = true; clearTimeout(timer); if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line
  return (
    <div className="scanner">
      <video ref={video} playsInline muted />
      <div className="scanner-frame wide" />
      <p>{error || 'Inquadra il codice a barre dell\'articolo.'}</p>
      <button type="button" className="btn block" onClick={onClose}>Annulla</button>
    </div>
  );
}

// Campo codice: Invio (anche dal lettore laser) o fotocamera.
// onText riceve il testo mentre si scrive (filtro dell'elenco articoli).
function CodeInput({ onCode, onText = () => {}, placeholder = 'Codice a barre o codice articolo' }) {
  const [code, setCode] = useState('');
  const [cam, setCam] = useState(false);
  const input = useRef(null);
  const type = (t) => { setCode(t); onText(t); };
  const send = (c) => { const t = String(c).trim(); if (t) onCode(t); type(''); input.current?.focus(); };
  return (
    <form className="scan-bar" onSubmit={(e) => { e.preventDefault(); send(code); }}>
      <input ref={input} value={code} onChange={(e) => type(e.target.value)} placeholder={placeholder} autoFocus
        autoCapitalize="none" autoCorrect="off" enterKeyHint="go" aria-label="Codice" />
      <button type="button" className="btn primary" onClick={() => setCam(true)} aria-label="Fotocamera">📷</button>
      {cam && <BarcodeCamera onClose={() => setCam(false)} onCode={(c) => { setCam(false); send(c); }} />}
    </form>
  );
}

function WarehousePick({ list, value, onChange, label = 'Magazzino' }) {
  if (list.length < 2) return null;
  return <Field label={label}><select value={value} onChange={(e) => onChange(Number(e.target.value))}>{list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>;
}

function Moves({ op, whs }) {
  const [wh, setWh] = useState(1);
  const [to, setTo] = useState(() => whs.find((w) => w.id !== 1)?.id || 1);
  const [prod, setProd] = useState(null);
  const [q, setQ] = useState('');
  const [last, setLast] = useState(null);
  const [text, setText] = useState('');
  const [products] = useLoad('terminal.products');
  const opName = OPS.find((o) => o[0] === op)[1].toLowerCase();
  // Senza rete l'articolo si trova nell'elenco salvato sul telefono (senza giacenze aggiornate).
  const lookup = (code) => run(async () => {
    let p;
    try { p = await call('terminal.lookup', { code }); } catch (e) {
      const c = code.toLowerCase();
      const hit = e instanceof Offline && (products || []).find((x) => x.code.toLowerCase() === c || (x.barcode && x.barcode.toLowerCase() === c));
      if (!hit) throw e;
      p = { ...hit, kind: 'stock', stockBy: null };
    }
    setProd(p); setQ(op === 'count' ? '' : '1'); setLast(null); setText('');
  });
  const confirm = () => run(async () => {
    const { sent, result: r } = await submit('terminal.move', { op, product_id: prod.id, warehouse_id: wh, to_id: to, quantity: q });
    if (!sent) setLast(`${prod.code}: ${opName} di ${qty(q)} salvato sul telefono, verrà inviato al ritorno della rete`);
    else setLast(op === 'count' ? `${prod.code}: ${r.delta ? `rettifica ${r.delta > 0 ? '+' : ''}${qty(r.delta)}` : 'giacenza già corretta'}` : `${prod.code}: ${opName} di ${qty(q)} registrato`);
    setProd(null);
  });
  const here = prod?.stockBy?.find((w) => w.warehouse_id === wh);
  const found = !prod && products ? products.filter((x) => matches(x, text)).slice(0, 50) : [];
  return (
    <>
      <WarehousePick list={whs} value={wh} onChange={setWh} label={op === 'transfer' ? 'Da magazzino' : 'Magazzino'} />
      {op === 'transfer' && <WarehousePick list={whs} value={to} onChange={setTo} label="A magazzino" />}
      <CodeInput onCode={lookup} onText={setText} />
      {last && <div className="scan-ok">✓ {last}</div>}
      {found.length > 0 && <div className="list pick-list">
        {found.map((x) => (
          <div key={x.id} className="row" onClick={() => lookup(x.code)}>
            <div className="grow"><b>{x.code}</b><small>{x.name}{x.barcode ? ` · ${x.barcode}` : ''}</small></div>
            <span className="chev">›</span>
          </div>
        ))}
      </div>}
      {!prod && products && text && !found.length && <Empty>Nessun articolo trovato.</Empty>}
      {prod && (
        <div className="card">
          <h2>{prod.code}</h2>
          <p className="muted">{prod.name}</p>
          {prod.kind !== 'stock' ? <div className="alert">Non è un articolo di magazzino: non ha giacenza.</div> : <>
            {prod.stockBy
              ? <div className="stock-row">{prod.stockBy.map((w) => <Badge key={w.warehouse_id} color={w.warehouse_id === wh ? 'blue' : 'gray'}>{w.name}: {qty(w.stock)} {prod.unit}</Badge>)}</div>
              : <p className="hint">Senza rete: giacenze non disponibili. Il movimento resta sul telefono e parte al ritorno della connessione.</p>}
            {here?.location && <p className="location">📍 Ubicazione: <b>{here.location}</b></p>}
            <Field label={op === 'count' ? `Quantità contata${here ? ` (a sistema: ${qty(here.stock)})` : ''}` : `Quantità (${prod.unit})`}>
              <input type="number" inputMode="decimal" step="any" min="0" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={op === 'count'} />
            </Field>
            <button className="btn primary block" disabled={q === '' || (op !== 'count' && !(Number(q) > 0))} onClick={confirm}>Conferma {opName}</button>
          </>}
          <button className="btn ghost block" onClick={() => setProd(null)}>Annulla</button>
        </div>
      )}
    </>
  );
}

function Picking({ order, onClose, onDone }) {
  const [data] = useLoad('terminal.order', { id: order.id });
  const [picked, setPicked] = useState({});
  const [msg, setMsg] = useState('');
  const scan = (code) => {
    const c = code.toLowerCase();
    const l = data.lines.find((x) => (x.barcode && x.barcode.toLowerCase() === c) || x.code.toLowerCase() === c);
    if (!l) { setMsg(`Il codice ${code} non è in questo ordine`); return; }
    setPicked((p) => ({ ...p, [l.product_id]: (p[l.product_id] || 0) + 1 }));
    setMsg(`${l.code} +1`);
  };
  const complete = data && data.lines.every((l) => Math.abs((picked[l.product_id] || 0) - l.quantity) < 1e-9);
  const done = () => run(() => call('terminal.picked', { id: order.id, picked }), `Ordine ${order.number} prelevato`).then((ok) => ok && onDone());
  return (
    <Sheet title={`Prelievo ${order.number}`} onClose={onClose}>
      <p className="muted">{order.company_name}</p>
      <CodeInput onCode={scan} />
      {msg && <div className={msg.endsWith('+1') ? 'scan-ok' : 'alert'}>{msg}</div>}
      <Loading data={data} />
      <div className="list">
        {data?.lines.map((l) => {
          const n = picked[l.product_id] || 0;
          return (
            <div key={l.product_id} className={`row ${n === l.quantity ? 'picked' : n > l.quantity ? 'over' : ''}`}>
              <div className="grow"><b>{l.code}</b><small>{l.name}</small></div>
              <input className="pick-qty" type="number" inputMode="decimal" min="0" step="any" value={n}
                onChange={(e) => setPicked((p) => ({ ...p, [l.product_id]: Number(e.target.value) || 0 }))} aria-label={`Prelevati ${l.code}`} />
              <span className="pick-of">/ {qty(l.quantity)} {l.unit}</span>
            </div>
          );
        })}
      </div>
      {data && !data.lines.length && <Empty>L'ordine non ha articoli di magazzino.</Empty>}
      <button className="btn primary block" disabled={!complete} onClick={done}>Prelievo completato</button>
    </Sheet>
  );
}

function Orders() {
  const [rows, reload] = useLoad('terminal.orders');
  const [open, setOpen] = useState(null);
  return (
    <>
      <Loading data={rows} />
      {rows && !rows.length && <Empty>Nessun ordine confermato da prelevare.</Empty>}
      <div className="list">
        {(rows || []).map((o) => (
          <div key={o.id} className="row" onClick={() => setOpen(o)}>
            <div className="grow"><b>{o.number}</b><small>{o.company_name}</small></div>
            <span className="chev">›</span>
          </div>
        ))}
      </div>
      {open && <Picking order={open} onClose={() => setOpen(null)} onDone={() => { history.back(); reload(); }} />}
    </>
  );
}

export function Terminal() {
  const [op, setOp] = useState('in');
  const [whs] = useLoad('warehouses.list');
  const active = (whs || []).filter((w) => w.active);
  return (
    <>
      <Header title="Magazzino rapido" />
      <Segmented value={op} onChange={setOp} options={OPS} />
      {!whs ? <Loading data={whs} /> : op === 'pick' ? <Orders /> : <Moves key={op} op={op} whs={active} />}
    </>
  );
}
