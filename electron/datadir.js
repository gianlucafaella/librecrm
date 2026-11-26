'use strict';
// Gestione della cartella dati scelta dall'utente.
// Il percorso scelto è salvato in <userData>/config.json, separato dal programma installato.
const fs = require('fs');
const path = require('path');

const DB_NAME = 'librecrm.db';

function readConfig(configFile) {
  try { return JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch { return {}; }
}

function writeConfig(configFile, cfg) {
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
}

// Ritorna la cartella dati da usare, oppure null se va chiesta all'utente (primo avvio).
function resolveDataDir({ envDir, configFile, legacyDir }) {
  if (envDir) return envDir;
  const cfg = readConfig(configFile);
  if (cfg.dataDir) return cfg.dataDir;
  // Installazioni precedenti: il database era già nella cartella standard → si continua a usarla.
  if (legacyDir && fs.existsSync(path.join(legacyDir, DB_NAME))) {
    writeConfig(configFile, { ...cfg, dataDir: legacyDir });
    return legacyDir;
  }
  return null;
}

// Verifica concreta dei permessi: crea, scrive e cancella un file di prova.
function checkWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.librecrm-write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return null;
  } catch (e) {
    return e.code === 'EPERM' || e.code === 'EACCES'
      ? 'Non hai i permessi di scrittura su questa cartella.'
      : `Cartella non utilizzabile (${e.code || e.message}).`;
  }
}

module.exports = { DB_NAME, readConfig, writeConfig, resolveDataDir, checkWritable };
