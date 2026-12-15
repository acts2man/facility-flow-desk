#!/usr/bin/env bash
# Run 02_live_rolled_back_proof.sql on a THROWAWAY cluster shaped like live (real user/role tables, one login per role). Nothing touches live.
#   bash supabase/tests/overseer_rules/run_live_shape_check.sh      (PostgreSQL refuses to run as root: run as a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)}"
T="$REPO/supabase/tests/overseer_rules"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55562}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -v ON_ERROR_STOP=1 -f "$T/00_fixture.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$T/03_live_shape_fixture.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$(ls "$REPO"/supabase/migrations/*_overseer_rules.sql)" >/dev/null
# the proof always ends in RAISE EXCEPTION: its report is the error text
run -d t -f "$T/02_live_rolled_back_proof.sql" > "$WORK/out.txt" 2>&1 || true
grep -E 'LIVE DRY RUN|^PASS |^FAIL |ERROR|FIXTURE' "$WORK/out.txt" | sed 's/^psql:[^ ]* //' | head -80
grep -q '^FAIL ' "$WORK/out.txt" && { echo "FAIL found"; exit 1; }
grep -q 'LIVE DRY RUN' "$WORK/out.txt" || { echo "no report"; cat "$WORK/out.txt"; exit 1; }
echo "LIVE-SHAPE CHECK DONE"
