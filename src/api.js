// Permessi effettivi dell'utente collegato (da auth.status). Il server li verifica comunque a ogni chiamata:
// qui servono solo a nascondere ciò che l'utente non può usare.
let PERMS = null;
let ADMIN_AREA = false;
export const setPerms = (p, adminArea = false) => { PERMS = p; ADMIN_AREA = !!adminArea; };
export const adminArea = () => ADMIN_AREA;
export const can = (mod, act = 'view') => !!(PERMS && PERMS[mod] && PERMS[mod][act]);

// Ponte verso il processo principale: ogni errore del backend diventa un'eccezione con messaggio leggibile.
export async function call(method, payload) {
  const r = await window.crm.call(method, payload);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

export async function system(action, payload) {
  const r = await window.crm.system(action, payload);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

// Link di abbinamento generato dal server (QR o testo copiato): librecrm://pair?h=ind1,ind2&p=porta&f=impronta&c=codice
export function parsePairLink(text) {
  const m = /^librecrm:\/\/pair\?(.+)$/i.exec(String(text || '').trim());
  if (!m) return null;
  const q = Object.fromEntries(m[1].split('&').map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
  const hosts = String(q.h || '').split(',').map((h) => decodeURIComponent(h).trim()).filter((h) => /^[A-Za-z0-9.-]{1,253}$/.test(h));
  const port = Number(q.p);
  if (!hosts.length || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{64}$/i.test(q.f || '') || !/^\d{8}$/.test(q.c || '')) {
    throw new Error('Link di abbinamento non valido o incompleto');
  }
  return { hosts, port, fingerprint: q.f.toLowerCase(), code: q.c };
}

export const STAGES = [
  { id: 'prospect', label: 'Prospect', color: '#64748b' },
  { id: 'qualification', label: 'Qualificazione', color: '#0ea5e9' },
  { id: 'proposal', label: 'Proposta', color: '#8b5cf6' },
  { id: 'negotiation', label: 'Negoziazione', color: '#f59e0b' },
  { id: 'won', label: 'Chiusa vinta', color: '#10b981' },
  { id: 'lost', label: 'Chiusa persa', color: '#ef4444' },
];
export const stageOf = (id) => STAGES.find((s) => s.id === id) || STAGES[0];

// Configurazione definita dall'amministratore (config.get): sezioni, causali documento, campi personalizzati.
let CONFIG = { sections: [], docTypes: [], fields: [], views: {} };
export const setConfig = (c) => { CONFIG = c || { sections: [], docTypes: [], fields: [], views: {} }; };
export const getConfig = () => CONFIG;
export const docType = (code) => CONFIG.docTypes.find((t) => t.code === code) || { code, name: code, plural: code, model: 'quote', converts_to: [] };
export const fieldsFor = (entity, docType = null) => CONFIG.fields.filter((f) => f.entity === entity && (!f.doc_type || f.doc_type === docType));
export const parseCustom = (s) => { try { return (typeof s === 'string' ? JSON.parse(s) : s) || {}; } catch { return {}; } };
// Il fornitore prende il posto del cliente nelle causali di acquisto.
export const partyLabel = (code) => (docType(code).direction === 'purchase' ? 'Fornitore' : 'Cliente');

// Stati per modello di causale (preventivo, ordine, fattura).
export const DOC_STATUS = {
  quote: { draft: ['Bozza', 'gray'], sent: ['Inviato', 'blue'], accepted: ['Accettato', 'green'], rejected: ['Rifiutato', 'red'] },
  order: { confirmed: ['Confermato', 'blue'], processing: ['In lavorazione', 'amber'], shipped: ['Spedito', 'violet'], completed: ['Completato', 'green'], cancelled: ['Annullato', 'red'] },
  invoice: { issued: ['Emessa', 'blue'], paid: ['Pagata', 'green'], cancelled: ['Annullata', 'red'] },
};

// Natura IVA FatturaPA per le righe con aliquota 0%.
export const VAT_NATURES = {
  N1: 'Escluse art. 15', 'N2.1': 'Non soggette (artt. 7-7septies)', 'N2.2': 'Non soggette, altri casi', 'N3.1': 'Non imponibili, esportazioni',
  'N3.2': 'Non imponibili, cessioni intracomunitarie', 'N3.3': 'Non imponibili, verso San Marino', 'N3.4': 'Non imponibili, assimilate',
  'N3.5': "Non imponibili, dichiarazione d'intento", 'N3.6': 'Non imponibili, altre', N4: 'Esenti', N5: 'Regime del margine',
  'N6.1': 'Reverse charge, rottami', 'N6.2': 'Reverse charge, oro e argento', 'N6.3': 'Reverse charge, subappalto edilizia',
  'N6.4': 'Reverse charge, fabbricati', 'N6.5': 'Reverse charge, telefoni cellulari', 'N6.6': 'Reverse charge, prodotti elettronici',
  'N6.7': 'Reverse charge, edilizia e settori connessi', 'N6.8': 'Reverse charge, settore energetico', 'N6.9': 'Reverse charge, altri casi',
  N7: 'IVA assolta in altro stato UE',
};
export const COMPANY_KINDS = { customer: 'Cliente', supplier: 'Fornitore', both: 'Cliente e fornitore' };

// Postvendita
export const TICKET_STATUS = { open: ['Aperto', 'blue'], in_progress: ['In lavorazione', 'amber'], waiting: ['In attesa', 'violet'], resolved: ['Risolto', 'green'], closed: ['Chiuso', 'gray'] };
export const PRIORITY = { low: ['Bassa', 'gray'], normal: ['Normale', 'blue'], high: ['Alta', 'amber'], urgent: ['Urgente', 'red'] };

// Stato della fattura elettronica presso lo SdI (tramite intermediario).
export const SDI_STATUS = { sent: ['Inviata', 'blue'], delivered: ['Consegnata', 'green'], accepted: ['Accettata', 'green'], expired: ['Decorrenza termini', 'green'],
  not_delivered: ['Non consegnata (nel cassetto fiscale)', 'amber'], rejected: ['Scartata', 'red'], refused: ['Rifiutata dalla PA', 'red'], error: ['Errore', 'red'] };

export const SHIP_STATUS = { prepared: ['In preparazione', 'gray'], shipped: ['Spedita', 'blue'], delivered: ['Consegnata', 'green'] };

const eurFmt = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
export const eur = (n) => eurFmt.format(n || 0);
export const fmtDate = (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '');
export const todayISO = () => new Date().toLocaleDateString('sv-SE');

// Stessa formula del backend (services/sales.js), usata per l'anteprima in tempo reale.
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
export const lineNet = (i) => r2((Number(i.quantity) || 0) * (Number(i.unit_price) || 0) * (1 - (Number(i.discount) || 0) / 100));
export function totals(items) {
  let sub = 0, vat = 0;
  for (const i of items) { const n = lineNet(i); sub += n; vat += n * (Number(i.vat_rate) || 0) / 100; }
  return { subtotal: r2(sub), vat_total: r2(vat), total: r2(sub + vat) };
}
