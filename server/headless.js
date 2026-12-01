'use strict';
// LibreCRM Server senza interfaccia grafica (Linux / Docker). Stesso core del server Windows:
// API HTTPS per client e telefoni + console web locale per l'amministratore.
//
// Variabili d'ambiente:
//   LIBRECRM_DATA_DIR      cartella di database, backup e configurazione (predefinita /data)
//   LIBRECRM_KEY_DIR       cartella della chiave del database, separata dai dati (predefinita /secrets)
//   LIBRECRM_PORT          porta HTTPS per client e telefoni (predefinita 8787)
//   LIBRECRM_CONSOLE_PORT  porta della console web (predefinita 8788)
//   LIBRECRM_CONSOLE_HOST  indirizzo della console (predefinito 127.0.0.1; in Docker 0.0.0.0, pubblicata solo su 127.0.0.1)
//   LIBRECRM_HOSTS         indirizzi con cui i dispositivi raggiungono il server (IP della LAN, IP/nome Tailscale), separati da virgola
//   LIBRECRM_AUTO_HOSTS    0 = non aggiungere gli IP della macchina (in Docker sono quelli interni del container)
//   LIBRECRM_DB_URL        server database al posto del database cifrato, es. postgres://utente:password@host:5432/librecrm
//                          (anche mysql:// e mssql://). Dati esistenti: node server/migrate-db.js
const fs = require('fs');
const path = require('path');
const { openDatabase, copyDatabase } = require('./db');
const { createApi } = require('./services');
const { createNetServer, ensureTls, isVpnAddress } = require('./net');
const { createConsole } = require('./console');
const keystore = require('./keystore');
const update = require('./update');
const { documentHtml } = require('../electron/pdf');
const { DB_NAME, readConfig, writeConfig, checkWritable } = require('../electron/datadir');

const env = process.env;
const DATA_DIR = path.resolve(env.LIBRECRM_DATA_DIR || '/data');
const KEY_DIR = path.resolve(env.LIBRECRM_KEY_DIR || '/secrets');
const PORT = Number(env.LIBRECRM_PORT || 8787);
const CONSOLE_PORT = Number(env.LIBRECRM_CONSOLE_PORT || 8788);
const CONSOLE_HOST = env.LIBRECRM_CONSOLE_HOST || '127.0.0.1';
const ENV_HOSTS = String(env.LIBRECRM_HOSTS || '').split(/[\s,;]+/).filter(Boolean);
const DB_FILE = path.join(DATA_DIR, DB_NAME);
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const KEEP_BACKUPS = 10;
const VERSION = require('../package.json').version;

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const logError = (where, e) => console.error(`[${new Date().toISOString()}] ${where}:`, e && e.stack ? e.stack : e);

// Niente DPAPI/keyring nel container: la chiave è un file con permessi 600 in una cartella separata dai dati
// (volume o secret). Chi ha il volume dei dati e i backup non ha la chiave.
const fileProtect = {
  protect: async (hex) => hex,
  unprotect: async (buf) => buf.toString('utf8').trim(),
};
async function saveKey(key) {
  await keystore.saveKey(KEY_DIR, key, fileProtect.protect);
  try { fs.chmodSync(path.join(KEY_DIR, keystore.KEY_FILE), 0o600); } catch { /* Windows: permessi gestiti dal sistema */ }
}

