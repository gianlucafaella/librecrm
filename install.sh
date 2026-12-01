#!/bin/sh
# Installazione guidata di LibreCRM Server su Linux (Docker). Crea il file .env, le cartelle dei dati e avvia i container.
#   sh install.sh
set -eu
cd "$(dirname "$0")"

command -v docker >/dev/null 2>&1 || { echo "Docker non è installato: https://docs.docker.com/engine/install/"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Serve Docker Compose v2 (comando 'docker compose')."; exit 1; }
if [ -f .env ]; then echo "Il file .env esiste già: modificalo a mano oppure spostalo per ripetere l'installazione."; exit 1; fi

ask() { printf '%s' "$1" >&2; read -r REPLY; printf '%s' "${REPLY:-$2}"; }

echo "== LibreCRM Server =="
HOSTS=$(ask "Indirizzi con cui client e telefoni raggiungono il server (IP LAN o Tailscale, separati da virgola): " "")
[ -n "$HOSTS" ] || { echo "Serve almeno un indirizzo."; exit 1; }

echo
echo "Database:"
echo "  1) cifrato su questo server (consigliato, nessun programma in più)"
echo "  2) PostgreSQL installato ora in un container su questo server"
echo "  3) server database esistente (PostgreSQL, MySQL/MariaDB, SQL Server)"
CHOICE=$(ask "Scelta [1]: " "1")

DB_URL=""; PG_PASSWORD=""; PROFILES=""
case "$CHOICE" in
  1) ;;
  2) PG_PASSWORD=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)
     DB_URL="postgres://librecrm:${PG_PASSWORD}@postgres:5432/librecrm"
     PROFILES="postgres" ;;
  3) DB_URL=$(ask "Indirizzo (es. postgres://utente:password@host:5432/librecrm, mysql://..., mssql://...): " "")
     [ -n "$DB_URL" ] || { echo "Indirizzo mancante."; exit 1; } ;;
  *) echo "Scelta non valida."; exit 1 ;;
esac

umask 077
{
  echo "LIBRECRM_HOSTS=$HOSTS"
  echo "LIBRECRM_BIND=0.0.0.0"
  echo "LIBRECRM_PORT=8787"
  echo "LIBRECRM_CONSOLE_PORT=8788"
  echo "LIBRECRM_DB_URL=$DB_URL"
  if [ -n "$PG_PASSWORD" ]; then echo "POSTGRES_PASSWORD=$PG_PASSWORD"; fi
  if [ -n "$PROFILES" ]; then echo "COMPOSE_PROFILES=$PROFILES"; fi
} > .env
umask 022

mkdir -p data secrets
if [ "$PROFILES" = "postgres" ]; then mkdir -p postgres-data; fi
if [ "$(id -u)" = "0" ]; then chown 1000:1000 data secrets; else sudo chown 1000:1000 data secrets; fi

docker compose up -d --build
echo
echo "LibreCRM è avviato. Console amministratore (solo da questa macchina): http://127.0.0.1:8788"
echo "Il file .env contiene le password: non condividerlo e includilo nei backup del server."
