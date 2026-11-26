'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveDataDir, checkWritable, readConfig, writeConfig } = require('../electron/datadir');
const { DB_NAME } = require('../electron/datadir');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-dd-'));

test('cartella dati: variabile d\'ambiente, config, installazione precedente, primo avvio', () => {
  const user = tmp();
  const configFile = path.join(user, 'config.json');
  assert.equal(resolveDataDir({ envDir: 'X:\\dati', configFile, legacyDir: user }), 'X:\\dati');
  assert.equal(resolveDataDir({ configFile, legacyDir: user }), null); // primo avvio → va chiesta
  fs.writeFileSync(path.join(user, DB_NAME), '');
  assert.equal(resolveDataDir({ configFile, legacyDir: user }), user); // database già presente → riusato
  assert.equal(readConfig(configFile).dataDir, user);
  writeConfig(configFile, { dataDir: 'D:\\CRM-Dati' });
  assert.equal(resolveDataDir({ configFile, legacyDir: user }), 'D:\\CRM-Dati');
  fs.writeFileSync(configFile, '{ non json');
  assert.deepEqual(readConfig(configFile), {});
});

test('cartella dati: verifica dei permessi di scrittura', () => {
  const dir = tmp();
  assert.equal(checkWritable(path.join(dir, 'nuova', 'sotto')), null); // creata se manca
  assert.equal(fs.readdirSync(path.join(dir, 'nuova', 'sotto')).length, 0); // nessun file di prova lasciato
  const file = path.join(dir, 'file.txt');
  fs.writeFileSync(file, 'x');
  assert.match(checkWritable(path.join(file, 'sotto')), /non utilizzabile|permessi/);
});
