#!/usr/bin/env bash
# Daily encrypted database backup for cron (`docs/DEPLOYMENT.md`). Same encryption as the pre-deploy dump (deploy/backup-encrypt.sh):
# only the owner's private key opens it. Unlike a bare cron pipeline it FAILS LOUDLY (non-zero exit, nothing kept) if pg_dump, gzip or the
# encryption fails or the result is tiny, keeps the newest BACKUP_KEEP (default 30) and then runs BACKUP_SYNC_CMD (optional, for example
# `aws s3 cp --sse AES256 "$BACKUP_FILE" s3://bucket/magnet/`) with BACKUP_FILE set. Cron example (as the user that owns ~/magnet-ats):
#   15 2 * * * /home/ubuntu/magnet-ats/deploy/daily-backup.sh >> /home/ubuntu/backups/daily-backup.log 2>&1
set -euo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-$(cd "$HERE/.." && pwd)}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
DIR="${BACKUP_DIR:-$HOME/backups}"
KEEP="${BACKUP_KEEP:-30}"
MIN="${BACKUP_MIN_BYTES:-10240}"
export BACKUP_PUBLIC_KEY="${BACKUP_PUBLIC_KEY:-$HOME/.backup-public.pem}"
mkdir -p "$DIR"; cd "$APP_DIR"
"$HERE/backup-encrypt.sh" --check-key > /dev/null
stamp="$(date +%F-%H%M)"; tmp="$(mktemp -d "$DIR/.tmp.XXXXXX")"; trap 'rm -rf "$tmp"' EXIT
docker compose -f "$COMPOSE_FILE" exec -T db pg_dump -U magnet --no-owner --no-acl magnet | gzip | "$HERE/backup-encrypt.sh" --key-out "$tmp/b.key.enc" "$tmp/b.enc"
size="$(wc -c < "$tmp/b.enc" | tr -d ' ')"
if [ "$size" -le "$MIN" ] || [ "$(head -c 8 "$tmp/b.enc")" != "Salted__" ]; then echo "backup too small or wrong ($size bytes); nothing kept" >&2; exit 1; fi
final="$DIR/daily-$stamp.sql.gz.enc"
printf '%s  %s\n' "$(cut -d' ' -f1 < "$tmp/b.enc.sha256")" "$(basename "$final")" > "$final.sha256"
mv "$tmp/b.key.enc" "${final%.enc}.key.enc"; mv "$tmp/b.enc" "$final"
echo "$(date -u +%FT%TZ) wrote $final ($size bytes)"
find "$DIR" -maxdepth 1 -type f -name 'daily-*.sql.gz.enc' | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f "$old" "${old%.enc}.key.enc" "$old.sha256"; echo "pruned $(basename "$old")"
done
if [ -n "${BACKUP_SYNC_CMD:-}" ]; then BACKUP_FILE="$final" bash -c "$BACKUP_SYNC_CMD"; fi
