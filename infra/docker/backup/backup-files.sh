#!/bin/sh
# Copie quotidienne des objets du bucket de fichiers (miroir : reflète l'état courant du bucket).
# L'historique des métadonnées est dans les sauvegardes de la base ; prévoir une copie hors site
# du volume de sauvegarde (docs/DEPLOYMENT.md).
set -eu
DIR=/backups/files
mkdir -p "$DIR/$S3_BUCKET"
mc alias set src "http://minio:9000" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null

backup() {
  if mc mirror --overwrite --remove --quiet "src/$S3_BUCKET" "$DIR/$S3_BUCKET"; then
    echo "[backup-files] $(date -u +%FT%TZ) miroir de $S3_BUCKET à jour ($(du -sh "$DIR/$S3_BUCKET" | cut -f1))"
  else
    echo "[backup-files] $(date -u +%FT%TZ) ÉCHEC du miroir" >&2
    return 1
  fi
}

seconds_until_next_run() {
  now=$(date -u +%s)
  hour=${BACKUP_HOUR:-03}
  today=$(date -u +%Y-%m-%d)
  next=$(date -u -d "$today $hour:00:00" +%s 2>/dev/null || echo 0)
  [ "$next" -le "$now" ] && next=$((next + 86400))
  echo $((next - now))
}

backup || true
while true; do
  sleep "$(seconds_until_next_run)"
  backup || true
done
