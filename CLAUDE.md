# LibreCRM — istruzioni per Claude Code

CRM/ERP open source (MIT). Server Windows (Electron), server Linux headless (Docker), client Windows, app Android (Capacitor).
Documentazione completa: `docs/TECNICO.md` (architettura) e `docs/SVILUPPO.md` (come modificare e distribuire).

## Comandi
- `npm test` — test del backend (Node di Electron, stesso ABI di better-sqlite3). Devono passare tutti.
- `npm run e2e` — build dell'interfaccia + test end-to-end in Electron (server, client, mobile, cartella dati, sblocco).
- `npm start` — avvia il server Windows in sviluppo.
- `npx vite build` — solo build dell'interfaccia (controllo rapido di errori JSX).
- `npm run update:win` / `npm run update:linux` — pacchetti di aggiornamento firmati in `release/` (vedi docs/SVILUPPO.md).

## Architettura in breve
- `server/services/*.js`: metodi API `'modulo.azione': { perm | admin | self | public, fn }`. Il dispatcher (`server/services/index.js`) verifica permessi e canale; `internal()` chiama un metodo senza controllo.
- Ogni metodo dichiara un permesso: un metodo senza `perm`/`admin`/`self`/`public` fa fallire l'avvio.
- Validazione input con `server/validate.js` (`v.text`, `v.id`, `v.number`, `v.fail`): messaggi in italiano, mostrati all'utente.
- Database SQLCipher (`server/db.js`): le modifiche allo schema sono **nuove migrazioni in coda** all'array `MIGRATIONS`, mai modifiche a quelle esistenti.
- Segreti (credenziali intermediari, ecc.) nella tabella `server_secrets`: non tornano mai al client.
- Interfaccia React in `src/` (viste in `src/views/`), chiamate con `call('metodo', payload)` e `system('azione')` da `src/api.js`.
- Azioni di sistema (file, backup, aggiornamenti): `electron/main.js` (Windows) e `server/headless.js` (Linux), con la stessa interfaccia.

## Regole
- Testi dell'interfaccia e messaggi di errore in italiano.
- Modifiche piccole e mirate; segui lo stile del file che tocchi.
- Ogni nuova funzione del backend ha un test in `test/*.test.js` (aggiungi il file a `scripts/run-tests.js`).
- Mai nel repository: `android-signing/`, `update-signing/`, `*.pem`, `*.db`, `librecrm.key`, `.env`.
- Nessuna connessione a Internet non richiesta: l'app funziona offline.
