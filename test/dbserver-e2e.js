'use strict';
// E2E server Windows con server database esterno (eseguito con LIBRECRM_TEST_PG / LIBRECRM_TEST_MYSQL):
//   electron test/dbserver-e2e.js choose  → primo avvio con scelta di PostgreSQL
//   electron test/dbserver-e2e.js migrate → database cifrato, poi "Sposta i dati" su MySQL/MariaDB dalle Impostazioni
const { app, BrowserWindow, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MODE = process.argv.includes('migrate') ? 'migrate' : 'choose';
const URL = MODE === 'choose' ? process.env.LIBRECRM_TEST_PG : process.env.LIBRECRM_TEST_MYSQL;
if (!URL) { console.log(`E2E server database (${MODE}): saltato, manca l'indirizzo del server di prova`); process.exit(0); }
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-dbs-e2e-'));
process.env.LIBRECRM_DATA_DIR = DATA;
app.setPath('userData', path.join(DATA, 'user'));
dialog.showMessageBox = async () => ({ response: 0 });
let relaunched = false;
app.relaunch = () => { relaunched = true; };
app.exit = () => {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (cond, msg) => { console.log(cond ? '  ✔' : '  ✖', msg); if (!cond) ok = false; };

// Database/schema vuoto con nome casuale sul server di prova.
async function emptyTarget() {
  const u = new globalThis.URL(URL);
  const name = `e2e_${crypto.randomBytes(4).toString('hex')}`;
  const base = { host: u.hostname, port: Number(u.port), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  if (MODE === 'choose') {
    const { Client } = require('pg');
    const c = new Client({ ...base, database: u.pathname.slice(1) });
    await c.connect(); await c.query(`CREATE DATABASE ${name}`); await c.end();
    return { engine: 'postgres', ...base, database: name };
  }
  const c = await require('mysql2/promise').createConnection({ ...base });
  await c.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`); await c.end();
  return { engine: 'mysql', ...base, database: name };
}

require('../electron/main.js');

app.whenReady().then(async () => {
  try {
    let win;
    for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(100);
    await sleep(1500);
    const js = (s) => win.webContents.executeJavaScript(s, true);
    const target = await emptyTarget();
    const st = (await js("window.crm.system('startup')")).data;
    check(st.chooseDb === true, 'Primo avvio: richiesta la scelta del database');

    const setupAdmin = async () => {
      const en = await js("window.crm.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' })");
      const totp = require('../server/totp');
      await js(`window.crm.call('auth.enroll2fa', { code: '${totp.codeAt(en.data.secret.replace(/\s/g, ''), totp.currentStep())}' })`);
    };

    if (MODE === 'choose') {
      const bad = await js(`window.crm.system('dbTest', ${JSON.stringify({ ...target, password: 'sbagliata' })})`);
      check(!bad.ok && /Connessione non riuscita/.test(bad.error), 'Password errata: errore chiaro');
      const t = await js(`window.crm.system('dbTest', ${JSON.stringify(target)})`);
      check(t.ok && t.data.empty && /PostgreSQL/.test(t.data.version), 'Prova connessione: database vuoto');
      const r = await js(`window.crm.system('dbChoose', ${JSON.stringify(target)})`);
      check(r.ok, 'PostgreSQL scelto: schema creato');
      const saved = fs.readFileSync(path.join(DATA, 'database.json'), 'utf8');
      check(!saved.includes(target.password) && JSON.parse(saved).password.tag, 'Password salvata cifrata in database.json');
      check(!fs.existsSync(path.join(DATA, 'librecrm.db')), 'Nessun file di database locale');
      await setupAdmin();
      const c = await js("window.crm.call('companies.save', { name: 'Su PostgreSQL' })");
      check(c.ok, 'Azienda salvata sul server database');
      const info = await js("window.crm.system('dbInfo')");
      check(info.ok && info.data.engine === 'postgres' && !('password' in info.data), 'Impostazioni: database in uso, senza password');
      const b = await js("window.crm.system('backup')");
      check(!b.ok && /strumenti del server/.test(b.error), 'Backup: rimanda agli strumenti del server database');
    } else {
      check((await js("window.crm.system('dbChoose', { engine: 'sqlite' })")).ok, 'Database cifrato scelto');
      await setupAdmin();
      await js("window.crm.call('companies.save', { name: 'Da spostare' })");
      const m = await js(`window.crm.system('dbMigrate', ${JSON.stringify(target)})`);
      check(m.ok && m.data.rows > 0 && relaunched, `Dati spostati su MySQL/MariaDB (${m.ok ? m.data.rows : m.error} righe) e riavvio`);
      const { openExternal } = require('../server/dbx');
      const db = openExternal(target);
      check(db.prepare('SELECT COUNT(*) n FROM companies WHERE name=?').get('Da spostare').n === 1, 'Azienda presente sul server database');
      check(db.prepare('SELECT COUNT(*) n FROM users').get().n === 1, 'Utente amministratore copiato');
      db.close();
      check(fs.existsSync(path.join(DATA, 'database.json')) && fs.existsSync(path.join(DATA, 'librecrm.db')), 'Configurazione salvata, il database cifrato resta come copia');
    }
  } catch (e) {
    ok = false;
    console.log('ERRORE:', e.stack || e);
  }
  console.log(`\nE2E server database (${MODE}): ${ok ? 'OK' : 'FALLITO'}`);
  app.quit();
  process.exitCode = ok ? 0 : 1;
});
