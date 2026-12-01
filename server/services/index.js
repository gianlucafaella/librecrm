'use strict';
const { AppError } = require('../validate');
const perms = require('../permissions');
const webhooks = require('../webhooks');

// Unico punto d'ingresso per tutte le chiamate (finestra del server, client Windows, app Android).
// Gestisce sessione, controllo permessi e traduzione degli errori.
//
// Ogni metodo dichiara chi può chiamarlo (default: negato):
//   public: true          anche senza login
//   self: true            qualsiasi utente autenticato
//   perm: 'modulo.azione' permesso dell'utente sul canale della sessione
//   perm: 'dynamic'       il metodo controlla da sé con ctx.need() (es. documenti, il cui modulo dipende dal tipo)
//   admin: true           amministratore, solo dalla finestra del server (canale 'server')
function createApi(db, { onError = () => {} } = {}) {
  const logStmt = db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id) VALUES (?,?,?,?)');
  const log = (userId, action, entity, entityId) => logStmt.run(userId ?? null, action, entity ?? null, entityId == null ? null : Number(entityId));

  // Permette a un servizio di riusare un altro metodo con lo stesso contesto (e gli stessi controlli).
  const internal = (name, ctx, p) => methods[name].fn(ctx, p);
  const methods = {
    ...require('./auth')(db, log),
    ...require('./crm')(db, log),
    ...require('./sales')(db, log),
    ...require('./config')(db, log),
    ...require('./erp')(db, log, internal),
    ...require('./aftersales')(db, log),
    ...require('./io')(db, log, internal),
    ...require('./terminal')(db, log, internal),
    ...require('./pos')(db, log),
    ...require('./sdi')(db, log, internal),
    ...require('./updates')(db, log),
    ...require('./extended')(db, log, () => describe()),
  };

  // Operazioni registrate dall'app Android, anche senza rete: ognuna ha un codice univoco (uuid) generato sul telefono.
  // Se arriva due volte (rete caduta dopo l'invio) non viene ripetuta: si restituisce il risultato già salvato.
  const SYNC_METHODS = ['interventions.save', 'interventions.addPhoto', 'terminal.move'];
  methods['sync.push'] = { self: true, fn: (ctx, p) => {
    const uuid = String(p.uuid || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) throw new AppError('Operazione non valida');
    const method = String(p.method || '');
    if (!SYNC_METHODS.includes(method)) throw new AppError('Operazione non ammessa');
    const done = db.prepare('SELECT user_id, method, result FROM sync_ops WHERE uuid=?').get(uuid);
    if (done) {
      if (done.user_id !== ctx.user.id || done.method !== method) throw new AppError('Operazione non valida');
      return JSON.parse(done.result);
    }
    const m = methods[method];
    if (m.perm !== 'dynamic') ctx.need(...m.perm.split('.'));
    const payload = p.payload && typeof p.payload === 'object' ? p.payload : {};
    return db.transaction(() => {
      const r = m.fn(ctx, payload);
      db.prepare('INSERT INTO sync_ops (uuid, user_id, method, result) VALUES (?,?,?,?)').run(uuid, ctx.user.id, method, JSON.stringify(r ?? null));
      return r;
    })();
  } };

  for (const [name, m] of Object.entries(methods)) {
    if (!m.public && !m.self && !m.admin && !m.perm) throw new Error(`Metodo senza permesso dichiarato: ${name}`);
  }

  // Sessione: { userId, channel, pending }. La finestra del server usa desktopSession; ogni dispositivo ne ha una sua.
  const desktopSession = { userId: null, channel: 'server' };
  const loadUser = db.prepare('SELECT * FROM users WHERE id=?');

  function call(name, payload, session = desktopSession) {
    try {
      const m = Object.prototype.hasOwnProperty.call(methods, name) ? methods[name] : null;
      if (!m) throw new AppError('Operazione non disponibile');
      const channel = session.channel || 'server';
      // L'utente viene riletto ad ogni chiamata: ruoli, permessi e disattivazioni hanno effetto immediato.
      // Le chiamate delle API REST arrivano con un utente "virtuale" costruito dalla chiave API (server/restapi.js).
      let user = session.apiUser || (session.userId ? loadUser.get(session.userId) : null);
      if (session.apiUser && !webhooks.apiAllowed(name, m)) throw new AppError('Operazione non disponibile tramite API');
      if (user && !user.active) { session.userId = null; user = null; }
      if (!m.public && !user) throw new AppError('Sessione scaduta: effettua di nuovo l\'accesso');
      if (m.admin && (user.role !== 'admin' || channel !== 'server')) {
        throw new AppError(channel === 'server' ? 'Operazione riservata agli amministratori' : 'Area di configurazione disponibile solo sul server');
      }
      const modules = perms.loadModules(db);
      const eff = perms.effective(user, channel, modules);
      const can = (mod, act) => !!(eff && eff[mod] && eff[mod][act]);
      const need = (mod, act) => { if (!can(mod, act)) throw new AppError('Non hai i permessi per questa operazione'); };
      if (m.perm && m.perm !== 'dynamic') need(...m.perm.split('.'));
      const ctx = {
        user, channel, session, can, need, modules, ip: session.ip || null,
        all: (mod) => can(mod, 'all'),
        setUser: (u) => { session.userId = u ? u.id : null; session.pending = null; },
      };
      const p = payload && typeof payload === 'object' ? payload : {};
      const data = m.fn(ctx, p);
      // Metodi che parlano con dispositivi in rete (registratore, POS): restituiscono una Promise.
      if (data && typeof data.then === 'function') return data.then((d) => { notify(name, m, p, d); return { ok: true, data: d }; }, (e) => fail(name, e));
      notify(name, m, p, data);
      return { ok: true, data };
    } catch (e) {
      return fail(name, e);
    }
  }

  // Webhook: le modifiche riuscite vengono messe in coda per i webhook che le hanno sottoscritte.
  function notify(name, m, p, data) {
    try { webhooks.enqueue(db, name, m, p, data); } catch (e) { onError('webhooks', e); }
  }

  function fail(name, e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e && e.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') return { ok: false, error: 'Riferimento non valido o record collegato ad altri dati' };
    if (e && e.code === 'SQLITE_BUSY') return { ok: false, error: 'Database occupato, riprova tra un istante' };
    onError(name, e);
    return { ok: false, error: 'Errore imprevisto. Dettagli salvati nel file di log.' };
  }

  // Elenco dei metodi (documentazione delle API e scelta degli eventi dei webhook).
  const describe = () => Object.entries(methods).map(([name, m]) => ({ name, perm: m.perm || null, self: !!m.self, admin: !!m.admin, public: !!m.public }));

  return { call, describe, currentUserId: () => desktopSession.userId, desktopSession };
}

module.exports = { createApi };
