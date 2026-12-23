#!/usr/bin/env bash
# Medication list import (migration 20261224041700) on a throwaway PostgreSQL cluster. Never touches the live database.
# As root: runuser -u postgres -- bash scripts/verify-med-list-import-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$REPO"
T=supabase/tests/med_list_import
M=supabase/migrations/20261224041700_med_list_import_review.sql
run -f $T/01_fixture.sql >/dev/null
echo "→ migration (twice: must be re-runnable)"
run -f $M >/dev/null 2>&1; run -f $M >/dev/null 2>&1
echo "→ behaviour"
out="$(run -f $T/02_behaviour.sql 2>&1 || true)"; echo "$out"
echo "$out" | grep -q '| FAIL |\|^ERROR' && { echo FAILED; exit 1; }
echo "$out" | grep -qE '^ +0 \| +[0-9]+$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"
