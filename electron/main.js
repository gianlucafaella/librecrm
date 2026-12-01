'use strict';
// LibreCRM Server (Windows): finestra dell'applicazione + core del server (database cifrato, API HTTPS per i client).
const { app, ipcMain, dialog, shell, Menu, session, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { openDatabase, copyDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const { createNetServer, ensureTls } = require('../server/net');
const keystore = require('../server/keystore');
const dbsetup = require('../server/dbsetup');
const update = require('../server/update');
const { spawn } = require('child_process');
const os = require('os');
const { createMainWindow, savePdf, saveXml } = require('./window');
const { DB_NAME, readConfig, writeConfig, resolveDataDir, checkWritable } = require('./datadir');

// userData (%APPDATA%\LibreCRM) contiene solo configurazione e log; i dati stanno nella cartella scelta dall'utente.
const USER_DIR = app.getPath('userData');
const CONFIG_FILE = path.join(USER_DIR, 'config.json');
const LOG_FILE = path.join(USER_DIR, 'logs', 'librecrm.log');
const KEEP_BACKUPS = 10;
const DEFAULT_PORT = 8787;
const NET_HOST = process.env.LIBRECRM_NET_HOST || '0.0.0.0'; // i test usano 127.0.0.1 (niente richiesta firewall)
let DATA_DIR, BACKUP_DIR, DB_FILE;
let pendingUpdate = null; // pacchetto verificato, in attesa di conferma

function logError(where, err) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${where}: ${err && err.stack ? err.stack : err}\n`);
  } catch { /* il logging non deve mai bloccare l'app */ }
}

// Protezione della chiave del database con il sistema operativo (DPAPI su Windows).
const osProtect = {
  protect: (s) => safeStorage.encryptStringAsync(s),
  unprotect: async (b) => (await safeStorage.decryptStringAsync(b)).result,
};

function backup(db) {
  if (db.external) return null; // server database esterno: backup con gli strumenti del server (pg_dump, mysqldump…)
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `librecrm-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  copyDatabase(db, file); // copia cifrata con la stessa chiave
  const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^librecrm-.*\.db$/.test(f)).sort().reverse().slice(KEEP_BACKUPS);
  for (const f of old) fs.unlinkSync(path.join(BACKUP_DIR, f));
  return file;
}

const box = (opts) => dialog.showMessageBox(win || undefined, { title: 'LibreCRM Server', noLink: true, ...opts });

