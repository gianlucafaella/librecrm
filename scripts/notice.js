'use strict';
// Genera THIRD-PARTY-LICENSES.txt: testo completo della licenza di ogni dipendenza distribuita
// (pacchetti npm di produzione + Electron e Capacitor inclusi negli installer e nell'APK).
// Uso: node scripts/notice.js
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const dirs = execSync('npm ls --omit=dev --all --parseable', { cwd: ROOT }).toString().trim().split(/\r?\n/).slice(1);
const extra = ['electron', '@capacitor/core', '@capacitor/android'].map((n) => path.join(ROOT, 'node_modules', n));
const seen = new Map();
for (const d of [...dirs, ...extra]) {
  const p = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
  const key = `${p.name}@${p.version}`;
  if (seen.has(key)) continue;
  const lic = fs.readdirSync(d).find((f) => /^licen[cs]e/i.test(f));
  seen.set(key, { license: p.license || '', text: lic ? fs.readFileSync(path.join(d, lic), 'utf8').trim() : '(testo della licenza non incluso nel pacchetto)' });
}
const parts = [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${'='.repeat(78)}\n${k} — ${v.license}\n${'='.repeat(78)}\n\n${v.text}\n`);
const head = `Licenze di terze parti incluse in LibreCRM\nGenerato con: node scripts/notice.js\n\n`
  + 'Electron include Chromium e altri componenti: le loro licenze sono nel file LICENSES.chromium.html\n'
  + 'distribuito accanto all\'eseguibile (cartella di installazione di LibreCRM Server e Client).\n'
  + 'better-sqlite3-multiple-ciphers include SQLite3 Multiple Ciphers (MIT, Ulrich Telle) e SQLite (pubblico dominio).\n'
  + 'L\'app Android include le librerie AndroidX (Apache-2.0, https://www.apache.org/licenses/LICENSE-2.0).\n\n';
fs.writeFileSync(path.join(ROOT, 'THIRD-PARTY-LICENSES.txt'), head + parts.join('\n'));
console.log(`THIRD-PARTY-LICENSES.txt: ${seen.size} pacchetti`);
