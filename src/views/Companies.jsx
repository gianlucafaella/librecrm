import { useState } from 'react';
import { ImportButton } from '../Importer';
import { COMPANY_KINDS, call, can, parseCustom } from '../api';
import { CustomFields, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, useForm, useLoad } from '../ui';

function CompanyForm({ company, user, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ country: 'Italia', kind: 'customer', ...company, custom: parseCustom(company.custom) });
  const save = () => run(() => call('companies.save', v), 'Azienda salvata').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare l'azienda "${v.name}"? I contatti resteranno senza azienda.`)) {
      run(() => call('companies.delete', { id: v.id }), 'Azienda eliminata').then((ok) => ok && onSaved());
    }
  };
  return (
    <Modal title={v.id ? 'Modifica azienda' : 'Nuova azienda'} onClose={onClose} width={760}
      footer={<>
        {v.id && can('companies', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        <span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        {can('companies', v.id ? 'edit' : 'create') && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      <div className="form-grid">
        <Field label="Ragione sociale *" wide><input {...bind('name')} autoFocus /></Field>
        <Field label="Tipo"><select {...bind('kind')}>{Object.entries(COMPANY_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Partita IVA"><input {...bind('vat_number')} /></Field>
        <Field label="Codice fiscale"><input {...bind('tax_code')} /></Field>
        <Field label="Indirizzo" wide><input {...bind('address')} /></Field>
        <Field label="CAP"><input {...bind('zip')} /></Field>
        <Field label="Città"><input {...bind('city')} /></Field>
        <Field label="Provincia"><input {...bind('province')} maxLength="50" /></Field>
        <Field label="Nazione"><input {...bind('country')} title="Per i clienti esteri usa il codice ISO (es. DE)" /></Field>
        <Field label="Codice destinatario SDI"><input {...bind('sdi_code')} maxLength="7" placeholder="0000000" /></Field>
        <Field label="PEC"><input type="email" {...bind('pec')} /></Field>
        <Field label="Email"><input type="email" {...bind('email')} /></Field>
        <Field label="Telefono"><input {...bind('phone')} /></Field>
        <Field label="Sito web"><input {...bind('website')} /></Field>
        <Field label="Settore"><input {...bind('industry')} /></Field>
        <Field label="Note" wide><textarea rows="3" {...bind('notes')} /></Field>
      </div>
      <CustomFields entity="companies" value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
    </Modal>
  );
}

export default function Companies({ user }) {
  const [rows, reload] = useLoad('companies.list');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [edit, setEdit] = useState(null);
  return (
    <>
      <PageHead title="Aziende" subtitle="Clienti, prospect e fornitori condivisi da tutto il team">
        <Search value={q} onChange={setQ} />
        <select className="filter" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Tipo di azienda">
          <option value="">Clienti e fornitori</option><option value="customer">Clienti</option><option value="supplier">Fornitori</option>
        </select>
        <ImportButton entity="companies" onDone={reload} />
        {can('companies', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuova azienda</button>}
      </PageHead>
      <Table name="companies" title="Aziende" rows={rows && rows.filter((r) => matches(r, q) && (!kind || r.kind === kind || r.kind === 'both'))} onRow={setEdit} empty="Nessuna azienda registrata."
        columns={[
          { key: 'name', label: 'Ragione sociale', render: (r) => <b>{r.name}</b> },
          { key: 'kind', label: 'Tipo', render: (r) => COMPANY_KINDS[r.kind] },
          { key: 'city', label: 'Città' },
          { key: 'vat_number', label: 'P.IVA' },
          { key: 'email', label: 'Email' },
          { key: 'phone', label: 'Telefono' },
          { key: 'contacts_count', label: 'Contatti', right: true },
          { key: 'open_opps', label: 'Opp. aperte', right: true },
        ]} />
      {edit && <CompanyForm company={edit} user={user} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
