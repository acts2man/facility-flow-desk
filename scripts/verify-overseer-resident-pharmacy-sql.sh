#!/usr/bin/env bash
# Prove 20261229202300_overseer_resident_pharmacy.sql on a throwaway PostgreSQL cluster (stub tables). Nothing touches live.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55474}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/overseer_resident_pharmacy"
M="$REPO/supabase/migrations/20261229202300_overseer_resident_pharmacy.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55474}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
run -q -f "$T/00_local_fixture.sql" >/dev/null
run -q -f "$M" >/dev/null
run -q -f "$M" >/dev/null   # re-apply is safe (no second task, no error)
if [ -n "${DEBUG_SQL:-}" ]; then run -q -t -c "$DEBUG_SQL"; exit 0; fi
run -q -t -f "$T/01_local_checks.sql" 2>&1 | sed 's/^psql:[^ ]* //' | grep -E 'PASS|FAIL|ERROR'
