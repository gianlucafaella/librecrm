import { useRef, useState } from 'react';
import { call, fmtDate } from '../api';
import { Badge, Field, Modal, Table, confirmDialog, run, toast, useLoad } from '../ui';

// Designer visuale dei modelli di stampa: pagina A4 in millimetri, blocchi trascinabili e ridimensionabili.
const SCALE = 3; // pixel per millimetro nell'editor
const BLOCKS = {
  text: { label: 'Testo', w: 80, h: 10, text: 'Testo {{doc.number}}' },
  image: { label: 'Immagine / logo', w: 50, h: 18, src: 'logo' },
  items: { label: 'Tabella righe', w: 186, h: 12 },
  totals: { label: 'Totali', w: 70, h: 18 },
  line: { label: 'Linea', w: 186, h: 0.8, color: '#4f46e5' },
  box: { label: 'Riquadro', w: 90, h: 30, border: '#cbd5e1' },
};
const snap = (n) => Math.round(n * 2) / 2;

function Block({ b, selected, onDown, columns }) {
  const style = { left: b.x * SCALE, top: b.y * SCALE, width: b.w * SCALE, height: Math.max(b.h * SCALE, 2),
    fontSize: (b.size || 10) * SCALE * 0.3528, color: b.color || '#1e293b', textAlign: b.align || 'left',
    fontWeight: b.bold ? 700 : 400, fontStyle: b.italic ? 'italic' : 'normal', background: b.type === 'line' ? (b.color || '#1e293b') : b.bg || undefined,
    border: b.border ? `1px solid ${b.border}` : undefined };
  let body = null;
  if (b.type === 'text') body = <span className="rd-text">{b.text}</span>;
  if (b.type === 'image') body = <span className="rd-ph">{b.src === 'logo' ? 'Logo aziendale' : <img src={b.src} alt="" />}</span>;
  if (b.type === 'items') body = <div className="rd-items" style={{ background: b.head || '#4f46e5' }}>{(b.columns || Object.keys(columns)).map((c) => <span key={c}>{columns[c]}</span>)}</div>;
  if (b.type === 'totals') body = <span className="rd-text">Imponibile<br />IVA<br /><b>Totale</b></span>;
  return (
    <div className={`rd-block ${selected ? 'sel' : ''}`} style={style} onPointerDown={(e) => onDown(e, 'move')}>
      {body}
      {selected && <span className="rd-handle" onPointerDown={(e) => { e.stopPropagation(); onDown(e, 'resize'); }} />}
    </div>
  );
}

