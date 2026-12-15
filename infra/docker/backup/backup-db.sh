#!/bin/sh
# Sauvegarde quotidienne de PostgreSQL (format personnalisé pg_dump, restaurable avec pg_restore).
# Une sauvegarde est faite au démarrage du service, puis chaque jour à BACKUP_HOUR (heure UTC).
# Les sauvegardes de plus de BACKUP_RETENTION_DAYS jours sont supprimées.
set -eu
DIR=/backups/db
mkdir -p "$DIR"

backup() {
  stamp=$(date -u +%Y%m%d-%H%M%S)
  tmp="$DIR/.bureau-$stamp.dump.partial"
  if pg_dump --format=custom --no-owner --file="$tmp"; then
    mv "$tmp" "$DIR/bureau-$stamp.dump"
    echo "[backup-db] $(date -u +%FT%TZ) sauvegarde bureau-$stamp.dump ($(du -h "$DIR/bureau-$stamp.dump" | cut -f1))"
  else
    rm -f "$tmp"
    echo "[backup-db] $(date -u +%FT%TZ) ÉCHEC de la sauvegarde" >&2
    return 1
  fi
  find "$DIR" -name 'bureau-*.dump' -mtime +"${BACKUP_RETENTION_DAYS:-14}" -print -delete
}

seconds_until_next_run() {
  now=$(date -u +%s)
  next=$(date -u -d "$(date -u +%Y-%m-%d) ${BACKUP_HOUR:-03}:00:00" +%s 2>/dev/null || echo 0)
  [ "$next" -le "$now" ] && next=$((next + 86400))
  echo $((next - now))
}

backup || true
while true; do
  sleep "$(seconds_until_next_run)"
  backup || true
done
