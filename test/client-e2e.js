'use strict';
// E2E LibreCRM Client: avvia un server reale (core + HTTPS su 127.0.0.1) nello stesso processo,
// poi l'app client vera, che si abbina, accede e lavora solo attraverso la rete.
// Uso: electron test/client-e2e.js
const { app, BrowserWindow, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const { createNetServer, ensureTls } = require('../server/net');
const totp = require('../server/totp');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-client-e2e-'));
app.setPath('userData', path.join(ROOT, 'client'));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const SHOTS = path.join(__dirname, 'screenshots');
const PDF_FILE = path.join(ROOT, 'doc.pdf');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: PDF_FILE });
shell.openPath = async () => '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true, win;
const check = (cond, msg) => { console.log(cond ? '  ✔' : '  ✖', msg); if (!cond) ok = false; };

// --- Server ---
const db = openDatabase(path.join(ROOT, 'server.db'), require('crypto').randomBytes(32));
const api = createApi(db);
const en = api.call('auth.setup', { username: 'admin', full_name: 'Anna Admin', password: 'Password1' }).data;
const secret = en.secret.replace(/\s/g, '');
api.call('auth.enroll2fa', { code: totp.codeAt(secret, totp.currentStep()) });
api.call('users.save', { username: 'mario', full_name: 'Mario Bianchi', password: 'Mario2026', role: 'sales' });
const az = api.call('companies.save', { name: 'Rossi Srl', city: 'Milano' }).data;
api.call('opportunities.save', { title: 'Di Anna', company_id: az.id, amount: 100 });
const net = createNetServer({ api, db, tls: ensureTls(db), extraHosts: () => ['127.0.0.2', '127.0.0.1'] });

require('../electron/client.js');

const HELPERS = `localStorage.removeItem("librecrm.theme"); document.documentElement.dataset.theme = "light";
window.__t = {
  scope() { const m = document.querySelectorAll('.modal'); return m.length ? m[m.length - 1] : document; },
  setEl(el, value) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  },
  set(label, value) {
    const f = [...this.scope().querySelectorAll('.field')].find((x) => x.querySelector('span').textContent.trim().startsWith(label));
    if (!f) throw new Error('Campo non trovato: ' + label);
    this.setEl(f.querySelector('input,select,textarea'), value);
  },
  click(text, sel = 'button') {
    const b = [...this.scope().querySelectorAll(sel)].filter((x) => x.textContent.trim() === text).pop();
    if (!b) throw new Error('Elemento non trovato: ' + text); b.click();
  },
  text() { return document.body.innerText; },
};true`;

