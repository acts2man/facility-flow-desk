#!/usr/bin/env bash
# Anthem claim batches (migration 20261231181500) on a throwaway PostgreSQL cluster. Never touches the live database.
# As root: runuser -u postgres -- bash scripts/verify-recup-claim-batches-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$REPO"
T=supabase/tests/recup_claim_batches
run -f $T/01_fixture.sql >/dev/null
echo "→ migration (twice: must be re-runnable)"
run -f supabase/migrations/20261231181500_recup_claim_batches.sql >/dev/null
run -f supabase/migrations/20261231181500_recup_claim_batches.sql >/dev/null
echo "→ behaviour"
out="$(run -f $T/02_behaviour.sql 2>&1)" || { echo "$out"; echo FAILED; exit 1; }
echo "$out"
echo "$out" | grep -q '| FAIL' && { echo "FAILED"; exit 1; }
echo "$out" | grep -qE '^ +0$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"