// Chiede una cartella e ne verifica i permessi di scrittura. Ritorna null se l'utente annulla.
async function pickFolder(title) {
  for (;;) {
    const r = await dialog.showOpenDialog(win || undefined, { title, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const err = checkWritable(r.filePaths[0]);
    if (!err) return r.filePaths[0];
    await box({ type: 'error', message: err, detail: `${r.filePaths[0]}\n\nScegli un'altra cartella.` });
  }
}

// Primo avvio: l'utente sceglie dove salvare database e backup.
async function firstRunDataDir() {
  for (;;) {
    const { response } = await box({
      type: 'question', message: 'Dove vuoi salvare i dati di LibreCRM?',
      detail: `Database (cifrato) e backup verranno salvati nella cartella che scegli. Potrai cambiarla in seguito dalla configurazione.\n\nCartella predefinita: ${USER_DIR}`,
      buttons: ['Scegli cartella…', 'Usa cartella predefinita', 'Esci'], defaultId: 0, cancelId: 2,
    });
    if (response === 2) return null;
    if (response === 1) {
      const err = checkWritable(USER_DIR);
      if (!err) return USER_DIR;
      await box({ type: 'error', message: err, detail: USER_DIR });
      continue;
    }
    const dir = await pickFolder('Scegli la cartella dei dati di LibreCRM');
    if (dir) return dir;
  }
}

// Cartella configurata ma non accessibile (es. disco esterno scollegato).
async function unreachableDataDir(dir, err) {
  const { response } = await box({
    type: 'error', message: 'La cartella dei dati non è accessibile.',
    detail: `${dir}\n${err}\n\nSe è su un disco esterno o di rete, collegalo e riavvia LibreCRM. Scegliendo un'altra cartella si parte da un database vuoto (o da quello già presente in quella cartella).`,
    buttons: ['Esci', 'Scegli un\'altra cartella…'], defaultId: 0, cancelId: 0,
  });
  return response === 1 ? pickFolder('Scegli la cartella dei dati di LibreCRM') : null;
}

async function resolveStartupDataDir() {
  let dir = resolveDataDir({ envDir: process.env.LIBRECRM_DATA_DIR, configFile: CONFIG_FILE, legacyDir: USER_DIR });
  if (!dir) dir = await firstRunDataDir();
  else {
    const err = checkWritable(dir);
    if (err) dir = await unreachableDataDir(dir, err);
  }
  if (dir && !process.env.LIBRECRM_DATA_DIR) writeConfig(CONFIG_FILE, { ...readConfig(CONFIG_FILE), dataDir: dir });
  return dir;
}

// Una sola istanza: due processi sullo stesso database non sono ammessi.
if (!app.requestSingleInstanceLock()) app.quit();

let win;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
process.on('uncaughtException', (e) => logError('uncaught', e));

app.whenReady().then(async () => {
  DATA_DIR = await resolveStartupDataDir();
  if (!DATA_DIR) { app.quit(); return; }
  BACKUP_DIR = path.join(DATA_DIR, 'backups');
  DB_FILE = path.join(DATA_DIR, DB_NAME);
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    dialog.showErrorBox('LibreCRM Server', 'La protezione delle chiavi del sistema operativo non è disponibile: impossibile proteggere il database.');
    app.quit();
    return;
  }

  // Stato del core: null finché il database non è aperto (chiave non leggibile → si chiede la chiave di recupero).
  let core = null;
  let lockReason = null;
  let chooseDb = null; // chiave del database in attesa della scelta del tipo di database (primo avvio)
  const netConfig = () => ({ enabled: false, port: DEFAULT_PORT, ...(readConfig(CONFIG_FILE).network || {}) });

  async function openCore(key) {
    const db = openDatabase(DB_FILE, key);
    try { backup(db); } catch (e) { logError('backup', e); }
    const api = createApi(db, { onError: logError });
    const net = createNetServer({ api, db, tls: ensureTls(db), onError: logError, extraHosts: () => netConfig().hosts || [] });
    if (netConfig().enabled) await net.start(netConfig().port, NET_HOST);
    require('../server/webhooks').startWorker(db, { onError: logError });
    core = { db, api, net, key };
  }

  const firstRun = dbsetup.needsChoice(DATA_DIR, DB_FILE);
  const k = await keystore.loadOrCreateKey(DATA_DIR, DB_FILE, osProtect);
  if (k.key && firstRun) {
    chooseDb = k.key;
  } else if (k.key) {
    try { await openCore(k.key); } catch (e) {
      logError('openDatabase', e);
      dialog.showErrorBox('LibreCRM Server', `Impossibile aprire il database:\n${DB_FILE}\n\n${e.message}`);
      app.quit();
      return;
    }
  } else {
    lockReason = k.reason;
  }

  const currentUser = () => (core ? core.api.call('auth.status').data.user : null);
  const netInfo = () => ({ ...core.net.status(), ...netConfig() });

  async function setNetwork(p) {
    const port = Number(p && p.port) || netConfig().port;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return { ok: false, error: 'Porta non valida (1024-65535)' };
    const enabled = !!(p && p.enabled);
    await core.net.stop();
    if (enabled) await core.net.start(port, NET_HOST);
    writeConfig(CONFIG_FILE, { ...readConfig(CONFIG_FILE), network: { ...netConfig(), enabled, port } });
    return { ok: true, data: netInfo() };
  }

  // Altri indirizzi del server (es. nome MagicDNS della tailnet): inclusi nel QR, senza riavviare l'accesso.
  function setNetworkHosts(p) {
    const hosts = String((p && p.hosts) || '').split(/[\s,;]+/).map((h) => h.trim()).filter(Boolean);
    if (hosts.length > 5) return { ok: false, error: 'Massimo 5 indirizzi aggiuntivi' };
    for (const h of hosts) if (!/^[A-Za-z0-9.-]{1,253}$/.test(h)) return { ok: false, error: `Indirizzo non valido: ${h}` };
    writeConfig(CONFIG_FILE, { ...readConfig(CONFIG_FILE), network: { ...netConfig(), hosts } });
    return { ok: true, data: netInfo() };
  }

  // Database spostato su un altro PC o utente Windows: si sblocca con la chiave di recupero, poi la chiave
  // viene di nuovo protetta per questo PC.
  async function unlock(p) {
    let key;
    try { key = keystore.parseRecoveryKey(String((p && p.recoveryKey) || '')); } catch (e) { return { ok: false, error: e.message }; }
    try { await openCore(key); } catch (e) { return { ok: false, error: /errata/.test(e.message) ? 'Chiave di recupero errata' : e.message }; }
    await keystore.saveKey(DATA_DIR, key, osProtect.protect);
    lockReason = null;
    return { ok: true, data: true };
  }

  // Cambio cartella dati: copia cifrata del database e della chiave, poi riavvio sulla nuova cartella.
  async function changeDataDir() {
    if (process.env.LIBRECRM_DATA_DIR) return { ok: false, error: 'Cartella dati impostata dalla variabile LIBRECRM_DATA_DIR' };
    const dir = await pickFolder('Scegli la nuova cartella dei dati');
    if (!dir) return { ok: true, data: null };
    if (path.resolve(dir).toLowerCase() === path.resolve(DATA_DIR).toLowerCase()) return { ok: false, error: 'È già la cartella dati in uso' };
    const target = path.join(dir, DB_NAME);
    if (fs.existsSync(target)) {
      const { response } = await box({
        type: 'question', message: 'In questa cartella esiste già un database di LibreCRM.',
        detail: 'Vuoi usare quel database? I dati attuali NON verranno copiati e resteranno nella vecchia cartella. Se la sua chiave non è leggibile ti verrà chiesta la chiave di recupero.',
        buttons: ['Annulla', 'Usa il database esistente'], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) return { ok: true, data: null };
    } else if (core.db.external) {
      fs.copyFileSync(path.join(DATA_DIR, 'database.json'), path.join(dir, 'database.json'));
      await keystore.saveKey(dir, core.key, osProtect.protect);
    } else {
      copyDatabase(core.db, target);
      await keystore.saveKey(dir, core.key, osProtect.protect);
    }
    writeConfig(CONFIG_FILE, { ...readConfig(CONFIG_FILE), dataDir: dir });
    await box({ type: 'info', message: 'Cartella dati aggiornata. LibreCRM verrà riavviato.', detail: `Nuova cartella: ${dir}\nLa copia precedente resta in: ${DATA_DIR}` });
    await core.net.stop();
    core.db.close();
    app.relaunch();
    app.exit(0);
    return { ok: true, data: dir };
  }

  async function firstRunDatabase(action, p) {
    if (action === 'dbTest') return { ok: true, data: dbsetup.test(p) };
    if (action === 'pgInstall') {
      let r;
      try { r = await require('./pginstall').install({ onProgress: (s) => win && win.webContents.send('pg-progress', s) }); } catch (e) { logError('pgInstall', e); return { ok: false, error: e.message }; }
      dbsetup.choose(DATA_DIR, r.config, chooseDb);
      await openCore(chooseDb);
      chooseDb = null;
      return { ok: true, data: { superPassword: r.superPassword } };
    }
    if (p && p.engine === 'sqlite') await openCore(chooseDb);
    else { dbsetup.choose(DATA_DIR, p, chooseDb); await openCore(chooseDb); }
    chooseDb = null;
    return { ok: true, data: true };
  }

  // Sposta i dati dal database cifrato a un server database vuoto, poi riavvia sul nuovo database.
  async function migrateDatabase(p) {
    if (core.db.external) return { ok: false, error: 'I dati sono già su un server database' };
    try { backup(core.db); } catch (e) { logError('backup', e); }
    const r = dbsetup.migrate(DATA_DIR, core.db, p, core.key);
    await box({ type: 'info', message: 'Dati spostati sul server database. LibreCRM verrà riavviato.', detail: `${r.rows} righe copiate e verificate.
Il database cifrato precedente resta nella cartella dati come copia.` });
    await core.net.stop();
    core.db.close();
    app.relaunch();
    app.exit(0);
    return { ok: true, data: r };
  }

  ipcMain.handle('api', (_e, method, payload) => (core
    ? core.api.call(String(method), payload)
    : { ok: false, error: 'Database bloccato: inserisci la chiave di recupero' }));

  ipcMain.handle('system', async (_e, action, payload) => {
    try {
      if (action === 'startup') {
        if (chooseDb) return { ok: true, data: { mode: 'server', chooseDb: true, canInstallPg: process.platform === 'win32' } };
        const st = { mode: 'server', locked: !core, lockReason };
        // La chiave di recupero si mostra solo durante la configurazione iniziale (nessun utente ancora creato).
        if (core && core.api.call('auth.status').data.needsSetup) st.recoveryKey = keystore.formatRecoveryKey(core.key);
        return { ok: true, data: st };
      }
      if (action === 'unlock') return core ? { ok: true, data: true } : await unlock(payload);
      // Primo avvio: scelta del database (prima che esista un utente)
      if (chooseDb && ['dbTest', 'dbChoose', 'pgInstall'].includes(action)) return await firstRunDatabase(action, payload);
      const user = currentUser();
      if (!user) return { ok: false, error: 'Sessione scaduta' };
      if (action === 'pdf') {
        const res = core.api.call('documents.get', { id: payload && payload.id });
        if (!res.ok) return res;
        return await savePdf(win, res.data, core.api.call('settings.get').data);
      }
      if (action === 'xml') {
        const res = core.api.call('documents.fatturapa', { id: payload && payload.id });
        return res.ok ? await saveXml(win, res.data) : res;
      }
      if (user.role !== 'admin') return { ok: false, error: 'Operazione riservata agli amministratori' };
      if (action === 'backup') return core.db.external ? { ok: false, error: 'Con un server database i backup si fanno con gli strumenti del server (es. pg_dump, mysqldump)' } : { ok: true, data: backup(core.db) };
      if (action === 'dbInfo') return { ok: true, data: dbsetup.describe(DATA_DIR, core.db) };
      if (action === 'dbTest') return { ok: true, data: dbsetup.test(payload) };
      if (action === 'dbMigrate') return await migrateDatabase(payload);
      if (action === 'openBackups') { fs.mkdirSync(BACKUP_DIR, { recursive: true }); await shell.openPath(BACKUP_DIR); return { ok: true, data: true }; }
      if (action === 'changeDataDir') return await changeDataDir();
      if (action === 'updateCheck') {
        const r = await dialog.showOpenDialog(win, { title: 'Pacchetto di aggiornamento LibreCRM', properties: ['openFile'], filters: [{ name: 'Aggiornamento LibreCRM', extensions: ['exe'] }] });
        if (r.canceled || !r.filePaths[0]) return { ok: true, data: null };
        try { pendingUpdate = update.verify(fs.readFileSync(r.filePaths[0]), { trustedKeys: update.trustedKeys(core.db), platform: 'win32', currentVersion: app.getVersion() }); } catch (e) { pendingUpdate = null; return { ok: false, error: e.message }; }
        return { ok: true, data: pendingUpdate.manifest };
      }
      if (action === 'updateInstall') {
        if (!pendingUpdate) return { ok: false, error: 'Scegli e verifica prima il pacchetto' };
        const { manifest, payload: exe } = pendingUpdate;
        const file = backup(core.db);
        const setup = path.join(os.tmpdir(), `LibreCRM-Server-Setup-${manifest.version}.exe`);
        fs.writeFileSync(setup, exe);
        pendingUpdate = null;
        // Installer NSIS silenzioso: sostituisce i file e riapre LibreCRM (--force-run). Windows chiede il consenso UAC.
        spawn(setup, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
        setTimeout(() => app.quit(), 500);
        return { ok: true, data: { version: manifest.version, backup: path.basename(file) } };
      }
      if (action === 'network') return await setNetwork(payload);
      if (action === 'networkHosts') return setNetworkHosts(payload);
      if (action === 'info') return { ok: true, data: { dataDir: DATA_DIR, version: app.getVersion(), network: netInfo() } };
      if (action === 'pairing') {
        if (!core.net.status().running) return { ok: false, error: 'Attiva prima l\'accesso dai client' };
        return { ok: true, data: { ...core.net.createPairing({ kind: payload && payload.kind, name: payload && payload.name, createdBy: user.id }), ...netInfo() } };
      }
      if (action === 'devices') return { ok: true, data: core.net.devices() };
      if (action === 'revokeDevice') return { ok: true, data: core.net.revokeDevice(Number(payload && payload.id), user.id) };
      return { ok: false, error: 'Operazione non disponibile' };
    } catch (e) {
      if (e instanceof require('../server/validate').AppError) return { ok: false, error: e.message };
      logError('system.' + action, e);
      return { ok: false, error: 'Errore imprevisto. Dettagli salvati nel file di log.' };
    }
  });

  // Nessun permesso del browser (camera, notifiche, ecc.) è necessario.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  Menu.setApplicationMenu(null);

  win = createMainWindow('LibreCRM Server');
  app.on('before-quit', () => { if (core) { core.net.stop(); try { core.db.close(); } catch { /* già chiuso */ } } });
});

app.on('window-all-closed', () => app.quit());