app.whenReady().then(async () => {
  try {
    const st = await net.start(PORT, '127.0.0.1');
    for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows()[0]); i++) await sleep(100);
    for (let i = 0; i < 60 && !(await win.webContents.executeJavaScript("!!document.querySelector('.login-card')").catch(() => false)); i++) await sleep(250);
    const t = (js) => win.webContents.executeJavaScript(`(async () => { ${js} })()`, true);
    await win.webContents.executeJavaScript(HELPERS, true);
    const text = () => t('return __t.text()');

    check((await text()).includes('Collega LibreCRM al server'), 'Primo avvio: richiesta di abbinamento');
    const pc = net.createPairing({ kind: 'desktop', name: 'PC Mario', createdBy: 1 });
    await t(`__t.set('Indirizzo del server','127.0.0.1:${PORT}'); __t.set('Impronta del server','AAAA-BBBB-CCCC-DDDD'); __t.set('Codice di abbinamento','${pc.code}'); __t.click('Collega')`);
    await sleep(800);
    check((await text()).includes('non corrisponde'), 'Impronta sbagliata: connessione interrotta prima di inviare il codice');
    await t(`__t.set('Impronta del server','${st.shortFingerprint}'); __t.click('Collega')`);
    await sleep(1200);
    check((await text()).includes('Accedi a LibreCRM') && (await text()).includes(`127.0.0.1:${PORT}`), 'Abbinamento riuscito: login verso il server');
    const saved = fs.readFileSync(path.join(ROOT, 'client', 'client.json'), 'utf8');
    check(!/[a-f0-9]{64}"/.test(saved.replace(/"fingerprint": "[a-f0-9]{64}"/, '')), 'Token del dispositivo salvato protetto (non in chiaro)');
    await win.webContents.capturePage().then((img) => fs.writeFileSync(path.join(SHOTS, '10-client-login.png'), img.toPNG()));

    await t(`__t.set('Nome utente','mario'); __t.set('Password','Mario2026'); __t.click('Accedi')`);
    await sleep(1000);
    check((await text()).includes('Ciao, Mario') && (await text()).includes('Client · 127.0.0.1'), 'Login utente dal client');
    check(!/configurazione/i.test(await text()), 'Nessuna area di configurazione nel client');
    await t(`[...document.querySelectorAll('.nav-item')].find((b) => b.textContent === 'Aziende').click()`); await sleep(700);
    check((await text()).includes('Rossi Srl'), 'Dati letti dal server via HTTPS');
    await t(`[...document.querySelectorAll('.nav-item')].find((b) => b.textContent === 'Opportunità').click()`); await sleep(500);
    await t(`__t.click('+ Nuova opportunità')`); await sleep(500);
    await t(`__t.set('Titolo','Dal client'); __t.set('Azienda','${az.id}'); __t.set('Valore','2500'); __t.click('Salva')`); await sleep(900);
    check(api.call('opportunities.list').data.some((o) => o.title === 'Dal client'), 'Opportunità creata dal client salvata sul server');
    check(!(await text()).includes('Di Anna'), 'Il client rispetta la visibilità per proprietario');

    // L'admin dal client: 2FA obbligatoria, ma niente configurazione
    await t(`document.querySelector('.me .icon-btn[title="Esci"]').click()`); await sleep(700);
    await t(`__t.set('Nome utente','admin'); __t.set('Password','Password1'); __t.click('Accedi')`); await sleep(900);
    check((await text()).includes('Verifica in due passaggi'), 'Admin dal client: richiesto il codice 2FA');
    await t(`__t.set('Codice','${totp.codeAt(secret, totp.currentStep() + 1)}'); __t.click('Conferma')`); await sleep(1000);
    check((await text()).includes('Ciao, Anna') && !/configurazione|Utenti e permessi/i.test(await text()), 'Admin dal client: lavora sui dati, nessuna area di configurazione');
    const r = await t(`return window.crm.call('users.list')`);
    check(!r.ok && /solo sul server/.test(r.error), 'Admin dal client: metodi di configurazione rifiutati dal server');

    // Revoca dal server: il client perde subito l'accesso
    net.revokeDevice(net.devices()[0].id, 1);
    const after = await t(`return window.crm.call('companies.list')`);
    check(!after.ok && /revocato/.test(after.error), 'Dispositivo revocato: accesso negato subito');

    // Fase 5: abbinamento con il link del QR (più indirizzi) e ripiego su un altro indirizzo
    const fg = await t(`return window.crm.system('forget')`);
    if (!fg.ok) throw new Error('forget: ' + fg.error);
    win.webContents.reload();
    await sleep(1500);
    for (let i = 0; i < 40 && !(await text().catch(() => '')).includes('Collega LibreCRM al server'); i++) await sleep(250);
    await win.webContents.executeJavaScript(HELPERS, true);
    const pl = net.createPairing({ kind: 'desktop', name: 'PC remoto', createdBy: 1 });
    await t(`__t.set('Indirizzo del server', ${JSON.stringify(pl.link)})`); await sleep(300);
    check((await text()).includes('Link valido') && !(await text()).includes('Impronta del server'), 'Link di abbinamento riconosciuto: impronta e codice non richiesti');
    await t(`__t.click('Collega')`); await sleep(1500);
    check((await text()).includes('Accedi a LibreCRM'), 'Abbinamento dal link: primo indirizzo raggiungibile scelto');
    const linked = JSON.parse(fs.readFileSync(path.join(ROOT, 'client', 'client.json'), 'utf8'));
    check(linked.host === '127.0.0.1' && linked.hosts.includes('127.0.0.2'), 'Indirizzi alternativi del server salvati');
    await t(`__t.set('Nome utente','mario'); __t.set('Password','Mario2026'); __t.click('Accedi')`); await sleep(1000);
    // Il server "cambia rete": ora risponde solo su 127.0.0.2
    await net.stop(); await net.start(PORT, '127.0.0.2');
    const moved = await t(`return window.crm.call('companies.list')`);
    const saved2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'client', 'client.json'), 'utf8'));
    // riavviare il server chiude le sessioni: "sessione scaduta" vuol dire che la richiesta è arrivata
    check((moved.ok || /Sessione scaduta/.test(moved.error)) && saved2.host === '127.0.0.2', 'Indirizzo non raggiungibile: il client passa all\'altro indirizzo e lo ricorda');
  } catch (e) {
    console.log('  ✖ Errore:', e.message); ok = false;
  } finally {
    console.log(ok ? '\nE2E client: tutti i controlli superati' : '\nE2E client: FALLITO');
    await net.stop();
    db.close();
    try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignora */ }
    app.exit(ok ? 0 : 1);
  }
});
