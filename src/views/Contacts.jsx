import { useState } from 'react';
import { ImportButton } from '../Importer';
import { call, can, parseCustom } from '../api';
import { CustomFields, Field, Modal, PageHead, Search, Table, confirmDialog, matches, run, useForm, useLoad } from '../ui';

function ContactForm({ contact, onClose, onSaved }) {
  const [v, bind, setV] = useForm({ ...contact, custom: parseCustom(contact.custom) });
  const [companies] = useLoad('companies.list');
  const save = () => run(() => call('contacts.save', v), 'Contatto salvato').then((ok) => ok && onSaved());
  const remove = async () => {
    if (await confirmDialog(`Eliminare ${v.first_name} ${v.last_name}?`)) run(() => call('contacts.delete', { id: v.id }), 'Contatto eliminato').then((ok) => ok && onSaved());
  };
  return (
    <Modal title={v.id ? 'Modifica contatto' : 'Nuovo contatto'} onClose={onClose}
      footer={<>
        {v.id && can('contacts', 'delete') && <button className="btn danger ghost" onClick={remove}>Elimina</button>}
        <span className="spacer" />
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        {can('contacts', v.id ? 'edit' : 'create') && <button className="btn primary" onClick={save}>Salva</button>}
      </>}>
      <div className="form-grid">
        <Field label="Nome *"><input {...bind('first_name')} autoFocus /></Field>
        <Field label="Cognome *"><input {...bind('last_name')} /></Field>
        <Field label="Azienda" wide>
          <select {...bind('company_id')}>
            <option value="">— nessuna —</option>
            {(companies || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Ruolo"><input {...bind('job_title')} placeholder="Es. Responsabile acquisti" /></Field>
        <Field label="Email"><input type="email" {...bind('email')} /></Field>
        <Field label="Telefono"><input {...bind('phone')} /></Field>
        <Field label="Note" wide><textarea rows="3" {...bind('notes')} /></Field>
      </div>
      <CustomFields entity="contacts" value={v.custom} onChange={(c) => setV((x) => ({ ...x, custom: c }))} />
    </Modal>
  );
}

export default function Contacts() {
  const [rows, reload] = useLoad('contacts.list');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  return (
    <>
      <PageHead title="Contatti" subtitle="Le persone con cui lavori">
        <Search value={q} onChange={setQ} />
        <ImportButton entity="contacts" onDone={reload} />
        {can('contacts', 'create') && <button className="btn primary" onClick={() => setEdit({})}>+ Nuovo contatto</button>}
      </PageHead>
      <Table name="contacts" title="Contatti" rows={rows && rows.filter((r) => matches(r, q))} onRow={setEdit} empty="Nessun contatto registrato."
        columns={[
          { key: 'name', label: 'Nome', render: (r) => <b>{r.first_name} {r.last_name}</b> },
          { key: 'company_name', label: 'Azienda' },
          { key: 'job_title', label: 'Ruolo' },
          { key: 'email', label: 'Email' },
          { key: 'phone', label: 'Telefono' },
        ]} />
      {edit && <ContactForm contact={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}
