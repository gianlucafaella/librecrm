'use strict';
// Parti comuni a LibreCRM Server e LibreCRM Client: finestra principale ed export PDF.
const { app, BrowserWindow, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { documentHtml, titleOf } = require('./pdf');

function createMainWindow(title) {
  const w = new BrowserWindow({
    width: 1400, height: 880, minWidth: 1024, minHeight: 680,
    title, backgroundColor: '#0f172a', show: false,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.once('ready-to-show', () => w.show());
  w.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  return w;
}

async function savePdf(win, doc, settings) {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: `${titleOf(doc)} ${doc.number.replace(/\//g, '-')}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return { ok: true, data: null };
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(documentHtml(doc, settings)));
  const pdf = await pdfWin.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
  pdfWin.destroy();
  fs.writeFileSync(filePath, pdf);
  shell.openPath(filePath);
  return { ok: true, data: filePath };
}

// File XML FatturaPA: generato dal server (documents.fatturapa), salvato dove sceglie l'utente.
async function saveXml(win, { filename, xml }) {
  const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: filename, filters: [{ name: 'FatturaPA XML', extensions: ['xml'] }] });
  if (canceled || !filePath) return { ok: true, data: null };
  fs.writeFileSync(filePath, xml, 'utf8');
  return { ok: true, data: filePath };
}

module.exports = { createMainWindow, savePdf, saveXml };
