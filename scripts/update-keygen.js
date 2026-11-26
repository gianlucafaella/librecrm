'use strict';
// Crea la coppia di chiavi Ed25519 per firmare gli aggiornamenti.
//   node scripts/update-keygen.js [cartella]   (predefinita: update-signing/, esclusa da git)
// La chiave privata resta sul tuo PC: MAI nel repository. La pubblica si aggiunge in
// Impostazioni → Aggiornamenti (versioni personalizzate) oppure in server/update-keys.json (editore).
const fs = require('fs');
const path = require('path');
const { generateKeys, fingerprint } = require('../server/update');

const dir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'update-signing'));
const priv = path.join(dir, 'update-private.pem');
if (fs.existsSync(priv)) { console.error(`Esiste già ${priv}: non la sovrascrivo.`); process.exit(1); }
const k = generateKeys();
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(priv, k.privatePem, { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'update-public.txt'), k.publicKey + '\n');
console.log(`Chiave privata: ${priv} (conservala con un backup, non pubblicarla)`);
console.log(`Chiave pubblica: ${k.publicKey}`);
console.log(`Impronta: ${fingerprint(k.publicKey)}`);
