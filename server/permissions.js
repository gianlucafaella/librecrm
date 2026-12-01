'use strict';
// Permessi per utente: modulo × azione, più "all" (vede i record di tutti) per i moduli con proprietario.
// Due insiemi separati: "desktop" (PC server e client Windows) e "mobile" (app Android).
// L'amministratore ha sempre tutti i permessi; l'area di configurazione resta comunque solo sul server.
const v = require('./validate');

// Ogni causale documento (tabella doc_types) è un modulo a sé: l'elenco dei moduli dipende dal database.
const ACTIONS = ['view', 'create', 'edit', 'delete'];
const CHANNELS = ['desktop', 'mobile'];

// Aree disattivate dall'amministratore (Funzioni estese → Aree): spente per tutti, dati conservati.
const REQUIRED_AREAS = ['companies'];
function disabledAreas(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='disabled_areas'").get();
  try { return new Set(row ? JSON.parse(row.value) : []); } catch { return new Set(); }
}

function loadModules(db) {
  const types = db.prepare('SELECT code, plural FROM doc_types ORDER BY position, plural').all();
  const off = disabledAreas(db);
  return [
    { id: 'companies', label: 'Aziende', owned: false },
    { id: 'contacts', label: 'Contatti', owned: false },
    { id: 'opportunities', label: 'Opportunità', owned: true },
    ...types.map((t) => ({ id: t.code, label: t.plural, owned: true })),
    { id: 'shipments', label: 'Spedizioni', owned: true },
    { id: 'products', label: 'Articoli e servizi', owned: false },
    { id: 'accounting', label: 'Contabilità', owned: false },
    { id: 'tickets', label: 'Ticket e interventi', owned: true },
    { id: 'assets', label: 'Matricole e garanzie', owned: false },
    { id: 'contracts', label: 'Contratti di assistenza', owned: false },
    { id: 'terminal', label: 'Magazzino rapido (telefono)', owned: false },
    { id: 'pos', label: 'Cassa', owned: false },
  ].map((m) => ({ ...m, disabled: off.has(m.id) }));
}

const set = (view, create, edit, del, all = false) => ({ view, create, edit, delete: del, all });

// Predefinito = il "Commerciale" della versione 1.0: lavora sui propri record, aziende e contatti condivisi.
// Le causali create dall'amministratore partono senza permessi: vanno concesse esplicitamente.
function defaultPermissions(modules) {
  return normalize({
    desktop: {
      companies: set(true, true, true, false), contacts: set(true, true, true, true),
      opportunities: set(true, true, true, true), quote: set(true, true, true, true),
      order: set(true, true, true, true), invoice: set(true, true, true, false), shipments: set(true, true, true, true),
      products: set(true, false, false, false),
      tickets: set(true, true, true, false), assets: set(true, true, true, false), contracts: set(true, false, false, false),
    },
    mobile: {
      companies: set(true, true, true, false), contacts: set(true, true, true, false),
      opportunities: set(true, true, true, false), quote: set(true, false, false, false),
      order: set(true, false, false, false), invoice: set(true, false, false, false), shipments: set(true, false, false, false),
      products: set(true, false, false, false),
      tickets: set(true, true, true, false), assets: set(true, false, false, false), contracts: set(true, false, false, false),
    },
  }, modules);
}

// Valida i permessi inviati dall'amministratore. Le azioni di scrittura implicano "view".
function normalize(raw, modules) {
  if (raw == null) return defaultPermissions(modules);
  if (typeof raw !== 'object' || Array.isArray(raw)) v.fail('Permessi: formato non valido');
  const out = {};
  for (const ch of CHANNELS) {
    out[ch] = {};
    for (const m of modules) {
      const src = (raw[ch] && raw[ch][m.id]) || {};
      const p = {};
      for (const a of ACTIONS) p[a] = src[a] === true;
      if (p.create || p.edit || p.delete) p.view = true;
      p.all = m.owned ? src.all === true : true;
      out[ch][m.id] = p;
    }
  }
  return out;
}

function parse(user, modules) {
  try { return normalize(JSON.parse(user.permissions), modules); } catch { return defaultPermissions(modules); }
}

const channelSet = (channel) => (channel === 'mobile' ? 'mobile' : 'desktop');

// Permessi effettivi dell'utente sul canale ('server' | 'desktop' | 'mobile').
function effective(user, channel, modules) {
  if (!user) return null;
  const none = { view: false, create: false, edit: false, delete: false, all: false };
  if (user.role === 'admin') {
    return Object.fromEntries(modules.map((m) => [m.id, m.disabled ? none : { view: true, create: true, edit: true, delete: true, all: true }]));
  }
  const eff = parse(user, modules)[channelSet(channel)];
  for (const m of modules) if (m.disabled) eff[m.id] = none;
  return eff;
}

module.exports = { ACTIONS, CHANNELS, REQUIRED_AREAS, loadModules, defaultPermissions, normalize, effective };
