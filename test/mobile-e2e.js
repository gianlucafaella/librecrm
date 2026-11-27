'use strict';
// E2E interfaccia Android: il bundle mobile (lo stesso dell'APK) gira in una finestra 375×812 contro un server reale.
// Il plugin nativo PinnedHttp è sostituito da un equivalente Node (test/mobile-preload.js) con la stessa interfaccia:
// fetchCert → impronta del certificato; post → richiesta HTTPS accettata solo se il certificato ha l'impronta attesa.
// Il codice Java del plugin NON è coperto da questo test (serve un telefono o un emulatore).
// Uso: npm run build:ui && electron test/mobile-e2e.js
const { app, BrowserWindow, ipcMain } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const https = require('https');
const { openDatabase } = require('../server/db');
const { createApi } = require('../server/services');
const { createNetServer, ensureTls } = require('../server/net');
const totp = require('../server/totp');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-mobile-e2e-'));
app.setPath('userData', path.join(ROOT, 'ud'));
const PORT = 19000 + Math.floor(Math.random() * 1000);
const SHOTS = path.join(__dirname, 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (cond, msg) => { console.log(cond ? '  ✔' : '  ✖', msg); if (!cond) ok = false; };

// --- Server reale ---
const db = openDatabase(path.join(ROOT, 'server.db'), crypto.randomBytes(32));
const api = createApi(db);
const en = api.call('auth.setup', { username: 'admin', full_name: 'Anna Admin', password: 'Password1' }).data;
const secret = en.secret.replace(/\s/g, '');
api.call('auth.enroll2fa', { code: totp.codeAt(secret, totp.currentStep()) });
// Fase 2: causale personalizzata e campo personalizzato, visibili sul telefono
const of = api.call('doctypes.save', { name: 'Ordine conto lavoro', plural: 'Ordini conto lavoro', model: 'order', prefix: 'OCL', direction: 'purchase', section_id: 1, direct: true }).data.code;
// Fase 3: articolo di magazzino, consultabile dal telefono
const vite = api.call('products.save', { code: 'VITE-10', name: 'Vite inox', price: 0.5, barcode: '8001234567890' }).data.id;
// Blocco C: secondo magazzino e ordine confermato da prelevare con il terminale
const furgone = api.call('warehouses.save', { name: 'Furgone' }).data.id;
// Correzioni 2.1.0: ubicazione a livelli dell'articolo nel magazzino principale
const zona = api.call('locations.save', { warehouse_id: 1, name: 'Zona A' }).data.id;
const scaffale = api.call('locations.save', { warehouse_id: 1, parent_id: zona, name: 'Scaffale 3' }).data.id;
api.call('products.setLocation', { product_id: vite, warehouse_id: 1, location_id: scaffale });
const gara = api.call('fields.save', { entity: 'opportunities', label: 'Gara pubblica', kind: 'bool' }).data.id;
const meta = api.call('users.meta').data;
const perms = structuredClone(meta.defaults);
perms.mobile.invoice = { view: false }; // niente fatture sul telefono
perms.mobile.companies.create = false;
perms.mobile[of] = { view: true };
perms.mobile.terminal = { view: true, create: true }; // Magazzino rapido
perms.mobile.quote = { view: true, create: true, edit: true }; // Correzioni 2.1.0: documenti creati dal telefono
api.call('users.save', { username: 'mario', full_name: 'Mario Bianchi', password: 'Mario2026', role: 'sales', permissions: perms });
const az = api.call('companies.save', { name: 'Rossi Srl', city: 'Milano' }).data;
// Fase 4: ticket assegnato al tecnico Mario
const marioId = api.call('users.list').data.find((u) => u.username === 'mario').id;
const preventivo = api.call('documents.save', { type: 'quote', company_id: az.id, date: '2026-03-01', items: [{ description: 'Vite', quantity: 2, unit_price: 1, vat_rate: 22, product_id: vite }] }).data.id;
const ordine = api.call('documents.convert', { id: preventivo }).data.id;
const tk = api.call('tickets.save', { company_id: az.id, subject: 'Caldaia in blocco', priority: 'urgent', owner_id: marioId }).data.id;
const net = createNetServer({ api, db, tls: ensureTls(db), extraHosts: () => ['127.0.0.2', '127.0.0.1'] });

// --- Equivalente dei plugin Java ---
const deviceCalls = [];
ipcMain.handle('device.record', (_e, name, o) => { deviceCalls.push({ call: name, ...o }); });
const certs = new Map(); // impronta → PEM
const sha = (der) => crypto.createHash('sha256').update(der).digest('hex');
ipcMain.handle('pinned.fetchCert', (_e, { host, port, timeout = 15000 }) => new Promise((resolve, reject) => {
  const s = tls.connect({ host, port, rejectUnauthorized: false, timeout }, () => {
    const der = s.getPeerCertificate().raw; s.end();
    const fp = sha(der);
    certs.set(fp, `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`);
    resolve({ fingerprint: fp });
  });
  s.on('error', reject);
  s.on('timeout', () => { s.destroy(); reject(new Error('timeout')); });
}));
ipcMain.handle('pinned.post', (_e, { host, port, fingerprint, path: p, headers, body }) => new Promise((resolve) => {
  const req = https.request({
    host, port, path: p, method: 'POST', ca: certs.get(fingerprint) || '',
    checkServerIdentity: (_h, c) => (sha(c.raw) === fingerprint ? undefined : new Error('pin')),
    headers: { 'Content-Type': 'application/json', ...headers },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  // Come il plugin Java: errore prima della connessione = "non connesso" (codice NOT_SENT), altrimenti "pin".
  let connected = false;
  req.on('socket', (sk) => { if (!sk.connecting) connected = true; else sk.once('connect', () => { connected = true; }); });
  req.on('error', (e) => resolve({ error: (connected ? 'pin: ' : 'non connesso: ') + e.message }));
  req.end(body);
}));

app.whenReady().then(async () => {
  let win;
  try {
    const st = await net.start(PORT, '127.0.0.1');
    win = new BrowserWindow({ width: 375, height: 812, show: false, webPreferences: { preload: path.join(__dirname, 'mobile-preload.js'), contextIsolation: true, sandbox: false } });
    await win.loadFile(path.join(__dirname, '..', 'dist-mobile', 'index.html'));
    await sleep(800);
    const t = (js) => win.webContents.executeJavaScript(`(async () => { ${js} })()`, true);
    const text = () => t('return document.body.innerText');
    const shot = (n) => win.webContents.capturePage().then((img) => fs.writeFileSync(path.join(SHOTS, n + '.png'), img.toPNG()));
    await t(`window.__set = (label, value) => {
      const f = [...document.querySelectorAll('.field')].find((x) => x.textContent.trim().startsWith(label));
      if (!f) throw new Error('Campo non trovato: ' + label);
      const el = f.querySelector('input,select,textarea');
      const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    }; window.__click = (txt) => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === txt).pop(); if (!b) throw new Error('Pulsante non trovato: ' + txt); b.click(); }; true`);

    check((await text()).includes('Collega LibreCRM'), 'Primo avvio: schermata di abbinamento');
    await shot('11-mobile-abbinamento');
    const pc = net.createPairing({ kind: 'mobile', name: 'Telefono Mario', createdBy: 1 });
    await t(`__set('Indirizzo del server','127.0.0.1:${PORT}'); __set('Impronta del server','ZZZZ-ZZZZ-ZZZZ-ZZZZ'); __set('Codice di abbinamento','${pc.code}'); __click('Collega')`);
    await sleep(700);
    check((await text()).includes('non corrisponde'), 'Impronta sbagliata: abbinamento interrotto');
    const desk = net.createPairing({ kind: 'desktop', createdBy: 1 });
    await t(`__set('Impronta del server','${st.shortFingerprint}'); __set('Codice di abbinamento','${desk.code}'); __click('Collega')`);
    await sleep(700);
    check((await text()).includes('per un PC client') && net.devices().length === 0, 'Codice per PC rifiutato senza registrare dispositivi');
    await t(`__set('Codice di abbinamento','${pc.code}'); __click('Collega')`);
    await sleep(900);
    check((await text()).includes('Accedi a LibreCRM'), 'Abbinamento riuscito');

    await t(`__set('Nome utente','mario'); __set('Password','Mario2026'); __click('Accedi')`);
    await sleep(1200);
    const tabs = await t(`return [...document.querySelectorAll('.tabs button')].map((b) => b.textContent)`);
    check((await text()).includes('Ciao, Mario'), 'Login utente');
    check(tabs.includes('Clienti') && tabs.includes('Documenti'), 'Schede visibili secondo i permessi Android');
    check(tabs.length === 5 && tabs[4] === 'Altro', 'Menu in basso: 4 schede principali + Altro');
    check(await t(`return document.documentElement.dataset.theme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') && localStorage.getItem('librecrm.theme') === 'system'`), 'Tema dell\'app: quello del sistema');
    await shot('12-mobile-home');
    await t(`__click('Documenti')`); await sleep(700);
    const segs = await t(`return document.body.innerText`);
    check(segs.includes('Preventivi') && !segs.includes('Fatture'), 'Fatture nascoste (permesso Android tolto)');
    check(segs.includes('Ordini conto lavoro'), 'Causale personalizzata visibile con permesso Android');
    // Correzioni 2.1.0: nuovo preventivo dal telefono con articolo scelto dall'elenco, PDF e allegato
    await t(`document.querySelector('.fab').click()`); await sleep(700);
    await t(`__set('Cliente','${az.id}'); __click('Scegli articolo')`); await sleep(500);
    await t(`[...document.querySelectorAll('.row')].find((r) => r.textContent.includes('VITE-10')).click()`); await sleep(300);
    await t(`__set('Quantità','3'); [...document.querySelectorAll('button')].filter((b) => /Salva/.test(b.textContent)).pop().click()`); await sleep(1200);
    const qPhone = api.call('documents.list', { type: 'quote' }).data.find((d) => d.id !== preventivo);
    const qItems = qPhone && api.call('documents.get', { id: qPhone.id }).data.items;
    check(qItems && qItems.length === 1 && qItems[0].product_id === vite && qItems[0].quantity === 3 && qItems[0].description === 'Vite inox', 'Documento creato dal telefono con articolo scelto dall\'elenco');
    await t(`__click('PDF / Stampa')`); await sleep(800);
    const pr = deviceCalls.find((c) => c.call === 'printHtml');
    check(pr && /\.pdf$/.test(pr.name) && pr.html.includes('Vite inox'), 'PDF del documento dal telefono (stampa di sistema)');
    await t(`const i = document.querySelector('input[type=file]'); const dt = new DataTransfer(); dt.items.add(new File(['ciao'], 'nota.txt', { type: 'text/plain' }));
      i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); true`); await sleep(1000);
    await t(`[...document.querySelectorAll('.row')].find((r) => r.textContent.includes('nota.txt')).click()`); await sleep(800);
    const of1 = deviceCalls.find((c) => c.call === 'openFile');
    check(api.call('attachments.list', { document_id: qPhone.id }).data.length === 1 && of1 && of1.name === 'nota.txt' && of1.data === Buffer.from('ciao').toString('base64'), 'Allegato aggiunto e aperto dal telefono');
    await t(`history.back()`); await sleep(400);
    await t(`__click('Clienti')`); await sleep(700);
    check((await text()).includes('Rossi Srl'), 'Dati letti dal server via HTTPS pinnato');
    check(!(await t(`return !!document.querySelector('.fab')`)), 'Nessun pulsante "nuovo" senza permesso di creazione');
    await t(`__click('Opportunità')`); await sleep(700);
    await t(`document.querySelector('.fab').click()`); await sleep(500);
    await t(`__set('Titolo','Dal telefono'); __set('Azienda','${az.id}'); __set('Valore','900')`);
    await t(`[...document.querySelectorAll('.field.check')].find((l) => l.textContent.includes('Gara pubblica')).querySelector('input').click()`);
    await t(`[...document.querySelectorAll('button')].filter((b) => /Salva/.test(b.textContent)).pop().click()`); await sleep(1000);
    const fromPhone = api.call('opportunities.list').data.find((o) => o.title === 'Dal telefono');
    check(!!fromPhone, 'Opportunità creata dal telefono salvata sul server');
    check(fromPhone && JSON.parse(fromPhone.custom || '{}')[gara] === true, 'Campo personalizzato compilato dal telefono');

    // Tecnico: ticket assegnato, intervento registrato dal telefono
    await t(`__click('Altro')`); await sleep(300);
    await t(`__click('Assistenza')`); await sleep(800);
    check((await text()).includes('Caldaia in blocco'), 'Ticket assegnato visibile nella scheda Assistenza');
    await t(`[...document.querySelectorAll('.row')].find((r) => r.textContent.includes('Caldaia in blocco')).click()`); await sleep(800);
    await t(`[...document.querySelectorAll('button')].find((b) => b.textContent === '+ Intervento').click()`); await sleep(500);
    await t(`__set('Ore','1.5'); __set('Lavoro svolto','Pulito bruciatore')`);
    // Foto certificata: la fotocamera è simulata con un canvas animato
    await t(`const fake = async () => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d');
      setInterval(() => { x.fillStyle = '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'); x.fillRect(0, 0, 640, 480); }, 50); return c.captureStream(10); };
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = fake; else Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: fake } }); true`);
    await t(`__click('📷 Scatta foto')`); await sleep(1200);
    await t(`__click('Scatta')`); await sleep(800);
    check(await t(`return !!document.querySelector('.shot-preview') && ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Scatta')`),
      'Dopo lo scatto: anteprima e niente scatto continuo');
    await t(`__click("📷 Scatta un'altra foto")`); await sleep(300);
    await t(`__click('Scatta')`); await sleep(800);
    await t(`__click('Fine')`); await sleep(300);
    check(await t(`return document.querySelectorAll('.thumb img').length === 2`), 'Due foto scattate (seconda col tasto) e mostrate nel modulo');
    await t(`document.querySelector('.thumb img').click()`); await sleep(300);
    check(await t(`return !!document.querySelector('.gallery img') && document.querySelector('.gallery').textContent.includes('Foto 1 di 2')`), 'Foto visibile a schermo intero dal modulo');
    await t(`__click('Chiudi')`); await sleep(200);
    await t(`[...document.querySelectorAll('button')].filter((b) => /Salva/.test(b.textContent)).pop().click()`); await sleep(1500);
    const fromTech = api.call('tickets.get', { id: tk }).data;
    check(fromTech.interventions.length === 1 && fromTech.interventions[0].hours === 1.5 && fromTech.status === 'in_progress', 'Intervento registrato dal telefono');
    const ph = fromTech.interventions[0]?.photos?.[0] && api.call('interventions.photo', { id: fromTech.interventions[0].photos[0].id }).data;
    check(ph && ph.valid && ph.meta.gps.lat === 45.464211 && ph.meta.device.model === 'T1' && ph.meta.device.id === 'a1b2c3d4e5f60718' && ph.meta.offline === false && !ph.meta.clock_warning,
      'Foto certificata: firma valida, GPS e dati del telefono registrati');
    await t(`__click('📷 Vedi foto (2)')`); await sleep(1000);
    check(await t(`return !!document.querySelector('.gallery img') && document.querySelector('.gallery').textContent.includes('Firma valida')`), "Foto dell'intervento visibili dall'app");
    await t(`__click('Chiudi')`); await sleep(200);
    // Senza rete: l'intervento resta in coda sul telefono e parte al ritorno del server (una sola volta)
    await net.stop();
    await t(`__click('+ Intervento')`); await sleep(400);
    await t(`__set('Ore','0.5'); __set('Lavoro svolto','Verifica senza rete')`);
    await t(`[...document.querySelectorAll('button')].filter((b) => /Salva/.test(b.textContent)).pop().click()`); await sleep(4000);
    check((await text()).includes('da inviare') && !!(await t(`return !!document.querySelector('.offline-bar')`)), 'Senza rete: intervento in coda sul telefono');
    await t(`document.querySelector('.sheet .back').click()`); await sleep(300);
    await t(`__click('Clienti')`); await sleep(800);
    check((await text()).includes('Rossi Srl'), 'Senza rete: aziende consultabili dai dati salvati');
    await net.start(PORT, '127.0.0.1');
    // Il riavvio del server chiude le sessioni: nuovo accesso, poi la coda parte da sola
    await t(`__click('Altro')`); await sleep(1500);
    await t(`__set('Nome utente','mario'); __set('Password','Mario2026'); __click('Accedi')`); await sleep(2500);
    await t(`__click('Altro')`); await sleep(800);
    const after = api.call('tickets.get', { id: tk }).data.interventions;
    check(after.length === 2 && after.some((i) => i.description === 'Verifica senza rete') && (await text()).includes('tutto inviato'), 'Rete tornata: coda inviata una sola volta');
    await t(`__click('Assistenza')`); await sleep(500);
    await t(`document.querySelector('.sheet .back, .sheet button')?.click()`); await sleep(300);

    // Blocco C: Magazzino rapido. Il lettore laser scrive il codice e preme Invio: lo simuliamo così.
    const scan = (code) => t(`const i = document.querySelector('.scan-bar input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${code}');
      i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); true`);
    await t(`__click('Altro')`); await sleep(300);
    await t(`__click('Magazzino')`); await sleep(900);
    await t(`const i = document.querySelector('.scan-bar input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'inox');
      i.dispatchEvent(new Event('input', { bubbles: true })); true`); await sleep(300);
    await t(`[...document.querySelectorAll('.pick-list .row')].find((r) => r.textContent.includes('VITE-10')).click()`); await sleep(800);
    check((await text()).includes('Ubicazione: Zona A › Scaffale 3'), 'Terminale: articolo scelto dall\'elenco filtrato, con ubicazione');
    await t(`__click('Annulla')`); await sleep(200);
    await scan('8001234567890'); await sleep(700);
    check((await text()).includes('Vite inox'), 'Terminale: articolo trovato dal codice a barre');
    await t(`__set('Quantità','10')`); await t(`__click('Conferma carico')`); await sleep(800);
    check((await text()).includes('carico di 10 registrato'), 'Terminale: carico registrato');
    await t(`__click('Trasf.')`); await sleep(300);
    await t(`__set('A magazzino','${furgone}')`); await scan('VITE-10'); await sleep(700);
    await t(`__set('Quantità','4')`); await t(`__click('Conferma trasf.')`); await sleep(800);
    await t(`__click('Invent.')`); await sleep(300);
    await t(`__set('Magazzino','${furgone}')`); await scan('8001234567890'); await sleep(700);
    await t(`__set('Quantità contata','3')`); await t(`__click('Conferma invent.')`); await sleep(800);
    check((await text()).includes('rettifica -1'), 'Terminale: inventario con rettifica');
    const by = Object.fromEntries(api.call('products.get', { id: vite }).data.stockBy.map((w) => [w.name, w.stock]));
    check(by['Magazzino principale'] === 6 && by.Furgone === 3, 'Terminale: giacenze per magazzino corrette (6 + 3)');
    await shot('15-mobile-magazzino');
    await t(`__click('Prelievo')`); await sleep(700);
    await t(`[...document.querySelectorAll('.row')].find((r) => r.textContent.includes('Rossi Srl')).click()`); await sleep(800);
    await scan('8001234567890'); await sleep(200);
    check(await t(`return document.querySelector('.btn.primary.block').disabled`), 'Prelievo: incompleto con 1 pezzo su 2');
    await scan('8001234567890'); await sleep(200);
    await scan('000111'); await sleep(200);
    check((await text()).includes('non è in questo ordine'), 'Prelievo: codice estraneo segnalato');
    await t(`__click('Prelievo completato')`); await sleep(1000);
    check(api.call('documents.get', { id: ordine }).data.status === 'processing', 'Prelievo: ordine passato a "In lavorazione"');

    // Admin dal telefono: 2FA
    await t(`__click('Altro')`); await sleep(500);
    await sleep(1000); // elenchi di spedizioni e magazzino caricati in parallelo
    check(/MAGAZZINO[\s\S]*VITE-10/i.test(await text()), 'Magazzino consultabile dal telefono');
    await t(`__click('Esci')`); await sleep(800);
    await t(`__set('Nome utente','admin'); __set('Password','Password1'); __click('Accedi')`); await sleep(900);
    check((await text()).includes('Verifica in due passaggi'), 'Admin dal telefono: richiesto il codice 2FA');
    await t(`__set('Codice','${totp.codeAt(secret, totp.currentStep() + 1)}'); __click('Conferma')`); await sleep(1200);
    check((await text()).includes('Ciao, Anna'), 'Admin dal telefono: accesso con 2FA');

    // Revoca → l'app torna alla schermata di abbinamento
    net.revokeDevice(net.devices().find((d) => d.kind === 'mobile' && !d.revoked).id, 1);
    await t(`__click('Clienti')`); await sleep(1000);
    check((await text()).includes('Collega LibreCRM'), 'Telefono revocato: torna all\'abbinamento');

    // Fase 5: abbinamento dal link del QR e ripiego su un altro indirizzo del server
    const pl = net.createPairing({ kind: 'mobile', name: 'Telefono remoto', createdBy: 1 });
    await t(`__set('Indirizzo del server', ${JSON.stringify(pl.link)})`); await sleep(300);
    check((await text()).includes('QR letto') && !(await text()).includes('Impronta del server'), 'Telefono: link del QR riconosciuto');
    await t(`__click('Collega')`); await sleep(1500);
    const pair1 = await t(`return JSON.parse(localStorage.getItem('librecrm.pairing'))`);
    check((await text()).includes('Accedi a LibreCRM') && pair1.host === '127.0.0.1' && pair1.hosts.includes('127.0.0.2'), 'Telefono: abbinato dal link, indirizzi alternativi salvati');
    await net.stop(); await net.start(PORT, '127.0.0.2');
    await t(`__set('Nome utente','mario'); __set('Password','Mario2026'); __click('Accedi')`); await sleep(1500);
    const pair2 = await t(`return JSON.parse(localStorage.getItem('librecrm.pairing'))`);
    check((await text()).includes('Ciao, Mario') && pair2.host === '127.0.0.2', 'Telefono: server su altro indirizzo (VPN), login riuscito e indirizzo ricordato');
  } catch (e) {
    console.log('  ✖ Errore:', e.message); ok = false;
  } finally {
    console.log(ok ? '\nE2E mobile: tutti i controlli superati' : '\nE2E mobile: FALLITO');
    await net.stop();
    db.close();
    try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignora */ }
    app.exit(ok ? 0 : 1);
  }
});
