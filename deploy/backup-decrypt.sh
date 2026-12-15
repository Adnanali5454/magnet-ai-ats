#!/usr/bin/env bash
# Adapted for Magnet from an earlier project by the same author.
# Decrypt a backup made by deploy/backup-encrypt.sh. Run it on the OWNER'S machine, never on the server.
#
#   deploy/backup-decrypt.sh --private-key ~/magnet-backup-private.pem pre-deploy-2026-10-17-1030.sql.gz.enc [OUT]
#   deploy/backup-decrypt.sh -p KEY.pem FILE.enc - | gunzip | psql ...      # "-" writes to stdout
#
# Options: -p/--private-key FILE (required), --key FILE (wrapped key file; default is found next to the .enc file),
#          --no-checksum (alias --no-verify; continue although the .sha256 file is missing or you want to skip the check).
#          Without that flag a missing .sha256 file stops the run: it could mean the pair was tampered with or truncated. Default OUT is the input name without .enc (never overwrites).
# The private key may be passphrase protected (openssl asks). Refuses to print decrypted data to a terminal.
set -euo pipefail
umask 077

PRIV=""; ENC=""; OUT=""; KEY=""; VERIFY=1
while [ $# -gt 0 ]; do
  case "$1" in
    -p | --private-key) PRIV="${2:?}"; shift 2 ;;
    --key) KEY="${2:?}"; shift 2 ;;
    --no-verify | --no-checksum) VERIFY=0; shift ;;
    -h | --help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) if [ -z "$ENC" ]; then ENC="$1"; else OUT="$1"; fi; shift ;;
  esac
done
fail() { echo "backup-decrypt: $*" >&2; exit 1; }
command -v openssl > /dev/null 2>&1 || fail "openssl is required"
[ -n "$PRIV" ] && [ -f "$PRIV" ] || fail "--private-key FILE is required"
[ -n "$ENC" ] && [ -f "$ENC" ] || fail "encrypted file not found"
grep -q "PRIVATE KEY" "$PRIV" || fail "$PRIV is not a private key"

if [ -z "$KEY" ]; then
  # current scheme X.sql.gz.enc -> X.sql.gz.key.enc, then the older X.sql.gz.enc -> X.key.enc
  for c in "${ENC%.enc}.key.enc" "${ENC%.sql.gz.enc}.key.enc"; do
    if [ -f "$c" ] && [ "$c" != "$ENC" ]; then KEY="$c"; break; fi
  done
fi
[ -n "$KEY" ] && [ -f "$KEY" ] || fail "wrapped key file not found next to $ENC (use --key)"

if [ "$VERIFY" = 1 ] && [ ! -f "$ENC.sha256" ]; then
  fail "WARNING: $ENC.sha256 is missing, so damage or tampering cannot be detected. Not decrypting. Restore the checksum file, or pass --no-checksum to continue anyway."
fi
if [ "$VERIFY" = 0 ]; then
  echo "backup-decrypt: WARNING: checksum verification skipped (--no-checksum)" >&2
elif [ -f "$ENC.sha256" ]; then
  want="$(cut -d' ' -f1 < "$ENC.sha256")"
  have="$(openssl dgst -sha256 -r "$ENC" | cut -d' ' -f1)"
  [ "$want" = "$have" ] || fail "SHA-256 mismatch: the file is damaged or was modified. Not decrypting."
fi
[ "$(head -c 8 "$ENC")" = "Salted__" ] || fail "not a backup made by backup-encrypt.sh (missing header)"

if [ -z "$OUT" ]; then
  OUT="${ENC%.enc}"
  [ "$OUT" != "$ENC" ] || fail "give an output path"
fi
if [ "$OUT" = "-" ] && [ -t 1 ]; then fail "refusing to write decrypted data to a terminal; pipe it"; fi
if [ "$OUT" != "-" ] && [ -e "$OUT" ]; then fail "$OUT exists; refusing to overwrite"; fi

tmpbase="${TMPDIR:-/tmp}"
if [ -d /dev/shm ] && [ -w /dev/shm ]; then tmpbase=/dev/shm; fi
work="$(mktemp -d "$tmpbase/backup-dec.XXXXXX")"
trap 'rm -rf "$work"' EXIT
openssl pkeyutl -decrypt -inkey "$PRIV" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "$KEY" -out "$work/pass" || fail "could not unwrap the key (wrong private key or damaged key file)"

if [ "$OUT" = "-" ]; then
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$work/pass" -in "$ENC"
else
  if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$work/pass" -in "$ENC" -out "$OUT.part"; then
    rm -f "$OUT.part"
    fail "decryption failed"
  fi
  mv "$OUT.part" "$OUT"
  echo "backup-decrypt: wrote $OUT" >&2
fi
