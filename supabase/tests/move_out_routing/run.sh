#!/usr/bin/env bash
# Throwaway PG16 proof for 20270103211700, 211800, 212300 and 212400. Nothing touches live.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  S="$(mktemp -d)"; chown nobody "$S"
  exec runuser -u nobody -- env TMPDIR="$S" HOME="$S" bash "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do PATH="$d:$PATH"; done
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$HERE/../../.."
W="$(mktemp -d)"; P=55472
trap 'pg_ctl -D "$W/d" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$W/d" >/dev/null
mkdir -p "$W/r"; pg_ctl -D "$W/d" -o "-k $W/r -p $P -c listen_addresses=''" -l "$W/d/log" start >/dev/null; sleep 2
q() { psql -h "$W/r" -p $P -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$HERE/00_fixture.sql" >/dev/null
q -f "$REPO/supabase/migrations/20270103194300_discharge_fyi_notices.sql" >/dev/null
q -f "$REPO/supabase/migrations/20270103071500_backfill_plan_placement_task.sql" >/dev/null
q -f "$HERE/01_seed.sql" >/dev/null
for m in 20270103211700_backfill_tasks_placement_only 20270103211800_discharge_rsc_moved_out_task \
         20270103212300_moved_out_task_dual_role_shared 20270103212400_moved_out_task_sibling_trigger; do
  q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
  q -f "$REPO/supabase/migrations/$m.sql" >/dev/null   # re-apply must be safe
done
OUT="$(psql -h "$W/r" -p $P -U postgres -q -f "$HERE/02_proof.sql" 2>&1 || true)"
echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //'
echo "$OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL" || { echo "move-out routing proof: FAILED"; exit 1; }
echo "move-out routing proof: all checks passed"
