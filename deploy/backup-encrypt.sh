#!/usr/bin/env bash
# Adapted for Magnet from an earlier project by the same author.
# Encrypt a backup stream with a per-backup random key that only the owner's private key can unwrap.
#
#   pg_dump ... | gzip | deploy/backup-encrypt.sh /path/pre-deploy-2026-10-17-1030.sql.gz.enc
#   deploy/backup-encrypt.sh [-k PUBLIC_KEY.pem] [--key-out FILE] OUT.enc  < plain-file
#   deploy/backup-encrypt.sh --check-key [-k PUBLIC_KEY.pem]       # only validate the public key, exit 0 or 1
#
# Writes (mode 600): OUT.enc (ciphertext), a wrapped key file and OUT.enc.sha256 (SHA-256 of the ciphertext).
# The wrapped key file is OUT with .enc replaced by .key.enc (X.sql.gz.enc -> X.sql.gz.key.enc), the ONE naming scheme
# used by every tool here (override with --key-out). The output is written to a temporary name and renamed only when everything succeeded.
# With OUT "-" the ciphertext goes to stdout and --key-out is required (no checksum file is written).
#
# Scheme: 256-bit random passphrase per backup -> openssl enc -aes-256-cbc -pbkdf2 -iter 600000 (random salt in the
# "Salted__" header); the passphrase is wrapped with RSA-OAEP (SHA-256) using the PUBLIC key. Only openssl is needed.
# Public key: -k, else $BACKUP_PUBLIC_KEY, else $HOME/.backup-public.pem. A private key is refused on purpose.
# Why CBC and not GCM: `openssl enc` cannot do AEAD modes and there is no streaming GCM command line tool; CBC works
# with both OpenSSL and LibreSSL (macOS). The SHA-256 file detects damage; it does not stop someone who can rewrite
# both files (they still cannot read the data). See docs/DEPLOYMENT.md section 7.
set -euo pipefail
umask 077

PUB="${BACKUP_PUBLIC_KEY:-$HOME/.backup-public.pem}"
OUT=""
KEYOUT=""
CHECK=0
while [ $# -gt 0 ]; do
  case "$1" in
    -k) PUB="${2:?-k needs a path}"; shift 2 ;;
    --key-out) KEYOUT="${2:?--key-out needs a path}"; shift 2 ;;
    --check-key) CHECK=1; shift ;;
    -h | --help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) OUT="$1"; shift ;;
  esac
done

fail() { echo "backup-encrypt: $*" >&2; exit 1; }
command -v openssl > /dev/null 2>&1 || fail "openssl is required"

tmpbase="${TMPDIR:-/tmp}"
if [ -d /dev/shm ] && [ -w /dev/shm ]; then tmpbase=/dev/shm; fi
work="$(mktemp -d "$tmpbase/backup-enc.XXXXXX")"
cleanup() {
  rm -rf "$work"
  if [ -n "$OUT" ] && [ "$OUT" != "-" ]; then rm -f "${OUT}.part" "${OUT}.sha256.part"; fi
  if [ -n "$KEYOUT" ]; then rm -f "${KEYOUT}.part"; fi
}
trap cleanup EXIT

[ -f "$PUB" ] || fail "public key not found: $PUB (see docs/DEPLOYMENT.md section 7 to create one)"
if grep -q "PRIVATE KEY" "$PUB"; then
  fail "$PUB contains a PRIVATE key. Never put the private key on the server. Use the public key only."
fi
openssl pkey -pubin -in "$PUB" -noout 2> /dev/null || fail "$PUB is not a valid PEM public key"
# Detect RSA and its size by OPERATION, never by parsing `openssl pkey -text` (OpenSSL 3 prints "Public-Key: (3072 bit)"
# with no "RSA" word, LibreSSL prints "RSA Public-Key: (3072 bit)"). An RSA-OAEP encryption of 32 bytes only works with an
# RSA key, and the ciphertext is exactly as long as the modulus.
probe_bits() {
  head -c 32 /dev/zero > "$work/probe.in"
  openssl pkeyutl -encrypt -pubin -inkey "$1" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
    -in "$work/probe.in" -out "$work/probe.out" 2> /dev/null || return 1
  echo $(( $(wc -c < "$work/probe.out" | tr -d ' ') * 8 ))
}
bits="$(probe_bits "$PUB")" || fail "$PUB is not an RSA key (RSA-OAEP encryption failed)"
[ "$bits" -ge 3072 ] || fail "RSA key must be at least 3072 bits (got $bits)"
if [ "$CHECK" = 1 ]; then echo "backup-encrypt: public key OK ($bits bit RSA)"; exit 0; fi

[ -n "$OUT" ] || fail "output path required (see --help)"
if [ "$OUT" = "-" ]; then
  [ -n "$KEYOUT" ] || fail "--key-out is required when writing to stdout"
elif [ -z "$KEYOUT" ]; then
  case "$OUT" in
    *.enc) KEYOUT="${OUT%.enc}.key.enc" ;;
    *) fail "output name must end in .enc" ;;
  esac
fi

openssl rand -base64 32 > "$work/pass"
openssl pkeyutl -encrypt -pubin -inkey "$PUB" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "$work/pass" -out "$work/key.enc"
[ -s "$work/key.enc" ] || fail "key wrapping failed"

if [ "$OUT" = "-" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$work/pass" || fail "encryption failed"
  cp "$work/key.enc" "${KEYOUT}.part"
  mv "${KEYOUT}.part" "$KEYOUT"
  exit 0
fi

openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$work/pass" -out "${OUT}.part" || fail "encryption failed"
[ -s "${OUT}.part" ] || fail "encryption produced no output"
sum="$(openssl dgst -sha256 -r "${OUT}.part" | cut -d' ' -f1)"
cp "$work/key.enc" "${KEYOUT}.part"
printf '%s  %s\n' "$sum" "$(basename "$OUT")" > "${OUT}.sha256.part"
chmod 600 "${OUT}.part" "${KEYOUT}.part" "${OUT}.sha256.part"
mv "${OUT}.part" "$OUT"
mv "${KEYOUT}.part" "$KEYOUT"
mv "${OUT}.sha256.part" "${OUT}.sha256"
echo "backup-encrypt: wrote $OUT (+ $(basename "$KEYOUT"), .sha256)" >&2
