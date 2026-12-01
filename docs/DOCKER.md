# LibreCRM Server su Linux (Docker)

Il server Linux è lo stesso core del server Windows, senza finestra:

- **porta 8787 (HTTPS):** client Windows e app Android, con abbinamento e pinning del certificato come su Windows;
- **porta 8788 (console web):** l'area dell'amministratore (configurazione iniziale, utenti e permessi, causali e campi, rete e dispositivi), raggiungibile **solo dalla macchina stessa**.

Requisiti: Linux con Docker Engine e il plugin Compose (`docker compose version`). Architettura x86-64 o ARM64.

## 1. Installazione

```bash
git clone https://github.com/<utente>/librecrm.git
cd librecrm
cp .env.example .env
nano .env                       # LIBRECRM_HOSTS = IP della LAN del server (e IP/nome Tailscale)
mkdir -p data secrets && sudo chown 1000:1000 data secrets
docker compose up -d --build
docker compose logs -f librecrm # attendi "Console amministratore: http://localhost:8788"
```

Installazione guidata (stessi passi, con la scelta del database): `sh install.sh`.

- `data/` contiene il database cifrato, i backup (uno a ogni avvio, conservati gli ultimi 10) e la configurazione.
- `secrets/` contiene la **chiave del database**. Tienila separata: chi copia `data/` senza `secrets/` non può leggere i dati.

### Database su un server (PostgreSQL, MySQL/MariaDB, SQL Server)

Il predefinito è il database cifrato in `data/`. In alternativa, nel file `.env`:

- **PostgreSQL accanto a LibreCRM** (container ufficiale `postgres:17`, nessuna porta pubblicata):
  ```
  POSTGRES_PASSWORD=<password lunga e casuale>
  LIBRECRM_DB_URL=postgres://librecrm:<stessa password>@postgres:5432/librecrm
  COMPOSE_PROFILES=postgres
  ```
- **Server database esistente:** `LIBRECRM_DB_URL=postgres://...`, `mysql://...` (anche MariaDB) o `mssql://utente:password@host:1433/database`, con `?ssl=true` per la connessione cifrata. Il database deve essere vuoto e dedicato: le tabelle vengono create al primo avvio.
- **Dati già presenti nel database cifrato:** imposta `LIBRECRM_DB_URL`, poi
  ```bash
  docker compose stop librecrm
  docker compose run --rm librecrm node server/migrate-db.js
  docker compose up -d
  ```
  I conteggi di ogni tabella vengono verificati; il database cifrato resta in `data/` come copia.

Con un server database i backup si fanno con i suoi strumenti (`docker compose exec postgres pg_dump -U librecrm librecrm > backup.sql`).

## 2. Configurazione iniziale (console)

Sulla macchina Linux apri `http://localhost:8788`. Su un server senza interfaccia grafica usa un tunnel SSH dal tuo PC:

```bash
ssh -L 8788:localhost:8788 utente@server
```

Poi apri `http://localhost:8788` nel browser del tuo PC.

1. **Annota la chiave di recupero.** Viene mostrata solo adesso. Serve se perdi `secrets/` o sposti i dati su un altro server.
2. Crea l'amministratore e attiva la verifica in due passaggi.
3. In **Rete e dispositivi → Genera codice** abbini PC client e telefoni con il QR o il link.

**Esegui la configurazione iniziale subito dopo il primo avvio.** Finché l'amministratore non esiste, chiunque possa aprire la console sulla macchina può crearlo.

La console risponde solo su `127.0.0.1` della macchina e controlla gli header `Host` e `Origin`, così una pagina web esterna non può usarla. Le sessioni scadono dopo 30 minuti di inattività. I tentativi di accesso falliti sono limitati. Non pubblicare la porta 8788 su altre interfacce.

## 3. Rete

