'use strict';
// Postvendita: ticket di assistenza e resi (RMA), interventi dei tecnici, matricole con garanzia, contratti di assistenza.
const v = require('../validate');

const crypto = require('crypto');

const STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed'];
const PHOTO_MAX = 6 * 1024 * 1024;
const CLOCK_WARN_S = 120; // differenza tra ora del telefono e ora GPS oltre la quale la foto riporta un avviso
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const today = () => new Date().toLocaleDateString('sv-SE');

module.exports = function aftersalesServices(db, log) {
  const getTicket = db.prepare('SELECT * FROM tickets WHERE id=?');
  const hoursUsed = db.prepare(`SELECT COALESCE(SUM(i.hours),0) h FROM interventions i JOIN tickets t ON t.id=i.ticket_id
    WHERE t.contract_id=? AND i.date BETWEEN ? AND ?`);
  const contractInfo = (c) => c && { ...c, hours_used: hoursUsed.get(c.id, c.start_date, c.end_date).h, active: c.start_date <= today() && c.end_date >= today() };
  const assetInfo = (a) => a && { ...a, in_warranty: !!a.warranty_end && a.warranty_end >= today() };

  // Ticket visibili: i propri (assegnati) oppure tutti, secondo il permesso "all" del modulo.
  function visibleTicket(ctx, id) {
    ctx.need('tickets', 'view');
    const t = getTicket.get(v.id(id, 'Ticket'));
    if (!t || (!ctx.all('tickets') && t.owner_id !== ctx.user.id)) v.fail('Ticket non trovato');
    return t;
  }
  function editableTicket(ctx, id) {
    const t = visibleTicket(ctx, id);
    ctx.need('tickets', 'edit');
    if (t.status === 'closed') v.fail('Il ticket è chiuso: riaprilo per modificarlo');
    return t;
  }
  const belongs = (table, id, companyId, label) => {
    if (!id) return null;
    const r = db.prepare(`SELECT company_id FROM ${table} WHERE id=?`).get(id) || v.fail(`${label} non trovato`);
    if (r.company_id != null && r.company_id !== companyId) v.fail(`${label}: appartiene a un'altra azienda`);
    return id;
  };
  const companyExists = (id) => db.prepare('SELECT 1 FROM companies WHERE id=?').get(id) || v.fail('Azienda non trovata');

  // Foto certificate: il server firma (Ed25519) l'impronta SHA-256 della foto insieme ai dati del telefono, del GPS
  // e all'ora in cui l'ha ricevuta. La chiave privata resta nel database cifrato (server_secrets).
  function photoKey() {
    let pem = db.prepare("SELECT value FROM server_secrets WHERE key='photo_sign_key'").get()?.value;
    if (!pem) {
      pem = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
      db.prepare("INSERT INTO server_secrets (key, value) VALUES ('photo_sign_key', ?)").run(pem);
    }
    const priv = crypto.createPrivateKey(pem);
    const pub = crypto.createPublicKey(priv);
    return { priv, pub, fingerprint: crypto.createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16) };
  }
  const photosOf = db.prepare('SELECT id, meta FROM intervention_photos WHERE intervention_id=? ORDER BY id');
  const isoOrNull = (x, label) => {
    if (x == null || x === '') return null;
    const d = new Date(typeof x === 'number' ? x : String(x));
    if (Number.isNaN(d.getTime())) v.fail(`${label}: data non valida`);
    return d.toISOString();
  };
  const num = (x, label, min, max) => (x == null || x === '' ? null : v.number(x, label, { min, max }));
  function photoMeta(ctx, p, t, interventionId, sha256) {
    const g = p.gps && typeof p.gps === 'object' ? p.gps : null;
    const dv = p.device && typeof p.device === 'object' ? p.device : {};
    const gps = g && g.lat != null ? {
      lat: num(g.lat, 'Latitudine', -90, 90), lon: num(g.lon, 'Longitudine', -180, 180),
      accuracy: num(g.accuracy, 'Precisione GPS', 0, 1e6), altitude: num(g.altitude, 'Altitudine', -1e4, 1e5),
      time: isoOrNull(g.time, 'Ora GPS'), provider: v.text(g.provider, 'Sorgente posizione', { max: 20 }), mock: g.mock === true,
    } : null;
    const takenAt = isoOrNull(p.taken_at, 'Ora dello scatto');
    const skew = gps?.time && takenAt ? Math.round((Date.parse(takenAt) - Date.parse(gps.time)) / 1000) : null;
    return {
      v: 1, sha256, ticket: t.number, ticket_id: t.id, intervention_id: interventionId,
      user: ctx.user.full_name, user_id: ctx.user.id,
      received_at: new Date().toISOString(), offline: p.offline === true, taken_at: takenAt, clock_skew_s: skew,
      clock_warning: skew != null && Math.abs(skew) > CLOCK_WARN_S,
      gps,
      device: {
        id: v.text(dv.id, 'ID dispositivo', { max: 64 }), manufacturer: v.text(dv.manufacturer, 'Produttore', { max: 60 }),
        model: v.text(dv.model, 'Modello', { max: 60 }), os: v.text(dv.os, 'Sistema operativo', { max: 40 }),
        app: v.text(dv.app, 'Versione app', { max: 20 }), ips: Array.isArray(dv.ips) ? dv.ips.slice(0, 6).map((x) => v.text(x, 'IP', { max: 45 })) : [],
      },
      remote_ip: ctx.ip || null,
    };
  }
  const photoValid = (row, pub) => crypto.createHash('sha256').update(row.data).digest('hex') === row.sha256
    && JSON.parse(row.meta).sha256 === row.sha256
    && crypto.verify(null, Buffer.from(row.meta), pub, Buffer.from(row.signature, 'base64'));
  // Intervento indicato direttamente o con il codice dell'operazione registrata dall'app (anche offline).
  function interventionRef(ctx, p) {
    if (p.intervention_id) return v.id(p.intervention_id, 'Intervento');
    const op = db.prepare("SELECT result FROM sync_ops WHERE uuid=? AND user_id=? AND method='interventions.save'").get(String(p.intervention_ref || ''), ctx.user.id);
    return (op && JSON.parse(op.result).id) || v.fail('Intervento non trovato');
  }

  return {
    // ---------- Ticket ----------
    'tickets.list': { perm: 'tickets.view', fn: (ctx) => db.prepare(`SELECT t.*, c.name company_name, u.full_name owner_name, a.serial,
        (SELECT COALESCE(SUM(hours),0) FROM interventions WHERE ticket_id=t.id) hours
      FROM tickets t JOIN companies c ON c.id=t.company_id JOIN users u ON u.id=t.owner_id LEFT JOIN assets a ON a.id=t.asset_id
      WHERE (?=1 OR t.owner_id=?) ORDER BY t.status IN ('resolved','closed'), CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.id DESC`)
      .all(ctx.all('tickets') ? 1 : 0, ctx.user.id) },

    'tickets.get': { perm: 'tickets.view', fn: (ctx, p) => {
      const t = visibleTicket(ctx, p.id);
      return {
        ...t,
        company: db.prepare('SELECT id, name, phone, email, address, city FROM companies WHERE id=?').get(t.company_id),
        contact: t.contact_id ? db.prepare('SELECT id, first_name, last_name, phone, email FROM contacts WHERE id=?').get(t.contact_id) : null,
        asset: assetInfo(t.asset_id ? db.prepare('SELECT a.*, p.code product_code FROM assets a LEFT JOIN products p ON p.id=a.product_id WHERE a.id=?').get(t.asset_id) : null),
        contract: contractInfo(t.contract_id ? db.prepare('SELECT * FROM service_contracts WHERE id=?').get(t.contract_id) : null),
        product: t.product_id ? db.prepare('SELECT id, code, name, unit FROM products WHERE id=?').get(t.product_id) : null,
        owner_name: db.prepare('SELECT full_name FROM users WHERE id=?').get(t.owner_id).full_name,
        interventions: db.prepare(`SELECT i.*, u.full_name user_name FROM interventions i JOIN users u ON u.id=i.user_id
          WHERE i.ticket_id=? ORDER BY i.date DESC, i.id DESC`).all(t.id)
          .map((i) => ({ ...i, photos: photosOf.all(i.id).map((ph) => ({ id: ph.id, ...JSON.parse(ph.meta) })) })),
      };
    } },

    'tickets.save': { perm: 'dynamic', fn: (ctx, p) => {
      const old = p.id ? editableTicket(ctx, p.id) : null;
      if (!old) ctx.need('tickets', 'create');
      const company_id = v.id(p.company_id, 'Cliente');
      companyExists(company_id);
      const kind = v.oneOf(p.kind || 'support', 'Tipo', ['support', 'rma']);
      const f = {
        kind, company_id,
        contact_id: belongs('contacts', v.id(p.contact_id, 'Contatto', { required: false }), company_id, 'Contatto'),
        asset_id: belongs('assets', v.id(p.asset_id, 'Matricola', { required: false }), company_id, 'Matricola'),
        contract_id: belongs('service_contracts', v.id(p.contract_id, 'Contratto', { required: false }), company_id, 'Contratto'),
        subject: v.text(p.subject, 'Oggetto', { required: true, max: 200 }),
        description: v.text(p.description, 'Descrizione', { max: 5000 }),
        priority: v.oneOf(p.priority || 'normal', 'Priorità', PRIORITIES),
        owner_id: v.id(p.owner_id, 'Assegnato a', { required: false }) || old?.owner_id || ctx.user.id,
        product_id: kind === 'rma' ? v.id(p.product_id, 'Articolo reso', { required: false }) : null,
        quantity: null,
      };
      if (f.owner_id !== (old ? old.owner_id : ctx.user.id) && !ctx.all('tickets')) v.fail('Non hai i permessi per assegnare il ticket a un altro utente');
      if (!db.prepare('SELECT 1 FROM users WHERE id=? AND active=1').get(f.owner_id)) v.fail('Utente assegnatario non valido');
      if (f.product_id) {
        if (!db.prepare('SELECT 1 FROM products WHERE id=?').get(f.product_id)) v.fail('Articolo non trovato');
        f.quantity = v.number(p.quantity, 'Quantità resa', { required: true, min: 0.0001, max: 1e9 });
      }
      if (old?.received_at && (f.kind !== old.kind || f.product_id !== old.product_id || f.quantity !== old.quantity)) {
        v.fail('Merce già rientrata a magazzino: articolo e quantità del reso non si cambiano');
      }
      const cols = Object.keys(f);
      if (old) {
        db.prepare(`UPDATE tickets SET ${cols.map((c) => c + '=?').join(', ')}, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...Object.values(f), old.id);
        log(ctx.user.id, 'update', 'ticket', old.id);
        return { id: old.id };
      }
      const year = new Date().getFullYear();
      const id = db.transaction(() => {
        const seq = db.prepare('SELECT COALESCE(MAX(seq),0)+1 n FROM tickets WHERE year=?').get(year).n;
        return Number(db.prepare(`INSERT INTO tickets (number, year, seq, created_by, ${cols.join(', ')}) VALUES (?,?,?,?,${cols.map(() => '?').join(',')})`)
          .run(`${kind === 'rma' ? 'RMA' : 'TK'}-${year}/${String(seq).padStart(4, '0')}`, year, seq, ctx.user.id, ...Object.values(f)).lastInsertRowid);
      })();
      log(ctx.user.id, 'create', 'ticket', id);
      return { id };
    } },

    // Risolto/chiuso: data di chiusura ed eventuale soluzione. Riaprendo, la data si azzera.
    'tickets.setStatus': { perm: 'tickets.edit', fn: (ctx, p) => {
      const t = visibleTicket(ctx, p.id);
      const status = v.oneOf(p.status, 'Stato', STATUSES);
      const done = ['resolved', 'closed'].includes(status);
      const resolution = p.resolution === undefined ? t.resolution : v.text(p.resolution, 'Soluzione', { max: 5000 });
      db.prepare('UPDATE tickets SET status=?, resolution=?, closed_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(status, resolution, done ? (t.closed_at || today()) : null, t.id);
      log(ctx.user.id, 'status_' + status, 'ticket', t.id);
      return true;
    } },

    // Reso (RMA): la merce rientra in magazzino una sola volta, con un movimento di carico legato al ticket.
    'tickets.receive': { perm: 'tickets.edit', fn: (ctx, p) => {
      const t = editableTicket(ctx, p.id);
      if (t.kind !== 'rma' || !t.product_id) v.fail('Il ticket non è un reso con articolo');
      if (t.received_at) v.fail('Merce già rientrata');
      if (db.prepare('SELECT kind FROM products WHERE id=?').get(t.product_id).kind !== 'stock') v.fail('Solo gli articoli di magazzino possono rientrare a magazzino');
      db.transaction(() => {
        db.prepare('INSERT INTO stock_moves (product_id, quantity, ticket_id, date, reason, user_id) VALUES (?,?,?,?,?,?)')
          .run(t.product_id, t.quantity, t.id, today(), `Reso ${t.number}`, ctx.user.id);
        db.prepare("UPDATE tickets SET received_at=?, status=CASE WHEN status='open' THEN 'in_progress' ELSE status END, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(today(), t.id);
      })();
      log(ctx.user.id, 'receive', 'ticket', t.id);
      return true;
    } },

    'tickets.delete': { perm: 'tickets.delete', fn: (ctx, p) => {
      const t = visibleTicket(ctx, p.id);
      if (db.prepare('SELECT 1 FROM interventions WHERE ticket_id=?').get(t.id)) v.fail('Impossibile eliminare: il ticket ha interventi registrati');
      if (t.received_at) v.fail('Impossibile eliminare: la merce del reso è già rientrata');
      db.prepare('DELETE FROM tickets WHERE id=?').run(t.id);
      log(ctx.user.id, 'delete', 'ticket', t.id);
      return true;
    } },

    // Utenti a cui si può assegnare un ticket (solo con il permesso "tutti"; altrimenti si assegna a sé stessi).
    'tickets.assignees': { perm: 'tickets.view', fn: (ctx) => (ctx.all('tickets')
      ? db.prepare('SELECT id, full_name FROM users WHERE active=1 ORDER BY full_name').all()
      : [{ id: ctx.user.id, full_name: ctx.user.full_name }]) },

    // ---------- Interventi (ore di lavoro su un ticket) ----------
    'interventions.save': { perm: 'tickets.edit', fn: (ctx, p) => {
      const old = p.id ? (db.prepare('SELECT * FROM interventions WHERE id=?').get(v.id(p.id, 'Intervento')) || v.fail('Intervento non trovato')) : null;
      const t = editableTicket(ctx, old ? old.ticket_id : p.ticket_id);
      if (old && old.user_id !== ctx.user.id && !ctx.all('tickets')) v.fail('Puoi modificare solo i tuoi interventi');
      const f = [
        v.date(p.date, 'Data', { required: true }),
        v.number(p.hours, 'Ore', { required: true, min: 0.05, max: 24 }),
        v.text(p.description, 'Descrizione intervento', { required: true, max: 5000 }),
        p.billable ? 1 : 0,
      ];
      if (old) {
        db.prepare('UPDATE interventions SET date=?, hours=?, description=?, billable=? WHERE id=?').run(...f, old.id);
        log(ctx.user.id, 'update', 'intervention', old.id);
        return { id: old.id };
      }
      const id = Number(db.prepare('INSERT INTO interventions (date, hours, description, billable, ticket_id, user_id) VALUES (?,?,?,?,?,?)').run(...f, t.id, ctx.user.id).lastInsertRowid);
      if (t.status === 'open') db.prepare("UPDATE tickets SET status='in_progress', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(t.id);
      log(ctx.user.id, 'create', 'intervention', id);
      return { id };
    } },

    'interventions.delete': { perm: 'tickets.edit', fn: (ctx, p) => {
      const i = db.prepare('SELECT * FROM interventions WHERE id=?').get(v.id(p.id, 'Intervento')) || v.fail('Intervento non trovato');
      editableTicket(ctx, i.ticket_id);
      if (i.user_id !== ctx.user.id && !ctx.all('tickets')) v.fail('Puoi eliminare solo i tuoi interventi');
      if (photosOf.get(i.id)) v.fail("L'intervento ha foto certificate: non si può eliminare");
      db.prepare('DELETE FROM interventions WHERE id=?').run(i.id);
      log(ctx.user.id, 'delete', 'intervention', i.id);
      return true;
    } },

    // Foto certificata di un intervento (dall'app Android): JPEG, dati del telefono e del GPS, firma del server.
    'interventions.addPhoto': { perm: 'tickets.edit', fn: (ctx, p) => {
      const iid = interventionRef(ctx, p);
      const i = db.prepare('SELECT * FROM interventions WHERE id=?').get(iid) || v.fail('Intervento non trovato');
      const t = editableTicket(ctx, i.ticket_id);
      if (i.user_id !== ctx.user.id && !ctx.all('tickets')) v.fail('Puoi aggiungere foto solo ai tuoi interventi');
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof p.image === 'string' ? p.image : '');
      if (!m) v.fail('Foto non valida: serve un\'immagine JPEG');
      const data = Buffer.from(m[1], 'base64');
      if (data.length > PHOTO_MAX) v.fail('Foto troppo grande');
      if (!data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) v.fail('Il file non è un\'immagine JPEG');
      if (db.prepare('SELECT COUNT(*) n FROM intervention_photos WHERE intervention_id=?').get(i.id).n >= 30) v.fail('Massimo 30 foto per intervento');
      const sha256 = crypto.createHash('sha256').update(data).digest('hex');
      const key = photoKey();
      const meta = JSON.stringify({ ...photoMeta(ctx, p, t, i.id, sha256), key: key.fingerprint });
      const signature = crypto.sign(null, Buffer.from(meta), key.priv).toString('base64');
      const id = Number(db.prepare('INSERT INTO intervention_photos (intervention_id, user_id, data, sha256, meta, signature, received_at) VALUES (?,?,?,?,?,?,?)')
        .run(i.id, ctx.user.id, data, sha256, meta, signature, JSON.parse(meta).received_at).lastInsertRowid);
      log(ctx.user.id, 'photo', 'intervention', i.id);
      return { id, sha256 };
    } },

    // Foto con dati e verifica: impronta della foto e firma del server ricontrollate a ogni apertura.
    'interventions.photo': { perm: 'tickets.view', fn: (ctx, p) => {
      const row = db.prepare('SELECT * FROM intervention_photos WHERE id=?').get(v.id(p.id, 'Foto')) || v.fail('Foto non trovata');
      const i = db.prepare('SELECT ticket_id FROM interventions WHERE id=?').get(row.intervention_id);
      visibleTicket(ctx, i.ticket_id);
      const key = photoKey();
      return { id: row.id, meta: JSON.parse(row.meta), signature: row.signature, valid: photoValid(row, key.pub), key: key.fingerprint,
        image: `data:image/jpeg;base64,${row.data.toString('base64')}` };
    } },

    // ---------- Matricole e garanzie ----------
    'assets.list': { perm: 'assets.view', fn: () => db.prepare(`SELECT a.*, c.name company_name, p.code product_code,
        (SELECT COUNT(*) FROM tickets WHERE asset_id=a.id) tickets_count
      FROM assets a JOIN companies c ON c.id=a.company_id LEFT JOIN products p ON p.id=a.product_id ORDER BY a.id DESC`).all().map(assetInfo) },

    'assets.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('assets', p.id ? 'edit' : 'create');
      const f = {
        company_id: v.id(p.company_id, 'Cliente'),
        product_id: v.id(p.product_id, 'Articolo', { required: false }),
        serial: v.text(p.serial, 'Matricola', { required: true, max: 100 }),
        description: v.text(p.description, 'Descrizione', { required: true, max: 200 }),
        sale_date: v.date(p.sale_date, 'Data di vendita'),
        warranty_end: v.date(p.warranty_end, 'Fine garanzia'),
        notes: v.text(p.notes, 'Note', { max: 2000 }),
      };
      companyExists(f.company_id);
      if (f.product_id && !db.prepare('SELECT 1 FROM products WHERE id=?').get(f.product_id)) v.fail('Articolo non trovato');
      if (f.sale_date && f.warranty_end && f.warranty_end < f.sale_date) v.fail('La garanzia non può finire prima della vendita');
      if (db.prepare('SELECT 1 FROM assets WHERE serial=? AND id<>?').get(f.serial, p.id || 0)) v.fail('Matricola già registrata');
      const cols = Object.keys(f);
      if (p.id) {
        const id = v.id(p.id, 'Matricola');
        if (!db.prepare(`UPDATE assets SET ${cols.map((c) => c + '=?').join(', ')} WHERE id=?`).run(...Object.values(f), id).changes) v.fail('Matricola non trovata');
        log(ctx.user.id, 'update', 'asset', id);
        return { id };
      }
      const id = Number(db.prepare(`INSERT INTO assets (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(f)).lastInsertRowid);
      log(ctx.user.id, 'create', 'asset', id);
      return { id };
    } },

    'assets.delete': { perm: 'assets.delete', fn: (ctx, p) => {
      const id = v.id(p.id, 'Matricola');
      if (db.prepare('SELECT 1 FROM tickets WHERE asset_id=?').get(id)) v.fail('Impossibile eliminare: la matricola ha ticket collegati');
      db.prepare('DELETE FROM assets WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'asset', id);
      return true;
    } },

    // ---------- Contratti di assistenza ----------
    'contracts.list': { perm: 'contracts.view', fn: () => db.prepare(`SELECT s.*, c.name company_name FROM service_contracts s
      JOIN companies c ON c.id=s.company_id ORDER BY s.end_date DESC, s.id DESC`).all().map(contractInfo) },

    'contracts.save': { perm: 'dynamic', fn: (ctx, p) => {
      ctx.need('contracts', p.id ? 'edit' : 'create');
      const f = {
        company_id: v.id(p.company_id, 'Cliente'),
        name: v.text(p.name, 'Nome del contratto', { required: true, max: 200 }),
        start_date: v.date(p.start_date, 'Inizio', { required: true }),
        end_date: v.date(p.end_date, 'Fine', { required: true }),
        hours_included: v.number(p.hours_included, 'Ore incluse', { min: 0, max: 100000 }),
        amount: v.number(p.amount, 'Importo', { min: 0, max: 1e12 }) || 0,
        notes: v.text(p.notes, 'Note', { max: 2000 }),
      };
      companyExists(f.company_id);
      if (f.end_date < f.start_date) v.fail('La fine del contratto è precedente all\'inizio');
      const cols = Object.keys(f);
      if (p.id) {
        const id = v.id(p.id, 'Contratto');
        const old = db.prepare('SELECT company_id FROM service_contracts WHERE id=?').get(id) || v.fail('Contratto non trovato');
        if (old.company_id !== f.company_id && db.prepare('SELECT 1 FROM tickets WHERE contract_id=?').get(id)) v.fail('Il contratto ha ticket collegati: il cliente non si cambia');
        db.prepare(`UPDATE service_contracts SET ${cols.map((c) => c + '=?').join(', ')} WHERE id=?`).run(...Object.values(f), id);
        log(ctx.user.id, 'update', 'contract', id);
        return { id };
      }
      const id = Number(db.prepare(`INSERT INTO service_contracts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(f)).lastInsertRowid);
      log(ctx.user.id, 'create', 'contract', id);
      return { id };
    } },

    'contracts.delete': { perm: 'contracts.delete', fn: (ctx, p) => {
      const id = v.id(p.id, 'Contratto');
      if (db.prepare('SELECT 1 FROM tickets WHERE contract_id=?').get(id)) v.fail('Impossibile eliminare: il contratto ha ticket collegati');
      db.prepare('DELETE FROM service_contracts WHERE id=?').run(id);
      log(ctx.user.id, 'delete', 'contract', id);
      return true;
    } },
  };
};
