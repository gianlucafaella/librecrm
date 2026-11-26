// Console web del server Linux: nel browser non c'è il preload di Electron, quindi window.crm
// passa dalle richieste HTTP alla console locale (stessa origine, cookie di sessione HttpOnly).
if (!window.crm) {
  const post = (url, body) => fetch(url, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-LibreCRM': '1' },
    body: JSON.stringify(body),
  }).then((r) => r.json()).catch(() => ({ ok: false, error: 'Server non raggiungibile' }));

  window.crm = {
    call: (method, payload) => post('/console/api', { method, payload }),
    async system(action, payload) {
      // PDF: il documento si apre in una nuova scheda, da stampare o salvare come PDF con il browser.
      if (action === 'pdf') { window.open(`/console/pdf?id=${encodeURIComponent(payload && payload.id)}`, '_blank', 'noopener'); return { ok: true, data: null }; }
      // Aggiornamento: il browser sceglie il file e lo invia così com'è (il server lo verifica).
      if (action === 'updateCheck') {
        const file = await new Promise((resolve) => {
          const i = document.createElement('input');
          i.type = 'file'; i.accept = '.zip';
          i.onchange = () => resolve(i.files[0] || null);
          i.click();
        });
        if (!file) return { ok: true, data: null };
        return fetch('/console/update', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-LibreCRM': '1' }, body: file })
          .then((r) => r.json()).catch(() => ({ ok: false, error: 'Server non raggiungibile' }));
      }
      const r = await post('/console/system', { action, payload });
      if (action === 'xml' && r.ok && r.data) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([r.data.xml], { type: 'application/xml' }));
        a.download = r.data.filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        return { ok: true, data: r.data.filename };
      }
      return r;
    },
  };
}
