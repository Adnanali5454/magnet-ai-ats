#!/usr/bin/env bash
# Write .env for docker-compose.prod.yml from deploy/env.production.example with fresh random secrets. Refuses to overwrite an existing .env.
#   deploy/init-env.sh [--app-url https://magnet.example.com] [--careers-url https://careers.example.com] [--out PATH]
# Prints only the NAMES of the secrets it generated, never their values. Back up .env (at least APP_ENCRYPTION_KEY and BLIND_INDEX_KEY) offline.
set -euo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_URL="https://magnet.example.com"; CAREERS_URL="https://careers.example.com"; OUT="$HERE/../.env"
while [ $# -gt 0 ]; do
  case "$1" in
    --app-url) APP_URL="${2:?}"; shift 2 ;;
    --careers-url) CAREERS_URL="${2:?}"; shift 2 ;;
    --out) OUT="${2:?}"; shift 2 ;;
    -h | --help) sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
command -v openssl > /dev/null || { echo "openssl is required" >&2; exit 1; }
[ ! -e "$OUT" ] || { echo "$OUT already exists; not overwriting. Edit it by hand or move it away first." >&2; exit 1; }
APP_URL="${APP_URL%/}"; CAREERS_URL="${CAREERS_URL%/}"
text="$(cat "$HERE/env.production.example")"
fill() { # replace each occurrence of the token with its own fresh value
  while [[ "$text" == *"$1"* ]]; do text="${text/"$1"/$($2)}"; done
}
text="${text//@@APP_URL@@/$APP_URL}"; text="${text//@@CAREERS_URL@@/$CAREERS_URL}"
fill '@@HEX24@@' 'openssl rand -hex 24'
fill '@@HEX32@@' 'openssl rand -hex 32'
fill '@@B64_32@@' 'openssl rand -base64 32'
printf '%s\n' "$text" > "$OUT"
chmod 600 "$OUT"
echo "wrote $OUT (mode 600). Generated: DB_PASSWORD APP_ENCRYPTION_KEY SESSION_SECRET BLIND_INDEX_KEY COMMS_INBOUND_EMAIL_SECRET"
echo "Next: fill MS_* and OPENAI_API_KEY, set MAGNET_BOOTSTRAP_ADMINS, and copy APP_ENCRYPTION_KEY and BLIND_INDEX_KEY to an offline place now."
