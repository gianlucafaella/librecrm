'use strict';
// Esegue i test con il runtime Node incluso in Electron, così better-sqlite3 usa lo stesso ABI dell'app.
const { spawnSync } = require('child_process');
const path = require('path');
const electron = require('electron');

const files = ['backend.test.js', 'server.test.js', 'pdf.test.js', 'datadir.test.js', 'config.test.js', 'erp.test.js', 'aftersales.test.js', 'headless.test.js', 'io.test.js', 'terminal.test.js', 'pos.test.js', 'sdi.test.js', 'update.test.js', 'correzioni.test.js', 'dbx.test.js', 'extended.test.js', 'console.test.js'].map((f) => path.join(__dirname, '..', 'test', f));
const r = spawnSync(electron, ['--test', ...files], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
process.exit(r.status ?? 1);
