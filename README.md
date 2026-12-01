![LibreCRM – Il CRM/ERP europeo, semplice e libero](docs/screenshots/librecrm-social.png)

# LibreCRM - il CRM/ERP europeo, semplice e libero.

**CRM ed ERP open source per piccole aziende.** Un **server** in ufficio (Windows o Linux/Docker), **client Windows** per gli altri PC e **app Android** per chi è fuori. I dati restano sul tuo server, in un database cifrato: nessun cloud, nessun abbonamento.

**Flusso commerciale:** Opportunità → Preventivo → Ordine → Spedizione (DDT) + Fattura (con XML FatturaPA)

**Moduli:** vendite e pipeline, anagrafiche, documenti con causali personalizzabili, acquisti e fornitori, magazzino, contabilità di base, postvendita (ticket, interventi, resi, garanzie, contratti), accesso remoto via VPN.

| Pipeline | Ticket di assistenza |
|---|---|
| ![Pipeline delle opportunità](docs/screenshots/pipeline.png) | ![Ticket con garanzia e interventi](docs/screenshots/ticket.png) |
| **Abbinamento dei dispositivi con QR** | **App Android** |
| ![Rete e dispositivi](docs/screenshots/dispositivi.png) | ![App Android](docs/screenshots/android.png) |

*Le schermate contengono dati di prova.*

## Componenti

I file si scaricano dalla pagina **Releases** del repository.

| Programma | Per chi | File |
|---|---|---|
| **LibreCRM Server** (Windows) | Il PC che custodisce i dati. Contiene anche l'interfaccia completa e l'area di configurazione. | `LibreCRM-Server-Setup-2.2.0.exe` |
| **LibreCRM Server** (Linux) | In alternativa: un server Linux con Docker, configurato da una console web locale. | `docker compose up -d` ([guida](docs/DOCKER.md)) |
| **LibreCRM Client** | Gli altri PC Windows dell'ufficio. Non salva dati in locale. | `LibreCRM-Client-Setup-2.2.0.exe` |
| **App Android** | Telefoni (Android 7 o superiore). | `LibreCRM-Android-2.2.0.apk` |

## Sicurezza

- **Database cifrato** (SQLCipher, AES-256). La chiave è protetta da Windows (DPAPI) e il server si avvia da solo. All'installazione ricevi una **chiave di recupero**: serve per aprire i dati su un altro PC.
- **Verifica in due passaggi (2FA)** obbligatoria per gli amministratori, con codice a 6 cifre da un'app (Aegis, FreeOTP, Google/Microsoft Authenticator) e 8 codici di recupero monouso.
- **Area di configurazione solo sul server**: utenti, permessi e dispositivi si gestiscono solo dalla finestra del server (su Linux: dalla console web, raggiungibile solo dalla macchina stessa). Dai client e dal telefono l'amministratore lavora sui dati, ma non configura nulla.
- **Connessione cifrata (HTTPS)** tra server e client, con **certificato verificato per impronta**: un server falso o un'intercettazione vengono rifiutati.
- **Dispositivi abbinati**: ogni PC client o telefono va abbinato dall'amministratore con un codice monouso (valido 10 minuti) e si può revocare in qualsiasi momento.
- **Permessi per utente**, separati per PC e per app Android: per ogni modulo vedere / creare / modificare / eliminare, e "propri" oppure "di tutti".

## Installazione

### 1. Server (un solo PC)

1. Esegui `LibreCRM-Server-Setup-2.2.0.exe`. Windows chiede i permessi di amministratore: il programma va in `C:\Program Files\LibreCRM Server`.
2. Al primo avvio scegli **dove salvare i dati** (es. `D:\LibreCRM-Dati`).
3. **Salva la chiave di recupero** che compare (stampala o scrivila su carta, lontano dal PC). Viene mostrata solo questa volta.
4. Crea l'account amministratore, poi attiva la 2FA: inquadra il QR code con l'app di autenticazione e inserisci il codice.
5. **Salva gli 8 codici di recupero** della 2FA: servono se perdi il telefono.
6. In **Impostazioni** inserisci i dati della tua azienda: compaiono sui PDF.
7. In **Utenti e permessi** crea gli utenti e scegli cosa possono fare sul PC e nell'app Android.

