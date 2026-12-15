#!/bin/sh
# Restauration d'une sauvegarde de la base. À exécuter dans le service backup-db, API ARRÊTÉE :
#   docker compose -f infra/docker/compose.prod.yml --env-file infra/docker/.env.prod stop api
#   docker compose ... exec backup-db sh /scripts/restore-db.sh /backups/db/bureau-AAAAMMJJ-HHMMSS.dump
# La base est remplacée par le contenu de la sauvegarde (objets existants supprimés puis recréés).
set -eu
file=${1:?Usage : restore-db.sh <fichier .dump>}
[ -f "$file" ] || { echo "Fichier introuvable : $file" >&2; exit 1; }
pg_restore --list "$file" >/dev/null # vérifie l'intégrité de l'archive avant de toucher la base
pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$PGDATABASE" "$file"
echo "Base « $PGDATABASE » restaurée depuis $file."
