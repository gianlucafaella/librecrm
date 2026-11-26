'use strict';
// Genera tutte le icone di LibreCRM da build/logo.svg (logo in stile LibreCMS, fondo rosso).
// Uso: npx electron scripts/icons.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const ROOT = path.join(__dirname, '..');
const logo = fs.readFileSync(path.join(ROOT, 'build', 'logo.svg'), 'utf8');
const RED = '#DC2626';
// Solo il simbolo (aste e pallino), senza il quadrato: per le icone adattive Android e quella rotonda.
const glyph = logo.replace(/<rect width="440"[^>]*\/>/, '');
const glyphIn = (viewBox, bg) => glyph.replace('viewBox="0 0 440 440"', `viewBox="${viewBox}"`)
  .replace('>', `>${bg || ''}`);

const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');
const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const jobs = [
  [path.join(ROOT, 'build', 'icon.png'), 1024, logo],
  [path.join(ROOT, 'electron', 'icon.png'), 256, logo],
];
for (const [d, k] of Object.entries(DENS)) {
  jobs.push([path.join(RES, `mipmap-${d}`, 'ic_launcher.png'), 48 * k, logo]);
  // Rotonda: cerchio rosso con il simbolo al centro.
  jobs.push([path.join(RES, `mipmap-${d}`, 'ic_launcher_round.png'), 48 * k,
    glyphIn('-60 -70 560 560', `<circle cx="220" cy="210" r="280" fill="${RED}"/>`)]);
  // Adattiva (108dp): simbolo nella zona sicura centrale, il fondo rosso è un colore.
  jobs.push([path.join(RES, `mipmap-${d}`, 'ic_launcher_foreground.png'), 108 * k, glyphIn('-119 -141 702 702')]);
}

app.whenReady().then(async () => {
  for (const [out, size, svg] of jobs) {
    const tmp = path.join(app.getPath('temp'), `librecrm-icon-${size}.html`);
    const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `);
    fs.writeFileSync(tmp, `<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${sized}</body></html>`);
    const win = new BrowserWindow({ show: false, width: size, height: size, transparent: true, webPreferences: { offscreen: true } });
    await win.loadFile(tmp);
    const dbg = win.webContents.debugger;
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
    const { data } = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
    dbg.detach();
    fs.writeFileSync(out, Buffer.from(data, 'base64'));
    console.log('ok', path.relative(ROOT, out), size);
    win.destroy();
    fs.unlinkSync(tmp);
  }
  app.quit();
});
