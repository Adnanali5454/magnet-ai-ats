#!/usr/bin/env bash
# Magnet deploy script for the docker compose host. Adapted from an earlier project by the same author. Run it on the host over SSH
# from the terminal: ~/magnet-ats/deploy/ec2-deploy.sh (never from CI).
#
# Steps: restore point (ENCRYPTED database dump), fast-forward pull of main, rebuild and restart, wait for /api/health.
# Migrations run when the web container starts (RUN_SETUP_ON_START=1).
#
# Backups are encrypted with the owner's PUBLIC key (deploy/backup-encrypt.sh, docs/DEPLOYMENT.md section 7). The key is
# checked first: a missing or invalid key fails the deploy before anything changes. BACKUP_PUBLIC_KEY (default
# $HOME/.backup-public.pem) names it. BACKUP_ALLOW_PLAIN=1 allows an unencrypted dump (not recommended).
# Only old ENCRYPTED pre-deploy backups are pruned (the newest 10 are kept); plain files are never deleted here.
# A backup is written under temporary names and moved into place only when pg_dump, gzip and the encryption all
# succeeded and the result is not trivially small (BACKUP_MIN_BYTES, default 10240).
# DB_PASSWORD in .env must be URL safe (hex): the characters @ : / # % ? are rejected because compose puts it in a URL.
# The file can be sourced by tests (it then only defines functions); executed, it runs the deploy.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-$HOME/magnet-ats}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
# WEB_PORT may live only in .env (compose reads it there): shell value, else .env, else 4100.
web_port() {
  local v="${WEB_PORT:-}"
  [ -n "$v" ] || v="$(grep '^WEB_PORT=' "$APP_DIR/.env" 2> /dev/null | tail -1 | cut -d= -f2- | tr -d "\"' " || true)"
  printf '%s' "${v:-4100}"
}
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:$(web_port)/api/health}"
BACKUP_MIN_BYTES="${BACKUP_MIN_BYTES:-10240}"

# Overridable in tests.
run_dump() { docker compose -f "$COMPOSE_FILE" exec -T db pg_dump -U magnet --no-owner --no-acl magnet; }

# Count files in $HOME matching a name pattern. find exits 0 when nothing matches; ls and grep do not, which would
# silently kill this script under set -e / pipefail.
count_files() { find "$HOME" -maxdepth 1 -type f -name "$1" | wc -l | tr -d ' '; }

# Only commits signed by the owner are deployed. The owner's SSH signing public key lives in $SIGNERS_FILE (default $HOME/.allowed_signers,
# one line: <email> ssh-ed25519 <key>). Every commit that is about to be pulled must carry a valid signature from it, so a push to the
# repository by anyone else (or a stolen GitHub login) cannot reach the server. DEPLOY_ALLOW_UNSIGNED=1 skips the check (emergency only).
verify_signed_commits() {
  local from="$1" to="$2" signers="${SIGNERS_FILE:-$HOME/.allowed_signers}" c bad=0 n=0
  if [ "${DEPLOY_ALLOW_UNSIGNED:-0}" = "1" ]; then echo "WARNING: DEPLOY_ALLOW_UNSIGNED=1, commit signatures are not checked" >&2; return 0; fi
  if [ ! -s "$signers" ]; then echo "deploy refused: no signer file at $signers (see docs/DEPLOYMENT.md section 6)" >&2; return 1; fi
  while read -r c; do
    [ -n "$c" ] || continue
    n=$((n + 1))
    if ! git -c gpg.format=ssh -c "gpg.ssh.allowedSignersFile=$signers" verify-commit "$c" > /dev/null 2>&1; then
      echo "deploy refused: commit $(git rev-parse --short "$c") is not signed by an allowed signer" >&2
      bad=$((bad + 1))
    fi
  done < <(git rev-list --reverse "$from..$to")
  [ "$bad" = "0" ] || return 1
  echo "== $n new commit(s) carry a valid owner signature"
}

