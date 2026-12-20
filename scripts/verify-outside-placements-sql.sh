#!/usr/bin/env bash
# Outside placements: run the real migration against a throwaway PostgreSQL cluster, twice, then the behaviour checks.
# Nothing here touches the live database. As root: runuser -u postgres -- bash scripts/verify-outside-placements-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
T=supabase/tests/outside_placements
cd "$REPO"
run -f $T/01_fixture.sql >/dev/null
echo "→ migration (twice: must be re-runnable)"
run -f supabase/migrations/20261219170500_outside_placements.sql >/dev/null
run -f supabase/migrations/20261219170500_outside_placements.sql >/dev/null
run -f $T/03_fixture_lead.sql >/dev/null
echo "→ lead link + legacy migration (twice)"
run -f supabase/migrations/20261220060000_outside_placement_lead_link_legacy.sql >/dev/null
run -f supabase/migrations/20261220060000_outside_placement_lead_link_legacy.sql >/dev/null
echo "→ behaviour"
out="$(run -f $T/02_behaviour.sql 2>&1 || true)"
echo "$out"
if echo "$out" | grep -qE "FAIL|ERROR"; then echo "SOME CHECKS FAILED"; exit 1; fi
echo "→ lead link + legacy behaviour"
out="$(run -f $T/04_lead_legacy.sql 2>&1 || true)"
echo "$out"
if echo "$out" | grep -qE "FAIL|ERROR"; then echo "SOME CHECKS FAILED"; exit 1; fi
echo "ALL CHECKS PASSED"
