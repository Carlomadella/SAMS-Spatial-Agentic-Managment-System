#!/bin/sh
# Avvio del container: SAMS gira come utente `node`, non come root.
# Parte come root solo per sistemare la proprietà della cartella dati: un volume o un
# disco creato prima di questa versione (o montato dall'host, es. /var/data su Render)
# appartiene a root e `node` non potrebbe scriverci. Poi lascia i privilegi con su-exec.
set -e

DATA_DIR="${SAMS_DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # chown solo se serve: su un volume grande evita di rifarlo a ogni avvio.
  if [ "$(stat -c %U "$DATA_DIR")" != "node" ] || [ -n "$(find "$DATA_DIR" ! -user node -print -quit)" ]; then
    chown -R node:node "$DATA_DIR"
  fi
  exec su-exec node "$@"
fi

exec "$@"
