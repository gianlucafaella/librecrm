import { useEffect, useRef, useState } from 'react';
import { call, can, eur } from '../api';
import { Badge, Field, Modal, PageHead, Table, confirmDialog, run, toast, useLoad } from '../ui';

// Cassa: vendita al banco veloce (barcode o ricerca), turno con fondo cassa, chiusura e scontrini del giorno.
const REG_KEY = 'librecrm.pos.register';
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const lineTotal = (l) => r2((Number(l.quantity) || 0) * (Number(l.unit_price) || 0) * (1 - (Number(l.discount) || 0) / 100));
const num = (s) => Number(String(s ?? '').replace(',', '.')) || 0;

function OpenShift({ register, onDone }) {
  const [float, setFloat] = useState('');
  return (
    <div className="card pos-open">
      <h2>{register.name}: turno chiuso</h2>
      <p className="muted">Conta il fondo cassa e apri il turno per iniziare a vendere.</p>
      <div className="row">
        <Field label="Fondo cassa €"><input type="number" min="0" step="0.01" value={float} onChange={(e) => setFloat(e.target.value)} autoFocus /></Field>
        <button className="btn primary" onClick={() => run(() => call('pos.open', { register_id: register.id, opening_float: num(float) }), 'Turno aperto').then((ok) => ok && onDone())}>Apri turno</button>
      </div>
    </div>
  );
}

function CloseShift({ state, onClose, onDone }) {
  const [counted, setCounted] = useState('');
  const [res, setRes] = useState(null);
  const s = state.shift;
  const rt = state.register.rt_kind === 'epson';
  const close = () => run(async () => setRes(await call('pos.close', { register_id: state.register.id, counted_cash: num(counted) })), 'Turno chiuso');
  return (
    <Modal title={`Chiusura turno · ${state.register.name}`} onClose={res ? onDone : onClose} width={460}
      footer={res ? <button className="btn primary" onClick={onDone}>Fatto</button>
        : <><span className="spacer" /><button className="btn ghost" onClick={onClose}>Annulla</button>
          <button className="btn primary" disabled={counted === ''} onClick={close}>{rt ? 'Chiudi e stampa la chiusura Z' : 'Chiudi turno'}</button></>}>
      {!res ? <>
        <dl className="pos-sum"><dt>Scontrini</dt><dd>{s.count}</dd><dt>Incassato</dt><dd>{eur(s.total)}</dd><dt>di cui carta</dt><dd>{eur(s.card)}</dd>
          <dt>Fondo + contanti attesi</dt><dd><b>{eur(s.expected_cash)}</b></dd></dl>
        <Field label="Contanti contati nel cassetto €"><input type="number" min="0" step="0.01" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus /></Field>
        {rt && <p className="muted">Il registratore telematico emette la chiusura giornaliera (Z) e trasmette i corrispettivi.</p>}
      </> : <dl className="pos-sum">
        <dt>Contanti attesi</dt><dd>{eur(res.expected_cash)}</dd>
        <dt>Differenza</dt><dd><b className={res.difference < 0 ? 'stock-low' : ''}>{eur(res.difference)}</b></dd>
        {res.z_number !== null && <><dt>Chiusura Z n.</dt><dd>{res.z_number || '—'}</dd></>}
      </dl>}
    </Modal>
  );
}

