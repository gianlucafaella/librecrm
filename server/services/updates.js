'use strict';
// Chiavi pubbliche autorizzate a firmare gli aggiornamenti. L'installazione vera è un'azione di sistema
// (electron/main.js su Windows, server/headless.js su Linux): richiede il file del pacchetto.
const v = require('../validate');
const up = require('../update');

module.exports = function updateServices(db, log) {
  const save = (list) => db.prepare("INSERT INTO server_secrets (key, value) VALUES ('update_keys', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(list));
  return {
    'updates.keys': { admin: true, fn: () => [
      ...up.PUBLISHER_KEYS.map((key) => ({ key, name: 'Editore LibreCRM', fingerprint: up.fingerprint(key), publisher: true })),
      ...up.customKeys(db).map((k) => ({ ...k, fingerprint: up.fingerprint(k.key), publisher: false })),
    ] },
    'updates.addKey': { admin: true, fn: (ctx, p) => {
      const name = v.text(p.name, 'Nome', { required: true, max: 80 });
      const key = v.text(p.key, 'Chiave pubblica', { required: true, max: 100 });
      try { up.publicFromRaw(key); } catch (e) { v.fail(e.message); }
      const list = up.customKeys(db);
      if (up.trustedKeys(db).includes(key)) v.fail('Chiave già autorizzata');
      save([...list, { name, key }]);
      log(ctx.user.id, `update_key_add ${up.fingerprint(key)}`, 'settings', null);
      return true;
    } },
    'updates.removeKey': { admin: true, fn: (ctx, p) => {
      const list = up.customKeys(db);
      if (!list.some((k) => k.key === p.key)) v.fail('Chiave non trovata (quella dell\'editore non si può rimuovere)');
      save(list.filter((k) => k.key !== p.key));
      log(ctx.user.id, `update_key_remove ${up.fingerprint(p.key)}`, 'settings', null);
      return true;
    } },
  };
};