| Variabile (`.env`) | Significato |
|---|---|
| `LIBRECRM_HOSTS` | Indirizzi annunciati ai dispositivi e inclusi nel QR (gli IP del container non servono). Esempio: `192.168.1.20,100.64.0.5` |
| `LIBRECRM_BIND` | Interfaccia su cui pubblicare la porta dei client. Su un server raggiungibile da Internet metti l'IP Tailscale. |
| `LIBRECRM_PORT` | Porta dei client (predefinita 8787) |
| `LIBRECRM_CONSOLE_PORT` | Porta locale della console (predefinita 8788) |

**Docker scavalca `ufw`:** una porta pubblicata su `0.0.0.0` è raggiungibile anche se il firewall la blocca. Su un VPS imposta `LIBRECRM_BIND` all'IP Tailscale del server.

## 4. Accesso da fuori ufficio

Vedi anche [RETE-REMOTA.md](RETE-REMOTA.md).

**Tailscale cloud.** Installa Tailscale **sul sistema host** (non nel container) e collegalo alla tailnet. Aggiungi il suo IP `100.x.y.z` o il nome MagicDNS a `LIBRECRM_HOSTS`, poi `docker compose up -d`.

**Headscale self-hosted (profilo `headscale`).** Servono un nome di dominio che punti al server e le porte 80/443 aperte verso Internet. Caddy ottiene il certificato HTTPS da Let's Encrypt.

1. In `.env` imposta `HEADSCALE_DOMAIN=vpn.tuodominio.it`.
2. In `docker/headscale/config.yaml` imposta `server_url: https://vpn.tuodominio.it`. Imposta anche `base_domain` con un dominio interno diverso, ad esempio `ufficio.internal`.
3. Avvia Headscale e crea utente e chiave:
   ```bash
   mkdir -p headscale-data
   docker compose --profile headscale up -d
   docker compose exec headscale headscale users create ufficio
   docker compose exec headscale headscale users list            # annota l'ID
   docker compose exec headscale headscale preauthkeys create --user <ID> --reusable --expiration 24h
   ```
4. Collega l'host Linux alla VPN: `sudo tailscale up --login-server https://vpn.tuodominio.it --authkey <chiave>`. Fai lo stesso sui PC client.
5. Sui telefoni usa l'app Tailscale con il server di coordinamento alternativo `https://vpn.tuodominio.it`.
6. Aggiungi l'IP `100.64.x.y` dell'host a `LIBRECRM_HOSTS` e riavvia: `docker compose up -d`.

Headscale gestisce solo chi entra nella VPN e non vede i dati di LibreCRM. Immagine usata: `headscale/headscale:0.29.8`. Prima di aggiornarla leggi le note di rilascio: la configurazione cambia tra le versioni.

## 5. Backup, aggiornamento, ripristino

- **Backup:** copia `data/backups/` (o tutta `data/`) su un altro disco. I backup sono cifrati. Conserva la chiave di recupero in un posto diverso.
- **Aggiornamento:**
  ```bash
  git pull
  docker compose up -d --build
  ```
  Le migrazioni del database sono automatiche e all'avvio viene creato un backup.
  In alternativa, senza ricostruire l'immagine: **Impostazioni → Aggiornamenti** nella console, con un pacchetto `.zip` firmato. Se la nuova versione non parte, il server torna alla precedente (vedi `docs/SVILUPPO.md`).
- **Chiave persa o nuovo server:** se `secrets/librecrm.key` non c'è, il server parte con il database bloccato. Apri la console e inserisci la chiave di recupero: la chiave viene salvata di nuovo in `secrets/`.
- **Da Windows a Linux:** copia `librecrm.db` nella cartella `data/`, avvia il server e sbloccalo con la chiave di recupero.
- **Arresto:** `docker compose down`. Database e chiave restano nei volumi.

## Limiti

- La chiave del database è un file con permessi 600 in `secrets/`. Su Linux non c'è un portachiavi di sistema come DPAPI su Windows: proteggi l'accesso alla macchina e i backup di `secrets/`.
- La stampa PDF dalla console apre il documento in una nuova scheda: si salva con *Stampa → Salva come PDF* del browser. I client Windows generano il PDF direttamente.
- Immagine Docker non costruita né provata su questo PC di sviluppo, perché qui non c'è Docker. Il server headless è stato provato con la stessa struttura di file dell'immagine.
