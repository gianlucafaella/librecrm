'use strict';
// Test end-to-end: avvia l'app reale (Electron) con un database temporaneo e la pilota dall'interno,
// come farebbe un utente (compilazione campi, click, controllo testi). Uso: npm run e2e
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SHOTS = process.env.E2E_SHOTS || path.join(__dirname, 'screenshots');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-e2e-'));
process.env.LIBRECRM_DATA_DIR = DATA;
process.env.LIBRECRM_NET_HOST = '127.0.0.1'; // niente richiesta del firewall durante i test
const totp = require('../server/totp');
let secret = '', step2fa = 0;
// Codice 2FA come lo mostrerebbe l'app sul telefono (passo successivo a quello già usato: niente riuso).
const nextCode = () => { step2fa = Math.max(step2fa + 1, totp.currentStep()); return totp.codeAt(secret, step2fa); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let win, exitCode = 1;

const evaluate = (expr) => win.webContents.executeJavaScript(expr, true);
async function shot(name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(SHOTS, name + '.png'), img.toPNG());
}

// Helper iniettati nella pagina: compilano i campi come farebbe l'utente.
const HELPERS = `
localStorage.removeItem("librecrm.theme"); document.documentElement.dataset.theme = "light"; // schermate sempre nel tema chiaro
window.__t = {
  scope() { const m = document.querySelectorAll('.modal'); return m.length ? m[m.length - 1] : document; },
  setEl(el, value) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  },
  set(label, value) {
    const f = [...this.scope().querySelectorAll('.field')].find((x) => x.querySelector('span').textContent.trim().startsWith(label));
    if (!f) throw new Error('Campo non trovato: ' + label);
    const el = f.querySelector('input,select,textarea');
    if (el.tagName === 'SELECT' && !/^\\d+$/.test(value)) {
      const o = [...el.options].find((o) => o.textContent.trim() === value);
      if (!o) throw new Error('Opzione non trovata: ' + value);
      value = o.value;
    }
    this.setEl(el, value);
  },
  click(text, sel = 'button') {
    const b = [...this.scope().querySelectorAll(sel)].filter((x) => x.textContent.trim() === text).pop()
      || [...document.querySelectorAll(sel)].filter((x) => x.textContent.trim() === text).pop();
    if (!b) throw new Error('Elemento non trovato: ' + text);
    b.click();
  },
  text() { return document.body.innerText; },
  tick(text) {
    const l = [...this.scope().querySelectorAll('label.check')].find((x) => x.textContent.includes(text));
    if (!l) throw new Error('Casella non trovata: ' + text);
    const i = l.querySelector('input'); if (!i.checked) i.click();
  },
};`;

async function step(name, fn) {
  try { await fn(); await sleep(450); results.push(['OK', name]); console.log('  ✔', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  ✖', name, '→', e.message); await shot('FAIL-' + results.length).catch(() => {}); throw e; }
}
const t = (js) => evaluate(`(async () => { ${js} })()`);
const expectText = async (s) => { const txt = await t('return __t.text()'); if (!txt.includes(s)) throw new Error(`Testo atteso non trovato: "${s}" — a video: ${txt.replace(/\s+/g, ' ').slice(0, 300)}`); };
const noModalOpen = async () => { if (await t("return document.querySelectorAll('.modal').length")) throw new Error('Il modale è ancora aperto (salvataggio fallito?): ' + await t("return document.querySelector('.toast')?.textContent || ''")); };

async function connect() {
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(200);
  for (let i = 0; i < 60 && !(await evaluate("!!document.querySelector('.login-card, .app')").catch(() => false)); i++) await sleep(250);
  await evaluate(HELPERS + ";true");
}

app.on('quit', () => {
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* ignora */ }
  process.exit(exitCode);
});
// Il dialogo "Salva con nome" e l'apertura del PDF vengono simulati per poter verificare l'export.
fs.mkdirSync(SHOTS, { recursive: true });
const PDF_FILE = path.join(SHOTS, 'fattura-esempio.pdf');
fs.rmSync(PDF_FILE, { force: true });
const { dialog, shell } = require('electron');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: PDF_FILE });
shell.openPath = async () => '';
require('../electron/main.js');

