'use strict';
// E2E cartella dati: primo avvio con scelta della cartella, poi cambio cartella da Impostazioni.
// I dialoghi di Windows sono simulati. Uso: electron test/datadir-e2e.js
const { app, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

delete process.env.LIBRECRM_DATA_DIR;
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-dd-e2e-'));
const USER = path.join(ROOT, 'userdata'), DIR1 = path.join(ROOT, 'Dati LibreCRM'), DIR2 = path.join(ROOT, 'Nuova cartella');
app.setPath('userData', USER);

const picks = [DIR1, DIR2];
const boxes = [];
dialog.showMessageBox = async (...a) => { const o = a.find((x) => x && x.message); boxes.push(o.message); return { response: 0 }; };
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picks.shift()] });
const realExit = app.exit.bind(app);
let relaunched = false;
app.relaunch = () => { relaunched = true; };
app.exit = () => {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (cond, msg) => { console.log(cond ? '  ✔' : '  ✖', msg); if (!cond) ok = false; };

require('../electron/main.js');

app.whenReady().then(async () => {
  try {
    let win;
    for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(100);
    await sleep(1500);
    const cfg = () => JSON.parse(fs.readFileSync(path.join(USER, 'config.json'), 'utf8'));
    check(boxes[0] === 'Dove vuoi salvare i dati di LibreCRM?', 'Primo avvio: viene chiesta la cartella dati');
    const choose = await win.webContents.executeJavaScript("window.crm.system('dbChoose', { engine: 'sqlite' })", true);
    check(choose.ok, 'Primo avvio: scelto il database cifrato');
    check(fs.existsSync(path.join(DIR1, 'librecrm.db')), 'Database creato nella cartella scelta (con spazi nel nome)');
    check(fs.readdirSync(path.join(DIR1, 'backups')).length === 1, 'Backup automatico nella cartella scelta');
    check(cfg().dataDir === DIR1, 'Scelta salvata in config.json');
    check(!fs.existsSync(path.join(USER, 'librecrm.db')), 'Nessun database nella cartella di configurazione');

    const js = (s) => win.webContents.executeJavaScript(s, true);
    const en = await js("window.crm.call('auth.setup', { username: 'admin', full_name: 'Anna', password: 'Password1' })");
    const totp = require('../server/totp');
    await js(`window.crm.call('auth.enroll2fa', { code: '${totp.codeAt(en.data.secret.replace(/\s/g, ''), totp.currentStep())}' })`);
    await js("window.crm.call('companies.save', { name: 'Cliente da spostare' })");
    const r = await js("window.crm.system('changeDataDir')");
    check(r.ok && r.data === DIR2, 'Cambio cartella da Impostazioni');
    check(cfg().dataDir === DIR2 && relaunched, 'Config aggiornata e riavvio richiesto');
    const { safeStorage } = require('electron');
    const { openDatabase } = require('../server/db');
    check(fs.existsSync(path.join(DIR2, 'librecrm.key')), 'Chiave del database copiata (protetta) nella nuova cartella');
    const hex = (await safeStorage.decryptStringAsync(fs.readFileSync(path.join(DIR2, 'librecrm.key')))).result;
    let plainFails = false;
    try { openDatabase(path.join(DIR2, 'librecrm.db')).close(); } catch { plainFails = true; }
    check(plainFails, 'Il database copiato resta cifrato');
    const moved = openDatabase(path.join(DIR2, 'librecrm.db'), Buffer.from(hex, 'hex'));
    check(moved.prepare('SELECT name FROM companies').get()?.name === 'Cliente da spostare', 'Dati copiati nel nuovo database');
    check(moved.prepare('SELECT COUNT(*) c FROM users').get().c === 1, 'Utenti copiati');
    moved.close();
    check(fs.existsSync(path.join(DIR1, 'librecrm.db')), 'La copia precedente resta nella vecchia cartella');
  } catch (e) {
    console.log('ERRORE:', e.message); ok = false;
  }
  console.log(ok ? '\nE2E cartella dati: OK' : '\nE2E cartella dati: FALLITO');
  BrowserWindow.getAllWindows().forEach((w) => w.destroy());
  await sleep(300);
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignora */ }
  realExit(ok ? 0 : 1);
});
