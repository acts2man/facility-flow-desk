#!/usr/bin/env bash
# Prove 20261204017000_past_due_timesheet_tasks on a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-past-due-timesheet-tasks-sql.sh
#
# The functions the generator REUSES are cut out of their own migration files (not retyped), so a change to any of them is tested:
#   overseer__my_homes()                20261203040000_overseer_portal_core.sql
#   pay_period_outstanding_shifts()     20261021021900_hold_pay_period_lock_while_timesheets_outstanding.sql
#   recurring_task_platform_owner()     20261117180100_recurring_tasks.sql
#   overseer_lock_applies()             20261203155500_overseer_lock_fail_closed.sql
# Optional: set EXPORT_DIR to also write the rows the screen-rule comparison reads (see src/lib/__tests__/pastDueScreenRule.test.js).
set -euo pipefail

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55437}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

# Cut one function definition out of a migration: from its "create or replace function <name>(" line to the first line that is "$$;".
extract() { # file name
  awk -v name="$2" '
    !on && $0 ~ ("^create or replace function " name "\\(") { on = 1 }
    on { print }
    on && $0 ~ /^\$\$;?$/ { exit }
  ' "$REPO/supabase/migrations/$1"
}

echo "→ fixture (live shapes + the one stand-in, normalize_role)"
run -q -f "$REPO/supabase/tests/past_due_timesheet_tasks/01_fixture.sql" >/dev/null

echo "→ the real functions the generator reuses, cut from their migrations"
for spec in \
  "20261203040000_overseer_portal_core.sql public.overseer__my_homes" \
  "20261021021900_hold_pay_period_lock_while_timesheets_outstanding.sql public.pay_period_outstanding_shifts" \
  "20261117180100_recurring_tasks.sql public.recurring_task_platform_owner" \
  "20261203155500_overseer_lock_fail_closed.sql public.overseer_lock_applies"; do
  set -- $spec
  body="$(extract "$1" "$2")"
  [ -n "$body" ] || { echo "could not extract $2 from $1" >&2; exit 2; }
  printf '%s\n' "$body" | run -q -f - >/dev/null
done

if [ -n "${LIVE_PROOF_SELFTEST:-}" ]; then
  # Dress rehearsal of supabase/tests/past_due_timesheet_tasks/04_live_rollback_test.sql on this throwaway cluster: stand-ins for the
  # three live objects the fixture does not have (the ledger, communication_thread), the migration NOT applied beforehand (the batch
  # applies it itself), and the batch must end in its own RAISE with "0 fail". Never touches live.
  echo "→ live-proof dress rehearsal (stand-in ledger and thread table)"
  run -q -c "create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key); insert into supabase_migrations.schema_migrations values ('20261203172000') on conflict do nothing; create table if not exists public.communication_thread (id uuid primary key default gen_random_uuid());" >/dev/null
  BATCH="$WORK/live_proof.sql"
  bash "$REPO/supabase/tests/past_due_timesheet_tasks/assemble_live_proof.sh" > "$BATCH" 2>/dev/null
  RAW="$(psql -h "$WORK/run" -p "$PORT" -U postgres -f "$BATCH" 2>&1 || true)"
  printf '%s\n' "$RAW" | grep -E '^(ERROR|psql:.*ERROR|PASS|FAIL|SUMMARY)' | sed 's/^ERROR:  //' || true
  printf '%s\n' "$RAW" | grep -E '^(PASS|FAIL|SUMMARY)' >/dev/null || { printf '%s\n' "$RAW" >&2; echo "no report from the live proof" >&2; exit 1; }
  # The throwaway cluster has no pg_cron, so the proof's B3 (cron job registered inactive) cannot pass here; it is the ONE failure
  # accepted in this rehearsal and it is checked for real in the live batch. Anything else failing fails the rehearsal.
  OTHER="$(printf '%s\n' "$RAW" | grep -E '^FAIL' | grep -vE '^FAIL B3 pg_cron is present' || true)"
  if [ -n "$OTHER" ]; then echo "LIVE PROOF REHEARSAL FAILED:" >&2; printf '%s\n' "$OTHER" >&2; exit 1; fi
  printf '%s\n' "$RAW" | grep -qE '^SUMMARY: [0-9]* pass, [01] fail' || { echo "no clean SUMMARY" >&2; exit 1; }
  # and it must have persisted nothing
  LEFT="$(run -t -A -c "select (select count(*) from public.task where task_type='past_due_timesheets') || '/' || (to_regprocedure('public.generate_past_due_timesheet_tasks(boolean,date,timestamptz)') is not null)::text || '/' || exists(select 1 from pg_indexes where indexname='uq_task_past_due_timesheets_once')::text || '/' || (to_regprocedure('public.past_due_task_due_date(date)') is not null)::text")"
  [ "$LEFT" = "0/false/false/false" ] || { echo "the batch left something behind: $LEFT" >&2; exit 1; }
  echo "OK (rehearsal; nothing persisted: $LEFT)"
  exit 0
fi

echo "→ 20261204017000_past_due_timesheet_tasks.sql"
run -q -f "${MIGRATION_FILE:-$REPO/supabase/migrations/20261204017000_past_due_timesheet_tasks.sql}" >/dev/null 2>&1 || {
  run -q -f "${MIGRATION_FILE:-$REPO/supabase/migrations/20261204017000_past_due_timesheet_tasks.sql}"; exit 1; }

echo "→ the same migration applied a second time (must be a clean re-run)"
run -q -f "${MIGRATION_FILE:-$REPO/supabase/migrations/20261204017000_past_due_timesheet_tasks.sql}" >/dev/null 2>&1 || { echo "re-run failed" >&2; exit 1; }

if [ -n "${EXPORT_DIR:-}" ]; then
  echo "→ export for the screen-rule comparison → $EXPORT_DIR"
  mkdir -p "$EXPORT_DIR"
  run -q -t -A -f "$REPO/supabase/tests/past_due_timesheet_tasks/03_export_for_screen_compare.sql" > "$EXPORT_DIR/export.json"
fi

echo "→ behaviour"
RAW="$(run -t -A -f "$REPO/supabase/tests/past_due_timesheet_tasks/02_behaviour.sql" 2>&1 || true)"
OUT="$(printf '%s\n' "$RAW" | grep -E '^(PASS|FAIL|SUMMARY|ERROR|psql:)' || true)"
printf '%s\n' "$OUT"
if printf '%s\n' "$OUT" | grep -qE '^(FAIL|ERROR|psql:)'; then echo "FAILED" >&2; exit 1; fi
printf '%s\n' "$OUT" | grep -q '^SUMMARY: [0-9]* pass, 0 fail' || { echo "no clean SUMMARY; raw output:" >&2; printf '%s\n' "$RAW" >&2; exit 1; }
echo "OK"
