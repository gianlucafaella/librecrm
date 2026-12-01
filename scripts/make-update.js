'use strict';
// Crea un pacchetto di aggiornamento firmato in release/.
//   node scripts/make-update.js win32 [--key update-signing/update-private.pem] [--notes "..."]
//     contenuto: release/LibreCRM-Server-Setup-<versione>.exe (prima: npm run dist:server)
//   node scripts/make-update.js linux [--key ...] [--notes "..."]
//     contenuto: zip di dist/ + server/ + electron/pdf.js + electron/reports.js + electron/datadir.js + package.json (prima: npm run build:ui)
// La versione è quella di package.json: va aumentata prima di ogni aggiornamento.
const fs = require('fs');
const path = require('path');
const { sign } = require('../server/update');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const platform = args[0];
const { version } = require('../package.json');
const keyFile = path.resolve(opt('--key', path.join(ROOT, 'update-signing', 'update-private.pem')));
if (!['win32', 'linux'].includes(platform)) { console.error('Uso: node scripts/make-update.js win32|linux [--key file.pem] [--notes "testo"]'); process.exit(1); }
if (!fs.existsSync(keyFile)) { console.error(`Chiave privata non trovata: ${keyFile}\nCreala con: node scripts/update-keygen.js`); process.exit(1); }

function addDir(zip, dir, base) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    const rel = path.posix.join(base, f.name);
    if (f.isDirectory()) addDir(zip, p, rel); else zip.file(rel, fs.readFileSync(p));
  }
}

(async () => {
  let payload;
  if (platform === 'win32') {
    const exe = path.join(ROOT, 'release', `LibreCRM-Server-Setup-${version}.exe`);
    if (!fs.existsSync(exe)) { console.error(`Manca ${exe}: esegui prima npm run dist:server`); process.exit(1); }
    payload = fs.readFileSync(exe);
  } else {
    if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) { console.error('Manca dist/: esegui prima npm run build:ui'); process.exit(1); }
    const zip = new (require('jszip'))();
    addDir(zip, path.join(ROOT, 'dist'), 'dist');
    addDir(zip, path.join(ROOT, 'server'), 'server');
    for (const f of ['electron/pdf.js', 'electron/reports.js', 'electron/datadir.js', 'package.json']) zip.file(f, fs.readFileSync(path.join(ROOT, f)));
    payload = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
  const out = path.join(ROOT, 'release', `LibreCRM-Server-Update-${version}-${platform === 'win32' ? 'windows.exe' : 'linux.zip'}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, sign(payload, { platform, version, notes: opt('--notes', '') }, fs.readFileSync(keyFile, 'utf8')));
  console.log(`Pacchetto firmato: ${out}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
