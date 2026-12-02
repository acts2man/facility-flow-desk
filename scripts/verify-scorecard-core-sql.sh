#!/usr/bin/env bash
# Prove the scorecard core migration on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-scorecard-core-sql.sh        (PostgreSQL refuses to run as root: use a normal user)
# Order: stand-ins for live objects, the Slice 1 core migration, a stand-in for S1's overseer_rule, the scorecard migration,
# setup, test items, the run file. Set SAMPLES=1 to also rewrite supabase/tests/scorecard/samples/*.json.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/scorecard"; M="$REPO/supabase/migrations"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55543}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
createdb -h "$WORK/run" -p "$PORT" -U postgres t
SAMP=""; [ "${SAMPLES:-0}" = "1" ] && SAMP="$T/04_samples.sql"
cd "$REPO"
cat "$T/00_fixture.sql" "$M"/*_overseer_portal_core.sql "$T/01_s1_standin.sql" "$M"/*_scorecard_core.sql \
    "$T/02a_setup_local.sql" "$T/02b_items.sql" "$T/03_run.sql" $SAMP "$T/98_report_local.sql" > "$WORK/all.sql"
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -q -v ON_ERROR_STOP=1 -f "$WORK/all.sql" 2>&1 | grep -E '^ (PASS|FAIL)|^ +[0-9]+ +\| +[0-9]+|ERROR' | tee "$WORK/out.txt" | cut -c1-200
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 100 ] || { echo "FAIL: fewer than 100 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
