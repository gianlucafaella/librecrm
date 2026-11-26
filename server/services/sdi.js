'use strict';
// Fatturazione elettronica tramite intermediario: invio dell'XML FatturaPA, stato SdI, fatture passive.
// Le credenziali restano nel database cifrato (server_secrets) e non tornano mai al client.
const v = require('../validate');
const sdi = require('../sdi');

const STATUS_OK = ['sent', 'delivered', 'accepted', 'expired', 'not_delivered']; // inviata con successo (MC: recapito via cassetto fiscale)

module.exports = function sdiServices(db, log, internal) {
  const readCfg = () => { try { return JSON.parse(db.prepare("SELECT value FROM server_secrets WHERE key='sdi'").get()?.value) || { provider: 'manual' }; } catch { return { provider: 'manual' }; } };
  // Un connettore per configurazione: Aruba consente un solo login al minuto, il token va riusato.
  let cache = { key: null, conn: null };
  const conn = () => {
    const cfg = readCfg();
    const key = JSON.stringify(cfg);
    if (cache.key !== key) { try { cache = { key, conn: sdi.connector(cfg) }; } catch (e) { v.fail(e.message); } }
    return cache.conn;
  };
  const invoice = (ctx, id) => {
    const d = internal('documents.get', ctx, { id });
    ctx.need(d.type, 'edit');
    return d;
  };
  const setStatus = db.prepare('UPDATE documents SET sdi_status=?, sdi_message=? WHERE id=?');

  return {
    'sdi.get': { admin: true, fn: () => {
      const c = readCfg();
      return { provider: c.provider || 'manual', env: c.env || 'test', username: c.username || '', configured: !!(c.password || c.token) };
    } },
    'sdi.save': { admin: true, fn: (ctx, p) => {
      const old = readCfg();
      const provider = v.oneOf(p.provider || 'manual', 'Intermediario', ['manual', 'aruba', 'openapi']);
      const c = { provider, env: v.oneOf(p.env || 'test', 'Ambiente', ['test', 'prod']) };
      if (provider === 'aruba') {
        c.username = v.text(p.username, 'Utente API Aruba', { required: true, max: 100 });
        c.password = v.text(p.password, 'Password', { max: 200 }) || (old.provider === 'aruba' ? old.password : null) || v.fail('Password obbligatoria');
      }
      if (provider === 'openapi') c.token = v.text(p.token, 'Token OpenAPI', { max: 2000 }) || (old.provider === 'openapi' ? old.token : null) || v.fail('Token obbligatorio');
      db.prepare("INSERT INTO server_secrets (key, value) VALUES ('sdi', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(c));
      log(ctx.user.id, 'sdi', 'settings', null);
      return true;
    } },

    'sdi.send': { perm: 'dynamic', fn: async (ctx, p) => {
      const d = invoice(ctx, v.id(p.id, 'Documento'));
      if (d.sdi_ref && d.sdi_status !== 'rejected' && d.sdi_status !== 'error') v.fail('Fattura già inviata allo SdI');
      const { xml } = internal('documents.fatturapa', ctx, { id: d.id });
      const c = conn();
      const { ref } = await c.send(c.prepare(xml)).catch((e) => v.fail(e.message));
      db.prepare("UPDATE documents SET sdi_ref=?, sdi_status='sent', sdi_sent_at=CURRENT_TIMESTAMP, sdi_message=NULL WHERE id=?").run(ref, d.id);
      log(ctx.user.id, 'sdi_send', d.type, d.id);
      return { ref, status: 'sent' };
    } },

    'sdi.refresh': { perm: 'dynamic', fn: async (ctx, p) => {
      const d = invoice(ctx, v.id(p.id, 'Documento'));
      if (!d.sdi_ref) v.fail('Fattura non inviata tramite intermediario');
      const r = await conn().status(d.sdi_ref).catch((e) => v.fail(e.message));
      setStatus.run(r.status, r.message, d.id);
      return { ...r, ok: STATUS_OK.includes(r.status) };
    } },

    // Fatture passive degli ultimi giorni: salvate una volta sola (provider + riferimento).
    'sdi.sync': { perm: 'accounting.edit', fn: async (ctx, p) => {
      const days = v.number(p.days ?? 30, 'Giorni', { min: 1, max: 365, int: true });
      const cfg = readCfg();
      const list = await conn().inbox(days).catch((e) => v.fail(e.message));
      const ins = db.prepare(`INSERT OR IGNORE INTO sdi_inbox (provider, ref, filename, sender_name, sender_vat, number, date, xml) VALUES (?,?,?,?,?,?,?,?)`);
      let added = 0;
      db.transaction(() => { for (const x of list) added += ins.run(cfg.provider, String(x.ref), x.filename || null, x.sender_name || null, x.sender_vat || null, x.number || null, x.date || null, x.xml || null).changes; })();
      log(ctx.user.id, `sdi_sync ${added}`, 'sdi_inbox', null);
      return { found: list.length, added };
    } },
    'sdi.inbox': { perm: 'accounting.view', fn: () => db.prepare('SELECT id, provider, filename, sender_name, sender_vat, number, date, received_at FROM sdi_inbox ORDER BY COALESCE(date, received_at) DESC, id DESC').all() },
    'sdi.inboxXml': { perm: 'accounting.view', fn: (ctx, p) => db.prepare('SELECT filename, xml FROM sdi_inbox WHERE id=?').get(v.id(p.id, 'Fattura')) || v.fail('Fattura non trovata') },
  };
};