# Reject a DB_PASSWORD that is not URL safe (compose puts it into postgres://magnet:PASSWORD@db:5432/magnet).
check_db_password() {
  local pw="$1"
  [ -z "$pw" ] && return 0
  case "$pw" in
    *[@:/#%?]*)
      echo "ERROR: DB_PASSWORD contains one of @ : / # % ? which breaks the database URL. Use hex (openssl rand -hex 24)." >&2
      return 1 ;;
  esac
  return 0
}

# Value of DB_PASSWORD from .env (last assignment, surrounding quotes removed), else from the environment.
read_db_password() {
  local v=""
  if [ -f "$APP_DIR/.env" ]; then
    v="$(grep '^DB_PASSWORD=' "$APP_DIR/.env" | tail -1 | cut -d= -f2- || true)"
    v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  fi
  printf '%s' "${v:-${DB_PASSWORD:-}}"
}

# Write an encrypted backup: dump | gzip | encrypt into a private temporary directory, then move into place.
# Prints the final path. Fails, leaving nothing behind, if any stage fails or the result is smaller than BACKUP_MIN_BYTES
# (a failed pg_dump still produces a valid empty gzip stream, so the exit status alone is not enough).
take_encrypted_backup() {
  local final="$HOME/pre-deploy-$1.sql.gz.enc" tmpd rc=0 size
  tmpd="$(mktemp -d "$HOME/.pre-deploy-tmp.XXXXXX")"
  (umask 077; run_dump | gzip | "$HERE/backup-encrypt.sh" --key-out "$tmpd/b.key.enc" "$tmpd/b.sql.gz.enc" >&2) || rc=$?
  if [ "$rc" != 0 ]; then
    rm -rf "$tmpd"; echo "ERROR: the backup pipeline failed (exit $rc); nothing was kept." >&2; return 1
  fi
  size="$(wc -c < "$tmpd/b.sql.gz.enc" | tr -d ' ')"
  if [ "$(head -c 8 "$tmpd/b.sql.gz.enc")" != "Salted__" ] || [ "$size" -le "$BACKUP_MIN_BYTES" ] \
    || [ ! -s "$tmpd/b.key.enc" ] || [ ! -s "$tmpd/b.sql.gz.enc.sha256" ]; then
    rm -rf "$tmpd"; echo "ERROR: backup looks wrong or too small ($size bytes, minimum $BACKUP_MIN_BYTES); nothing was kept." >&2; return 1
  fi
  # the checksum file names the ciphertext by basename; rewrite it for the final name
  printf '%s  %s\n' "$(cut -d' ' -f1 < "$tmpd/b.sql.gz.enc.sha256")" "$(basename "$final")" > "$tmpd/final.sha256"
  chmod 600 "$tmpd/b.sql.gz.enc" "$tmpd/b.key.enc" "$tmpd/final.sha256"
  mv "$tmpd/b.key.enc" "${final%.enc}.key.enc"
  mv "$tmpd/final.sha256" "$final.sha256"
  mv "$tmpd/b.sql.gz.enc" "$final"
  rm -rf "$tmpd"
  printf '%s\n' "$final"
}

# Plain dump: same temp-then-move rule, no encryption.
take_plain_backup() {
  local final="$HOME/pre-deploy-$1.sql.gz" tmp
  tmp="$final.part"
  if ! (umask 077; run_dump | gzip > "$tmp") || ! gunzip -t "$tmp" || [ "$(wc -c < "$tmp" | tr -d ' ')" -le "$BACKUP_MIN_BYTES" ]; then
    rm -f "$tmp"; echo "ERROR: the plain backup failed or is too small; nothing was kept." >&2; return 1
  fi
  mv "$tmp" "$final"
  printf '%s\n' "$final"
}

# Keep the 10 newest encrypted pre-deploy backups with their key and checksum files (both key naming schemes);
# plain files are never touched. Names carry the timestamp, so a reverse sort is newest first.
prune_encrypted() {
  find "$HOME" -maxdepth 1 -type f -name 'pre-deploy-*.sql.gz.enc' | sort -r | tail -n +11 | while read -r old; do
    rm -f "$old" "${old%.enc}.key.enc" "${old%.sql.gz.enc}.key.enc" "$old.sha256"
    echo "== pruned old encrypted backup $(basename "$old")"
  done
}

main() {
  cd "$APP_DIR"
  echo "== deploy started $(date -u +%FT%TZ) on $(hostname)"
  local before after dump stamp plain_left pw i PLAIN
  before="$(git rev-parse --short HEAD)"

  BACKUP_PUBLIC_KEY="${BACKUP_PUBLIC_KEY:-$HOME/.backup-public.pem}"
  export BACKUP_PUBLIC_KEY
  PLAIN="${BACKUP_ALLOW_PLAIN:-0}"
  if [ "$PLAIN" != "1" ]; then
    if ! "$APP_DIR/deploy/backup-encrypt.sh" --check-key >&2; then
      echo "ERROR: no usable backup public key ($BACKUP_PUBLIC_KEY). Nothing was changed." >&2
      echo "Create the key pair on your own machine and copy ONLY the public key here (docs/DEPLOYMENT.md section 7)," >&2
      echo "or set BACKUP_ALLOW_PLAIN=1 to accept an unencrypted dump." >&2
      exit 1
    fi
  else
    echo "WARNING: BACKUP_ALLOW_PLAIN=1, the pre-deploy dump will NOT be encrypted." >&2
  fi
  pw="$(read_db_password)"
  check_db_password "$pw" || exit 1
  if [ -z "$pw" ]; then
    echo "WARNING: DB_PASSWORD is not set in .env; compose will refuse to start without it." >&2
  fi

  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "ERROR: tracked files on the server have local changes; refusing to deploy over them." >&2
    git status --short >&2
    exit 1
  fi

  stamp="$(date +%F-%H%M)"
  if [ "$PLAIN" = "1" ]; then
    dump="$(take_plain_backup "$stamp")" || exit 1
    echo "== backup (PLAIN, not encrypted) $dump ($(du -h "$dump" | cut -f1))"
  else
    dump="$(take_encrypted_backup "$stamp")" || exit 1
    echo "== backup (encrypted) $dump ($(du -h "$dump" | cut -f1))"
    prune_encrypted
    plain_left="$(count_files 'pre-deploy-*.sql.gz')"
    if [ "$plain_left" != "0" ]; then
      echo "WARNING: $plain_left plain pre-deploy dump(s) remain in $HOME. Run deploy/encrypt-old-backups.sh (dry run first)." >&2
    fi
  fi

  git fetch origin main
  verify_signed_commits HEAD origin/main
  git merge --ff-only origin/main
  after="$(git rev-parse --short HEAD)"
  echo "== code $before -> $after"

  docker compose -f "$COMPOSE_FILE" up --build -d

  for i in $(seq 1 60); do
    if curl -sf "$HEALTH_URL" > /dev/null; then
      echo "== healthy after $((i * 5))s"
      docker compose -f "$COMPOSE_FILE" ps --format '{{.Name}} {{.Status}}'
      docker compose -f "$COMPOSE_FILE" logs worker 2>&1 | grep -E 'worker started' | tail -1 || true
      echo "== deploy finished: $after"
      exit 0
    fi
    sleep 5
  done

  echo "ERROR: the app did not become healthy within 5 minutes. Last log lines:" >&2
  docker compose -f "$COMPOSE_FILE" logs web worker --tail 60 >&2
  echo "Restore point: $dump (previous code: $before)" >&2
  exit 1
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