function Props({ b, meta, set, remove }) {
  const num = (k, label, step = 0.5) => <Field label={label}><input type="number" step={step} value={b[k] ?? ''} onChange={(e) => set({ [k]: Number(e.target.value) })} /></Field>;
  const color = (k, label, optional) => (
    <Field label={label}><span className="row">
      <input type="color" value={b[k] || '#1e293b'} onChange={(e) => set({ [k]: e.target.value })} />
      {optional && b[k] && <button className="btn ghost small" onClick={() => set({ [k]: null })}>Nessuno</button>}
    </span></Field>
  );
  const textArea = useRef(null);
  const insert = (key) => {
    const el = textArea.current;
    const pos = el ? el.selectionStart : (b.text || '').length;
    const t = b.text || '';
    set({ text: `${t.slice(0, pos)}{{${key}}}${t.slice(pos)}` });
  };
  const upload = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type) || f.size > 700 * 1024) { toast('Immagine PNG o JPG, massimo 700 KB'); return; }
    const r = new FileReader();
    r.onload = () => set({ src: r.result });
    r.readAsDataURL(f);
  };
  return (
    <div className="rd-props">
      <h4>{BLOCKS[b.type].label}</h4>
      <div className="form-grid two">{num('x', 'X (mm)')}{num('y', 'Y (mm)')}{num('w', 'Larghezza')}{num('h', 'Altezza')}</div>
      {b.type === 'text' && <>
        <Field label="Testo"><textarea ref={textArea} rows={5} value={b.text || ''} onChange={(e) => set({ text: e.target.value })} /></Field>
        <Field label="Inserisci campo"><select value="" onChange={(e) => e.target.value && insert(e.target.value)}>
          <option value="">Scegli…</option>{meta.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select></Field>
      </>}
      {['text', 'items', 'totals'].includes(b.type) && <>
        {num('size', 'Dimensione testo (pt)', 1)}
        <div className="row">
          <label className="check"><input type="checkbox" checked={!!b.bold} onChange={(e) => set({ bold: e.target.checked })} /> Grassetto</label>
          <label className="check"><input type="checkbox" checked={!!b.italic} onChange={(e) => set({ italic: e.target.checked })} /> Corsivo</label>
        </div>
        {b.type !== 'items' && <Field label="Allineamento"><select value={b.align || 'left'} onChange={(e) => set({ align: e.target.value })}>
          <option value="left">Sinistra</option><option value="center">Centro</option><option value="right">Destra</option></select></Field>}
      </>}
      {b.type !== 'image' && color('color', b.type === 'line' ? 'Colore linea' : 'Colore testo')}
      {['text', 'box', 'totals'].includes(b.type) && <>{color('bg', 'Sfondo', true)}{color('border', 'Bordo', true)}</>}
      {b.type === 'image' && <>
        <label className="check"><input type="checkbox" checked={b.src === 'logo'} onChange={(e) => set({ src: e.target.checked ? 'logo' : '' })} /> Logo aziendale (da Impostazioni)</label>
        {b.src !== 'logo' && <Field label="Immagine (PNG o JPG)"><input type="file" accept="image/png,image/jpeg" onChange={upload} /></Field>}
      </>}
      {b.type === 'items' && <>
        {color('head', 'Colore intestazione')}
        <Field label="Colonne">{Object.entries(meta.columns).map(([c, l]) => {
          const cols = b.columns || Object.keys(meta.columns);
          return <label key={c} className="check"><input type="checkbox" checked={cols.includes(c)}
            onChange={(e) => set({ columns: Object.keys(meta.columns).filter((x) => (x === c ? e.target.checked : cols.includes(x))) })} /> {l}</label>;
        })}</Field>
        <p className="hint">I blocchi sotto la tabella la seguono: con molte righe scendono e la stampa continua nelle pagine successive.</p>
      </>}
      <button className="btn ghost danger" onClick={remove}>Elimina blocco</button>
    </div>
  );
}