app.whenReady().then(async () => {
  console.log('E2E: dati temporanei in', DATA);
  try {
    await connect();
    await sleep(300);
    await step('Primo avvio: scelta del database', async () => {
      await expectText('Dove salvare i dati');
      await t(`document.querySelectorAll('.choice input')[1].click()`);
      await expectText('Prova connessione');
      await expectText('Installa PostgreSQL su questo server');
      await t(`document.querySelectorAll('.choice input')[0].click()`);
      await shot('00-scelta-database');
      await t(`__t.click('Usa il database cifrato')`);
      await sleep(800);
    });
    await step('Primo avvio: chiave di recupero del database cifrato', async () => {
      await expectText('Benvenuto in LibreCRM');
      const key = await t(`return document.querySelector('.recovery-key code').textContent`);
      if (!/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/.test(key)) throw new Error('Chiave di recupero non valida: ' + key);
      if (!(await t(`return document.querySelector('.btn.primary').disabled`))) throw new Error('Si prosegue senza confermare il salvataggio');
      const raw = fs.readFileSync(path.join(DATA, 'librecrm.db'));
      if (raw.subarray(0, 15).toString() === 'SQLite format 3') throw new Error('Database non cifrato');
    });
    await shot('01-chiave-recupero');
    await step('Validazione password debole', async () => {
      await t(`__t.tick('Ho salvato'); __t.click('Continua')`); await sleep(300);
      await expectText('Crea l\'amministratore');
      await t(`__t.set('Nome e cognome','Anna Admin'); __t.set('Nome utente','admin'); __t.set('Password','debole'); __t.set('Ripeti password','debole');`);
      await t(`__t.click('Crea account')`); await sleep(300); await expectText('almeno 8 caratteri');
    });
    await step('Creazione admin con attivazione 2FA', async () => {
      await t(`__t.set('Password','Password1'); __t.set('Ripeti password','Password1'); __t.click('Crea account')`);
      await sleep(600); await expectText('Attiva la verifica in due passaggi');
      if (!(await t(`return document.querySelector('.mfa-setup img').naturalWidth > 0`))) throw new Error('QR code non visualizzato');
      secret = (await t(`return document.querySelector('code.secret').textContent`)).replace(/\s/g, '');
      await t(`__t.set('Codice dall\\'app','123456'); __t.click('Conferma')`); await sleep(400); await expectText('non valido');
    });
    await shot('02-attiva-2fa');
    await step('Codici di recupero e accesso', async () => {
      await t(`__t.set('Codice dall\\'app','${nextCode()}'); __t.click('Conferma')`); await sleep(600);
      await expectText('Codici di recupero');
      const n = await t(`return document.querySelectorAll('.codes code').length`);
      if (n !== 8) throw new Error('Attesi 8 codici, trovati ' + n);
      await t(`__t.tick('Li ho stampati'); __t.click('Continua')`); await sleep(700);
      await expectText('Ciao, Anna'); await expectText('Utenti e permessi');
    });
    await shot('02-dashboard-vuota');
    await step('Impostazioni azienda', async () => {
      await t(`__t.click('Impostazioni', '.nav-item')`); await sleep(300);
      await t(`__t.set('Ragione sociale','Mia Azienda Spa'); __t.set('Partita IVA','IT11122233344'); __t.set('Condizioni di pagamento predefinite','Bonifico 30 gg d.f.'); __t.click('Salva impostazioni')`);
      await sleep(300); await expectText('Impostazioni salvate');
    });
    await step('Nuova azienda', async () => {
      await t(`__t.click('Aziende', '.nav-item')`); await sleep(300);
      await t(`__t.click('+ Nuova azienda')`); await sleep(200);
      await t(`__t.set('Ragione sociale','Rossi Srl'); __t.set('Partita IVA','01234567890'); __t.set('Indirizzo','Via Roma 1'); __t.set('CAP','20100'); __t.set('Città','Milano'); __t.click('Salva')`);
      await sleep(300); await noModalOpen(); await expectText('Rossi Srl');
    });
    await step('Nuovo contatto', async () => {
      await t(`__t.click('Contatti', '.nav-item')`); await sleep(300);
      await t(`__t.click('+ Nuovo contatto')`); await sleep(300);
      await t(`__t.set('Nome','Giulia'); __t.set('Cognome','Rossi'); __t.set('Azienda','Rossi Srl'); __t.set('Email','giulia@rossi.it'); __t.click('Salva')`);
      await sleep(300); await noModalOpen(); await expectText('Giulia Rossi');
    });
    await step('Nuova opportunità', async () => {
      await t(`__t.click('Opportunità', '.nav-item')`); await sleep(300);
      await t(`__t.click('+ Nuova opportunità')`); await sleep(400);
      await t(`__t.set('Titolo','Fornitura 50 licenze'); __t.set('Azienda','Rossi Srl')`); await sleep(150);
      await t(`__t.set('Contatto','Giulia Rossi'); __t.set('Valore','12000'); __t.set('Fase','Qualificazione'); __t.set('Chiusura prevista','2026-12-31'); __t.click('Salva')`);
      await sleep(400); await noModalOpen(); await expectText('Fornitura 50 licenze'); await expectText('25%');
    });
    await step('Pipeline Kanban', async () => { await t(`__t.click('Pipeline', '.nav-item')`); await sleep(400); await expectText('Qualificazione'); });
    await shot('03-pipeline');
    await step('Da opportunità a preventivo', async () => {
      await t(`[...document.querySelectorAll('.kcard')][0].click()`); await sleep(400);
      await t(`__t.click('Crea preventivo')`); await sleep(800);
      await expectText('Preventivo PRV-'); await expectText('Opportunità Fornitura 50 licenze');
      const terms = await t(`return [...__t.scope().querySelectorAll('input')].map((i) => i.value).join('|')`);
      if (!terms.includes('Bonifico 30 gg d.f.')) throw new Error('Condizioni di pagamento predefinite non applicate');
    });
    await step('Modifica righe preventivo e totali', async () => {
      await t(`__t.click('+ Aggiungi riga')`); await sleep(200);
      await t(`const rows = __t.scope().querySelectorAll('.items tbody tr'); const r = rows[1].querySelectorAll('textarea,input');
        __t.setEl(r[0], 'Installazione e formazione'); __t.setEl(r[1], '2'); __t.setEl(r[2], '500');`);
      await sleep(200); await expectText('15.860,00'); // (12.000 + 2 × 500) + IVA 22%
    });
    await shot('04-preventivo');
    await step('Salvataggio preventivo', async () => { await t(`__t.click('Salva')`); await sleep(500); await expectText('Documento salvato'); await expectText('15.860,00'); });
    await step('Conversione preventivo → ordine', async () => {
      await t(`__t.click('Crea ordine')`); await sleep(400);
      await t(`__t.click('Crea ordine', '.modal-foot button')`); await sleep(900);
      await expectText('Ordine ORD-'); await expectText('← Preventivo PRV-');
    });
    await shot('05-ordine');
    await step('Nuova spedizione dall\'ordine', async () => {
      await t(`__t.click('Nuova spedizione')`); await sleep(400);
      await t(`__t.set('Stato','Spedita'); __t.set('Corriere','BRT'); __t.set('Numero tracking','BRT123456'); __t.set('Colli','2'); __t.click('Salva')`);
      await sleep(700); await expectText('Spedizione salvata'); await expectText('Spedito');
    });
    await step('Conversione ordine → fattura', async () => {
      await t(`__t.click('Crea fattura')`); await sleep(400);
      await t(`__t.click('Crea fattura', '.modal-foot button')`); await sleep(900);
      await expectText('Fattura FT-'); await expectText('Emessa');
    });
    await shot('06-fattura');
    await step('Fattura pagata', async () => {
      await t(`__t.setEl(__t.scope().querySelector('.modal-foot select'), 'paid')`); await sleep(500);
      await expectText('Stato aggiornato'); await expectText('sola lettura');
    });
    await step('Export PDF della fattura', async () => {
      await t(`__t.click('Esporta PDF')`);
      for (let i = 0; i < 20 && !fs.existsSync(PDF_FILE); i++) await sleep(250);
      const pdf = fs.readFileSync(PDF_FILE);
      if (pdf.subarray(0, 4).toString() !== '%PDF' || pdf.length < 5000) throw new Error('PDF non valido');
      await expectText('PDF salvato');
      await t(`__t.click('✕')`);
    });
    await step('Opportunità vinta e spedizione in elenco', async () => {
      await t(`__t.click('Spedizioni', '.nav-item')`); await sleep(400); await expectText('BRT123456');
      await t(`__t.click('Opportunità', '.nav-item')`); await sleep(400); await expectText('Chiusa vinta');
    });
    await step('Dashboard aggiornata', async () => { await t(`__t.click('Dashboard', '.nav-item')`); await sleep(500); await expectText('15.860,00'); });
    await shot('07-dashboard');
    await step('Creazione utente con permessi personalizzati', async () => {
      await t(`__t.click('Utenti e permessi', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuovo utente')`); await sleep(300);
      await t(`__t.set('Nome e cognome','Mario Bianchi'); __t.set('Nome utente','mario'); __t.set('Password iniziale','Mario2026')`);
      // Sul PC: niente fatture
      await t(`__t.scope().querySelector('[aria-label="Fatture Vedere"]').click()`); await sleep(100);
      if (await t(`return __t.scope().querySelector('[aria-label="Fatture Modificare"]').checked`)) throw new Error('Togliere "Vedere" non toglie le altre azioni');
      await t(`__t.click('App Android')`); await sleep(100);
      if (!(await t(`return __t.scope().querySelector('[aria-label="Aziende Vedere"]').checked`))) throw new Error('Permessi Android predefiniti mancanti');
      await t(`__t.click('Salva')`);
      await sleep(500); await noModalOpen(); await expectText('Mario Bianchi');
    });
    await shot('08-utenti');
    await step('Rete e dispositivi: accesso HTTPS e codice di abbinamento', async () => {
      await t(`__t.click('Rete e dispositivi', '.nav-item')`); await sleep(400);
      await t(`__t.set('Porta','18797')`); await t(`__t.tick('Attiva accesso dai client')`); await sleep(700);
      await expectText('Impronta del certificato');
      await t(`__t.click('Genera codice')`); await sleep(400);
      const code = await t(`return [...document.querySelectorAll('.pairing code')].map((c) => c.textContent).join(' ')`);
      if (!/127\.0\.0\.1:18797|\d+\.\d+\.\d+\.\d+:18797/.test(code) || !/[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}/.test(code) || !/\d{4}-\d{4}/.test(code)) throw new Error('Dati di abbinamento incompleti: ' + code);
      const qr = await t(`const i = document.querySelector('.pairing-qr img'); const l = document.getElementById('pair-link'); return { img: !!i && i.complete && i.naturalWidth > 0, link: l && l.value }`);
      if (!qr.img || !/^librecrm:\/\/pair\?h=.+&p=18797&f=[0-9a-f]{64}&c=\d{8}$/.test(qr.link || '')) throw new Error('QR o link di abbinamento mancanti: ' + JSON.stringify(qr));
    });
    await shot('09-dispositivi');
    await step('Logout e login come utente', async () => {
      await t(`document.querySelector('.me .icon-btn[title="Esci"]').click()`); await sleep(500); await expectText('Accedi a LibreCRM');
      await t(`__t.set('Nome utente','mario'); __t.set('Password','sbagliata1'); __t.click('Accedi')`); await sleep(400); await expectText('non corretti');
      await t(`__t.set('Password','Mario2026'); __t.click('Accedi')`); await sleep(700); await expectText('Ciao, Mario');
    });
    await step('Utente: niente configurazione, niente fatture, niente dati altrui', async () => {
      const txt = await t('return __t.text()');
      if (txt.includes('Utenti e permessi') || /configurazione/i.test(txt)) throw new Error('L\'area di configurazione è visibile all\'utente');
      if (await t(`return [...document.querySelectorAll('.nav-item')].some((b) => b.textContent === 'Fatture')`)) throw new Error('Menu Fatture visibile senza permesso');
      await t(`__t.click('Opportunità', '.nav-item')`); await sleep(400); await expectText('Nessuna opportunità');
      await t(`__t.click('Aziende', '.nav-item')`); await sleep(400); await expectText('Rossi Srl');
      if (await t(`return [...document.querySelectorAll('button')].some((b) => b.textContent === 'Elimina')`)) throw new Error('Pulsante Elimina visibile');
    });
    await step('Admin: nuovo accesso con codice 2FA', async () => {
      await t(`document.querySelector('.me .icon-btn[title="Esci"]').click()`); await sleep(500);
      await t(`__t.set('Nome utente','admin'); __t.set('Password','Password1'); __t.click('Accedi')`); await sleep(500);
      await expectText('Verifica in due passaggi');
      await t(`__t.set('Codice','${nextCode()}'); __t.click('Conferma')`); await sleep(700);
      await expectText('Ciao, Anna'); await expectText('Utenti e permessi');
    });
    // ---- Fase 2: sezioni, causali, campi personalizzati ----
    await step('Configurazione: nuova sezione, causale e campo personalizzato', async () => {
      await t(`__t.click('Causali e campi', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuova sezione')`); await sleep(300);
      await t(`__t.set('Nome della sezione','Servizi'); __t.click('Salva')`); await sleep(500); await noModalOpen();
      await t(`__t.click('+ Nuova causale')`); await sleep(300);
      await t(`__t.set('Nome *','Ordine conto lavoro'); __t.set('Nome al plurale','Ordini conto lavoro'); __t.set('Prefisso numerazione','OCL');
        __t.set('Modello','Ordine'); __t.set('Direzione','Acquisto (fornitore)'); __t.set('Sezione del menu','Servizi'); __t.tick('Fattura')`);
      await t(`__t.click('Salva')`); await sleep(500); await noModalOpen();
      await t(`__t.click('+ Nuovo campo')`); await sleep(300);
      await t(`__t.set('Tipo','Elenco'); __t.set('Etichetta','Classe cliente')`); await sleep(100);
      await t(`__t.set("Voci dell'elenco",'A\\nB'); __t.tick('Obbligatorio'); __t.click('Salva')`); await sleep(500); await noModalOpen();
      await expectText('OCL-' + new Date().getFullYear() + '/0001'); await expectText('Classe cliente');
      if (!(await t(`return [...document.querySelectorAll('.nav-item')].some((b) => b.textContent === 'Ordini conto lavoro')`))) throw new Error('La nuova causale non compare nel menu');
    });
    await shot('10-causali-campi');
    await step('Campo personalizzato obbligatorio nel form azienda', async () => {
      await t(`__t.click('Aziende', '.nav-item')`); await sleep(400);
      await t(`__t.click('Rossi Srl', 'td b')`); await sleep(400);
      await t(`__t.click('Salva')`); await sleep(400); await expectText('Classe cliente è obbligatorio');
      await sleep(6200); // il messaggio d'errore deve sparire prima del controllo finale degli errori a video
      await t(`__t.set('Classe cliente','B'); __t.set('Tipo','Cliente e fornitore'); __t.click('Salva')`); await sleep(500); await noModalOpen();
    });
    await step('Documento con causale personalizzata', async () => {
      await t(`__t.click('Ordini conto lavoro', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuovo')`); await sleep(500);
      await t(`__t.set('Fornitore','Rossi Srl'); const r = __t.scope().querySelectorAll('.items tbody tr')[0].querySelectorAll('textarea,input');
        __t.setEl(r[0], 'Materiale di consumo'); __t.setEl(r[2], '100');`);
      await t(`__t.click('Salva')`); await sleep(700);
      await expectText('Ordine conto lavoro OCL-' + new Date().getFullYear() + '/0001'); await expectText('Crea fattura');
    });
    await shot('11-ordine-fornitore');
    // ---- Fase 3: magazzino, acquisti, contabilità ----
    await step('Magazzino: nuovo articolo', async () => {
      await t(`document.querySelectorAll('.modal [aria-label="Chiudi"]').forEach((b) => b.click())`); await sleep(300);
      await t(`__t.click('Articoli e servizi', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuovo')`); await sleep(300);
      await t(`__t.set('Codice','VITE-10'); __t.set('Descrizione','Vite inox 10mm'); __t.set('Prezzo di vendita','0.5'); __t.set("Costo d'acquisto",'0.2'); __t.set('Scorta minima','100')`);
      await t(`__t.click('Salva')`); await sleep(500); await noModalOpen();
      await expectText('VITE-10');
    });
    await step('Fattura fornitore con articolo: carico di magazzino', async () => {
      await t(`__t.click('Fatture fornitore', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuovo')`); await sleep(600);
      await t(`__t.set('Fornitore','Rossi Srl'); const tr = __t.scope().querySelectorAll('.items tbody tr')[0];
        const sel = tr.querySelector('select'); __t.setEl(sel, [...sel.options].find((o) => o.textContent === 'VITE-10').value);`); await sleep(200);
      await t(`const r = __t.scope().querySelectorAll('.items tbody tr')[0].querySelectorAll('textarea,input'); __t.setEl(r[1], '500');`);
      await t(`__t.click('Salva')`); await sleep(700);
      await expectText('Fattura fornitore FF-' + new Date().getFullYear() + '/0001');
      await t(`document.querySelectorAll('.modal [aria-label="Chiudi"]').forEach((b) => b.click())`); await sleep(300);
      await t(`__t.click('Articoli e servizi', '.nav-item')`); await sleep(400);
      await expectText('500 pz');
    });
    await shot('12-magazzino');
    await step('Contabilità: scadenzario e pagamento', async () => {
      await t(`__t.click('Contabilità', '.nav-item')`); await sleep(500);
      await expectText('FF-' + new Date().getFullYear() + '/0001');
      await t(`__t.click('Paga')`); await sleep(300);
      await t(`__t.click('Registra')`); await sleep(500); await noModalOpen();
      await t(`const s = document.querySelector('select[aria-label="Filtro scadenzario"]'); __t.setEl(s, 'paid')`); await sleep(300);
      await expectText('Saldata il');
      await t(`__t.click('Calcola')`); await sleep(400); await expectText('IVA a credito');
    });
    await shot('13-contabilita');
    // ---- Fase 4: postvendita ----
    const Y = new Date().getFullYear();
    await step('Postvendita: matricola in garanzia e contratto di assistenza', async () => {
      await t(`__t.click('Matricole e garanzie', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuova matricola')`); await sleep(400);
      await t(`__t.set('Matricola','SN-E2E'); __t.set('Cliente','Rossi Srl'); __t.set('Descrizione','Caldaia 24kW'); __t.set('Fine garanzia','${new Date().getFullYear() + 2}-01-31')`);
      await t(`__t.click('Salva')`); await sleep(500); await noModalOpen(); await expectText('SN-E2E');
      await t(`__t.click('Contratti assistenza', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuovo contratto')`); await sleep(400);
      await t(`__t.set('Nome','Manutenzione ${new Date().getFullYear()}'); __t.set('Cliente','Rossi Srl'); __t.set('Inizio','${new Date().getFullYear()}-01-01');
        __t.set('Fine','${new Date().getFullYear()}-12-31'); __t.set('Ore incluse','10')`);
      await t(`__t.click('Salva')`); await sleep(500); await noModalOpen(); await expectText('Attivo');
    });
    await step('Ticket: garanzia, contratto, intervento e chiusura', async () => {
      await t(`__t.click('Ticket', '.nav-item')`); await sleep(400);
      await t(`__t.click('+ Nuovo ticket')`); await sleep(700);
      await t(`__t.set('Cliente','Rossi Srl')`); await sleep(200);
      await t(`__t.set('Oggetto','Caldaia in blocco'); __t.set('Matricola','SN-E2E · Caldaia 24kW'); __t.set('Contratto','Manutenzione ${new Date().getFullYear()}'); __t.set('Priorità','Alta')`);
      await t(`__t.click('Salva')`); await sleep(900);
      await expectText('TK-' + Y + '/0001'); await expectText('in garanzia fino al');
      await t(`__t.click('+ Intervento')`); await sleep(400);
      await t(`__t.set('Ore','2'); __t.set('Lavoro svolto','Sostituita valvola gas')`);
      await t(`__t.click('Salva')`); await sleep(800);
      await expectText('Interventi · 2 h'); await expectText('2 h su 10 h'); await expectText('In lavorazione');
    });
    await shot('14-ticket');
    await step('Ticket chiuso: niente più modifiche', async () => {
      await t(`__t.setEl(__t.scope().querySelector('select[title="Cambia stato"]'), 'closed')`); await sleep(800);
      await expectText('Ticket chiuso il');
      if (await t(`return [...__t.scope().querySelectorAll('button')].some((b) => b.textContent === '+ Intervento' || b.textContent === 'Salva')`)) throw new Error('Ticket chiuso ancora modificabile');
      await t(`document.querySelectorAll('.modal [aria-label="Chiudi"]').forEach((b) => b.click())`); await sleep(300);
      await t(`__t.setEl(document.querySelector('select[aria-label="Filtro stato"]'), 'all')`); await sleep(300);
      await expectText('Chiuso');
    });
    await step('Funzioni estese: chiave API, modello di stampa, aree', async () => {
      await t(`__t.click('Funzioni estese', '.nav-item')`); await sleep(400);
      await t(`__t.click('API e webhook')`); await sleep(400);
      await t(`__t.click('Nuova chiave')`); await sleep(400);
      await t(`__t.set('Nome (software che la usa)','Gestionale E2E')`);
      await t(`__t.click('Crea chiave')`); await sleep(600);
      await expectText('Chiave API creata');
      await t(`__t.click('Ho salvato il valore')`); await sleep(300);
      await expectText('Gestionale E2E');
      await t(`__t.click('Modelli di stampa')`); await sleep(400);
      await t(`__t.click('Nuovo modello')`); await sleep(500);
      if (await t(`return document.querySelectorAll('.rd-block').length`) < 5) throw new Error('Designer senza blocchi iniziali');
      await t(`__t.set('Nome','Preventivo E2E')`);
      await t(`__t.click('Salva modello')`); await sleep(600);
      await expectText('Modello salvato');
      await shot('15-designer-stampa');
      await t(`document.querySelectorAll('.modal [aria-label="Chiudi"]').forEach((b) => b.click())`); await sleep(400);
      await expectText('Preventivo E2E');
    });
    await shot('15-funzioni-estese');
    const errors = await evaluate('[...document.querySelectorAll(".toast.error")].map((e) => e.textContent).join(" | ")');
    console.log(`\nE2E completato: ${results.filter((r) => r[0] === 'OK').length}/${results.length} passi OK, errori a video: ${errors}`);
    exitCode = results.every((r) => r[0] === 'OK') && !errors ? 0 : 1;
  } catch (e) {
    console.log('\nE2E FALLITO:', e.message);
  } finally {
    app.quit();
  }
});
