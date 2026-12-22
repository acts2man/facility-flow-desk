#!/usr/bin/env bash
# Throwaway PG16 proof for 20261222093100_facility_visits_tab.sql. Never touches live.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PGBIN=/usr/lib/postgresql/16/bin
WORK="$(mktemp -d)"; PORT=55466
RUNAS=(); [ "$(id -u)" = 0 ] && { chown postgres "$WORK"; RUNAS=(runuser -u postgres --); }
cleanup(){ "${RUNAS[@]}" $PGBIN/pg_ctl -D "$WORK/d" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${RUNAS[@]}" $PGBIN/initdb -D "$WORK/d" -A trust >/dev/null
"${RUNAS[@]}" $PGBIN/pg_ctl -D "$WORK/d" -o "-p $PORT -k $WORK" -l "$WORK/log" -w start >/dev/null
P=("${RUNAS[@]}" $PGBIN/psql -h "$WORK" -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -X)
"${P[@]}" -d postgres -c "create database t" >/dev/null
"${P[@]}" -d t -f "$ROOT/supabase/tests/facility_visits/01_fixture.sql" >/dev/null
M="$ROOT/supabase/migrations/20261222093100_facility_visits_tab.sql"
"${P[@]}" -d t -f "$M" >/dev/null; echo "migration applied once"
"${P[@]}" -d t -f "$M" >/dev/null; echo "migration applied twice (idempotent)"
"${P[@]}" -d t -A -t -f "$ROOT/supabase/tests/facility_visits/02_checks.sql"