function Editor({ value, meta, onClose, onSaved }) {
  const [t, setT] = useState(value);
  const [sel, setSel] = useState(null);
  const [preview, setPreview] = useState(null);
  const page = useRef(null);
  const blocks = t.layout.blocks;
  const setBlocks = (fn) => setT((cur) => ({ ...cur, layout: { ...cur.layout, blocks: fn(cur.layout.blocks) } }));
  const update = (i, patch) => setBlocks((bs) => bs.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const add = (type) => {
    const { label, ...d } = BLOCKS[type];
    if (type === 'items' && blocks.some((b) => b.type === 'items')) { toast('Il modello ha già una tabella righe'); return; }
    setBlocks((bs) => [...bs, { type, x: 12, y: 12, size: 10, ...d }]);
    setSel(blocks.length);
  };
  const down = (e, i, mode) => {
    e.preventDefault();
    setSel(i);
    const start = { x: e.clientX, y: e.clientY, b: blocks[i] };
    const { w: PW, h: PH } = meta.page;
    const move = (ev) => {
      const dx = (ev.clientX - start.x) / SCALE, dy = (ev.clientY - start.y) / SCALE;
      if (mode === 'move') update(i, { x: snap(Math.min(PW - start.b.w, Math.max(0, start.b.x + dx))), y: snap(Math.min(PH - start.b.h, Math.max(0, start.b.y + dy))) });
      else update(i, { w: snap(Math.min(PW - start.b.x, Math.max(2, start.b.w + dx))), h: snap(Math.min(PH - start.b.y, Math.max(start.b.type === 'line' ? 0.2 : 2, start.b.h + dy))) });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const keys = (e) => {
    if (sel == null || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) { e.preventDefault(); const b = blocks[sel]; update(sel, { x: Math.max(0, b.x + d[0]), y: Math.max(0, b.y + d[1]) }); }
    if (e.key === 'Delete') { setBlocks((bs) => bs.filter((_, j) => j !== sel)); setSel(null); }
  };
  const save = () => run(async () => { const r = await call('reports.save', t); setT((cur) => ({ ...cur, id: r.id })); onSaved(); }, 'Modello salvato');
  const showPreview = () => run(async () => setPreview((await call('reports.preview', { layout: t.layout })).html));
  return (
    <Modal title={t.id ? `Modello: ${t.name}` : 'Nuovo modello di stampa'} onClose={onClose} width={1180}
      footer={<><button className="btn ghost" onClick={onClose}>Chiudi</button><button className="btn" onClick={showPreview}>Anteprima</button><button className="btn primary" onClick={save}>Salva modello</button></>}>
      <div className="form-grid">
        <Field label="Nome"><input value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} placeholder="Es. Preventivo con condizioni" /></Field>
        <Field label="Usato per"><select value={t.area} onChange={(e) => setT({ ...t, area: e.target.value })}>
          {meta.areas.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>
      </div>
      <label className="check"><input type="checkbox" checked={!!t.is_default} onChange={(e) => setT({ ...t, is_default: e.target.checked })} /> Modello attivo: usalo per i PDF di questi documenti</label>
      <div className="rd" tabIndex={0} onKeyDown={keys}>
        <div className="rd-palette">
          <h4>Aggiungi</h4>
          {Object.entries(BLOCKS).map(([k, b]) => <button key={k} className="btn small" onClick={() => add(k)}>{b.label}</button>)}
          <p className="hint">Trascina i blocchi sulla pagina; l'angolo in basso a destra li ridimensiona. Frecce per spostare di 1 mm, Canc per eliminare.</p>
        </div>
        <div className="rd-scroll" onPointerDown={(e) => { if (e.target === page.current) setSel(null); }}>
          <div className="rd-page" ref={page} style={{ width: meta.page.w * SCALE, height: meta.page.h * SCALE }}>
            {blocks.map((b, i) => <Block key={i} b={b} columns={meta.columns} selected={sel === i} onDown={(e, mode) => down(e, i, mode)} />)}
          </div>
        </div>
        {sel != null && blocks[sel]
          ? <Props b={blocks[sel]} meta={meta} set={(p) => update(sel, p)} remove={() => { setBlocks((bs) => bs.filter((_, j) => j !== sel)); setSel(null); }} />
          : <div className="rd-props"><p className="hint">Seleziona un blocco per modificarne testo, campi, colori e dimensioni.</p></div>}
      </div>
      {preview && (
        <Modal title="Anteprima (documento di esempio)" onClose={() => setPreview(null)} width={860}>
          <iframe className="rd-preview" title="Anteprima" sandbox="" srcDoc={preview} />
        </Modal>
      )}
    </Modal>
  );
}

export default function ReportDesigner() {
  const [list, reload] = useLoad('reports.list');
  const [meta] = useLoad('reports.meta');
  const [edit, setEdit] = useState(null);
  if (!meta) return null;
  const areaName = (id) => meta.areas.find((a) => a.id === id)?.label || id;
  const open = (r) => run(async () => setEdit(await call('reports.get', { id: r.id })));
  const remove = (r) => run(async () => {
    if (!(await confirmDialog(`Eliminare il modello "${r.name}"? I documenti torneranno a usare il modello standard.`))) return;
    await call('reports.delete', { id: r.id }); reload();
  }, 'Modello eliminato');
  return (
    <div className="card pad">
      <div className="row between"><h3>Modelli di stampa</h3>
        <button className="btn primary" onClick={() => setEdit({ name: '', area: meta.areas[1]?.id || '*', is_default: true, layout: meta.defaultLayout })}>Nuovo modello</button></div>
      <p className="hint">Disegna l'aspetto dei PDF di preventivi, ordini, fatture e delle altre causali. Il modello attivo di una causale ha la precedenza su quello per "Tutti i documenti"; senza modelli attivi si usa la stampa standard. Vale per server, client e app Android.</p>
      <Table rows={list} empty="Nessun modello: i documenti usano la stampa standard" onRow={open} columns={[
        { key: 'name', label: 'Nome' },
        { key: 'area', label: 'Usato per', render: (r) => areaName(r.area) },
        { key: 'is_default', label: 'Stato', render: (r) => (r.is_default ? <Badge color="green">Attivo</Badge> : <Badge>Non usato</Badge>) },
        { key: 'updated_at', label: 'Modificato', render: (r) => fmtDate(r.updated_at) },
        { key: 'act', label: '', render: (r) => <span className="row" onClick={(e) => e.stopPropagation()}><button className="btn ghost small" onClick={() => remove(r)}>Elimina</button></span> },
      ]} />
      {edit && <Editor value={edit} meta={meta} onClose={() => { setEdit(null); reload(); }} onSaved={reload} />}
    </div>
  );
}
