#!/usr/bin/env bash
# Bottle-scan gate (migration 20270103173000) on a throwaway PostgreSQL cluster. Never touches the live database.
# As root: runuser -u postgres -- bash scripts/verify-med-bottle-read-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55443}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
cd "$REPO"
out="$(psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q -f supabase/tests/med_bottle_read/01_behaviour.sql 2>&1 || true)"
echo "$out" | tail -15
echo "$out" | grep -q 'ERROR' && { echo FAILED; exit 1; }
echo "$out" | tail -3 | grep -qE '^ +0 \| +[0-9]+$' && echo "ALL PASS" || { echo "FAILED"; exit 1; }
