'use strict';
// Installazione di PostgreSQL su questo server Windows (richiesta esplicita dell'amministratore al primo avvio):
// scarica l'installer ufficiale EnterpriseDB, ne verifica la firma digitale, lo esegue in modalità silenziosa
// (Windows chiede il consenso UAC), poi crea l'utente e il database dedicati a LibreCRM.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PG_VERSION = '17.12-1';
const PG_MAJOR = '17';
const URL = `https://get.enterprisedb.com/postgresql/postgresql-${PG_VERSION}-windows-x64.exe`;
const PORT = 5432;

const run = (file, args) => new Promise((ok, ko) => execFile(file, args, { windowsHide: true, maxBuffer: 1 << 20 }, (e, out, err) => (e ? ko(new Error(String(err || e.message).trim())) : ok(String(out).trim()))));
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;

function portInUse(port) {
  return new Promise((ok) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); ok(true); });
    s.on('error', () => ok(false));
    s.setTimeout(1500, () => { s.destroy(); ok(false); });
  });
}

function download(url, file, onProgress, redirects = 5) {
  return new Promise((ok, ko) => {
    https.get(url, { headers: { 'User-Agent': 'LibreCRM-Server' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return download(new globalThis.URL(res.headers.location, url).toString(), file, onProgress, redirects - 1).then(ok, ko);
      }
      if (res.statusCode !== 200) { res.resume(); return ko(new Error(`Download non riuscito (HTTP ${res.statusCode})`)); }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const out = fs.createWriteStream(file);
      res.on('data', (c) => { got += c.length; if (total && onProgress) onProgress(Math.round((got / total) * 100)); });
      res.pipe(out);
      out.on('finish', () => out.close(ok));
      out.on('error', ko);
    }).on('error', ko);
  });
}

// Firma Authenticode valida e rilasciata a EnterpriseDB.
async function verifySignature(file) {
  const out = await ps(`$s = Get-AuthenticodeSignature -LiteralPath ${psq(file)}; "$($s.Status)|$($s.SignerCertificate.Subject)"`);
  const [status, subject] = out.split('|');
  if (status !== 'Valid' || !/EnterpriseDB/i.test(subject || '')) throw new Error(`Firma dell'installer non valida (${status}: ${subject || 'nessun firmatario'})`);
}

const password = () => crypto.randomBytes(18).toString('base64url');

async function install({ onProgress = () => {} } = {}) {
  if (process.platform !== 'win32') throw new Error('Installazione automatica disponibile solo su Windows: su Linux usa il profilo postgres del docker-compose');
  if (await portInUse(PORT)) throw new Error(`Sulla porta ${PORT} risponde già un server database: inserisci i suoi dati nel modulo`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'librecrm-pg-'));
  const setup = path.join(dir, `postgresql-${PG_VERSION}-windows-x64.exe`);
  const options = path.join(dir, 'options.txt');
  const superPassword = password();
  try {
    onProgress({ step: 'download', percent: 0 });
    await download(URL, setup, (percent) => onProgress({ step: 'download', percent }));
    onProgress({ step: 'verify' });
    await verifySignature(setup);
    // Le opzioni (password comprese) in un file temporaneo, non sulla riga di comando.
    fs.writeFileSync(options, [
      'mode=unattended', 'unattendedmodeui=none', `superpassword=${superPassword}`, `serverport=${PORT}`,
      `servicename=postgresql-x64-${PG_MAJOR}`, 'disable-components=pgAdmin,stackbuilder', 'install_runtimes=0', 'locale=C',
    ].join('\n'), { mode: 0o600 });
    onProgress({ step: 'install' });
    await ps(`$p = Start-Process -FilePath ${psq(setup)} -ArgumentList '--optionfile',${psq(options)} -Verb RunAs -Wait -PassThru; exit $p.ExitCode`)
      .catch((e) => { throw new Error(/cancel|annullat/i.test(e.message) ? 'Installazione annullata (consenso di Windows negato)' : `Installazione di PostgreSQL non riuscita: ${e.message}`); });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* file temporanei */ }
  }

  // Utente e database dedicati: LibreCRM non usa l'amministratore di PostgreSQL.
  onProgress({ step: 'database' });
  const appPassword = password();
  const { Client } = require('pg');
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: superPassword, database: 'postgres' });
  await c.connect();
  try {
    await c.query(`CREATE ROLE librecrm LOGIN PASSWORD '${appPassword}'`);
    await c.query("CREATE DATABASE librecrm OWNER librecrm ENCODING 'UTF8' TEMPLATE template0");
  } finally { await c.end(); }
  return { config: { engine: 'postgres', host: '127.0.0.1', port: PORT, database: 'librecrm', user: 'librecrm', password: appPassword }, superPassword };
}

module.exports = { install, verifySignature, PG_VERSION, URL };