function backup(db) {
  if (db.external) return null; // server database: backup con gli strumenti del server (pg_dump, mysqldump…)
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `librecrm-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  copyDatabase(db, file);
  const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^librecrm-.*\.db$/.test(f)).sort().reverse().slice(KEEP_BACKUPS);
  for (const f of old) fs.unlinkSync(path.join(BACKUP_DIR, f));
  return file;
}

async function main() {
  for (const dir of [DATA_DIR, KEY_DIR]) {
    const err = checkWritable(dir);
    if (err) throw new Error(`${dir}: ${err}`);
  }
  let core = null;
  let lockReason = null;
  let pendingUpdate = null; // pacchetto verificato, in attesa di conferma
  const cfgHosts = () => (readConfig(CONFIG_FILE).network || {}).hosts || [];

  async function openCore(key) {
    const db = openDatabase(DB_FILE, key);
    try { backup(db); } catch (e) { logError('backup', e); }
    const api = createApi(db, { onError: logError });
    const net = createNetServer({
      api, db, tls: ensureTls(db), onError: logError,
      extraHosts: () => [...ENV_HOSTS, ...cfgHosts()], autoHosts: env.LIBRECRM_AUTO_HOSTS !== '0',
    });
    await net.start(PORT, '0.0.0.0');
    require('./webhooks').startWorker(db, { onError: logError });
    core = { db, api, net, key };
    log(`Accesso dai client su HTTPS porta ${PORT}. Impronta del certificato: ${net.status().shortFingerprint}`);
  }

  const k = await keystore.loadOrCreateKey(KEY_DIR, DB_FILE, fileProtect);
  if (k.key) {
    if (k.created) try { fs.chmodSync(path.join(KEY_DIR, keystore.KEY_FILE), 0o600); } catch { /* ignora */ }
    await openCore(k.key);
  } else {
    lockReason = k.reason;
    log(`Database bloccato: ${k.reason} Apri la console e inserisci la chiave di recupero.`);
  }

  // Indirizzi mostrati e inclusi nel QR: quelli di LIBRECRM_HOSTS (in Docker gli IP del container non servono).
  const netInfo = () => {
    const st = core.net.status();
    const addresses = [...new Set([...st.addresses, ...ENV_HOSTS])];
    return { ...st, addresses, vpnAddresses: addresses.filter(isVpnAddress), enabled: true, headless: true, port: PORT, hosts: cfgHosts() };
  };

  async function system(action, payload, session) {
    try {
      if (action === 'startup') {
        const st = { mode: 'server', headless: true, locked: !core, lockReason };
        if (core && core.api.call('auth.status', null, session).data.needsSetup) st.recoveryKey = keystore.formatRecoveryKey(core.key);
        return { ok: true, data: st };
      }
      if (action === 'unlock') {
        if (core) return { ok: true, data: true };
        let key;
        try { key = keystore.parseRecoveryKey(String((payload && payload.recoveryKey) || '')); } catch (e) { return { ok: false, error: e.message }; }
        try { await openCore(key); } catch (e) { return { ok: false, error: /errata/.test(e.message) ? 'Chiave di recupero errata' : e.message }; }
        await saveKey(key);
        lockReason = null;
        return { ok: true, data: true };
      }
      if (!core) return { ok: false, error: 'Database bloccato: inserisci la chiave di recupero' };
      const user = core.api.call('auth.status', null, session).data.user;
      if (!user) return { ok: false, error: 'Sessione scaduta' };
      if (action === 'xml') return core.api.call('documents.fatturapa', { id: payload && payload.id }, session);
      if (user.role !== 'admin') return { ok: false, error: 'Operazione riservata agli amministratori' };
      if (action === 'backup') return core.db.external ? { ok: false, error: 'Con un server database i backup si fanno con gli strumenti del server (es. pg_dump, mysqldump)' } : { ok: true, data: backup(core.db) };
      if (action === 'dbInfo') return { ok: true, data: { ...require('./dbsetup').describe(DATA_DIR, core.db), headless: true } };
      if (action === 'info') return { ok: true, data: { dataDir: DATA_DIR, version: VERSION, headless: true, network: netInfo() } };
      // updateAllowed: la console lo chiede prima di leggere il pacchetto caricato (stesse verifiche di updateCheck).
      if (action === 'updateAllowed' || action === 'updateCheck') {
        if (!process.env.LIBRECRM_BOOT) return { ok: false, error: 'Aggiornamenti disponibili solo avviando il server con server/boot.js (immagine Docker)' };
        if (action === 'updateAllowed') return { ok: true, data: true };
        if (!Buffer.isBuffer(payload && payload.data)) return { ok: false, error: 'Carica il file del pacchetto' };
        try { pendingUpdate = update.verify(payload.data, { trustedKeys: update.trustedKeys(core.db), platform: 'linux', currentVersion: VERSION }); } catch (e) { pendingUpdate = null; return { ok: false, error: e.message }; }
        return { ok: true, data: pendingUpdate.manifest };
      }
      if (action === 'updateInstall') {
        if (!pendingUpdate) return { ok: false, error: 'Carica e verifica prima il pacchetto' };
        const { manifest, payload: zip } = pendingUpdate;
        const file = backup(core.db);
        try { await update.stage(zip, manifest.version, path.join(DATA_DIR, 'updates')); } catch (e) { return { ok: false, error: e.message }; }
        pendingUpdate = null;
        log(`Aggiornamento ${manifest.version} installato (backup: ${path.basename(file)}): riavvio`);
        setTimeout(() => stop(update.EXIT_UPDATE), 500);
        return { ok: true, data: { version: manifest.version, backup: path.basename(file) } };
      }
      if (action === 'network') return { ok: false, error: 'Sul server Linux l\'accesso dai client è sempre attivo: la porta si imposta con LIBRECRM_PORT nel docker-compose.' };
      if (action === 'networkHosts') {
        const hosts = String((payload && payload.hosts) || '').split(/[\s,;]+/).map((h) => h.trim()).filter(Boolean);
        if (hosts.length > 5) return { ok: false, error: 'Massimo 5 indirizzi aggiuntivi' };
        for (const h of hosts) if (!/^[A-Za-z0-9.-]{1,253}$/.test(h)) return { ok: false, error: `Indirizzo non valido: ${h}` };
        const cfg = readConfig(CONFIG_FILE);
        writeConfig(CONFIG_FILE, { ...cfg, network: { ...(cfg.network || {}), hosts } });
        return { ok: true, data: netInfo() };
      }
      if (action === 'pairing') {
        return { ok: true, data: { ...core.net.createPairing({ kind: payload && payload.kind, name: payload && payload.name, createdBy: user.id }), ...netInfo() } };
      }
      if (action === 'devices') return { ok: true, data: core.net.devices() };
      if (action === 'revokeDevice') return { ok: true, data: core.net.revokeDevice(Number(payload && payload.id), user.id) };
      return { ok: false, error: 'Operazione non disponibile sul server Linux' };
    } catch (e) {
      logError('system.' + action, e);
      return { ok: false, error: 'Errore imprevisto. Dettagli nel log del server.' };
    }
  }

  const consoleSrv = createConsole({ getApi: () => core && core.api, distDir: path.join(__dirname, '..', 'dist'), system, documentHtml });
  const cport = await consoleSrv.start(CONSOLE_PORT, CONSOLE_HOST);
  log(`LibreCRM Server ${VERSION} avviato. Console amministratore: http://localhost:${cport} (solo da questa macchina o tramite tunnel SSH)`);

  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    log('Arresto in corso…');
    await consoleSrv.stop();
    if (core) { await core.net.stop(); try { core.db.close(); } catch { /* già chiuso */ } }
    process.exit(code);
  };
  process.on('SIGTERM', () => stop());
  process.on('SIGINT', () => stop());
  return { stop, consolePort: cport };
}

if (require.main === module) {
  process.on('uncaughtException', (e) => logError('uncaught', e));
  main().catch((e) => { logError('avvio', e); process.exit(1); });
}

module.exports = { main };
