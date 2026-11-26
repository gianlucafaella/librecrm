import { useState } from 'react';
import { call, can, eur, fmtDate, todayISO } from '../api';
import { Badge, Field, Modal, PageHead, Search, Table, matches, run, toast, toastError, useForm, useLoad } from '../ui';

// Contabilità di base: scadenzario (incassi e pagamenti) e riepilogo IVA del periodo.
const FILTERS = { open: 'Da saldare', receivable: 'Da incassare', payable: 'Da pagare', overdue: 'Scadute', paid: 'Saldate', all: 'Tutte' };
const keep = {
  open: (r) => r.status !== 'paid',
  receivable: (r) => r.status !== 'paid' && r.direction === 'sale',
  payable: (r) => r.status !== 'paid' && r.direction === 'purchase',
  overdue: (r) => r.status !== 'paid' && r.due_date && r.due_date < todayISO(),
  paid: (r) => r.status === 'paid',
  all: () => true,
};

function PayForm({ doc, onClose, onSaved }) {
  const [v, bind] = useForm({ paid_date: todayISO(), payment_method: 'Bonifico' });
  const save = () => run(() => call('accounting.setPaid', { id: doc.id, ...v }), doc.direction === 'sale' ? 'Incasso registrato' : 'Pagamento registrato').then((ok) => ok && onSaved());
  return (
    <Modal title={`${doc.direction === 'sale' ? 'Incasso' : 'Pagamento'} ${doc.number}`} onClose={onClose} width={460}
      footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Registra</button></>}>
      <p className="hint">{doc.company_name} · {eur(doc.total)}</p>
      <div className="form-grid">
        <Field label="Data"><input type="date" {...bind('paid_date')} /></Field>
        <Field label="Modalità"><input {...bind('payment_method')} list="pay-methods" /></Field>
      </div>
      <datalist id="pay-methods"><option>Bonifico</option><option>RiBa</option><option>Contanti</option><option>Carta</option><option>Assegno</option><option>RID/SDD</option></datalist>
    </Modal>
  );
}

function VatSummary() {
  const now = new Date();
  const q0 = Math.floor(now.getMonth() / 3) * 3;
  const iso = (d) => d.toLocaleDateString('sv-SE');
  const [p, bind] = useForm({ from: iso(new Date(now.getFullYear(), q0, 1)), to: iso(new Date(now.getFullYear(), q0 + 3, 0)) });
  const [r, setR] = useState(null);
  const calc = () => call('accounting.vat', p).then(setR).catch(toastError);
  return (
    <div className="card pad">
      <h3>Riepilogo IVA</h3>
      <p className="hint">Per data documento, solo le causali che vanno in contabilità. Le note di credito sono sottratte. È un promemoria, non sostituisce i registri IVA del commercialista.</p>
      <div className="row">
        <Field label="Dal"><input type="date" {...bind('from')} /></Field>
        <Field label="Al"><input type="date" {...bind('to')} /></Field>
        <button className="btn" onClick={calc}>Calcola</button>
      </div>
      {r && (
        <div className="kpis">
          <div className="card"><span>Vendite ({r.sale.n}) · imponibile</span><b>{eur(r.sale.subtotal)}</b></div>
          <div className="card"><span>IVA a debito (vendite)</span><b>{eur(r.sale.vat_total)}</b></div>
          <div className="card"><span>Acquisti ({r.purchase.n}) · imponibile</span><b>{eur(r.purchase.subtotal)}</b></div>
          <div className="card"><span>IVA a credito (acquisti)</span><b>{eur(r.purchase.vat_total)}</b></div>
          <div className="card"><span>{r.balance >= 0 ? 'IVA da versare' : 'IVA a credito'}</span><b>{eur(Math.abs(r.balance))}</b></div>
        </div>
      )}
    </div>
  );
}