function Sale({ state, products, onSold }) {
  const [lines, setLines] = useState([]);
  const [code, setCode] = useState('');
  const [discount, setDiscount] = useState('');
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [cardRef, setCardRef] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const reg = state.register;
  const gross = r2(lines.reduce((s, l) => s + lineTotal(l), 0));
  const total = r2(gross - num(discount));
  const due = r2(total - num(card));
  const change = r2(num(cash) - due);

  const add = (p) => setLines((ls) => {
    const i = ls.findIndex((l) => l.product_id === p.id && !l.discount);
    if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: num(l.quantity) + 1 } : l));
    return [...ls, { key: Math.random(), product_id: p.id, description: p.name, quantity: 1, unit_price: p.gross, discount: '', vat_rate: p.vat_rate }];
  });
  const scan = (e) => {
    e.preventDefault();
    const c = code.trim().toLowerCase();
    if (!c) return;
    const p = products.find((x) => (x.barcode && x.barcode.toLowerCase() === c) || x.code.toLowerCase() === c);
    if (p) { add(p); setCode(''); } else toast(`Nessun articolo con codice "${code}"`, 'error');
  };
  const matchesList = code.trim().length > 1 ? products.filter((p) => `${p.code} ${p.name}`.toLowerCase().includes(code.trim().toLowerCase())).slice(0, 8) : [];
  const set = (key, k, val) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, [k]: val } : l)));
  const reset = () => { setLines([]); setDiscount(''); setCash(''); setCard(''); setCardRef(''); input.current?.focus(); };
  const sumup = () => run(async () => { const r = await call('pos.cardStart', { register_id: reg.id, amount: num(card) }); setCardRef(r.reference || 'SumUp'); },
    'Importo inviato al lettore: attendi l\'esito sul display');
  const sell = async () => {
    if (num(card) > 0 && !(await confirmDialog(`Il pagamento con carta di ${eur(num(card))} è andato a buon fine sul POS?`, { danger: false, okLabel: 'Sì, pagato' }))) return;
    setBusy(true);
    const payments = [];
    if (num(card) > 0) payments.push({ method: 'card', amount: num(card), reference: cardRef });
    if (due > 0) payments.push({ method: 'cash', amount: num(cash) || due });
    await run(async () => {
      const r = await call('pos.sell', { register_id: reg.id, items: lines.map(({ key, ...l }) => l), discount: num(discount), payments }); // eslint-disable-line no-unused-vars
      toast(`Scontrino ${r.seq}${r.rt_number ? ` (RT n. ${r.rt_number})` : ''}: ${eur(r.total)}${r.change > 0 ? ` · resto ${eur(r.change)}` : ''}`);
      reset(); onSold();
    });
    setBusy(false);
  };
  useEffect(() => { input.current?.focus(); }, []);

  return (
    <div className="pos-grid">
      <div className="card">
        <form onSubmit={scan} className="pos-scan">
          <input ref={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Leggi il codice a barre o cerca un articolo" aria-label="Codice articolo" />
          <button className="btn" type="button" onClick={() => setLines((ls) => [...ls, { key: Math.random(), product_id: null, description: '', quantity: 1, unit_price: '', discount: '', vat_rate: 22 }])}>+ Riga libera</button>
        </form>
        {matchesList.length > 0 && <div className="pos-hits">{matchesList.map((p) => <button key={p.id} onClick={() => { add(p); setCode(''); input.current?.focus(); }}><b>{p.code}</b> {p.name} <span>{eur(p.gross)}</span></button>)}</div>}
        <table className="table pos-lines">
          <thead><tr><th>Descrizione</th><th className="r">Q.tà</th><th className="r">Prezzo €</th><th className="r">Sc. %</th><th className="r">IVA</th><th className="r">Totale</th><th /></tr></thead>
          <tbody>{lines.map((l) => (
            <tr key={l.key}>
              <td>{l.product_id ? l.description : <input value={l.description} onChange={(e) => set(l.key, 'description', e.target.value)} placeholder="Descrizione" />}</td>
              <td className="r"><input type="number" min="0" step="any" value={l.quantity} onChange={(e) => set(l.key, 'quantity', e.target.value)} /></td>
              <td className="r"><input type="number" min="0" step="0.01" value={l.unit_price} onChange={(e) => set(l.key, 'unit_price', e.target.value)} /></td>
              <td className="r"><input type="number" min="0" max="100" value={l.discount} onChange={(e) => set(l.key, 'discount', e.target.value)} /></td>
              <td className="r">{l.product_id ? `${l.vat_rate}%` : <select value={l.vat_rate} onChange={(e) => set(l.key, 'vat_rate', Number(e.target.value))}>{[22, 10, 5, 4, 0].map((x) => <option key={x} value={x}>{x}%</option>)}</select>}</td>
              <td className="r"><b>{eur(lineTotal(l))}</b></td>
              <td><button className="icon-btn" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label="Togli riga">✕</button></td>
            </tr>))}
          </tbody>
        </table>
        {!lines.length && <p className="muted pos-empty">Leggi un codice a barre con il lettore o cerca un articolo.</p>}
      </div>
      <div className="card pos-pay">
        <div className="pos-total"><span>Totale</span><b>{eur(total)}</b></div>
        <Field label="Sconto sul totale €"><input type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
        <Field label="Carta / bancomat €">
          <div className="row">
            <input type="number" min="0" step="0.01" value={card} onChange={(e) => { setCard(e.target.value); setCardRef(''); }} placeholder="0,00" />
            <button className="btn ghost small" type="button" onClick={() => setCard(String(total))}>Tutto</button>
            {reg.pos_kind === 'sumup' && num(card) > 0 && <button className="btn small" type="button" onClick={sumup}>Invia a SumUp</button>}
          </div>
        </Field>
        {due > 0 && <Field label={`Contanti ricevuti € (da incassare ${eur(due)})`}><input type="number" min="0" step="0.01" value={cash} onChange={(e) => setCash(e.target.value)} placeholder={String(due)} /></Field>}
        {due > 0 && num(cash) > 0 && <div className={`pos-change ${change < 0 ? 'neg' : ''}`}>{change < 0 ? `Mancano ${eur(-change)}` : `Resto ${eur(change)}`}</div>}
        <button className="btn primary block" disabled={busy || !lines.length || total <= 0 || due < 0 || (due > 0 && num(cash) > 0 && change < 0)} onClick={sell}>
          {busy ? 'Emissione…' : reg.rt_kind === 'epson' ? 'Emetti scontrino (RT)' : 'Registra vendita'}</button>
        {reg.rt_kind === 'none' && <p className="muted">Cassa senza registratore telematico: LibreCRM registra solo l'incasso.</p>}
      </div>
    </div>
  );
}

function Receipts({ registerId, onChanged }) {
  const [rows, reload] = useLoad('pos.receipts', { register_id: registerId });
  const [open, setOpen] = useState(null);
  const voidIt = async (r) => {
    if (!(await confirmDialog(`Annullare lo scontrino ${r.seq} da ${eur(r.total)}? La merce torna a magazzino.`))) return;
    run(async () => { const x = await call('pos.void', { id: r.id }); if (x.rt_note) toast(x.rt_note); setOpen(null); reload(); onChanged(); }, 'Scontrino annullato');
  };
  return (
    <>
      <Table name="pos.receipts" title="Scontrini" rows={rows} onRow={(r) => call('pos.receipt', { id: r.id }).then(setOpen)} empty="Nessuno scontrino oggi."
        columns={[
          { key: 'seq', label: 'N.', render: (r) => <b>{r.seq}</b> },
          { key: 'created_at', label: 'Ora', render: (r) => new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) },
          { key: 'register_name', label: 'Cassa' },
          { key: 'user_name', label: 'Operatore' },
          { key: 'methods', label: 'Pagamento', render: (r) => (r.methods || '').split(',').map((m) => (m === 'card' ? 'carta' : 'contanti')).join(' + ') },
          { key: 'rt_number', label: 'RT n.', render: (r) => r.rt_number || '—' },
          { key: 'total', label: 'Totale', right: true, render: (r) => (r.status === 'void' ? <><s>{eur(r.total)}</s> <Badge color="red">annullato</Badge></> : eur(r.total)) },
        ]} />
      {open && (
        <Modal title={`Scontrino ${open.seq} · ${open.register_name}`} onClose={() => setOpen(null)} width={560}
          footer={<>{open.status !== 'void' && can('pos', 'edit') && <button className="btn danger ghost" onClick={() => voidIt(open)}>Annulla scontrino</button>}<span className="spacer" />
            <button className="btn ghost" onClick={() => setOpen(null)}>Chiudi</button></>}>
          <table className="table"><tbody>
            {open.items.map((i) => <tr key={i.id}><td>{i.description}</td><td className="r">{i.quantity} × {eur(i.unit_price)}{i.discount ? ` −${i.discount}%` : ''}</td><td className="r">{eur(lineTotal(i))}</td></tr>)}
            {open.discount > 0 && <tr><td>Sconto</td><td /><td className="r">−{eur(open.discount)}</td></tr>}
            <tr><td><b>Totale</b></td><td /><td className="r"><b>{eur(open.total)}</b></td></tr>
            {open.payments.map((p) => <tr key={p.id}><td className="muted">{p.method === 'card' ? 'Carta' : 'Contanti'}{p.reference ? ` (${p.reference})` : ''}</td><td /><td className="r muted">{eur(p.amount)}</td></tr>)}
          </tbody></table>
          {open.rt_number && <p className="muted">Documento commerciale n. {open.rt_number} emesso dal registratore telematico.</p>}
        </Modal>
      )}
    </>
  );
}

