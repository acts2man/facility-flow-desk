#!/usr/bin/env bash
# Prove the collections system-effort / closed_reason change against a
# throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-collections-system-efforts-sql.sh
#
# Two databases, same fixture:
#   before — the LIVE text of every function involved (installed from the
#            migrations that last defined them, plus three live-only bodies),
#            md5-checked against live;
#   after  — the same, then the migration (applied twice, to prove it re-runs).
# The same scenarios run in both. MasterCare rows must be identical (closed_reason
# aside, which only exists in "after"); the after side is then asserted.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55447}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/collections_system_efforts"
M="$REPO/supabase/migrations"
MIGRATION="$M/20261102142947_collections_system_efforts_and_closed_reason.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { local db="$1"; shift; psql -h "$WORK/run" -p "$PORT" -U postgres -d "$db" -v ON_ERROR_STOP=1 "$@"; }

# function name : migration file that last defined it (its text = live, by md5)
FUNCS="
stamp_collection_effort_actor:20260902060408_fix_effort_actor_stamp_and_performance_rpc
block_collection_effort_mutation:20260902054512_collection_effort_append_only
log_collection_effort:20260729151622_log_collection_effort_stop_guessing_payer
carry_forward_collections_worklist:20260909182624_carry_forward_respects_weekly_batch_day
build_collections_worklist:20260902180106_worklist_v7_payment_plans_and_agreed_day
log_mastercare_report_as_efforts:20260909184058_mc_report_logs_collection_efforts
get_collections_performance:20260909225125_performance_recovered_honest_definition
collections_case_stood_down:20260902181023_stand_down_and_late_fee_read_arrangements_only
collections_payer_kind:20260902164114_apply_collection_effort_followup
"

for db in before after; do
  run postgres -q -c "create database $db" >/dev/null
  echo "→ [$db] fixture + live functions"
  run "$db" -q -f "$T/01_fixture.sql" >/dev/null
  for pair in $FUNCS; do
    python3 "$REPO/scripts/extract-sql-function.py" "$M/${pair#*:}.sql" "${pair%%:*}" | run "$db" -q >/dev/null
  done
  run "$db" -q -f "$T/01b_live_only_functions.sql" >/dev/null
  mism="$(run "$db" -At -f "$T/03_live_md5.sql" | awk -F'|' '$4!="t"{print $1}')"
  if [ -n "$mism" ]; then echo "FAIL: [$db] not equal to live: $mism"; exit 1; fi
  echo "  12/12 functions byte-identical to live (md5)"
  run "$db" -q -f "$T/02_triggers.sql" >/dev/null
done

echo "→ [after] $(basename "$MIGRATION") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run after -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run after -q -f "$MIGRATION" >/dev/null

for db in before after; do
  echo "→ [$db] scenarios"
  PGOPTIONS="-c client_min_messages=warning" run "$db" -q -f "$T/04_scenarios.sql" >/dev/null
done

dump() { run "$1" -At -F $'\t' -c "select test, step, key, value from zz_result
  where scope = '$2' and key not like '%closed_reason' order by seq"; }

echo "→ MasterCare identity (scope M, every observation except closed_reason)"
if diff <(dump before M) <(dump after M) >"$WORK/mc.diff"; then
  echo "  identical: $(dump after M | wc -l) observations"
else
  echo "FAIL: MasterCare differs before vs after:"; cat "$WORK/mc.diff"; exit 1
fi

echo "→ carry-forward run result (P3 + M4)"
echo "  before: $(run before -At -c "select value from zz_result where test='P3+M4'")"
echo "  after:  $(run after  -At -c "select value from zz_result where test='P3+M4'")"

echo "→ non-MasterCare before | after (only rows that differ)"
diff <(dump before P) <(dump after P) | sed -n 's/^</  before: /p; s/^>/  after:  /p' || true

echo "→ performance (X) before | after"
diff <(dump before X) <(dump after X) | sed -n 's/^</  before: /p; s/^>/  after:  /p' || true

echo "→ [after] assertions"
run after -q -f "$T/05_assertions.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; s/^psql:.*WARNING:  /  /p'
