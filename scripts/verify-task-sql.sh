#!/usr/bin/env bash
# Run the task-module migrations (Error Found / self-close, then acknowledge /
# reassignment / departments / insurance verification, then Error Found
# "made by", then the review outcome + type, then the correction flow) and their
# behavioural proofs
# against a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-task-sql.sh
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

# Debian/Ubuntu keep the server binaries out of PATH.
for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55433}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture (pre-migration task table, trigger and view)"
run -q -f "$REPO/supabase/tests/task_flow/01_fixture.sql" >/dev/null

for m in 20260908120000_task_error_found_and_self_close \
         20260908120100_operations_routing_token; do
  echo "→ $m"
  run -q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
done

echo "→ behaviour"
run -v seed_path="$REPO/supabase/migrations/20260908120100_operations_routing_token.sql" \
    -f "$REPO/supabase/tests/task_flow/02_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Additions: acknowledge / reassignment / departments / insurance ─────────
echo "→ fixture (routing seats, billing profiles, policies, alerts)"
run -q -f "$REPO/supabase/tests/task_flow/03_additions_fixture.sql" >/dev/null

for m in 20260909120001_task_ack_reassign_department \
         20260909120100_insurance_verification_tasks; do
  echo "→ $m"
  run -q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
done

echo "→ behaviour (additions)"
run -f "$REPO/supabase/tests/task_flow/04_additions_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Error Found: "Who made the error?" ─────────────────────────────────────
echo "→ 20260930184519_task_error_made_by"
run -q -f "$REPO/supabase/migrations/20260930184519_task_error_made_by.sql" >/dev/null

echo "→ behaviour (error made-by)"
run -f "$REPO/supabase/tests/task_flow/05_error_made_by_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Error Found ("Possible correction"): review outcome + type ─────────────
echo "→ 20261031153915_task_error_review_outcome_and_type"
run -q -f "$REPO/supabase/migrations/20261031153915_task_error_review_outcome_and_type.sql" >/dev/null

echo "→ behaviour (error review outcome + type)"
run -f "$REPO/supabase/tests/task_flow/06_error_review_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Possible correction: confirm / not an error (Part B, step 1) ───────────
echo "→ fixture (auth.uid(), an inactive user)"
run -q -f "$REPO/supabase/tests/task_flow/07_correction_fixture.sql" >/dev/null

echo "→ 20261116235043_possible_correction_confirm_flow"
run -q -f "$REPO/supabase/migrations/20261116235043_possible_correction_confirm_flow.sql" >/dev/null

echo "→ behaviour (correction flow)"
run -f "$REPO/supabase/tests/task_flow/08_correction_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^SELECT\|^$\|^ act_as\|^-\+$\|^(1 row)$'

# Two Operations seats at once: seat A confirms and holds its transaction for
# two seconds; seat B confirms the same report meanwhile. B must wait on A's
# row lock, then be refused — exactly one correction task.
echo "→ race (two seats confirm the same report)"
run -q -c "insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, status)
           values ('cccccccc-0000-0000-0000-0000000000a1', 'race', 'done',
                   (now() at time zone 'America/Los_Angeles')::date + 7, 'error_found',
                   'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'pending')" >/dev/null
RACE_CALL="select public.confirm_possible_correction('cccccccc-0000-0000-0000-0000000000a1','Fix','d','done',
             'aaaaaaaa-0000-0000-0000-000000000002',(now() at time zone 'America/Los_Angeles')::date + 3)"
run -q >"$WORK/race_a.out" 2>&1 <<SQL &
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000003"}', false);
begin;
$RACE_CALL;
select pg_sleep(2);
commit;
SQL
A_PID=$!
sleep 0.5
set +e
run -q -v ON_ERROR_STOP=0 >"$WORK/race_b.out" 2>&1 <<SQL
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000014"}', false);
$RACE_CALL;
SQL
set -e
wait "$A_PID"
grep -q "already closed" "$WORK/race_b.out" || { echo "race: seat B was not refused"; cat "$WORK/race_b.out"; exit 1; }
# Seat A's task is linked from the report; seat B (Troy) left nothing. The
# race call is the only one with description 'd' and title 'Fix'.
N=$(run -tAq -c "select (select count(*) from task t join task r on r.error_correction_task_id = t.id
                          where r.id = 'cccccccc-0000-0000-0000-0000000000a1'
                            and t.assigned_by = 'aaaaaaaa-0000-0000-0000-000000000003')
                   || ' ' || (select count(*) from task where source_entity_type = 'error_found_report'
                                and title = 'Fix' and description = 'd')
                   || ' ' || (select count(*) from task where source_entity_type = 'error_found_report'
                                and description = 'd'
                                and assigned_by = 'aaaaaaaa-0000-0000-0000-000000000014')")
[ "$N" = "1 1 0" ] || { echo "race: expected [1 1 0] (A linked, one race task, none by B), got [$N]"; exit 1; }
echo "race: second seat refused; exactly one correction task ...... ok"