// Fatture passive scaricate dall'intermediario: elenco e XML da aprire o passare al commercialista.
function Inbox() {
  const [rows, reload] = useLoad('sdi.inbox');
  const sync = () => run(async () => { const r = await call('sdi.sync', { days: 60 }); toast(`${r.added} nuove fatture ricevute`); reload(); });
  const download = (r) => run(async () => {
    const f = await call('sdi.inboxXml', { id: r.id });
    if (!f.xml) throw new Error('XML non disponibile');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([f.xml], { type: 'application/xml' }));
    a.download = f.filename || `fattura-${r.id}.xml`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  return (
    <>
      <div className="section-head"><h2>Fatture ricevute (SdI)</h2>{can('accounting', 'edit') && <button className="btn" onClick={sync}>Scarica dall'intermediario</button>}</div>
      <Table name="sdi.inbox" title="Fatture ricevute" rows={rows} onRow={download} empty="Nessuna fattura ricevuta. Configura l'intermediario nelle Impostazioni."
        columns={[
          { key: 'date', label: 'Data', render: (r) => fmtDate(r.date) },
          { key: 'number', label: 'Numero' },
          { key: 'sender_name', label: 'Fornitore', render: (r) => <b>{r.sender_name}</b> },
          { key: 'sender_vat', label: 'P.IVA' },
          { key: 'filename', label: 'File', render: (r) => <span className="muted">{r.filename}</span> },
        ]} />
    </>
  );
}

export default function Accounting({ go }) {
  const [rows, reload] = useLoad('accounting.dues');
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [pay, setPay] = useState(null);
  const list = rows && rows.filter((r) => keep[filter](r) && matches(r, q));
  const sum = (dir) => (list || []).filter((r) => r.direction === dir).reduce((a, r) => a + r.total, 0);
  const unpay = (r) => run(() => call('accounting.setPaid', { id: r.id, paid: false }), 'Pagamento annullato').then((ok) => ok && reload());
  return (
    <>
      <PageHead title="Contabilità" subtitle={list ? `Incassi ${eur(sum('sale'))} · pagamenti ${eur(sum('purchase'))}` : ''}>
        <Search value={q} onChange={setQ} />
        <select className="filter" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtro scadenzario">
          {Object.entries(FILTERS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </PageHead>
      <div className="stack">
        <Table name="dues" title="Scadenzario" rows={list} onRow={(r) => go(r.type, r.id)} empty="Nessuna scadenza."
          columns={[
            { key: 'due_date', label: 'Scadenza', render: (r) => fmtDate(r.due_date || r.date) },
            { key: 'number', label: 'Documento', render: (r) => <><b>{r.number}</b> <span className="muted">{r.type_name}</span></> },
            { key: 'company_name', label: 'Controparte' },
            { key: 'direction', label: 'Tipo', render: (r) => <Badge color={r.direction === 'sale' ? 'green' : 'amber'}>{r.direction === 'sale' ? 'Incasso' : 'Pagamento'}</Badge> },
            { key: 'total', label: 'Importo', right: true, render: (r) => <b>{eur(r.total)}</b> },
            { key: 'status', label: 'Stato', render: (r) => (r.status === 'paid'
              ? <Badge color="green">Saldata il {fmtDate(r.paid_date)}</Badge>
              : r.due_date && r.due_date < todayISO() ? <Badge color="red">Scaduta</Badge> : <Badge color="blue">Aperta</Badge>) },
            { key: 'act', label: '', render: (r) => can('accounting', 'edit') && (r.status === 'paid'
              ? <button className="btn ghost small" onClick={(e) => { e.stopPropagation(); unpay(r); }}>Annulla</button>
              : <button className="btn small" onClick={(e) => { e.stopPropagation(); setPay(r); }}>{r.direction === 'sale' ? 'Incassa' : 'Paga'}</button>) },
          ]} />
        <VatSummary />
        <Inbox />
      </div>
      {pay && <PayForm doc={pay} onClose={() => setPay(null)} onSaved={() => { setPay(null); reload(); }} />}
    </>
  );
}
