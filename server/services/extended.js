'use strict';
// Funzioni estese (solo amministratore, dalla finestra del server): aree del programma attivabili/disattivabili,
// chiavi delle API REST, webhook in uscita.
const crypto = require('crypto');
const v = require('../validate');
const perms = require('../permissions');
const webhooks = require('../webhooks');
const { newKey } = require('../restapi');
const reports = require('../../electron/reports');

const publicKey = (k) => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: JSON.parse(k.scopes || '{}'), ip_allow: k.ip_allow || '', rate_limit: k.rate_limit,
  expires_at: k.expires_at, active: !!k.active, created_at: k.created_at, last_used_at: k.last_used_at, calls: k.calls || 0 });
const publicHook = (h) => ({ id: h.id, name: h.name, url: h.url, events: JSON.parse(h.events || '[]'), active: !!h.active, created_at: h.created_at, pending: h.pending || 0, failed: h.failed || 0 });

module.exports = function extendedServices(db, log, describe) {
  const keyFields = (p) => {
    const name = v.text(p.name, 'Nome', { required: true, max: 100 });
    const scopes = perms.normalize({ desktop: p.scopes || {}, mobile: {} }, perms.loadModules(db)).desktop;
    const ip = v.text(p.ip_allow, 'IP ammessi', { max: 500 }) || null;
    if (ip && !ip.split(/[\s,;]+/).filter(Boolean).every((x) => /^[0-9a-fA-F:.]+(\/\d{1,2})?$/.test(x))) v.fail('IP ammessi: indirizzi o reti (es. 192.168.1.0/24) separati da virgola');
    const rate = v.number(p.rate_limit ?? 120, 'Richieste al minuto', { required: true, min: 1, max: 10000, int: true });
    const exp = v.date(p.expires_at, 'Scadenza') || null;
    return { name, scopes: JSON.stringify(scopes), ip, rate, exp };
  };
  const hookFields = (p) => {
    const name = v.text(p.name, 'Nome', { required: true, max: 100 });
    const url = v.text(p.url, 'Indirizzo', { required: true, max: 1000 });
    let u;
    try { u = new URL(url); } catch { v.fail('Indirizzo non valido'); }
    if (!['https:', 'http:'].includes(u.protocol)) v.fail('L\'indirizzo deve iniziare con https:// (o http:// in rete locale)');
    const all = webhooks.eventList(describe);
    if (!Array.isArray(p.events) || !p.events.length) v.fail('Scegli almeno un evento');
    for (const e of p.events) if (e !== '*' && !all.includes(e)) v.fail(`Evento sconosciuto: ${e}`);
    return { name, url, events: JSON.stringify([...new Set(p.events)]) };
  };

  return {
    // ---------- Aree ----------
    'areas.list': { admin: true, fn: () => perms.loadModules(db).map((m) => ({ id: m.id, label: m.label, disabled: m.disabled, required: perms.REQUIRED_AREAS.includes(m.id) })) },

    'areas.save': { admin: true, fn: (ctx, p) => {
      const ids = new Set(perms.loadModules(db).map((m) => m.id));
      if (!Array.isArray(p.disabled)) v.fail('Elenco delle aree non valido');
      const off = [...new Set(p.disabled.map(String))];
      for (const id of off) {
        if (!ids.has(id)) v.fail(`Area sconosciuta: ${id}`);
        if (perms.REQUIRED_AREAS.includes(id)) v.fail('L\'area Aziende serve a tutte le altre e non può essere disattivata');
      }
      db.prepare("INSERT INTO settings (key, value) VALUES ('disabled_areas', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(off));
      log(ctx.user.id, 'areas_save', 'settings', null);
      return off;
    } },

    // ---------- Chiavi API ----------
    'apikeys.meta': { admin: true, fn: () => ({ modules: perms.loadModules(db).filter((m) => !m.disabled).map((m) => ({ id: m.id, label: m.label, owned: m.owned })), actions: perms.ACTIONS }) },

    'apikeys.list': { admin: true, fn: () => db.prepare(`SELECT k.*, (SELECT COUNT(*) FROM api_log l WHERE l.key_id=k.id) calls
      FROM api_keys k ORDER BY k.active DESC, k.name`).all().map(publicKey) },

    // Nuova chiave: il valore completo si mostra una sola volta (nel database solo l'impronta SHA-256).
    'apikeys.create': { admin: true, fn: (ctx, p) => {
      const f = keyFields(p);
      const k = newKey();
      const id = Number(db.prepare('INSERT INTO api_keys (name, prefix, key_hash, scopes, ip_allow, rate_limit, expires_at, created_by) VALUES (?,?,?,?,?,?,?,?)')
        .run(f.name, k.prefix, k.hash, f.scopes, f.ip, f.rate, f.exp, ctx.user.id).lastInsertRowid);
      log(ctx.user.id, 'create', 'api_key', id);
      return { id, token: k.token };
    } },

    'apikeys.update': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Chiave');
      const f = keyFields(p);
      const r = db.prepare('UPDATE api_keys SET name=?, scopes=?, ip_allow=?, rate_limit=?, expires_at=?, active=? WHERE id=?')
        .run(f.name, f.scopes, f.ip, f.rate, f.exp, p.active === false ? 0 : 1, id);
      if (!r.changes) v.fail('Chiave non trovata');
      log(ctx.user.id, 'update', 'api_key', id);
      return true;
    } },

    'apikeys.delete': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Chiave');
      db.transaction(() => {
        db.prepare('DELETE FROM api_log WHERE key_id=?').run(id);
        if (!db.prepare('DELETE FROM api_keys WHERE id=?').run(id).changes) v.fail('Chiave non trovata');
      })();
      log(ctx.user.id, 'delete', 'api_key', id);
      return true;
    } },

    'apikeys.log': { admin: true, fn: (ctx, p) => db.prepare(`SELECT l.id, l.method, l.route, l.status, l.ip, l.ms, l.at, k.name key_name FROM api_log l
      LEFT JOIN api_keys k ON k.id=l.key_id WHERE (? IS NULL OR l.key_id=?) ORDER BY l.id DESC LIMIT 200`).all(p.key_id || null, p.key_id || null) },

    // ---------- Webhook ----------
    'webhooks.events': { admin: true, fn: () => webhooks.eventList(describe) },

    'webhooks.list': { admin: true, fn: () => db.prepare(`SELECT h.*,
      (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id=h.id AND d.status='pending') pending,
      (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id=h.id AND d.status='failed') failed
      FROM webhooks h ORDER BY h.name`).all().map(publicHook) },

    // Nuovo webhook: il segreto per verificare la firma si mostra una sola volta.
    'webhooks.save': { admin: true, fn: (ctx, p) => {
      const f = hookFields(p);
      if (p.id) {
        const id = v.id(p.id, 'Webhook');
        if (!db.prepare('UPDATE webhooks SET name=?, url=?, events=?, active=? WHERE id=?').run(f.name, f.url, f.events, p.active === false ? 0 : 1, id).changes) v.fail('Webhook non trovato');
        log(ctx.user.id, 'update', 'webhook', id);
        return { id };
      }
      const secret = crypto.randomBytes(24).toString('hex');
      const id = Number(db.prepare('INSERT INTO webhooks (name, url, secret, events) VALUES (?,?,?,?)').run(f.name, f.url, secret, f.events).lastInsertRowid);
      log(ctx.user.id, 'create', 'webhook', id);
      return { id, secret };
    } },

    'webhooks.delete': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Webhook');
      db.transaction(() => {
        db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id=?').run(id);
        if (!db.prepare('DELETE FROM webhooks WHERE id=?').run(id).changes) v.fail('Webhook non trovato');
      })();
      log(ctx.user.id, 'delete', 'webhook', id);
      return true;
    } },

    // Evento di prova "ping", consegnato al prossimo giro della coda (entro pochi secondi).
    'webhooks.test': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Webhook');
      if (!db.prepare('SELECT 1 FROM webhooks WHERE id=?').get(id)) v.fail('Webhook non trovato');
      const payload = JSON.stringify({ event: 'ping', method: null, id: null, at: new Date().toISOString() });
      return Number(db.prepare("INSERT INTO webhook_deliveries (webhook_id, event, payload, next_at) VALUES (?, 'ping', ?, 0)").run(id, payload).lastInsertRowid);
    } },

    'webhooks.deliveries': { admin: true, fn: (ctx, p) => db.prepare(`SELECT d.id, d.event, d.status, d.attempts, d.response_code, d.error, d.created_at, d.delivered_at, h.name webhook
      FROM webhook_deliveries d JOIN webhooks h ON h.id=d.webhook_id WHERE (? IS NULL OR d.webhook_id=?) ORDER BY d.id DESC LIMIT 200`).all(p.webhook_id || null, p.webhook_id || null) },

    'webhooks.retry': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Consegna');
      if (!db.prepare("UPDATE webhook_deliveries SET status='pending', attempts=0, next_at=0 WHERE id=? AND status='failed'").run(id).changes) v.fail('Consegna non trovata o non fallita');
      return true;
    } },

    // ---------- Modelli di stampa (report PDF) ----------
    // area: codice della causale del documento, oppure '*' per tutti i documenti senza un modello proprio.
    'reports.meta': { admin: true, fn: () => ({
      areas: [{ id: '*', label: 'Tutti i documenti' }, ...db.prepare('SELECT code id, name label FROM doc_types ORDER BY position').all()],
      fields: reports.FIELDS, columns: reports.COLUMNS, page: reports.PAGE, defaultLayout: reports.defaultLayout(),
    }) },

    'reports.list': { admin: true, fn: () => db.prepare('SELECT id, name, area, is_default, updated_at FROM report_templates ORDER BY area, name')
      .all().map((r) => ({ ...r, is_default: !!r.is_default })) },

    'reports.get': { admin: true, fn: (ctx, p) => {
      const r = db.prepare('SELECT * FROM report_templates WHERE id=?').get(v.id(p.id, 'Modello'));
      if (!r) v.fail('Modello non trovato');
      return { ...r, is_default: !!r.is_default, layout: JSON.parse(r.layout) };
    } },

    'reports.save': { admin: true, fn: (ctx, p) => {
      const name = v.text(p.name, 'Nome', { required: true, max: 100 });
      const area = v.text(p.area, 'Area', { required: true, max: 40 });
      if (area !== '*' && !db.prepare('SELECT 1 FROM doc_types WHERE code=?').get(area)) v.fail('Tipo di documento non trovato');
      let layout;
      try { layout = reports.cleanLayout(p.layout, v.fail); } catch (e) { if (e instanceof v.AppError) throw e; v.fail('Modello non valido'); }
      const json = JSON.stringify(layout);
      if (json.length > 4 * 1024 * 1024) v.fail('Modello troppo grande');
      const isDefault = p.is_default ? 1 : 0;
      return db.transaction(() => {
        let id = p.id ? v.id(p.id, 'Modello') : null;
        if (id) {
          if (!db.prepare('UPDATE report_templates SET name=?, area=?, layout=?, is_default=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(name, area, json, isDefault, id).changes) v.fail('Modello non trovato');
        } else {
          id = Number(db.prepare('INSERT INTO report_templates (name, area, layout, is_default, created_by) VALUES (?,?,?,?,?)').run(name, area, json, isDefault, ctx.user.id).lastInsertRowid);
        }
        if (isDefault) db.prepare('UPDATE report_templates SET is_default=0 WHERE area=? AND id<>?').run(area, id);
        log(ctx.user.id, p.id ? 'update' : 'create', 'report', id);
        return { id };
      })();
    } },

    'reports.delete': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Modello');
      if (!db.prepare('DELETE FROM report_templates WHERE id=?').run(id).changes) v.fail('Modello non trovato');
      log(ctx.user.id, 'delete', 'report', id);
      return true;
    } },

    // Anteprima con un documento di esempio (nessun dato reale).
    'reports.preview': { admin: true, fn: (ctx, p) => {
      let layout;
      try { layout = reports.cleanLayout(p.layout, v.fail); } catch (e) { if (e instanceof v.AppError) throw e; v.fail('Modello non valido'); }
      const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
      return { html: reports.renderReport(layout, reports.sampleDoc(), settings) };
    } },
  };
};
