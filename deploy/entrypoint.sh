#!/usr/bin/env bash
# Container entrypoint.
#   web      start the web server (with RUN_SETUP_ON_START=1 it first applies migrations and seeds roles, idempotent)
#   worker   start the background worker (queue handlers, cron schedules)
#   setup    migrations and seed, then exit (one-off)
#   anything else is run as a command
set -euo pipefail
cmd="${1:-web}"; shift || true
case "$cmd" in
  web)
    if [ "${RUN_SETUP_ON_START:-0}" = "1" ]; then node_modules/.bin/tsx scripts/setup.ts; fi
    exec node .output/server/index.mjs ;;
  worker) exec node_modules/.bin/tsx src/worker.ts ;;
  setup) exec node_modules/.bin/tsx scripts/setup.ts "$@" ;;
  *) exec "$cmd" "$@" ;;
esac
