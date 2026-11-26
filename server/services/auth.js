'use strict';
const crypto = require('crypto');
const v = require('../validate');
const totp = require('../totp');
const perms = require('../permissions');
const { qrSvgDataUrl } = require('../qr');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const MAX_FAILED = 5;
const LOCK_MS = 5 * 60 * 1000;
const PENDING_MS = 5 * 60 * 1000; // tempo per inserire il codice 2FA dopo la password
const RECOVERY_CODES = 8;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [alg, N, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, { ...SCRYPT, N: Number(N) });
  return crypto.timingSafeEqual(actual, expected);
}

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) v.fail('La password deve avere almeno 8 caratteri');
  if (pw.length > 200) v.fail('Password troppo lunga');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) v.fail('La password deve contenere lettere e numeri');
  return pw;
}

const publicUser = (u) => u && { id: u.id, username: u.username, full_name: u.full_name, email: u.email, role: u.role, active: !!u.active };
const adminUser = (u, modules) => u && { ...publicUser(u), totp_enabled: !!u.totp_enabled, permissions: perms.normalize(safeJson(u.permissions), modules) };
function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }

const hashCode = (c) => crypto.createHash('sha256').update(String(c).toUpperCase().replace(/[^A-Z2-7]/g, '')).digest('hex');
function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODES }, () => totp.base32(crypto.randomBytes(7)).slice(0, 10).replace(/(.{5})/, '$1-'));
}