> Windows può mostrare l'avviso SmartScreen, perché l'installer non è firmato digitalmente: *Ulteriori informazioni → Esegui comunque*.

**Server Linux:** al posto dei passi qui sopra segui [docs/DOCKER.md](docs/DOCKER.md). La configurazione iniziale è la stessa, ma si fa dalla console web `http://localhost:8788`.

### 2. Accesso dai client

Sul server: **Rete e dispositivi → Attiva accesso dai client** (porta predefinita 8787). Se Windows chiede di consentire LibreCRM nel firewall, scegli **solo le reti private**.

Per ogni dispositivo: **Genera codice** (tipo *PC client* o *Telefono*). Compaiono un **QR**, un **link** e i tre dati da inserire a mano: **indirizzo del server**, **impronta** e **codice**.

### 3. Client Windows

Installa `LibreCRM-Client-Setup-2.2.0.exe`, aprilo e incolla il link (oppure inserisci indirizzo, impronta e codice). Poi accedi con il tuo utente.

### 4. App Android

Copia `LibreCRM-Android-2.2.0.apk` sul telefono e installalo (Android chiederà di consentire l'installazione da questa fonte). Apri **LibreCRM**, tocca **Scansiona QR** e inquadra il QR sullo schermo del server (oppure inserisci i dati a mano).

**Da fuori ufficio:** non aprire la porta sul router. Usa una VPN (Tailscale o Headscale): vedi [docs/RETE-REMOTA.md](docs/RETE-REMOTA.md). I dispositivi abbinati con il QR conoscono sia l'indirizzo dell'ufficio sia quello VPN e passano da uno all'altro da soli.

## Opportunità

Un'opportunità può avere delle **righe** con articoli di magazzino, articoli di vendita e servizi: il suo valore si calcola da quelle righe. Dall'opportunità si crea un **preventivo** o direttamente un **ordine**, che riprende cliente e righe. L'opportunità mostra i documenti che ne sono nati e ogni documento ha il link all'opportunità di origine. Creando un ordine, l'opportunità diventa *vinta*.

## Tema chiaro e scuro

Ogni utente sceglie il tema su ogni dispositivo:
- sul PC con il pulsante ☀ / ☾ / ◐ in basso nella barra laterale;
- sul telefono in *Altro → Tema*.

I temi disponibili sono chiaro, scuro o "come il sistema".

## Logo dell'azienda

In **Impostazioni** l'amministratore può caricare il logo dell'azienda (PNG o JPG, al massimo 512 KB). Il logo compare nell'intestazione di preventivi, ordini e fatture in PDF.

## Personalizzazione

Sul server, in **Causali e campi**:

- **Sezioni del menu:** nuovi gruppi nel menu (es. *Acquisti*).
- **Causali documento:** nuovi tipi di documento (es. *Ordine fornitore*, *Nota di credito*), ognuno con la sua numerazione (`OF-2026/0001`), un modello (preventivo, ordine o fattura: decide stati e regole), vendita o acquisto, la sezione del menu e i documenti in cui si può convertire.
- **Campi personalizzati:** campi aggiuntivi nei form di aziende, contatti, opportunità e documenti (testo, numero, data, elenco, sì/no), anche obbligatori. I campi dei documenti possono valere per tutte le causali o per una sola (per esempio *Validità offerta* solo nei preventivi). Compaiono anche nell'app Android.

Ogni causale può anche:

- **muovere il magazzino** (carico o scarico, per le righe con un articolo di magazzino): di serie la *Fattura* scarica e la *Fattura fornitore* carica;
- **andare in contabilità** (scadenzario e riepilogo IVA);
- **produrre il file XML della fattura elettronica** (FatturaPA, tipo TD01, TD04 nota di credito, ecc.).

Una nuova causale non è visibile agli utenti finché non gliela concedi in **Utenti e permessi** (PC e app Android separati).

## Funzioni estese (2.2)

Sul server, nel menu **Funzioni estese** (solo amministratore):

- **Aree:** spegni le parti del programma che non usi (es. *Cassa*, *Ticket*, *Opportunità*). Spariscono da menu, permessi, app Android e API per tutti gli utenti; i dati restano e tornano visibili riattivandole.
- **API e webhook:** crea una **chiave API** per ogni software aziendale da collegare (gestionale, e-commerce, BI), scegliendo le aree e le azioni consentite, gli IP ammessi, il limite di richieste al minuto e la scadenza. Le API REST sono sulla stessa porta HTTPS dei client: `https://<server>:<porta>/api/v1/<area>` (descrizione completa in `/api/v1/openapi.json`, autenticazione `Authorization: Bearer <chiave>`). I **webhook** avvisano un altro software quando si crea, modifica o elimina qualcosa, con firma HMAC-SHA256 e nuovi tentativi automatici. Ogni chiamata e ogni consegna è nel registro.
- **Modelli di stampa:** un designer visuale (trascina e ridimensiona) per disegnare il PDF di preventivi, ordini, fatture e di ogni altra causale: testi con campi del documento e del cliente, logo e immagini, tabella righe con le colonne scelte, totali, linee e riquadri. Il modello attivo vale per server, client e app Android.

### Database

Al primo avvio del server scegli dove salvare i dati:

- **Database cifrato** su questo PC (SQLite cifrato, come nelle versioni precedenti: nessuna installazione);
- **server SQL esistente:** PostgreSQL (12 o successivo), MySQL 8 / MariaDB 10.5 o successivi, Microsoft SQL Server 2017 o successivo. Inserisci indirizzo, database, utente e password e premi **Prova connessione**: le tabelle si creano da sole;
- **installa PostgreSQL su questo server** (Windows): LibreCRM scarica l'installer ufficiale di PostgreSQL 17, ne verifica la firma digitale e lo installa con un database dedicato.

Chi usa già LibreCRM può spostare i dati in **Impostazioni → Database → Sposta i dati su un server database…**: i dati vengono copiati e verificati, il database cifrato resta come copia. Con un server SQL esterno i backup sono quelli del server database (es. `pg_dump`).

Su Linux: `sh install.sh` chiede quale database usare (cifrato, PostgreSQL nel container, server esterno) e prepara `.env`; in alternativa imposta `LIBRECRM_DB_URL` (vedi [docs/DOCKER.md](docs/DOCKER.md)). Per spostare i dati di un server Linux esistente: `docker compose run --rm librecrm node server/migrate-db.js`.

## Magazzino, acquisti e contabilità

- **Articoli e servizi:** un'unica anagrafica con tre tipi: *articoli di magazzino* (con giacenza), *articoli di vendita* (senza gestione dello stock) e *servizi*. Tutti e tre si usano nelle righe di qualsiasi documento; ognuno ha codice, codice a barre, categoria, prezzo, costo e IVA. Solo gli articoli di magazzino hanno la scorta minima. La giacenza viene dai movimenti dei documenti e dalle rettifiche manuali. Nei documenti scegli l'articolo dalla riga: descrizione, prezzo (o costo negli acquisti) e IVA si compilano da soli.
- **Acquisti:** le aziende possono essere clienti, fornitori o entrambi. Nella sezione *Acquisti* trovi *Ordini fornitore* e *Fatture fornitore*.
- **Contabilità:** scadenzario di incassi e pagamenti (con quelli scaduti), registrazione del pagamento e riepilogo IVA del periodo. È un promemoria, non sostituisce i registri del commercialista.
- **Fattura elettronica:** in **Impostazioni** inserisci partita IVA, indirizzo completo e regime fiscale; nelle aziende il codice destinatario SDI o la PEC. Dalla fattura premi **XML FatturaPA** e salva il file. LibreCRM non invia la fattura allo SdI: carica il file sul portale *Fatture e Corrispettivi* dell'Agenzia delle Entrate o passalo al tuo intermediario.

## Postvendita

- **Ticket:** richieste di assistenza dei clienti, con priorità, tecnico assegnato, stato (aperto, in lavorazione, in attesa, risolto, chiuso) e soluzione.
- **Interventi:** il tecnico registra data, ore e lavoro svolto, anche dall'app Android (scheda *Assistenza*), e segna quelli da fatturare.
- **Resi (RMA):** ticket di tipo reso con articolo e quantità; con **Merce ricevuta** la merce rientra in magazzino.
- **Matricole e garanzie:** gli apparecchi venduti, con numero di serie e scadenza della garanzia. Aprendo un ticket si vede subito se è in garanzia.
- **Contratti di assistenza:** periodo, ore incluse e ore già consumate dagli interventi.

## Dove sono i dati

- Nella **cartella dati scelta**: `librecrm.db` (cifrato), `librecrm.key` (la chiave, protetta da Windows) e `backups\`.
- In `%APPDATA%\LibreCRM Server`: `config.json` (cartella dati, rete) e `logs\librecrm.log`.
- Il client salva solo l'abbinamento in `%APPDATA%\LibreCRM\client.json` (token protetto da Windows).
- Programma e dati sono separati: aggiornare o disinstallare non tocca i dati.

**Database bloccato:** se sposti la cartella dati su un altro PC, o reinstalli Windows, la chiave protetta non è più leggibile. LibreCRM chiede la **chiave di recupero**, apre i dati e protegge di nuovo la chiave sul nuovo PC.

**Backup:** uno automatico a ogni avvio (si conservano gli ultimi 10), più *Impostazioni → Esegui backup ora*. I backup sono cifrati con la stessa chiave. Per ripristinare, chiudi LibreCRM e copia il backup scelto al posto di `librecrm.db`, eliminando `librecrm.db-wal` e `librecrm.db-shm`.

**Cambiare cartella dati:** *Impostazioni → Cambia cartella dati…*. Database e chiave vengono copiati, poi LibreCRM si riavvia. La vecchia copia resta dov'era.

## Aggiornamento

Chiudi LibreCRM ed esegui il nuovo installer sopra quello esistente. All'avvio il database si aggiorna da solo (migrazioni incrementali), dopo un backup.

In alternativa, dal server già installato: **Impostazioni → Aggiornamenti** con il pacchetto firmato `LibreCRM-Server-Update-2.2.0-windows.exe` (o `-linux.zip` per Docker). Il pacchetto 2.2.0 aggiunge le Funzioni estese a un server 2.1 esistente senza reinstallare.

## Sviluppo

Requisiti: Node.js 22 o superiore. Per l'APK: JDK 21 e Android SDK.

```
npm install
npm start              # LibreCRM Server dal codice sorgente (oppure Avvia-LibreCRM.bat)
npm run start:client   # LibreCRM Client
npm test               # test del backend
npm run e2e            # test end-to-end con le app reali
npm run dist           # installer server e client in release\
npm run apk            # APK Android firmato in release\
docker compose up -d --build   # server Linux (vedi docs/DOCKER.md)
```

Documentazione tecnica: [docs/TECNICO.md](docs/TECNICO.md).

**Chiave di firma Android:** la cartella `android-signing\` contiene la chiave e le sue password. Non va mai pubblicata (è esclusa da Git). Conservala: Android accetta un aggiornamento dell'app solo se è firmato con la stessa chiave.

## Contribuire

Segnalazioni e proposte sono benvenute nelle *Issues*. Prima di una pull request esegui `npm test` e `npm run e2e`: devono passare tutti. La documentazione tecnica ([docs/TECNICO.md](docs/TECNICO.md)) descrive architettura, sicurezza e test.

Per segnalare un problema di sicurezza non aprire una issue pubblica: usa la funzione *Report a vulnerability* (Security advisories) di GitHub.

## Licenza

[MIT](LICENSE). Le licenze dei componenti di terze parti sono riassunte in [NOTICE](NOTICE) e riportate per intero in [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt). Componenti principali: Electron, React, better-sqlite3-multiple-ciphers (SQLite3 Multiple Ciphers), qrcode e Capacitor (MIT), jsQR (Apache-2.0).
