#!/usr/bin/env bash
# Prove 20261216075000_placement_payout_individual_payee_2027.sql on a throwaway PostgreSQL cluster:
# placement payouts fixture -> Phase A -> Phase B -> this migration (twice) -> 02_local_test.sql.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55448}" bash "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"; M="$REPO/supabase/migrations"; T="$REPO/supabase/tests"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55448}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
run -q -v ON_ERROR_STOP=1 -f "$T/placement_payouts/00_local_fixture.sql" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$M/20261118042615_placement_payouts_phase_a.sql" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$M/20261118054306_placement_payouts_phase_b.sql" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$M/20261216075000_placement_payout_individual_payee_2027.sql" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$M/20261216075000_placement_payout_individual_payee_2027.sql" >/dev/null
OUT="$(run -q -f "$T/placement_payout_2027/02_local_test.sql" 2>&1 || true)"; echo "$OUT"
echo "$OUT" | grep -q "ROLLED BACK: 0 failed" || { echo "2027 payee proof: FAILED"; exit 1; }
echo "2027 payee proof: all checks passed"