export default function Pos() {
  const [regs, reloadRegs] = useLoad('pos.registers');
  const [regId, setRegId] = useState(() => Number(localStorage.getItem(REG_KEY)) || null);
  const [tab, setTab] = useState('sale');
  const [closing, setClosing] = useState(false);
  const [products] = useLoad('pos.products');
  const reg = regs && (regs.find((r) => r.id === regId) || regs[0]);
  const [state, reloadState] = useLoad(reg ? 'pos.state' : null, reg ? { register_id: reg.id } : null);
  const pick = (id) => { setRegId(id); localStorage.setItem(REG_KEY, id); };
  const refresh = () => { reloadState(); reloadRegs(); };

  if (regs && !regs.length) return <><PageHead title="Cassa" /><div className="card empty">Nessuna cassa attiva: l'amministratore la crea in "Causali e campi".</div></>;
  const s = state?.shift;
  return (
    <>
      <PageHead title="Cassa" subtitle={s ? `Turno aperto · scontrini: ${s.count} · incassato ${eur(s.total)}` : 'Vendita al banco'}>
        {regs?.length > 1 && <select className="filter" value={reg?.id || ''} onChange={(e) => pick(Number(e.target.value))} aria-label="Cassa">{regs.map((r) => <option key={r.id} value={r.id}>{r.name}{r.shift_id ? '' : ' (chiusa)'}</option>)}</select>}
        <div className="segmented-d">{[['sale', 'Vendita'], ['receipts', 'Scontrini di oggi']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
        {s && can('pos', 'create') && <button className="btn" onClick={() => setClosing(true)}>Chiudi turno</button>}
      </PageHead>
      {!state || !products ? <div className="card empty">Caricamento…</div>
        : tab === 'receipts' ? <Receipts registerId={reg.id} onChanged={refresh} />
          : !s ? (can('pos', 'create') ? <OpenShift register={state.register} onDone={refresh} /> : <div className="card empty">Turno chiuso.</div>)
            : <Sale state={state} products={products} onSold={refresh} />}
      {closing && <CloseShift state={state} onClose={() => setClosing(false)} onDone={() => { setClosing(false); refresh(); }} />}
    </>
  );
}