module.exports = function authServices(db, log) {
  const byUsername = db.prepare('SELECT * FROM users WHERE username = ?');
  const byId = db.prepare('SELECT * FROM users WHERE id = ?');
  const countUsers = db.prepare('SELECT COUNT(*) c FROM users');
  const countActiveAdmins = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND active=1 AND id <> ?");

  function insertUser(p, role) {
    const username = v.text(p.username, 'Nome utente', { required: true, max: 50 });
    if (!/^[A-Za-z0-9._-]{3,50}$/.test(username)) v.fail('Nome utente: 3-50 caratteri tra lettere, numeri, . _ -');
    if (byUsername.get(username)) v.fail('Nome utente già in uso');
    const info = db.prepare('INSERT INTO users (username, full_name, email, password_hash, role) VALUES (?,?,?,?,?)').run(
      username,
      v.text(p.full_name, 'Nome completo', { required: true, max: 100 }),
      v.email(p.email, 'Email'),
      hashPassword(checkPassword(p.password)),
      role,
    );
    return byId.get(info.lastInsertRowid);
  }

  // Errori di accesso (password o codice 2FA): dopo MAX_FAILED tentativi l'account si blocca per LOCK_MS.
  function loginFailed(u, action) {
    const fresh = byId.get(u.id);
    const failed = fresh.failed_logins + 1;
    const lock = failed >= MAX_FAILED ? Date.now() + LOCK_MS : null;
    db.prepare('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?').run(lock ? 0 : failed, lock, u.id);
    log(u.id, action, 'user', u.id);
  }
  const isLocked = (u) => u.locked_until && u.locked_until > Date.now();

  // Gli amministratori completano l'accesso con il secondo fattore: la sessione resta "in attesa" fino al codice.
  function startEnroll(ctx, u) {
    const secret = totp.newSecret();
    db.prepare('UPDATE users SET totp_secret=?, totp_enabled=0 WHERE id=?').run(secret, u.id);
    ctx.session.pending = { userId: u.id, step: 'enroll', expires: Date.now() + PENDING_MS };
    const uri = totp.otpauthUri(secret, u.username);
    return { mfa: 'enroll', secret: secret.match(/.{1,4}/g).join(' '), uri, qr: qrSvgDataUrl(uri) };
  }
  function pendingUser(ctx, step) {
    const pd = ctx.session.pending;
    if (!pd || pd.step !== step || pd.expires < Date.now()) { ctx.session.pending = null; v.fail('Accesso scaduto: inserisci di nuovo nome utente e password'); }
    const u = byId.get(pd.userId);
    if (!u || !u.active) { ctx.session.pending = null; v.fail('Account non disponibile'); }
    if (isLocked(u)) v.fail('Account temporaneamente bloccato per troppi tentativi. Riprova tra qualche minuto.');
    return u;
  }
  function completeLogin(ctx, u) {
    db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(u.id);
    ctx.setUser(u);
    log(u.id, 'login', 'user', u.id);
    return { user: publicUser(u) };
  }

  return {
    'auth.status': { public: true, fn: (ctx) => ({
      needsSetup: countUsers.get().c === 0,
      user: publicUser(ctx.user),
      channel: ctx.channel,
      permissions: perms.effective(ctx.user, ctx.channel, ctx.modules),
      adminArea: !!ctx.user && ctx.user.role === 'admin' && ctx.channel === 'server',
    }) },

    // Configurazione iniziale: solo dalla finestra del server. Il primo amministratore attiva subito la 2FA.
    'auth.setup': { public: true, fn: (ctx, p) => {
      if (ctx.channel !== 'server') v.fail('La configurazione iniziale si esegue sul server');
      if (countUsers.get().c > 0) v.fail('Configurazione iniziale già eseguita');
      const u = insertUser(p, 'admin');
      log(u.id, 'setup', 'user', u.id);
      return startEnroll(ctx, u);
    } },

    'auth.login': { public: true, fn: (ctx, p) => {
      const username = v.text(p.username, 'Nome utente', { required: true, max: 50 });
      const password = typeof p.password === 'string' ? p.password : '';
      const u = byUsername.get(username);
      const generic = 'Nome utente o password non corretti';
      if (!u) v.fail(generic);
      if (isLocked(u)) v.fail('Account temporaneamente bloccato per troppi tentativi. Riprova tra qualche minuto.');
      if (!verifyPassword(password, u.password_hash)) { loginFailed(u, 'login_failed'); v.fail(generic); }
      if (!u.active) v.fail('Account disattivato. Contatta l\'amministratore.');
      ctx.setUser(null);
      if (u.role !== 'admin') return completeLogin(ctx, u);
      if (!u.totp_enabled) return startEnroll(ctx, u);
      ctx.session.pending = { userId: u.id, step: 'verify', expires: Date.now() + PENDING_MS };
      return { mfa: 'verify' };
    } },

    // Secondo fattore: codice a 6 cifre dell'app di autenticazione, oppure un codice di recupero (monouso).
    'auth.verify2fa': { public: true, fn: (ctx, p) => {
      const u = pendingUser(ctx, 'verify');
      const code = String(p.code || '').trim();
      const step = totp.verify(u.totp_secret, code.replace(/\s/g, ''), u.totp_last_step);
      if (step) {
        db.prepare('UPDATE users SET totp_last_step=? WHERE id=?').run(step, u.id);
        return completeLogin(ctx, u);
      }
      const codes = safeJson(u.recovery_codes) || [];
      const i = code.length >= 10 ? codes.indexOf(hashCode(code)) : -1;
      if (i >= 0) {
        codes.splice(i, 1);
        db.prepare('UPDATE users SET recovery_codes=? WHERE id=?').run(JSON.stringify(codes), u.id);
        log(u.id, 'recovery_code_used', 'user', u.id);
        return { ...completeLogin(ctx, u), recoveryCodesLeft: codes.length };
      }
      loginFailed(u, 'mfa_failed');
      v.fail('Codice non valido');
    } },

    // Attivazione 2FA: l'utente conferma il primo codice, riceve i codici di recupero (mostrati una sola volta).
    'auth.enroll2fa': { public: true, fn: (ctx, p) => {
      const u = pendingUser(ctx, 'enroll');
      const step = totp.verify(u.totp_secret, String(p.code || '').replace(/\s/g, ''), 0);
      if (!step) { loginFailed(u, 'mfa_failed'); v.fail('Codice non valido: controlla che l\'orario del telefono sia corretto'); }
      const recoveryCodes = newRecoveryCodes();
      db.prepare('UPDATE users SET totp_enabled=1, totp_last_step=?, recovery_codes=? WHERE id=?')
        .run(step, JSON.stringify(recoveryCodes.map(hashCode)), u.id);
      log(u.id, 'mfa_enabled', 'user', u.id);
      return { ...completeLogin(ctx, u), recoveryCodes };
    } },

    'auth.logout': { public: true, fn: (ctx) => { if (ctx.user) log(ctx.user.id, 'logout', 'user', ctx.user.id); ctx.setUser(null); return true; } },

    'auth.changePassword': { self: true, fn: (ctx, p) => {
      const u = byId.get(ctx.user.id);
      if (!verifyPassword(String(p.current || ''), u.password_hash)) v.fail('Password attuale non corretta');
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(checkPassword(p.next)), u.id);
      log(u.id, 'change_password', 'user', u.id);
      return true;
    } },

    // Elenco minimo per selezionare il responsabile (visibile a tutti gli utenti autenticati).
    'users.options': { self: true, fn: () => db.prepare('SELECT id, full_name FROM users WHERE active=1 ORDER BY full_name').all() },

    'users.list': { admin: true, fn: (ctx) => db.prepare('SELECT * FROM users ORDER BY full_name').all().map((u) => adminUser(u, ctx.modules)) },

    'users.meta': { admin: true, fn: (ctx) => ({ modules: ctx.modules, actions: perms.ACTIONS, defaults: perms.defaultPermissions(ctx.modules) }) },

    'users.save': { admin: true, fn: (ctx, p) => {
      const role = v.oneOf(p.role, 'Ruolo', ['admin', 'sales']);
      const permissions = JSON.stringify(perms.normalize(p.permissions, ctx.modules));
      if (!p.id) {
        const u = insertUser(p, role);
        db.prepare('UPDATE users SET permissions=? WHERE id=?').run(permissions, u.id);
        log(ctx.user.id, 'create', 'user', u.id);
        return adminUser(byId.get(u.id), ctx.modules);
      }
      const id = v.id(p.id, 'Utente');
      const existing = byId.get(id) || v.fail('Utente non trovato');
      const active = p.active ? 1 : 0;
      if ((role !== 'admin' || !active) && existing.role === 'admin' && countActiveAdmins.get(id).c === 0) {
        v.fail('Deve esistere almeno un amministratore attivo');
      }
      if (id === ctx.user.id && !active) v.fail('Non puoi disattivare il tuo account');
      db.prepare('UPDATE users SET full_name=?, email=?, role=?, active=?, permissions=? WHERE id=?').run(
        v.text(p.full_name, 'Nome completo', { required: true, max: 100 }), v.email(p.email, 'Email'), role, active, p.permissions === undefined ? existing.permissions : permissions, id);
      log(ctx.user.id, 'update', 'user', id);
      return adminUser(byId.get(id), ctx.modules);
    } },

    // Telefono perso o cambiato: al prossimo accesso l'utente configura di nuovo la 2FA.
    'users.reset2fa': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Utente');
      if (!byId.get(id)) v.fail('Utente non trovato');
      db.prepare('UPDATE users SET totp_secret=NULL, totp_enabled=0, totp_last_step=NULL, recovery_codes=NULL WHERE id=?').run(id);
      log(ctx.user.id, 'mfa_reset', 'user', id);
      return true;
    } },

    'users.resetPassword': { admin: true, fn: (ctx, p) => {
      const id = v.id(p.id, 'Utente');
      if (!byId.get(id)) v.fail('Utente non trovato');
      db.prepare('UPDATE users SET password_hash=?, failed_logins=0, locked_until=NULL WHERE id=?').run(hashPassword(checkPassword(p.password)), id);
      log(ctx.user.id, 'reset_password', 'user', id);
      return true;
    } },
  };
};

module.exports.hashPassword = hashPassword;
module.exports.verifyPassword = verifyPassword;
