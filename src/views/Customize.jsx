import { useState } from 'react';
import { call, getConfig } from '../api';
import { Badge, Field, Modal, PageHead, Table, confirmDialog, run, useForm, useLoad } from '../ui';

const MODELS = { quote: 'Preventivo', order: 'Ordine', invoice: 'Fattura' };
const ENTITIES = { companies: 'Aziende', contacts: 'Contatti', opportunities: 'Opportunità', documents: 'Documenti' };
const STOCK = { none: 'Nessuno', load: 'Carico (entrata merce)', unload: 'Scarico (uscita merce)' };
const FPA = { TD01: 'TD01 – Fattura', TD04: 'TD04 – Nota di credito', TD05: 'TD05 – Nota di debito', TD06: 'TD06 – Parcella', TD24: 'TD24 – Fattura differita', TD25: 'TD25 – Fattura differita (triangolare)' };
const KINDS = { text: 'Testo', number: 'Numero', date: 'Data', select: 'Elenco', bool: 'Sì/No' };

// Area di configurazione (solo server): sezioni del menu, causali documento, campi personalizzati.
// onChanged ricarica la configurazione dell'app (menu, form).
function SectionForm({ section, onClose, onSaved }) {
  const [v, bind] = useForm(section);
  const save = () => run(() => call('sections.save', v), 'Sezione salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare la sezione "${v.name}"?`)) run(() => call('sections.delete', { id: v.id }), 'Sezione eliminata').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.id ? 'Modifica sezione' : 'Nuova sezione'} onClose={onClose} width={420}
      footer={<>{v.id && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <Field label="Nome della sezione (voce del menu)"><input {...bind('name')} autoFocus placeholder="Es. Acquisti" /></Field>
    </Modal>
  );
}

function DocTypeForm({ type, onClose, onSaved }) {
  const cfg = getConfig();
  const [v, bind, setV] = useForm({ model: 'order', direction: 'sale', section_id: cfg.sections[0]?.id, direct: true, converts_to: [], stock_effect: 'none', accounting: false, fpa_type: '', ...type });
  const toggleConv = (code) => setV({ ...v, converts_to: v.converts_to.includes(code) ? v.converts_to.filter((c) => c !== code) : [...v.converts_to, code] });
  const save = () => run(() => call('doctypes.save', { ...v, stock_effect: v.model === 'quote' ? 'none' : v.stock_effect, fpa_type: v.model === 'invoice' && v.direction === 'sale' ? v.fpa_type : null }), 'Causale salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare la causale "${v.name}"?`)) run(() => call('doctypes.delete', { code: v.code }), 'Causale eliminata').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.code ? `Causale: ${type.name}` : 'Nuova causale'} onClose={onClose} width={640}
      footer={<>{v.code && !v.system && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <div className="form-grid">
        <Field label="Nome *"><input {...bind('name')} autoFocus placeholder="Es. Ordine fornitore" /></Field>
        <Field label="Nome al plurale *"><input {...bind('plural')} placeholder="Es. Ordini fornitore" /></Field>
        <Field label="Prefisso numerazione *"><input {...bind('prefix')} maxLength="6" placeholder="Es. OF → OF-2026/0001" /></Field>
        <Field label="Modello (stati e regole)">
          <select {...bind('model')} disabled={v.system}>{Object.entries(MODELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
        <Field label="Direzione">
          <select {...bind('direction')}><option value="sale">Vendita (cliente)</option><option value="purchase">Acquisto (fornitore)</option></select>
        </Field>
        <Field label="Sezione del menu">
          <select {...bind('section_id')}>{cfg.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        </Field>
        <Field label="Effetto sul magazzino">
          <select {...bind('stock_effect')} disabled={v.model === 'quote'}>{Object.entries(STOCK).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
        <Field label="Tipo FatturaPA (export XML)">
          <select {...bind('fpa_type')} disabled={v.model !== 'invoice' || v.direction !== 'sale'}><option value="">Nessuno</option>{Object.entries(FPA).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </Field>
        <label className="field check wide"><input type="checkbox" {...bind('direct', 'checkbox')} checked={!!v.direct} /><span>Si può creare direttamente (altrimenti solo convertendo un altro documento)</span></label>
        {v.model === 'invoice' && <label className="field check wide"><input type="checkbox" {...bind('accounting', 'checkbox')} checked={!!v.accounting} /><span>Va in contabilità (scadenzario e riepilogo IVA)</span></label>}
      </div>
      <div className="field"><span>Si può convertire in</span>
        <div className="conv-list">
          {cfg.docTypes.filter((t) => t.code !== v.code).map((t) => (
            <label key={t.code} className="check"><input type="checkbox" checked={v.converts_to.includes(t.code)} onChange={() => toggleConv(t.code)} />{t.name}</label>
          ))}
        </div>
      </div>
      <p className="hint">Il magazzino si muove solo per le righe con un articolo. Evita il carico o lo scarico su due causali della stessa catena (es. ordine e fattura): la merce verrebbe contata due volte.</p>
      <p className="hint">Dopo aver creato una causale, concedi i permessi agli utenti in “Utenti e permessi”.</p>
    </Modal>
  );
}

function FieldForm({ field, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ entity: 'companies', kind: 'text', required: false, ...field, optionsText: (field.options || []).join('\n') });
  const save = () => run(() => call('fields.save', { ...v, options: v.optionsText.split('\n') }), 'Campo salvato').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare il campo "${v.label}"? I valori già inseriti non saranno più visibili.`)) run(() => call('fields.delete', { id: v.id }), 'Campo eliminato').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.id ? 'Modifica campo' : 'Nuovo campo personalizzato'} onClose={onClose} width={520}
      footer={<>{v.id && <button className="btn danger ghost" onClick={remove}>Elimina</button>}<span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <div className="form-grid">
        <Field label="Scheda"><select {...bind('entity')} disabled={!!v.id}>{Object.entries(ENTITIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {v.entity === 'documents' && <Field label="Causale" wide><select value={v.doc_type || ''} onChange={(e) => setV({ ...v, doc_type: e.target.value || null })}>
          <option value="">Tutte le causali</option>{getConfig().docTypes.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></Field>}
        <Field label="Tipo"><select {...bind('kind')} disabled={!!v.id} onChange={(e) => setV({ ...v, kind: e.target.value })}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Etichetta *" wide><input {...bind('label')} autoFocus placeholder="Es. Codice gestionale" /></Field>
        {v.kind === 'select' && <Field label="Voci dell'elenco (una per riga)" wide><textarea rows="4" {...bind('optionsText')} /></Field>}
        {v.kind !== 'bool' && <label className="field check wide"><input type="checkbox" {...bind('required', 'checkbox')} checked={!!v.required} /><span>Obbligatorio</span></label>}
      </div>
    </Modal>
  );
}

function WarehouseForm({ item, onClose, onSaved }) {
  const [v, bind] = useForm({ active: true, ...item, active: item.active !== 0 });
  const save = () => run(() => call('warehouses.save', v), 'Magazzino salvato').then((ok) => ok && onSaved());
  return (
    <Modal title={v.id ? 'Modifica magazzino' : 'Nuovo magazzino'} onClose={onClose} width={420}
      footer={<><span className="spacer" /><button className="btn ghost" onClick={onClose}>Annulla</button><button className="btn primary" onClick={save}>Salva</button></>}>
      <Field label="Nome del magazzino"><input {...bind('name')} autoFocus placeholder="Es. Furgone, Sede di Roma" /></Field>
      {v.id !== 1 && <label className="field check"><input type="checkbox" {...bind('active', 'checkbox')} checked={!!v.active} /><span>Attivo</span></label>}
    </Modal>
  );
}

export default function Customize({ onChanged }) {
  const cfg = getConfig();
  const [whs, reloadWhs] = useLoad('warehouses.list');
  const [edit, setEdit] = useState(null); // { kind: 'section'|'type'|'field', item }
  const done = () => { setEdit(null); onChanged(); };
  const section = (id) => cfg.sections.find((s) => s.id === id)?.name || '';
  const name = (code) => cfg.docTypes.find((t) => t.code === code)?.name || code;
  return (
    <>
      <PageHead title="Causali e campi" subtitle="Sezioni del menu, tipi di documento e campi personalizzati dei form" />

      <div className="section-head"><h2>Sezioni del menu</h2><button className="btn" onClick={() => setEdit({ kind: 'section', item: {} })}>+ Nuova sezione</button></div>
      <Table rows={cfg.sections} onRow={(r) => setEdit({ kind: 'section', item: r })} empty="Nessuna sezione."
        columns={[
          { key: 'name', label: 'Sezione', render: (r) => <b>{r.name}</b> },
          { key: 'types', label: 'Causali', render: (r) => cfg.docTypes.filter((t) => t.section_id === r.id).map((t) => t.plural).join(', ') },
        ]} />

      <div className="section-head"><h2>Causali documento</h2><button className="btn" onClick={() => setEdit({ kind: 'type', item: {} })}>+ Nuova causale</button></div>
      <Table rows={cfg.docTypes.map((t) => ({ ...t, id: t.code }))} onRow={(r) => setEdit({ kind: 'type', item: r })}
        columns={[
          { key: 'name', label: 'Causale', render: (r) => <><b>{r.name}</b> {r.system && <Badge>sistema</Badge>}</> },
          { key: 'prefix', label: 'Numerazione', render: (r) => `${r.prefix}-${new Date().getFullYear()}/0001` },
          { key: 'model', label: 'Modello', render: (r) => MODELS[r.model] },
          { key: 'direction', label: 'Direzione', render: (r) => (r.direction === 'purchase' ? 'Acquisto' : 'Vendita') },
          { key: 'section', label: 'Sezione', render: (r) => section(r.section_id) },
          { key: 'effects', label: 'Effetti', render: (r) => [r.stock_effect === 'load' && 'carico', r.stock_effect === 'unload' && 'scarico', r.accounting && 'contabilità', r.fpa_type].filter(Boolean).join(', ') || '—' },
          { key: 'conv', label: 'Converte in', render: (r) => r.converts_to.map(name).join(', ') || '—' },
          { key: 'fields', label: 'Campi propri', render: (r) => cfg.fields.filter((f) => f.doc_type === r.code).map((f) => f.label).join(', ') || '—' },
        ]} />

      <div className="section-head"><h2>Campi personalizzati</h2><button className="btn" onClick={() => setEdit({ kind: 'field', item: {} })}>+ Nuovo campo</button></div>
      <Table rows={cfg.fields} onRow={(r) => setEdit({ kind: 'field', item: r })} empty="Nessun campo personalizzato."
        columns={[
          { key: 'label', label: 'Campo', render: (r) => <b>{r.label}</b> },
          { key: 'entity', label: 'Scheda', render: (r) => ENTITIES[r.entity] + (r.doc_type ? ` · ${name(r.doc_type)}` : r.entity === 'documents' ? ' · tutte le causali' : '') },
          { key: 'kind', label: 'Tipo', render: (r) => KINDS[r.kind] + (r.kind === 'select' ? ` (${r.options.length} voci)` : '') },
          { key: 'required', label: 'Obbligatorio', render: (r) => (r.required ? 'Sì' : '') },
        ]} />

      <div className="section-head"><h2>Magazzini</h2><button className="btn" onClick={() => setEdit({ kind: 'warehouse', item: {} })}>+ Nuovo magazzino</button></div>
      <Table rows={whs} onRow={(r) => setEdit({ kind: 'warehouse', item: r })} empty="Nessun magazzino."
        columns={[
          { key: 'name', label: 'Magazzino', render: (r) => <><b>{r.name}</b> {r.id === 1 && <Badge>principale</Badge>} {!r.active && <Badge>disattivato</Badge>}</> },
        ]} />

      {edit?.kind === 'warehouse' && <WarehouseForm item={edit.item} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reloadWhs(); }} />}
      {edit?.kind === 'section' && <SectionForm section={edit.item} onClose={() => setEdit(null)} onSaved={done} />}
      {edit?.kind === 'type' && <DocTypeForm type={edit.item} onClose={() => setEdit(null)} onSaved={done} />}
      {edit?.kind === 'field' && <FieldForm field={edit.item} onClose={() => setEdit(null)} onSaved={done} />}
    </>
  );
}
