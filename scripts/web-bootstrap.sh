#!/usr/bin/env bash
# One-time setup for a fresh Linux sandbox (for example a Claude Code web session). Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== Node"
node -v || { echo "Node 22 is required"; exit 1; }
npm ci

echo "== Postgres 16 with pgvector"
if docker info >/dev/null 2>&1; then
  docker compose up -d db
  for i in $(seq 1 30); do docker compose exec -T db pg_isready -U magnet >/dev/null 2>&1 && break; sleep 2; done
else
  if ! command -v psql >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y postgresql postgresql-contrib
  fi
  PGVER="$(ls /usr/lib/postgresql | sort -V | tail -1)"
  sudo apt-get install -y "postgresql-${PGVER}-pgvector" || { echo "pgvector package not found for PostgreSQL ${PGVER}: install it from source (github.com/pgvector/pgvector) and re-run"; exit 1; }
  sudo service postgresql start || sudo pg_ctlcluster "${PGVER}" main start
  # the app expects port 5433, user magnet / password magnet (see docker-compose.yml and .env.example)
  sudo sed -i "s/^port = .*/port = 5433/" "/etc/postgresql/${PGVER}/main/postgresql.conf"
  sudo service postgresql restart
  sudo -u postgres psql -p 5433 -tc "select 1 from pg_roles where rolname='magnet'" | grep -q 1 || sudo -u postgres psql -p 5433 -c "create role magnet login superuser password 'magnet'"
  sudo -u postgres psql -p 5433 -tc "select 1 from pg_database where datname='magnet'" | grep -q 1 || sudo -u postgres psql -p 5433 -c "create database magnet owner magnet"
fi

echo "== App setup"
npm run setup
npm run seed:demo || true

echo "== Browsers for the end to end tests (optional)"
npx playwright install --with-deps chromium || echo "Playwright browser install skipped"

echo "== Quick check"
npm run typecheck
npm test
echo "Ready. Start the app with: npm run dev  (http://localhost:4100), the worker with: npm run worker"
