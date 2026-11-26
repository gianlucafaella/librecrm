# Modificare LibreCRM e distribuire la propria versione

## 1. Preparazione
1. Installa Node.js 22 e Git, poi scarica il sorgente:
   ```
   git clone <indirizzo del repository> && cd crm && npm ci
   ```
2. Apri la cartella con Claude Code: il file `CLAUDE.md` gli spiega architettura, regole e comandi.
3. Verifica che tutto funzioni prima di cambiare qualcosa: `npm test` e `npm run e2e`.

## 2. Fare una modifica
- Descrivi a Claude Code cosa vuoi ottenere (es. "aggiungi il campo PEC ai contatti"). Chiedigli di aggiungere un test.
- Avvia l'app con `npm start` per provarla.
- Ripeti `npm test` e `npm run e2e`: devono passare tutti.
- Aumenta la versione in `package.json` (es. da `2.0.0` a `2.0.1`): gli aggiornamenti accettano solo versioni più recenti.

## 3. Chiave di firma (una volta sola)
```
npm run update:keygen
```
Crea `update-signing/update-private.pem` (privata, **mai** nel repository né condivisa: fanne un backup) e stampa la chiave pubblica.
Sul server da aggiornare: **Impostazioni → Aggiornamenti → Chiavi autorizzate**, incolla la chiave pubblica.
Senza questo passaggio il server rifiuta i tuoi pacchetti: accetta solo quelli firmati dall'editore o da chiavi autorizzate dall'amministratore.

## 4. Creare il pacchetto di aggiornamento
- **Windows:** `npm run update:win` → `release/LibreCRM-Server-Update-<versione>-windows.exe`
  (contiene l'installer completo; serve Windows per la build).
- **Linux/Docker:** `npm run update:linux` → `release/LibreCRM-Server-Update-<versione>-linux.zip`
  (contiene `dist/`, `server/` e `package.json`).
- Note di rilascio facoltative: `node scripts/make-update.js linux --notes "Campo PEC nei contatti"`.

## 5. Installare
Sul server, da amministratore: **Impostazioni → Aggiornamenti → Scegli pacchetto…**. LibreCRM controlla:
firma di una chiave autorizzata, integrità del contenuto, piattaforma giusta, versione più recente.
Poi mostra versione e firmatario; con **Esegui backup e installa**:
- **Windows:** backup del database, installazione silenziosa (Windows chiede il consenso amministratore), riavvio dell'app.
- **Linux/Docker:** backup, estrazione in `data/updates/<versione>/`, riavvio del server. Se la nuova versione non parte entro 60 secondi, il server torna da solo alla versione precedente (`data/updates/state.json` indica la versione fallita).

## Limiti
- Su Linux il pacchetto non cambia le librerie (`node_modules`) dell'immagine: se la modifica aggiunge una dipendenza npm, ricostruisci l'immagine (`docker compose up -d --build`).
- Il ritorno automatico riguarda il programma, non il database: se una migrazione ha creato problemi, ripristina il backup creato prima dell'installazione (`data/backups/`).
- Un'immagine Docker ricostruita con una versione uguale o più nuova prevale sugli aggiornamenti caricati dalla console.
- Le modifiche al client Windows e all'app Android si distribuiscono con i loro installer (`npm run dist:client`, `npm run apk`).
