'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3-multiple-ciphers');

// Migrazioni incrementali: aggiungere nuove voci in coda, mai modificare quelle esistenti.
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    full_name TEXT NOT NULL,
    email TEXT,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','sales')),
    active INTEGER NOT NULL DEFAULT 1,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE companies (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    vat_number TEXT, tax_code TEXT,
    address TEXT, zip TEXT, city TEXT, province TEXT, country TEXT,
    email TEXT, phone TEXT, website TEXT, industry TEXT, notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE contacts (
    id INTEGER PRIMARY KEY,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    first_name TEXT NOT NULL, last_name TEXT NOT NULL,
    email TEXT, phone TEXT, job_title TEXT, notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE opportunities (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    amount REAL NOT NULL DEFAULT 0,
    stage TEXT NOT NULL CHECK (stage IN ('prospect','qualification','proposal','negotiation','won','lost')),
    probability INTEGER NOT NULL DEFAULT 10,
    expected_close TEXT, source TEXT, notes TEXT, lost_reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('quote','order','invoice')),
    number TEXT NOT NULL,
    year INTEGER NOT NULL, seq INTEGER NOT NULL,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    opportunity_id INTEGER REFERENCES opportunities(id) ON DELETE SET NULL,
    parent_id INTEGER REFERENCES documents(id),
    owner_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL,
    date TEXT NOT NULL, due_date TEXT,
    payment_terms TEXT, notes TEXT,
    subtotal REAL NOT NULL DEFAULT 0, vat_total REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (type, year, seq)
  );
  CREATE TABLE document_items (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    description TEXT NOT NULL,
    quantity REAL NOT NULL, unit_price REAL NOT NULL,
    discount REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL DEFAULT 22
  );
  CREATE TABLE shipments (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL, year INTEGER NOT NULL, seq INTEGER NOT NULL,
    order_id INTEGER NOT NULL REFERENCES documents(id),
    status TEXT NOT NULL CHECK (status IN ('prepared','shipped','delivered')),
    carrier TEXT, tracking_number TEXT, address TEXT,
    packages INTEGER, weight REAL,
    ship_date TEXT, delivered_date TEXT, notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (year, seq)
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    user_id INTEGER, action TEXT NOT NULL, entity TEXT, entity_id INTEGER,
    at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_opp_owner ON opportunities(owner_id);
  CREATE INDEX idx_opp_company ON opportunities(company_id);
  CREATE INDEX idx_contacts_company ON contacts(company_id);
  CREATE INDEX idx_docs_type ON documents(type, owner_id);
  CREATE INDEX idx_docs_parent ON documents(parent_id);
  CREATE INDEX idx_items_doc ON document_items(document_id);
  CREATE INDEX idx_ship_order ON shipments(order_id);
  `,
  // 2.0: permessi per utente, 2FA, dispositivi abbinati, segreti del server (certificato TLS).
  `
  ALTER TABLE users ADD COLUMN permissions TEXT;
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
  ALTER TABLE users ADD COLUMN recovery_codes TEXT;
  CREATE TABLE devices (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('desktop','mobile')),
    token_hash TEXT NOT NULL UNIQUE,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen TEXT
  );
  CREATE TABLE server_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 2.0 fase 2: sezioni del menu, causali documento definite dall'admin, campi personalizzati.
  // documents viene ricostruita per togliere il vincolo sui tre tipi fissi (eseguita con foreign_keys OFF).
  `
  CREATE TABLE sections (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    position INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO sections (id, name, position) VALUES (1, 'Documenti', 1);
  CREATE TABLE doc_types (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    plural TEXT NOT NULL,
    model TEXT NOT NULL CHECK (model IN ('quote','order','invoice')),
    prefix TEXT NOT NULL UNIQUE COLLATE NOCASE,
    direction TEXT NOT NULL DEFAULT 'sale' CHECK (direction IN ('sale','purchase')),
    section_id INTEGER NOT NULL REFERENCES sections(id),
    converts_to TEXT NOT NULL DEFAULT '[]',
    direct INTEGER NOT NULL DEFAULT 1,
    system INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO doc_types (code, name, plural, model, prefix, section_id, converts_to, direct, system, position) VALUES
    ('quote', 'Preventivo', 'Preventivi', 'quote', 'PRV', 1, '["order"]', 1, 1, 1),
    ('order', 'Ordine', 'Ordini', 'order', 'ORD', 1, '["invoice"]', 0, 1, 2),
    ('invoice', 'Fattura', 'Fatture', 'invoice', 'FT', 1, '[]', 0, 1, 3);
  CREATE TABLE custom_fields (
    id INTEGER PRIMARY KEY,
    entity TEXT NOT NULL CHECK (entity IN ('companies','contacts','opportunities','documents')),
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('text','number','date','select','bool')),
    options TEXT,
    required INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE companies ADD COLUMN custom TEXT;
  ALTER TABLE contacts ADD COLUMN custom TEXT;
  ALTER TABLE opportunities ADD COLUMN custom TEXT;
  CREATE TABLE documents_new (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL REFERENCES doc_types(code),
    number TEXT NOT NULL,
    year INTEGER NOT NULL, seq INTEGER NOT NULL,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    opportunity_id INTEGER REFERENCES opportunities(id) ON DELETE SET NULL,
    parent_id INTEGER REFERENCES documents(id),
    owner_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL,
    date TEXT NOT NULL, due_date TEXT,
    payment_terms TEXT, notes TEXT,
    subtotal REAL NOT NULL DEFAULT 0, vat_total REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    custom TEXT,
    UNIQUE (type, year, seq)
  );
  INSERT INTO documents_new (id, type, number, year, seq, company_id, opportunity_id, parent_id, owner_id, status, date, due_date,
    payment_terms, notes, subtotal, vat_total, total, created_at, updated_at)
    SELECT id, type, number, year, seq, company_id, opportunity_id, parent_id, owner_id, status, date, due_date,
    payment_terms, notes, subtotal, vat_total, total, created_at, updated_at FROM documents;
  DROP TABLE documents;
  ALTER TABLE documents_new RENAME TO documents;
  CREATE INDEX idx_docs_type ON documents(type, owner_id);
  CREATE INDEX idx_docs_parent ON documents(parent_id);
  `,
  // 2.0 fase 3 (ERP): articoli e movimenti di magazzino, effetti delle causali (magazzino, contabilità, FatturaPA),
  // fornitori, dati fiscali delle aziende, pagamenti. Sezione "Acquisti" con due causali di esempio.
  `
  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'pz',
    price REAL NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    vat_rate REAL NOT NULL DEFAULT 22,
    min_stock REAL NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE stock_moves (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id),
    quantity REAL NOT NULL,
    document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    reason TEXT,
    user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_moves_product ON stock_moves(product_id);
  CREATE INDEX idx_moves_doc ON stock_moves(document_id);
  ALTER TABLE document_items ADD COLUMN product_id INTEGER REFERENCES products(id);
  ALTER TABLE document_items ADD COLUMN vat_nature TEXT;
  ALTER TABLE doc_types ADD COLUMN stock_effect TEXT NOT NULL DEFAULT 'none' CHECK (stock_effect IN ('none','load','unload'));
  ALTER TABLE doc_types ADD COLUMN accounting INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE doc_types ADD COLUMN fpa_type TEXT;
  UPDATE doc_types SET stock_effect='unload', accounting=1, fpa_type='TD01' WHERE code='invoice';
  ALTER TABLE companies ADD COLUMN kind TEXT NOT NULL DEFAULT 'customer' CHECK (kind IN ('customer','supplier','both'));
  ALTER TABLE companies ADD COLUMN sdi_code TEXT;
  ALTER TABLE companies ADD COLUMN pec TEXT;
  ALTER TABLE documents ADD COLUMN paid_date TEXT;
  ALTER TABLE documents ADD COLUMN payment_method TEXT;
  INSERT OR IGNORE INTO sections (name, position) VALUES ('Acquisti', 2);
  INSERT OR IGNORE INTO doc_types (code, name, plural, model, prefix, direction, section_id, converts_to, direct, system, position, stock_effect, accounting) VALUES
    ('pur_order', 'Ordine fornitore', 'Ordini fornitore', 'order', 'OF', 'purchase', (SELECT id FROM sections WHERE name='Acquisti'), '["pur_invoice"]', 1, 0, 4, 'none', 0),
    ('pur_invoice', 'Fattura fornitore', 'Fatture fornitore', 'invoice', 'FF', 'purchase', (SELECT id FROM sections WHERE name='Acquisti'), '[]', 1, 0, 5, 'load', 1);
  UPDATE doc_types SET converts_to='[]' WHERE code='pur_order' AND NOT EXISTS (SELECT 1 FROM doc_types WHERE code='pur_invoice');
  `,
  // 2.0 fase 4 (postvendita): contratti di assistenza, matricole con garanzia, ticket (assistenza e resi RMA), interventi.
  `
  CREATE TABLE service_contracts (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    name TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    hours_included REAL,
    amount REAL NOT NULL DEFAULT 0,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE assets (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    product_id INTEGER REFERENCES products(id),
    serial TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL,
    sale_date TEXT,
    warranty_end TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL, year INTEGER NOT NULL, seq INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'support' CHECK (kind IN ('support','rma')),
    company_id INTEGER NOT NULL REFERENCES companies(id),
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    contract_id INTEGER REFERENCES service_contracts(id) ON DELETE SET NULL,
    subject TEXT NOT NULL,
    description TEXT,
    priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting','resolved','closed')),
    owner_id INTEGER NOT NULL REFERENCES users(id),
    product_id INTEGER REFERENCES products(id),
    quantity REAL,
    received_at TEXT,
    resolution TEXT,
    closed_at TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (year, seq)
  );
  CREATE TABLE interventions (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    date TEXT NOT NULL,
    hours REAL NOT NULL,
    description TEXT NOT NULL,
    billable INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  ALTER TABLE stock_moves ADD COLUMN ticket_id INTEGER REFERENCES tickets(id);
  CREATE INDEX idx_tickets_owner ON tickets(owner_id, status);
  CREATE INDEX idx_tickets_company ON tickets(company_id);
  CREATE INDEX idx_assets_company ON assets(company_id);
  CREATE INDEX idx_interv_ticket ON interventions(ticket_id);
  `,
  // 2.1 blocco A: anagrafica unica articoli e servizi. Solo i 'stock' muovono il magazzino; gli esistenti restano 'stock'.
  `
  ALTER TABLE products ADD COLUMN kind TEXT NOT NULL DEFAULT 'stock' CHECK (kind IN ('stock','sale','service'));
  ALTER TABLE products ADD COLUMN barcode TEXT;
  ALTER TABLE products ADD COLUMN category TEXT;
  CREATE UNIQUE INDEX idx_products_barcode ON products(barcode) WHERE barcode IS NOT NULL;
  `,
  // 2.1 blocco D: campi dei documenti legati a una singola causale (NULL = tutte le causali).
  `
  ALTER TABLE custom_fields ADD COLUMN doc_type TEXT REFERENCES doc_types(code) ON DELETE CASCADE;
  `,
  // 2.1 blocco E: righe delle opportunità (articoli, articoli di vendita, servizi), copiate nel documento creato.
  `
  CREATE TABLE opportunity_items (
    id INTEGER PRIMARY KEY,
    opportunity_id INTEGER NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    product_id INTEGER REFERENCES products(id),
    description TEXT NOT NULL,
    quantity REAL NOT NULL, unit_price REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL,
    vat_nature TEXT
  );
  CREATE INDEX idx_opp_items ON opportunity_items(opportunity_id);
  `,
  // 2.1 blocco C: più magazzini (giacenza per magazzino) e terminale di magazzino sul telefono.
  // warehouse_id senza REFERENCES: SQLite non consente chiavi esterne con default non nullo in ADD COLUMN (controllo nel codice).
  `
  CREATE TABLE warehouses (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    active INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO warehouses (id, name, position) VALUES (1, 'Magazzino principale', 1);
  ALTER TABLE stock_moves ADD COLUMN warehouse_id INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE documents ADD COLUMN warehouse_id INTEGER;
  CREATE INDEX idx_moves_warehouse ON stock_moves(product_id, warehouse_id);
  `,
  // 2.1 blocco K: punti cassa, turni, scontrini (documenti commerciali emessi dal registratore telematico).
  `
  CREATE TABLE cash_registers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    warehouse_id INTEGER NOT NULL DEFAULT 1 REFERENCES warehouses(id),
    rt_kind TEXT NOT NULL DEFAULT 'none',
    rt_host TEXT, rt_devid TEXT, rt_departments TEXT,
    pos_kind TEXT NOT NULL DEFAULT 'manual',
    sumup_reader TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );
  INSERT INTO cash_registers (id, name) VALUES (1, 'Cassa 1');
  CREATE TABLE cash_shifts (
    id INTEGER PRIMARY KEY,
    register_id INTEGER NOT NULL REFERENCES cash_registers(id),
    opened_by INTEGER REFERENCES users(id),
    opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    opening_float REAL NOT NULL DEFAULT 0,
    closed_by INTEGER REFERENCES users(id),
    closed_at TEXT,
    counted_cash REAL,
    z_number TEXT, rt_message TEXT
  );
  CREATE UNIQUE INDEX idx_shift_open ON cash_shifts(register_id) WHERE closed_at IS NULL;
  CREATE TABLE receipts (
    id INTEGER PRIMARY KEY,
    register_id INTEGER NOT NULL REFERENCES cash_registers(id),
    shift_id INTEGER NOT NULL REFERENCES cash_shifts(id),
    year INTEGER NOT NULL, seq INTEGER NOT NULL,
    user_id INTEGER REFERENCES users(id),
    gross REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'issued',
    rt_number TEXT, rt_message TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (register_id, year, seq)
  );
  CREATE TABLE receipt_items (
    id INTEGER PRIMARY KEY,
    receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    product_id INTEGER REFERENCES products(id),
    description TEXT NOT NULL,
    quantity REAL NOT NULL, unit_price REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL
  );
  CREATE TABLE receipt_payments (
    id INTEGER PRIMARY KEY,
    receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    method TEXT NOT NULL, amount REAL NOT NULL, reference TEXT
  );
  ALTER TABLE stock_moves ADD COLUMN receipt_id INTEGER;
  `,
  // 2.1 blocco J: invio allo SdI tramite intermediario (stato sul documento) e fatture passive ricevute.
  `
  ALTER TABLE documents ADD COLUMN sdi_status TEXT;
  ALTER TABLE documents ADD COLUMN sdi_ref TEXT;
  ALTER TABLE documents ADD COLUMN sdi_sent_at TEXT;
  ALTER TABLE documents ADD COLUMN sdi_message TEXT;
  CREATE TABLE sdi_inbox (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL,
    ref TEXT NOT NULL,
    filename TEXT, sender_name TEXT, sender_vat TEXT, number TEXT, date TEXT,
    xml TEXT,
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (provider, ref)
  );
  `,
  // 2.1 correzioni: ubicazioni a livelli nei magazzini, allegati dei documenti, foto firmate degli interventi,
  // operazioni inviate dall'app (anche offline) registrate una sola volta.
  `
  CREATE TABLE locations (
    id INTEGER PRIMARY KEY,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    parent_id INTEGER REFERENCES locations(id),
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE UNIQUE INDEX idx_locations_name ON locations(warehouse_id, COALESCE(parent_id, 0), name COLLATE NOCASE);
  CREATE TABLE product_locations (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    location_id INTEGER NOT NULL REFERENCES locations(id),
    PRIMARY KEY (product_id, warehouse_id)
  );
  ALTER TABLE doc_types ADD COLUMN attachments INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    data BLOB NOT NULL,
    user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_attachments_doc ON attachments(document_id);
  CREATE TABLE intervention_photos (
    id INTEGER PRIMARY KEY,
    intervention_id INTEGER NOT NULL REFERENCES interventions(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    data BLOB NOT NULL,
    sha256 TEXT NOT NULL,
    meta TEXT NOT NULL,
    signature TEXT NOT NULL,
    received_at TEXT NOT NULL
  );
  CREATE INDEX idx_photos_intervention ON intervention_photos(intervention_id);
  CREATE TABLE sync_ops (
    uuid TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    method TEXT NOT NULL,
    result TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  `,
  // 14 — Funzioni estese: chiavi API, registro chiamate, webhook con coda di consegna, modelli di report PDF.
  `
  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    key_hash TEXT NOT NULL,
    scopes TEXT NOT NULL DEFAULT '{}',
    ip_allow TEXT,
    rate_limit INTEGER NOT NULL DEFAULT 120,
    expires_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TEXT
  );
  CREATE TABLE api_log (
    id INTEGER PRIMARY KEY,
    key_id INTEGER REFERENCES api_keys(id) ON DELETE CASCADE,
    method TEXT NOT NULL,
    route TEXT NOT NULL,
    status INTEGER NOT NULL,
    ip TEXT,
    ms INTEGER,
    at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_api_log_key ON api_log(key_id);
  CREATE TABLE webhooks (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE webhook_deliveries (
    id INTEGER PRIMARY KEY,
    webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL DEFAULT 0,
    response_code INTEGER,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    delivered_at TEXT
  );
  CREATE INDEX idx_deliveries_status ON webhook_deliveries(status, next_at);
  CREATE TABLE report_templates (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    area TEXT NOT NULL,
    layout TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_reports_area ON report_templates(area);
  `,
];

