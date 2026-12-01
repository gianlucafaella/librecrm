# Documentazione tecnica — LibreCRM 2.2

## Stack

| Componente | Versione | Ruolo |
|---|---|---|
| Electron | 45.4.1 | App desktop server e client (Chromium + Node 24) |
| React / React DOM | 19.3.1 | Interfaccia desktop e mobile |
| better-sqlite3-multiple-ciphers | 13.2.0 | SQLite con cifratura SQLCipher (AES-256), binari precompilati Windows/Linux/macOS |
| qrcode | 1.5.4 | QR code per l'attivazione della 2FA e per l'abbinamento |
| jsqr | 1.4.0 | Lettura del QR di abbinamento con la fotocamera nell'app Android (Apache-2.0) |
| Capacitor | 8.6.2 | App Android |
| Vite / electron-builder | 8.3.8 / 26.18.0 | Build (solo sviluppo) |

TOTP, certificato TLS, HTTPS, hashing delle password (scrypt) e test usano i moduli integrati di Node.

## Struttura

```
crm/
├─ server/                core, senza dipendenze da Electron (gira anche in Docker)
│  ├─ headless.js         server Linux senza interfaccia: chiave su file, API HTTPS, console web
│  ├─ console.js          console web locale dell'amministratore (HTTP su loopback)
│  ├─ db.js               apertura del database cifrato, migrazioni, copia cifrata (VACUUM INTO)
│  ├─ keystore.js         chiave del database: creazione, protezione tramite SO, chiave di recupero
│  ├─ permissions.js      moduli, azioni, permessi predefiniti e permessi effettivi per canale
│  ├─ totp.js             TOTP RFC 6238 + base32
│  ├─ x509.js             certificato autofirmato ECDSA P-256 (DER scritto a mano), impronte
│  ├─ qr.js               QR code SVG
│  ├─ net.js              server HTTPS: abbinamento, token dei dispositivi, sessioni, revoca
│  ├─ validate.js         validazione input + AppError
│  └─ services/           index.js (dispatcher e permessi), auth.js, crm.js, sales.js, config.js (sezioni, causali, campi)
├─ electron/
│  ├─ main.js             LibreCRM Server: cartella dati, chiave, sblocco, backup, rete, IPC
│  ├─ client.js           LibreCRM Client: abbinamento e proxy HTTPS pinnato verso il server
│  ├─ pinned.js           richieste HTTPS con pinning del certificato (client)
│  ├─ window.js           finestra principale ed export PDF (comuni)
│  ├─ preload.js, pdf.js, datadir.js
├─ src/                   React desktop (stesso bundle per server e client)
├─ mobile/                React mobile (bundle dell'APK)
├─ android/               progetto Capacitor; plugin nativo eu/librecrm/app/PinnedHttpPlugin.java
├─ test/                  test unitari ed end-to-end
├─ docker/                Caddyfile e configurazione di Headscale per il profilo `headscale`
├─ Dockerfile, docker-compose.yml, .env.example   server Linux
├─ NOTICE, THIRD-PARTY-LICENSES.txt   licenze di terze parti (`node scripts/notice.js`)
└─ electron-builder.client.json   configurazione dell'installer client
```

## Architettura

```
 LibreCRM Server (Electron)                                     Client Windows (Electron)     App Android
 ┌──────────────────────────────────────────────┐               client.js + pinned.js          PinnedHttpPlugin (Java)
 │ finestra ─IPC─▶ api.call(m, p, sessione 'server')            │                              │
 │                     │                         │ ◀── HTTPS ───┴──────────────────────────────┘
 │ net.js (HTTPS) ─────┘  sessione 'desktop'/'mobile'            X-Device-Token + Bearer di sessione
 │        services/ ─▶ permessi ─▶ SQLite cifrato (librecrm.db)  │
 └──────────────────────────────────────────────┘
```

- **Un solo dispatcher** (`services/index.js`). Ogni metodo dichiara chi può chiamarlo: `public`, `self` (qualsiasi utente autenticato), `perm: 'modulo.azione'`, `perm: 'dynamic'` (il metodo chiama `ctx.need`) oppure `admin`. **Un metodo senza dichiarazione fa fallire l'avvio** (negato per default).
- **Canale della sessione:** `server` (finestra del server), `desktop` (client Windows), `mobile` (app). I metodi `admin` funzionano solo con il canale `server`. L'utente viene riletto dal database a ogni chiamata, quindi permessi e disattivazioni hanno effetto immediato.
- **Visibilità:** `ctx.all(modulo)` decide se l'utente vede i record di tutti o solo i propri (`owner_id`). Per i documenti il modulo è il tipo (`quote`, `order`, `invoice`); `docScope()` costruisce il filtro SQL per dashboard e liste.

## Database cifrato e chiave

