'use strict';
// E2E sblocco: database cifrato la cui chiave protetta non è leggibile (come dopo un trasloco su un altro PC).
// L'app deve chiedere la chiave di recupero, rifiutare quella sbagliata, aprire con quella giusta e riproteggere la chiave.
// Uso: electron test/unlock-e2e.js
const { app, BrowserWindow, safeStorage } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDatabase } = require('../server/db');
const { formatRecoveryKey } = require('../server/keystore');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-unlock-e2e-'));
const DATA = path.join(ROOT, 'dati');
fs.mkdirSync(DATA);
app.setPath('userData', path.join(ROOT, 'userdata'));
process.env.LIBRECRM_DATA_DIR = DATA;

const key = crypto.randomBytes(32);
const db = openDatabase(path.join(DATA, 'librecrm.db'), key);
db.prepare("INSERT INTO settings (key, value) VALUES ('company_name', 'Trasloco Spa')").run();
db.close();
fs.writeFileSync(path.join(DATA, 'librecrm.key'), Buffer.from('protetta-da-un-altro-pc'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (cond, msg) => { console.log(cond ? '  ✔' : '  ✖', msg); if (!cond) ok = false; };

require('../electron/main.js');

app.whenReady().then(async () => {
  try {
    let win;
    for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(100);
    for (let i = 0; i < 60 && !(await win.webContents.executeJavaScript("!!document.querySelector('.login-card')").catch(() => false)); i++) await sleep(250);
    const t = (js) => win.webContents.executeJavaScript(`(async () => { ${js} })()`, true);
    const text = () => t('return document.body.innerText');
    const setKey = (k) => t(`const el = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(k)});
      el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.btn.primary').click();`);

    check((await text()).includes('Database bloccato'), 'Chiave non leggibile: richiesta la chiave di recupero');
    check(!(await t("return (await window.crm.call('companies.list')).ok")), 'API ferma finché il database è bloccato');
    await setKey(formatRecoveryKey(crypto.randomBytes(32))); await sleep(600);
    check((await text()).includes('Chiave di recupero errata'), 'Chiave di recupero sbagliata rifiutata');
    await setKey(formatRecoveryKey(key).toLowerCase().replace(/-/g, ' ')); await sleep(1200);
    check((await text()).includes('Benvenuto in LibreCRM') || (await text()).includes('Crea l\'amministratore'), 'Chiave giusta: database aperto');
    const hex = (await safeStorage.decryptStringAsync(fs.readFileSync(path.join(DATA, 'librecrm.key')))).result;
    check(hex === key.toString('hex'), 'Chiave protetta di nuovo per questo PC');
  } catch (e) {
    console.log('  ✖ Errore:', e.message); ok = false;
  }
  console.log(ok ? '\nE2E sblocco: OK' : '\nE2E sblocco: FALLITO');
  BrowserWindow.getAllWindows().forEach((w) => w.destroy());
  await sleep(300);
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignora */ }
  app.exit(ok ? 0 : 1);
});