// Database esterno (PostgreSQL, MySQL/MariaDB, SQL Server): file database.json nella cartella dati, con la
// password cifrata con la chiave del database. Nei test LIBRECRM_TEST_DB sostituisce i database in memoria.
const DB_CONFIG = 'database.json';
function externalConfig(file, key) {
  if (file === ':memory:') return process.env.LIBRECRM_TEST_DB ? { cfg: { url: process.env.LIBRECRM_TEST_DB }, isolate: true } : null;
  if (process.env.LIBRECRM_DB_URL) return { cfg: { url: process.env.LIBRECRM_DB_URL }, isolate: false }; // Linux/Docker
  const f = path.join(path.dirname(file), DB_CONFIG);
  if (!fs.existsSync(f)) return null;
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!cfg.engine || cfg.engine === 'sqlite') return null;
  if (!key) throw new Error('Chiave del database errata o file danneggiato');
  return { cfg: { ...cfg, password: cfg.password ? openSecret(cfg.password, key) : '' }, isolate: false };
}

// AES-256-GCM con la chiave del database (la stessa protetta da DPAPI / chiave di recupero).
function sealSecret(text, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function openSecret(s, key) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
    d.setAuthTag(Buffer.from(s.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8');
  } catch { throw new Error('Chiave del database errata o file danneggiato'); }
}

// key: Buffer di 32 byte (database cifrato SQLCipher, AES-256) oppure null (solo test in memoria).
function openDatabase(file, key = null) {
  const ext = externalConfig(file, key);
  if (ext) return require('./dbx').openExternal(ext.cfg, { isolate: ext.isolate });
  return openSqlite(file, key);
}

// upTo: numero di migrazioni da applicare (il database di riferimento per gli schemi esterni).
function openSqlite(file, key = null, upTo = MIGRATIONS.length) {
  const db = new Database(file);
  if (key) {
    db.pragma("cipher='sqlcipher'");
    db.pragma(`key="x'${key.toString('hex')}'"`);
  }
  try {
    db.prepare('SELECT COUNT(*) FROM sqlite_master').get(); // con una chiave sbagliata fallisce qui
  } catch (e) {
    db.close();
    if (/not a database/i.test(e.message)) throw new Error('Chiave del database errata o file danneggiato');
    throw e;
  }
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  // Migrazioni con le chiavi esterne disattivate (necessario per ricostruire tabelle), poi verifica d'integrità.
  db.pragma('foreign_keys = OFF');
  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < upTo; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      if (db.pragma('foreign_key_check').length) throw new Error(`Migrazione ${v + 1}: riferimenti non validi`);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  db.pragma('foreign_keys = ON');
  return db;
}

// Copia coerente e cifrata con la stessa chiave (l'API backup di SQLite non supporta i database cifrati).
function copyDatabase(db, file) {
  db.prepare('VACUUM INTO ?').run(file);
}

module.exports = { openDatabase, openSqlite, copyDatabase, MIGRATIONS, DB_CONFIG, sealSecret, openSecret };