- `openDatabase(file, key)`: `PRAGMA cipher='sqlcipher'` + `PRAGMA key="x'…'"`. Con una chiave sbagliata dà l'errore "Chiave del database errata".
- La chiave (32 byte casuali) è salvata in `librecrm.key`, cifrata con `safeStorage` di Electron (DPAPI su Windows, legata all'utente di Windows).
- **Chiave di recupero** = la stessa chiave in base32 (13 gruppi di 4 caratteri). Viene mostrata solo durante la configurazione iniziale (finché non esiste alcun utente).
- Se la chiave non è leggibile, l'app parte in stato **bloccato**: l'API risponde "Database bloccato". `system('unlock')` prova la chiave di recupero, apre il database e salva di nuovo la chiave protetta per questo PC.
- **Backup e cambio cartella:** `VACUUM INTO` (l'API backup di SQLite non supporta i database cifrati). Il file prodotto è cifrato con la stessa chiave. Il cambio cartella copia anche `librecrm.key`.
- Migrazione 2: colonne `permissions`, `totp_*`, `recovery_codes` su `users`, e le tabelle `devices` e `server_secrets` (certificato TLS e chiave privata, quindi cifrati insieme al database).

## Autenticazione

- Password: scrypt (N=16384, salt di 16 byte), confronto a tempo costante, blocco di 5 minuti dopo 5 errori. Lo stesso contatore vale per i codici 2FA errati.
- **2FA (amministratori):** `auth.login` → `{ mfa: 'verify' }` oppure `{ mfa: 'enroll', secret, uri, qr }`. La sessione resta "in attesa" per 5 minuti, senza utente. `auth.verify2fa` accetta il TOTP (finestra ±1 passo, **senza riuso**: `totp_last_step`) oppure un codice di recupero (8 codici, salvati come SHA-256, monouso). `auth.enroll2fa` conferma il primo codice e restituisce i codici di recupero.
- `users.reset2fa` (admin): azzera la 2FA. Al login successivo l'utente la configura di nuovo.
- **Admin da client o telefono:** serve comunque la 2FA. L'utente lavora sui dati, ma `adminArea` è falso e i metodi `admin` vengono rifiutati.

## Permessi

`permissions.js`: moduli `companies, contacts, opportunities`, una voce per ogni causale, `shipments, products` (magazzino), `accounting` (contabilità), `tickets` (con proprietario = assegnatario), `assets` (matricole) e `contracts` (contratti); azioni `view, create, edit, delete` più `all` per i moduli con proprietario. Due insiemi: `desktop` e `mobile`. `normalize()` valida l'input: le azioni di scrittura implicano `view`. Il predefinito replica il "commerciale" della 1.0; sul telefono, di default, si consulta e si modificano solo opportunità, aziende e contatti. L'interfaccia usa `can(modulo, azione)` (`src/api.js`) solo per nascondere voci e pulsanti: il controllo vero è sempre sul server.

## Personalizzazione (fase 2)

- **Sezioni** (`sections`): gruppi del menu creati dall'amministratore. La sezione 1 "Documenti" contiene le causali di sistema.
- **Causali** (`doc_types`, chiave `code`): nome, plurale, prefisso di numerazione (serie propria per anno: `OF-2026/0001`), **modello** (`quote` | `order` | `invoice`), direzione (vendita/acquisto: cliente o fornitore), sezione, conversioni ammesse (`converts_to`) e creazione diretta (`direct`). Le causali di sistema `quote`, `order` e `invoice` non si eliminano e il loro modello non cambia. Le causali dell'amministratore hanno codice `doc_N`.
- Il **modello** decide stati, stato iniziale, modificabilità, cancellazione e spedizioni: ordine → spedizioni (DDT); fattura → non eliminabile, scadenza a 30 giorni nella conversione; preventivo → la conversione lo segna accettato e l'opportunità vinta.
- `documents.convert({ id, target })` accetta solo le causali in `converts_to` della causale di origine. Non si crea una seconda conversione verso la stessa causale se la prima non è annullata. Righe e campi personalizzati vengono copiati.
- **Permessi:** ogni causale è un modulo (`permissions.loadModules(db)`); le nuove causali partono **senza permessi** per gli utenti non admin.
- **Campi personalizzati** (`custom_fields`): per aziende, contatti, opportunità e documenti; tipi testo, numero, data, elenco (1–50 voci) e sì/no; possono essere obbligatori (tranne sì/no). I valori sono salvati in JSON nella colonna `custom` (`{ idCampo: valore }`) e validati dal server (`config.customValues`). Se il client non invia `custom`, i valori restano quelli salvati. Tipo e scheda di un campo non cambiano dopo la creazione. I campi eliminati spariscono dal record al salvataggio successivo.
- **Campi per causale (2.1, blocco D, migrazione 8):** `custom_fields.doc_type` (NULL = tutte le causali, con `ON DELETE CASCADE`; anche `doctypes.delete` li elimina). Un documento usa i campi comuni più quelli della propria causale (`fieldsOf` in `config.js`, `fieldsFor(entity, docType)` nell'interfaccia). Nella conversione `carryCustom` copia solo i valori validi anche per la causale di destinazione, senza applicare l'obbligatorietà.
- `config.get` (tutti gli utenti) restituisce sezioni, causali e campi: menu, form desktop e mobile si disegnano da qui. Le modifiche (`sections.*`, `doctypes.*`, `fields.*`) sono metodi `admin`, quindi solo dal server.
- **Migrazione 3:** la tabella `documents` viene ricostruita per legare `type` a `doc_types(code)` invece del vincolo sui tre tipi fissi. Le migrazioni girano con `foreign_keys = OFF`, poi `foreign_key_check` e chiavi esterne di nuovo attive: le righe dei documenti non vengono cancellate.

## ERP (fase 3)

- **Migrazione 4:** tabelle `products` (codice univoco, unità, prezzo, costo, IVA, scorta minima, attivo) e `stock_moves` (quantità con segno: + carico, − scarico; `document_id` con `ON DELETE CASCADE`). Nuove colonne: `document_items.product_id` e `vat_nature`, `doc_types.stock_effect` (`none` | `load` | `unload`), `accounting`, `fpa_type`, `companies.kind` (`customer` | `supplier` | `both`), `sdi_code`, `pec`, `documents.paid_date` e `payment_method`. La "Fattura" di sistema diventa: scarico, contabilità, TD01. Sezione **Acquisti** con due causali non di sistema: `pur_order` (Ordine fornitore, `OF`, converte in fattura fornitore) e `pur_invoice` (Fattura fornitore, `FF`, carico e contabilità).
- **Giacenza** = somma dei movimenti (`products.list`, `products.get`). Nessuna colonna di giacenza da tenere allineata. Giacenza negativa ammessa (evidenziata sotto la scorta minima).
- **Effetto della causale sul magazzino** (`sales.syncStock`): a ogni salvataggio o cambio di stato i movimenti del documento vengono cancellati e rigenerati dalle righe con articolo; un documento annullato o rifiutato non ne ha. I preventivi non muovono il magazzino. Se l'admin cambia l'effetto di una causale, i movimenti dei suoi documenti vengono rigenerati (`doctypes.save`). Rettifiche manuali con `stock.adjust` (motivo obbligatorio).
- **Contabilità di base** (`services/erp.js`): scadenzario = documenti delle causali con `accounting=1` (solo modello fattura), non annullati; note di credito (`fpa_type = TD04`) con segno negativo. `accounting.setPaid` registra o annulla incasso/pagamento (stato `paid`, data, modalità). `accounting.vat({from, to})`: imponibile e IVA di vendite e acquisti per data documento e saldo (IVA a debito − IVA a credito). Il permesso `accounting` vede tutti i documenti contabili, indipendentemente dal proprietario.
- **FatturaPA** (`server/fatturapa.js`, metodo `documents.fatturapa`): XML FPR12 per le fatture di vendita con tipo FatturaPA (TD01, TD04, TD05, TD06, TD24, TD25). Controlli: P.IVA (11 cifre), ragione sociale, indirizzo, CAP, comune e provincia dell'azienda (Impostazioni), regime fiscale (RF01 predefinito); cliente con P.IVA o codice fiscale, indirizzo, CAP e provincia se italiano, nazione ISO se estero; natura IVA obbligatoria sulle righe a 0%. Codice destinatario: quello del cliente, `0000000` (+ PEC se presente) se manca, `XXXXXXX` per l'estero. Riepilogo per aliquota/natura, sconto riga come `ScontoMaggiorazione`, codice articolo come `CodiceArticolo` INTERNO, `DatiPagamento` (MP05 bonifico) se ci sono IBAN e scadenza, `DatiFattureCollegate` per la nota di credito convertita da una fattura. Nome file `IT<piva>_<progressivo>.xml` (progressivo = id in base 36). Il file si salva dal server e dal client (`system('xml')`); **nessun invio allo SdI**.

## Articoli e servizi (2.1, blocco A)

- **Migrazione 7:**
  - `products.kind` può valere `stock` (articolo di magazzino), `sale` (articolo di vendita senza stock) o `service` (servizio). Il valore predefinito è `stock`, quindi gli articoli esistenti non cambiano.
  - Altre colonne: `products.barcode`, con indice univoco parziale sui valori non nulli, e `products.category`.
- **Movimenti di magazzino:** li generano solo le righe con un articolo `stock`. Vale per `syncStock` in `sales.js`, per la rigenerazione al cambio di effetto della causale in `config.js` e per il rientro dei resi in `aftersales.js`. `stock.adjust` rifiuta gli articoli che non sono `stock`.
- **Cambio di tipo:** un articolo con movimenti non può diventare `sale` o `service`. Per i servizi l'unità predefinita è `h` e la scorta minima è sempre 0.
- **Interfaccia:**
  - la voce di menu si chiama "Articoli e servizi" e la tabella ha un filtro per tipo; giacenza e scorta compaiono solo per gli articoli di magazzino;
  - nelle righe dei documenti tutti e tre i tipi sono selezionabili;
  - l'app Android mostra in "Magazzino" solo gli articoli `stock`.

## Opportunità collegate al flusso (2.1, blocco E)

- **Migrazione 9:** tabella `opportunity_items` con le stesse colonne delle righe dei documenti (articolo, descrizione, quantità, prezzo, sconto, IVA, natura) e `ON DELETE CASCADE`.
- **`opportunities.save`:**
  - `items` è facoltativo: se non viene inviato, le righe restano invariate, così l'app Android continua a funzionare; se è un array vuoto, le righe vengono tolte.
  - Con delle righe, `amount` è l'imponibile calcolato dalle righe (`computeTotals`); senza righe resta il valore inserito a mano.
  - La validazione è la stessa dei documenti (`parseItems`, esportata da `sales.js`).
- **`opportunities.get`:** restituisce le righe (con `product_kind`) e i documenti con `opportunity_id`, limitati da `docScope` ai documenti che l'utente può vedere.
- **`documents.fromOpportunity`:**
  - accetta `type`, cioè una causale di vendita con modello `quote` o `order`. Il predefinito è `quote` e serve il permesso di creazione su quella causale;
  - copia le righe dell'opportunità; se non ce ne sono, crea una riga con titolo e valore come prima;
  - con un preventivo, l'opportunità passa a "proposta"; con un ordine passa subito a "vinta".
- **`documents.get`:** include `opportunity { id, title }`. Il documento mostra il link "← Opportunità" e la scheda dell'opportunità elenca i suoi documenti.
- **Interfaccia:** le righe sono il componente condiviso `src/views/Items.jsx` (`ItemsTable`), usato da documenti e opportunità. Nell'elenco degli articoli compaiono anche il tipo servizio o articolo di vendita.

## Logo (2.1, blocchi G e H)

- **Logo dell'azienda:**
  - `settings.save` accetta `company_logo` (data URL PNG o JPEG, al massimo 512 KB). Il server controlla anche i primi byte del file. L'SVG è escluso perché può contenere script.
  - Se il campo non viene inviato, il logo resta invariato; se è vuoto, viene rimosso.
  - `electron/pdf.js` lo inserisce nell'intestazione solo se il valore rispetta di nuovo lo stesso formato, così un valore manomesso nel database non finisce nel PDF. La CSP del PDF ammette già `img-src data:`.
- **Logo di LibreCRM:**
  - il sorgente è `build/logo.svg`: stile LibreCMS, fondo rosso `#DC2626`, aste bianche e pallino giallo;
  - `npx electron scripts/icons.js` genera `build/icon.png` (1024 px, da cui electron-builder ricava l'icona dell'installer), `electron/icon.png` e le icone Android di ogni densità (normale, rotonda e primo piano adattivo, con fondo `@color/ic_launcher_background`);
  - l'interfaccia usa `src/assets/logo.svg` sia come `.logo` sia come favicon;
  - le immagini social si rigenerano con `social/genera/genera.js`, che usa lo stesso SVG.

## Colori e tema chiaro/scuro (2.1)

- **Colori in un solo file:** tutti i colori dell'interfaccia sono variabili CSS in `src/theme.css`, condiviso da desktop e app Android.
  - Palette rossa come il logo (`--primary` `#dc2626`).
  - Il blocco `[data-theme="dark"]` ridefinisce sfondi, superfici, testi, linee e badge.
  - `styles.css` e `mobile.css` non contengono più colori fissi, a parte i colori dei dati (fasi, stati, KPI) e le anteprime su fondo bianco (QR e logo aziendale).
- **`src/theme.js`:** la preferenza `light`, `dark` o `system` è salvata in `localStorage` (`librecrm.theme`) su ogni dispositivo. Imposta `data-theme` su `<html>` prima che React parta e segue `prefers-color-scheme` quando vale `system`. Il predefinito è chiaro.
- **Scelta del tema:**
  - desktop: pulsante ☀ / ☾ / ◐ accanto a "Esci" nella barra laterale;
  - app Android: sezione "Tema" in *Altro*.
  - I PDF restano sempre chiari.
- **Test e2e:** gli helper forzano il tema chiaro, così le schermate restano uguali. Il pulsante "Esci" si seleziona con `[title="Esci"]`.

## Postvendita (fase 4)

- **Migrazione 5:** tabelle `service_contracts` (cliente, periodo, ore incluse facoltative, importo), `assets` (matricola univoca, cliente, articolo facoltativo, data di vendita, fine garanzia), `tickets` (numero `TK-anno/0001` o `RMA-anno/0001`, tipo `support` | `rma`, cliente, contatto, matricola, contratto, priorità, stato `open` → `in_progress` → `waiting` → `resolved` → `closed`, assegnatario, articolo e quantità del reso, soluzione, date di rientro e chiusura) e `interventions` (data, ore, lavoro svolto, da fatturare, tecnico). `stock_moves.ticket_id` lega il movimento del reso al ticket.
- **Regole** (`services/aftersales.js`): contatto, matricola e contratto devono appartenere al cliente del ticket. Senza il permesso "tutti" un utente vede solo i ticket assegnati a lui e non può assegnarli ad altri (`tickets.assignees` restituisce solo sé stesso). Il primo intervento porta il ticket da "Aperto" a "In lavorazione". Un ticket chiuso non accetta modifiche né interventi finché non viene riaperto. Gli interventi si modificano solo dal loro autore (o da chi ha "tutti"). Un ticket con interventi o con reso già rientrato non si elimina.
- **Reso (RMA):** `tickets.receive` registra una volta sola il carico a magazzino della quantità resa (motivo "Reso RMA-…"); dopo il rientro articolo e quantità non cambiano.
- **Garanzia e contratto:** `in_warranty` = fine garanzia ≥ oggi; il contratto è attivo nel suo periodo, e le ore consumate sono la somma degli interventi dei suoi ticket con data nel periodo. Il ticket mostra entrambi in testa.
- **Permessi predefiniti:** ticket vedi/crea/modifica (propri) su PC e telefono; matricole vedi/crea/modifica su PC, solo vedi sul telefono; contratti solo vedi. L'app Android ha la scheda **Assistenza**: elenco dei ticket, dettaglio con telefono e indirizzo del cliente, garanzia e contratto, cambio di stato, nuovo ticket e registrazione degli interventi.

## Rete e abbinamento

- `net.js`: `https.createServer` (TLS ≥ 1.2) con il certificato del server (`ensureTls`, creato al primo avvio). Due endpoint POST: `/pair` e `/api`. Le richieste con header `Origin` (i browser) vengono rifiutate con 403.
- **Abbinamento:** l'admin genera un codice a 8 cifre (`createPairing`, monouso, valido 10 minuti, legato al tipo di dispositivo). Il client:
  1. si collega in TLS senza inviare dati e confronta l'**impronta breve** (primi 80 bit dello SHA-256 del certificato, in base32) con quella mostrata dall'admin;
  2. se coincidono, invia il codice e riceve un token di dispositivo (32 byte). Sul server se ne conserva solo lo SHA-256;
  3. da quel momento accetta solo il certificato con l'impronta completa (pinning: `ca` = il certificato e `checkServerIdentity` sull'impronta in Node; `X509TrustManager` in Java).
- Ogni chiamata `/api` richiede `X-Device-Token` (altrimenti 401). Le sessioni di login sono legate al dispositivo: un token di sessione non vale su un altro dispositivo. La revoca cancella subito le sessioni del dispositivo.
- Limiti: 10 errori (login, 2FA, abbinamento) ogni 5 minuti per IP → 429; corpo massimo 1 MB; timeout di 15 s.

## Rete remota (fase 5)

Guida per l'utente: [RETE-REMOTA.md](RETE-REMOTA.md) (Tailscale cloud, Headscale, firewall).

- **Indirizzi del server** (`net.js serverHosts`): prima gli IPv4 della LAN, poi quelli VPN (`isVpnAddress`: `100.64.0.0/10`, lo spazio CGNAT usato da Tailscale/Headscale), poi i nomi extra impostati dall'admin (`system('networkHosts')` → `network.json.hosts`, massimo 5, solo `[A-Za-z0-9.-]`). `/pair` restituisce l'elenco al dispositivo; `status()` espone `vpnAddresses` e `hosts`.
- **Link e QR:** `createPairing` restituisce anche `link` = `librecrm://pair?h=host1,host2&p=PORTA&f=<sha256 hex>&c=<8 cifre>` e `qr` (SVG data URL). Con l'impronta completa nel link il controllo "a vista" dell'impronta breve non serve: il QR arriva dallo schermo del server. Il link è monouso e vale 10 minuti, come il codice. `parsePairLink` (`src/api.js`) è condiviso da desktop e mobile: accetta solo host validi, porta, 64 hex e 8 cifre.
- **Scelta dell'indirizzo:** in abbinamento `fetchServerCert` / `Pinned.fetchCert` vengono provati in parallelo su tutti gli indirizzi (`Promise.any`, timeout 6 s). Vince il primo con l'impronta attesa, e nessun dato viene inviato prima.
- **Ripiego:** se una POST fallisce **prima** della connessione TCP/TLS (`err.notSent` in `pinnedPost`; codice `NOT_SENT` / "non connesso" nel plugin Java, che ora chiama `connect()` esplicitamente con timeout di 6 s), il client prova gli altri indirizzi, invia di nuovo e salva l'host nuovo. Un errore dopo la connessione (pin, timeout di risposta) non viene ripetuto: una richiesta forse già eseguita non si duplica.
- **Android:** permesso `CAMERA` (`uses-feature required=false`). Lo scanner usa `getUserMedia` della WebView, un canvas di massimo 640 px e `jsQR` (`dontInvert`), e accetta solo `librecrm://pair?`. Nessun servizio esterno.

## Server Linux / Docker (fase 6)

Guida per l'utente: [DOCKER.md](DOCKER.md).

- **`server/headless.js`** usa lo stesso core del server Windows, senza Electron. Gli unici file presi da `electron/` sono `pdf.js` e `datadir.js`, che non dipendono da Electron. Configurazione da variabili d'ambiente (`LIBRECRM_DATA_DIR`, `LIBRECRM_KEY_DIR`, `LIBRECRM_PORT`, `LIBRECRM_CONSOLE_PORT`, `LIBRECRM_CONSOLE_HOST`, `LIBRECRM_HOSTS`, `LIBRECRM_AUTO_HOSTS`). L'accesso HTTPS dei client è sempre attivo. All'avvio crea un backup, come su Windows. SIGTERM chiude server e database.
- **Chiave:** non c'è DPAPI. `keystore.loadOrCreateKey` riceve `protect`/`unprotect` identici, e la chiave (hex) sta in `LIBRECRM_KEY_DIR/librecrm.key` con permessi 600, in un volume separato da quello dei dati. Se manca, il database resta bloccato fino allo sblocco con la chiave di recupero dalla console, come su Windows.
- **Indirizzi:** `createNetServer({ autoHosts:false })` esclude gli IP del container; QR e link usano `LIBRECRM_HOSTS` più i nomi salvati dalla console (`data/config.json`).
- **Console web** (`server/console.js`): HTTP su `127.0.0.1`. Nel container ascolta su `0.0.0.0:8788` e il compose la pubblica solo su `127.0.0.1` dell'host. Serve `dist/` (la stessa UI del server Windows) e due endpoint POST, `/console/api` e `/console/system`, che usano il canale `server` del dispatcher, quindi l'area di configurazione è disponibile. Difese:
  - `Host` ammesso solo se locale (anti DNS rebinding, altrimenti 421);
  - `Origin`, se presente, uguale all'host, più header `X-LibreCRM: 1` obbligatorio (anti CSRF, altrimenti 403);
  - cookie `lcs` HttpOnly SameSite=Strict, rinnovato dopo login/2FA, con scadenza dopo 30 minuti di inattività;
  - massimo 10 errori di autenticazione ogni 5 minuti (429);
  - CSP con `connect-src 'self'` (la meta CSP di `index.html` viene riscritta solo in questa risposta), `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `no-store`;
  - percorsi statici confinati a `dist/`.
- **UI nel browser:** `src/webBridge.js` definisce `window.crm` solo se manca il preload di Electron. Il PDF si apre in `/console/pdf?id=` (HTML del documento con CSP senza script, da stampare con il browser); l'XML si scarica come Blob. `startup`/`info` restituiscono `headless: true` e l'interfaccia nasconde le azioni non disponibili (cartella backup, cambio cartella dati, interruttore di rete).
- **Immagine** (`Dockerfile`), in tre stadi:
  1. build della UI con Vite (`ELECTRON_SKIP_BINARY_DOWNLOAD=1`);
  2. `npm ci --omit=dev` su `node:22-bookworm`, che compila better-sqlite3-multiple-ciphers per Node se manca il binario;
  3. immagine finale `node:22-bookworm-slim` con utente `node`, volumi `/data` e `/secrets`, porte 8787/8788 e HEALTHCHECK sulla console.
- **Compose:** servizio `librecrm`; profilo `headscale` con `headscale/headscale:0.29.8` (read-only, configurazione in `docker/headscale/config.yaml`) e `caddy:2` (HTTPS automatico davanti a Headscale). Tailscale gira sull'host, non nel container.

## Aggiornamenti firmati (fase 7, blocco I)
- `server/update.js`: formato del pacchetto = contenuto (installer `.exe` o `.zip`) + manifest JSON + firma Ed25519 + lunghezza + `LCUPDT01`. La firma copre il manifest (prodotto, piattaforma, versione, sha256 e dimensione del contenuto).
- Chiavi autorizzate: `server/update-keys.json` (editore) + chiavi dell'amministratore in `server_secrets.update_keys` (metodi `updates.keys/addKey/removeKey`).
- Installazione come azione di sistema `updateCheck` / `updateInstall`: `electron/main.js` (installer NSIS `/S --force-run`) e `server/headless.js` (estrazione in `data/updates/`, uscita con codice 75). Nella console il file arriva su `POST /console/update` (massimo 300 MB).
- `server/boot.js` (CMD dell'immagine Docker) avvia la versione giusta, prova quella nuova per 60 s e torna alla precedente se non parte.
- Script: `scripts/update-keygen.js`, `scripts/make-update.js`. Guida: `docs/SVILUPPO.md`.

## Client Windows

`electron/client.js`: stesso bundle React. `window.crm.call` passa dall'IPC a `pinnedPost` verso il server. L'abbinamento (`client.json`) contiene host, porta, certificato, impronta e token del dispositivo cifrato con `safeStorage`. Il token di sessione resta solo in memoria. Il PDF viene generato in locale dai dati letti dal server. Le azioni di sistema del server (backup, rete…) rispondono "Operazione disponibile solo sul server". Il pacchetto non contiene `server/` né `node_modules`.

## App Android

- Package `eu.librecrm.app`, versionCode 3. `usesCleartextTraffic=false`, `allowBackup=false`, schema WebView `https`.
- `PinnedHttpPlugin` (Capacitor): `fetchCert({host, port})` legge l'impronta durante l'handshake senza inviare dati; `post({host, port, fingerprint, path, headers, body})` usa `HttpsURLConnection` con un `X509TrustManager` che accetta solo l'impronta attesa. Il nome host non viene verificato, perché l'identità è garantita dal pin. Percorsi ammessi: `/api` e `/pair`. Header inoltrati: solo `X-Device-Token` e `Authorization`.
- `mobile/src/net.js`: abbinamento, token di sessione, gestione di sessione scaduta e dispositivo revocato (si torna all'abbinamento).
- `LibreDevicePlugin` (Capacitor, `mobile/src/device.js`): `info` (Android ID, produttore, modello, versione, IP locali; l'IMEI non è leggibile dalle app da Android 10), `location` (GPS con ora del satellite e indicatore di posizione simulata, timeout 30 s), `openFile` (file in cache + FileProvider), `printHtml` (stampa di sistema, anche "Salva come PDF").
- Uso offline (`mobile/src/offline.js`, IndexedDB): le letture di campo e magazzino (`auth.status`, `config.get`, aziende, contatti, articoli, ticket, magazzini, ubicazioni) sono salvate e servite senza rete; interventi, foto e movimenti del terminale passano da `sync.push` con un uuid (tabella `sync_ops`), quindi un invio ripetuto non duplica. Le foto in coda puntano all'intervento con `intervention_ref` (uuid dell'intervento). Sonda del server ogni 30 s quando è irraggiungibile.
- Foto certificate: il server firma con Ed25519 (`server_secrets.photo_sign_key`) un JSON con SHA-256 della foto, GPS, dati del telefono, IP visto dal server, ora di arrivo e differenza tra ora del telefono e ora GPS (avviso oltre 120 s). La firma si ricontrolla a ogni apertura.

## Funzioni estese (2.2)

**Database esterni** (`server/dbx/`). Il codice dei servizi resta sincrono (API di better-sqlite3): `ExternalDatabase` espone `prepare/get/all/run/exec/transaction/pragma` e inoltra ogni query a un worker (`worker.js`, driver `pg`, `mysql2`, `tedious`) aspettando la risposta con `SharedArrayBuffer` + `Atomics.wait` + `receiveMessageOnPort`. `sql.js` traduce il dialetto SQLite usato dai servizi (segnaposto, `INSERT OR IGNORE/REPLACE`, `ON CONFLICT`, `CURRENT_TIMESTAMP` come testo UTC, `date('now','localtime')`, `group_concat`, `COLLATE NOCASE`, `LIMIT` per MSSQL, colonne riservate, `RETURNING id`/`OUTPUT INSERTED.id`). Lo schema non è scritto due volte: si applicano le migrazioni a un SQLite in memoria e se ne leggono tabelle, colonne, indici e chiavi esterne; `syncSchema` crea ciò che manca e copia i dati iniziali delle migrazioni nuove (versione in `librecrm_meta`). PostgreSQL usa una collation ICU non deterministica `nocase`; MySQL `sql_mode` con `PIPES_AS_CONCAT`; nelle transazioni PostgreSQL ogni istruzione ha un savepoint (un errore gestito non invalida la transazione). Configurazione: `database.json` nella cartella dati (password cifrata AES-256-GCM con la chiave del database) oppure `LIBRECRM_DB_URL` (Linux). Scelta al primo avvio: `server/dbsetup.js` + `src/views/Database.jsx`; installazione di PostgreSQL su Windows: `electron/pginstall.js` (installer EDB, firma Authenticode verificata, modalità unattended, elevazione UAC). Spostamento dei dati: `dbsetup.migrate` (Windows) e `server/migrate-db.js` (Linux), con verifica del numero di righe.

**Aree disattivabili** (`server/permissions.js`): chiave `disabled_areas` in `settings`; `effective()` restituisce tutto falso per i moduli spenti (anche all'amministratore), quindi spariscono da menu, app, permessi e API. `companies` è sempre attiva.

**API REST** (`server/restapi.js`, montata in `server/net.js` su `/api/v1/`). Chiavi `lcrm_<prefisso 8 hex>_<segreto 48 hex>`, salvate come sha256 (`api_keys`), confronto a tempo costante. Ogni chiave è un utente virtuale con ruolo `sales` e permessi = aree della chiave; i record creati risultano dell'amministratore che l'ha creata. Esclusi sempre i metodi `admin`, `public` e `self` (tranne `config.get`, `dashboard.summary`): `webhooks.apiAllowed`. Limite per minuto, IP/CIDR ammessi, scadenza, registro `api_log` (ultime 20.000 chiamate). Rotte REST mappate su `<area>.list/get/save/delete` più `POST /api/v1/call/<metodo>`; `GET /api/v1/openapi.json` generato da `api.describe()`.

**Webhook** (`server/webhooks.js`). Dopo ogni chiamata riuscita il dispatcher accoda gli eventi `<area>.created|updated|deleted` in `webhook_deliveries`; un timer (5 s) li invia in POST JSON con `X-LibreCRM-Event` e `X-LibreCRM-Signature: sha256=<HMAC del corpo>`; tentativi dopo 1 min, 5 min, 30 min, 2 h, 6 h, poi `failed` (riprovabile dalla UI). Consegne più vecchie di 30 giorni eliminate.

**Modelli di stampa** (`electron/reports.js`, tabella `report_templates`). Layout JSON di blocchi in millimetri su A4 (`text`, `image`, `items`, `totals`, `line`, `box`), validato da `cleanLayout`; testi con segnaposto `{{doc.*}}`, `{{customer.*}}`, `{{company.*}}` sempre escapati. I blocchi sotto la tabella righe sono in un livello che la segue (più pagine). `documents.get` aggiunge `print_template` (modello attivo della causale, altrimenti quello per tutti i documenti) e `documentHtml` lo usa: stesso risultato su server, client, console Linux e Android. Designer: `src/views/ReportDesigner.jsx`.

Migrazione 14: `api_keys`, `api_log`, `webhooks`, `webhook_deliveries`, `report_templates`.

## Installer

- Server: `package.json → build` (`eu.librecrm.server`, perMachine, `asarUnpack` di better-sqlite3-multiple-ciphers). `npm run dist:server`.
- Client: `electron-builder.client.json` (`eu.librecrm.client`, `main: electron/client.js`, esclusi `server/` e `node_modules`). `npm run dist:client`.

## Variabili d'ambiente

`LIBRECRM_DATA_DIR` (cartella dati, salta la domanda del primo avvio), `LIBRECRM_NET_HOST` (indirizzo di ascolto, predefinito `0.0.0.0`; i test usano `127.0.0.1`), `LIBRECRM_DB_URL` (database esterno, es. `postgres://utente:password@host:5432/librecrm`, `mysql://…`, `mssql://…`), `LIBRECRM_TEST_DB` (esegue `npm test` su un server SQL: ogni test usa uno schema/database temporaneo).

## Test (26/11/2026, 2.1 blocchi G e H)

| Comando | Esito | Cosa copre |
|---|---|---|
| `npm test` | 39/39 | backend (permessi, 2FA, flusso vendite, input malevoli), database cifrato e chiave, rete HTTPS (pinning, abbinamento monouso e per tipo, canali, revoca), PDF, cartella dati, migrazione 3 con dati esistenti, causali (numerazione, permessi, conversioni, eliminazione), campi personalizzati (validazione, conservazione), migrazione 4, magazzino (carico/scarico dalle causali, modifica, annullamento, rettifiche, rigenerazione al cambio di effetto), permessi magazzino e contabilità, scadenzario, note di credito, riepilogo IVA, XML FatturaPA (controlli, escape, riepiloghi, cliente estero, tag bilanciati e ordine degli elementi), postvendita (matricole e garanzia, contratti e ore consumate, collegamenti coerenti al cliente, visibilità e assegnazione dei ticket, interventi, chiusura e riapertura, reso RMA con rientro unico, permessi predefiniti), rete remota (indirizzi VPN e ordine, link del QR, impronta completa, ripiego solo se la richiesta non è partita), server Linux headless come processo separato (chiave in cartella separata, console: Host/Origin/header, cookie rinnovato, sessione senza login, PDF protetto, limite tentativi, indirizzi da `LIBRECRM_HOSTS`, abbinamento HTTPS di un client, sblocco con chiave di recupero) |
| `electron test/e2e.js` | 33/33 | server reale: chiave di recupero, setup con 2FA (QR, codice errato, codici di recupero), flusso vendite completo con PDF, utente con permessi personalizzati, rete e codice di abbinamento con QR e link, login utente senza area di configurazione e senza fatture, admin con 2FA, nuova sezione/causale/campo, campo obbligatorio nel form azienda, ordine con causale personalizzata e numerazione propria, nuovo articolo, fattura fornitore che carica il magazzino, scadenzario con pagamento e riepilogo IVA, matricola e contratto, ticket con garanzia, intervento e chiusura |
| `electron test/client-e2e.js` | 17/17 | client reale contro server HTTPS: impronta sbagliata, abbinamento, token protetto, login, dati via rete, admin senza configurazione, revoca, abbinamento dal link, server spostato su un altro indirizzo (ripiego e indirizzo ricordato) |
| `electron test/mobile-e2e.js` | 18/18 | bundle mobile in formato telefono contro server reale: abbinamento (impronta e tipo di codice), permessi Android, causale personalizzata, campo personalizzato compilato dal telefono, creazione dati, magazzino consultabile, ticket assegnato e intervento registrato dal tecnico, admin con 2FA, revoca, abbinamento dal link del QR, ripiego su un altro indirizzo |
| `electron test/datadir-e2e.js` | 12/12 | primo avvio, cartella dati, backup, cambio cartella con copia cifrata della chiave |
| `electron test/unlock-e2e.js` | 5/5 | chiave non leggibile → sblocco con la chiave di recupero (sbagliata rifiutata) → chiave protetta di nuovo |

Smoke test delle app impacchettate: il server installabile crea il database cifrato, la chiave protetta e il backup, senza errori nel log. Il client installabile si avvia. APK: `BUILD SUCCESSFUL`, firma v2 valida, `usesCleartextTraffic=false`, plugin PinnedHttp presente nel DEX. Release 2.0.0 ricompilata il 26/11/2026: gli installer contengono `LICENSE`, `NOTICE` e `THIRD-PARTY-LICENSES.txt`; somme in `release/SHA256SUMS.txt`.

**Non verificato:** l'immagine Docker (qui manca Docker): il server headless è stato provato con la stessa struttura di file dell'immagine e con la console aperta in un browser (configurazione iniziale, 2FA, Rete e dispositivi con QR). Il plugin Java `PinnedHttpPlugin` (compreso il nuovo `NOT_SENT`) e la scansione con la fotocamera non sono stati eseguiti su un telefono o emulatore (non disponibili su questo PC). Il test mobile usa un equivalente Node del plugin con la stessa interfaccia; il QR viene passato come testo. Non verificati nemmeno Tailscale e Headscale reali: la VPN è simulata con un secondo indirizzo di loopback.

## Test 2.2 (01/12/2026)

`npm test` 68/68 con SQLite cifrato; 71/71 con `LIBRECRM_TEST_DB` su PostgreSQL 17.12 e su MariaDB 11.4 (comprende traduzione SQL, schema, migrazione da SQLite, aggiornamento dello schema, riavvio da `database.json`, aree, API REST via HTTPS reale, webhook con ricevitore locale, modelli di stampa). `npm run e2e`: e2e 35/35 (passo *Funzioni estese*: chiave API e modello di stampa dal designer), `dbserver-e2e.js choose` (primo avvio su PostgreSQL) e `migrate` (spostamento su MariaDB). **Non verificati:** Microsoft SQL Server (codice scritto, nessuna istanza disponibile per i test) e l'installazione automatica di PostgreSQL su Windows (richiede l'elevazione UAC).

## Limitazioni note

- Il token del dispositivo Android è in `localStorage` della WebView (memoria privata dell'app, backup disattivato), non nel Keystore di Android.
- L'accesso via browser dal telefono (presente nella 1.0) è stato rimosso: senza pinning non sarebbe sicuro.
- Il server Windows deve restare aperto (non è un servizio di Windows). Per un server sempre acceso usa la versione Linux/Docker.
- Su Linux la chiave del database è un file (permessi 600, volume separato), non protetta da un portachiavi di sistema.
- Installer non firmati digitalmente (SmartScreen).
- FatturaPA: solo export XML, nessun invio o ricezione dallo SdI (serve un intermediario). L'XML non è validato contro lo schema XSD ufficiale (non disponibile offline): i controlli sono quelli del test. Non gestiti: bollo virtuale, ritenuta d'acconto, cassa previdenziale, split payment, fatture verso la PA (FPA12), più rate di pagamento.
- Contabilità di base: scadenzario e riepilogo IVA. Niente partita doppia, piano dei conti, registri IVA ufficiali, pagamenti parziali.
- Postvendita: gli interventi "da fatturare" non generano ancora automaticamente un documento; niente pianificazione/calendario dei tecnici, SLA, allegati o firma del cliente; resi solo dal PC (sul telefono si creano ticket di assistenza).
- Magazzino a un solo deposito, senza lotti, matricole e costo medio. Le spedizioni (DDT) non muovono il magazzino: lo fanno le causali.
- Dashboard (fatturato, da incassare) conteggia solo la causale di sistema "Fattura".
- I campi personalizzati non compaiono nel PDF e non sono filtrabili negli elenchi.
- Sul telefono i documenti restano in sola consultazione (i campi personalizzati dei documenti si vedono nel dettaglio).
