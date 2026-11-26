# Accesso da fuori ufficio (VPN)

LibreCRM non va mai esposto su Internet: **non aprire porte sul router**. Per lavorare da casa o dal cliente, PC client e telefoni entrano nella rete dell'ufficio con una VPN mesh basata su WireGuard:

- **Tailscale** (servizio cloud, gratuito per piccoli gruppi). È il modo più semplice.
- **Headscale** (open source, lo ospiti tu). Nessun account esterno. Con Docker arriva insieme a LibreCRM nella fase 6. Fino ad allora va installato su un piccolo server Linux/VPS.

La VPN serve solo a far arrivare i pacchetti. La sicurezza di LibreCRM non dipende da lei: ogni connessione verifica l'impronta del certificato del server (pinning) e richiede il token del dispositivo e il login con il proprio utente.

## Come funziona in LibreCRM

- In **Rete e dispositivi** il server mostra i suoi indirizzi: prima quelli della rete locale, poi quelli VPN (`100.64.0.0/10`, segnati con *(VPN)*), poi gli eventuali **altri nomi** che inserisci tu (es. il nome MagicDNS `server.tail1234.ts.net`, massimo 5).
- **Genera codice** crea un **QR** e un **link** `librecrm://pair?...`. Il link contiene tutti gli indirizzi, l'impronta completa e il codice monouso (valido 10 minuti).
  - **Telefono:** *Scansiona QR* nella schermata di abbinamento.
  - **PC client:** incolla il link nel campo *Indirizzo del server o link*.
- Il dispositivo si collega al primo indirizzo che risponde con il certificato giusto e ricorda tutti gli altri. Se l'indirizzo in uso non risponde, ad esempio fuori ufficio, prova da solo gli altri e ricorda quello che funziona.
- Il cambio di indirizzo avviene solo se la richiesta non è mai partita. Una richiesta già inviata non viene ripetuta, quindi non si creano doppioni.

## Opzione A: Tailscale (cloud)

1. Crea un account su tailscale.com. Un amministratore per l'ufficio basta.
2. **Server LibreCRM (Windows):** installa Tailscale e accedi con l'account dell'ufficio. Nella console di Tailscale disattiva la *key expiry* di questo PC, così non si scollega dopo qualche mese.
3. **PC client e telefoni:** installa Tailscale (Windows / Google Play) e accedi alla stessa rete. Puoi invitare gli utenti o usare chiavi di autenticazione.
4. In LibreCRM, **Rete e dispositivi**: dopo qualche secondo compare l'indirizzo `100.x.y.z (VPN)`. Facoltativo: in *Altri nomi del server* aggiungi il nome MagicDNS del server.
5. Genera il codice e abbina i dispositivi con il QR o il link. Se erano già abbinati in ufficio, prima di uscire **abbinali di nuovo con il QR**: così ricevono anche l'indirizzo VPN.

Consigliato: nella console di Tailscale usa le **ACL** per permettere ai dispositivi di raggiungere solo la porta di LibreCRM (es. `tcp:8787`) sul server.

## Opzione B: Headscale (self-hosted)

Headscale sostituisce il server di coordinamento di Tailscale. I client sono le stesse app Tailscale, puntate al tuo server.

1. **Server Headscale:** un server Linux raggiungibile da Internet in HTTPS, ad esempio un piccolo VPS con un nome di dominio e un certificato (Caddy o Let's Encrypt). Non deve essere il PC di LibreCRM: Headscale gestisce solo chi entra nella VPN e non vede i dati del CRM. Segui la guida ufficiale (headscale.net) per installazione e `config.yaml` (`server_url` = l'URL pubblico HTTPS).
2. Crea un utente e una chiave per i dispositivi, ad esempio:
   ```
   headscale users create ufficio
   headscale preauthkeys create --user <id-o-nome> --expiration 24h
   ```
   I parametri cambiano tra una versione e l'altra: controlla `headscale --help` della tua versione.
3. **Windows (server e client):** installa Tailscale, poi da un prompt amministratore:
   ```
   tailscale up --login-server https://vpn.tuodominio.it --authkey <chiave>
   ```
4. **Android:** nell'app Tailscale, prima di accedere, apri il menu delle impostazioni dell'account e scegli l'opzione per usare un **server di coordinamento alternativo**. Inserisci `https://vpn.tuodominio.it`, poi completa l'accesso; l'approvazione si fa con il comando che Headscale mostra.
5. Da qui come Tailscale cloud: indirizzo `100.x (VPN)` in *Rete e dispositivi*, poi QR o link.

Con **Docker (fase 6)** il `docker-compose` di LibreCRM per Linux includerà Headscale già configurato accanto al server.

## Firewall di Windows

Quando attivi l'accesso dai client, Windows chiede di consentire LibreCRM: scegli **reti private**. La scheda di rete di Tailscale potrebbe essere classificata come rete *pubblica*. Se i dispositivi raggiungono il server in ufficio ma non via VPN:

- in *Impostazioni → Rete e Internet*, imposta la rete Tailscale come **privata**, oppure
- in *Windows Defender Firewall → Consenti app*, abilita LibreCRM anche sulle reti pubbliche. È accettabile solo se il PC non si collega a Wi-Fi pubblici; altrimenti preferisci la prima soluzione o una regola limitata a `100.64.0.0/10`.

## Problemi comuni

| Sintomo | Causa probabile |
|---|---|
| Nessun indirizzo *(VPN)* in Rete e dispositivi | Tailscale non è connesso sul server: controlla l'icona di Tailscale e riapri la pagina. |
| "Nessun indirizzo del server raggiungibile" durante l'abbinamento | Il dispositivo non è nella VPN né in ufficio, oppure il firewall blocca la porta (vedi sopra). |
| Funziona in ufficio ma non fuori | Il dispositivo è stato abbinato prima di attivare la VPN: abbinalo di nuovo con il QR. |
| "L'impronta del server non corrisponde" | Stai raggiungendo un altro computer, oppure il certificato del server è cambiato. Non proseguire: verifica con l'amministratore. |
