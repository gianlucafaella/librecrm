'use strict';
// Avvio del server Linux/Docker con aggiornamenti: sceglie la versione da eseguire e la sorveglia.
//   <dati>/updates/state.json = { current, previous, pending, failed }
// Una versione "pending" viene provata: se termina con errore entro TRIAL_MS si torna alla precedente.
// Il codice di uscita 75 (aggiornamento installato) riavvia subito il server. Le dipendenze restano quelle
// dell'immagine (NODE_PATH): un aggiornamento che cambia node_modules richiede una nuova immagine Docker.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { readState, writeState, cmpVersion } = require('./update');

const APP_DIR = path.join(__dirname, '..');
const UPDATES = path.join(path.resolve(process.env.LIBRECRM_DATA_DIR || '/data'), 'updates');
const TRIAL_MS = Number(process.env.LIBRECRM_TRIAL_MS || 60000);
const { EXIT_UPDATE } = require('./update');
let child = null;
const log = (m) => console.log(`[${new Date().toISOString()}] boot: ${m}`);

// Decide cosa avviare e come aggiornare lo stato quando il processo termina (funzioni pure, testate).
// Un'immagine Docker ricostruita con una versione uguale o più nuova prevale sugli aggiornamenti caricati.
function plan(st, imageVersion) {
  if (st.pending && cmpVersion(st.pending, imageVersion) > 0) return { version: st.pending, trial: true };
  if (st.current && cmpVersion(st.current, imageVersion) > 0) return { version: st.current, trial: false };
  return { version: null, trial: false };
}
function afterExit(st, p, code, elapsed) {
  if (p.trial && code !== 0 && code !== EXIT_UPDATE && elapsed < TRIAL_MS) return { ...st, pending: null, failed: p.version };
  return st;
}
function confirm(st, p) { return p.trial ? { current: p.version, previous: st.current, pending: st.pending === p.version ? null : st.pending, failed: null } : st; }

function run() {
  const st = readState(UPDATES);
  const p = plan(st, JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version);
  const dir = p.version ? path.join(UPDATES, p.version) : APP_DIR;
  log(p.version ? `avvio della versione ${p.version}${p.trial ? ' (in prova)' : ''}` : 'avvio della versione dell\'immagine');
  const started = Date.now();
  const nodePath = [path.join(APP_DIR, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
  child = spawn(process.execPath, [path.join(dir, 'server', 'headless.js')], { stdio: 'inherit', env: { ...process.env, NODE_PATH: nodePath, LIBRECRM_BOOT: '1' } });
  let confirmed = false;
  const timer = p.trial && setTimeout(() => { confirmed = true; writeState(UPDATES, confirm(readState(UPDATES), p)); log(`versione ${p.version} confermata`); }, TRIAL_MS);
  child.on('exit', (code) => {
    clearTimeout(timer);
    const cur = readState(UPDATES);
    if (code === EXIT_UPDATE) { if (p.trial && !confirmed) writeState(UPDATES, confirm(cur, p)); log('aggiornamento installato, riavvio'); return run(); }
    if (!confirmed) {
      const next = afterExit(cur, p, code, Date.now() - started);
      if (next !== cur) { writeState(UPDATES, next); log(`la versione ${p.version} non parte: ritorno alla precedente`); return run(); }
    }
    process.exit(code ?? 1);
  });
}

if (require.main === module) {
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child && child.kill(sig));
  run();
}

module.exports = { plan, afterExit, confirm, EXIT_UPDATE };
