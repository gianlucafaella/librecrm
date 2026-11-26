import { STAGES, can, eur, fmtDate, stageOf } from '../api';
import { Badge, PageHead, useLoad } from '../ui';

export default function Dashboard({ user, go }) {
  const [d] = useLoad('dashboard.summary');
  if (!d) return <PageHead title="Dashboard" />;

  const st = Object.fromEntries(d.byStage.map((s) => [s.stage, s]));
  const open = STAGES.filter((s) => !['won', 'lost'].includes(s.id)).map((s) => st[s.id] || { stage: s.id, count: 0, amount: 0, weighted: 0 });
  const pipeline = open.reduce((a, s) => a + s.amount, 0);
  const weighted = open.reduce((a, s) => a + s.weighted, 0);
  const won = st.won?.count || 0, lost = st.lost?.count || 0;
  const winRate = won + lost ? Math.round((won / (won + lost)) * 100) : 0;
  const doc = (type, status) => d.docs.filter((x) => x.type === type && (!status || status.includes(x.status))).reduce((a, x) => ({ count: a.count + x.count, total: a.total + x.total }), { count: 0, total: 0 });
  const openQuotes = doc('quote', ['draft', 'sent']);
  const unpaid = doc('invoice', ['issued']);
  const max = Math.max(1, ...open.map((s) => s.amount));

  return (
    <>
      <PageHead title={`Ciao, ${user.full_name.split(' ')[0]}`} subtitle={can('opportunities', 'all') ? 'Panoramica di tutta l\'azienda' : 'La tua panoramica commerciale'} />
      <div className="kpis">
        <Kpi label="Pipeline aperta" value={eur(pipeline)} sub={`${open.reduce((a, s) => a + s.count, 0)} opportunità`} accent="indigo" onClick={() => go('pipeline')} />
        <Kpi label="Valore ponderato" value={eur(weighted)} sub="per probabilità di chiusura" accent="violet" />
        <Kpi label="Tasso di conversione" value={`${winRate}%`} sub={`${won} vinte · ${lost} perse`} accent="green" />
        <Kpi label="Fatturato anno" value={eur(d.invoicedYear)} sub={`${new Date().getFullYear()}`} accent="sky" onClick={() => go('invoice')} />
        <Kpi label="Preventivi aperti" value={eur(openQuotes.total)} sub={`${openQuotes.count} documenti`} accent="amber" onClick={() => go('quote')} />
        <Kpi label="Da incassare" value={eur(unpaid.total)} sub={d.overdue.count ? `${d.overdue.count} scadute (${eur(d.overdue.total)})` : 'nessuna scaduta'} accent={d.overdue.count ? 'red' : 'teal'} onClick={() => go('invoice')} />
      </div>
      <div className="grid2">
        <div className="card pad">
          <h3>Pipeline per fase</h3>
          {open.map((s) => (
            <div key={s.stage} className="bar-row">
              <span className="bar-label">{stageOf(s.stage).label}</span>
              <div className="bar"><div style={{ width: `${(s.amount / max) * 100}%`, background: stageOf(s.stage).color }} /></div>
              <span className="bar-val">{eur(s.amount)} <small>({s.count})</small></span>
            </div>
          ))}
        </div>
        <div className="card pad">
          <h3>Prossime chiusure</h3>
          {d.upcoming.length === 0 && <p className="muted">Nessuna opportunità aperta.</p>}
          {d.upcoming.map((o) => (
            <div key={o.id} className="list-row clickable" onClick={() => go('opportunities', o.id)}>
              <div><b>{o.title}</b><small>{o.company_name}</small></div>
              <div className="r"><b>{eur(o.amount)}</b><small>{o.expected_close ? fmtDate(o.expected_close) : 'senza data'}</small></div>
              <Badge color="gray">{stageOf(o.stage).label}</Badge>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

const Kpi = ({ label, value, sub, accent, onClick }) => (
  <div className={`kpi ${accent} ${onClick ? 'clickable' : ''}`} onClick={onClick}>
    <span>{label}</span><b>{value}</b><small>{sub}</small>
  </div>
);
