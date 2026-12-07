#!/usr/bin/env bash
# Prove 20261207002800_overseer_task_extension_requests on a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-overseer-extension-requests-sql.sh
#
# Order: fixture (live shapes) -> the REAL functions cut out of their migrations -> live-only helpers -> policies -> seed -> baseline (what
# live does TODAY) -> migration (twice) -> checks (one transaction that ends in ROLLBACK) -> rollback file -> the migration again.
set -euo pipefail

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/overseer_extension_requests"
MIG="${MIGRATION_FILE:-$REPO/supabase/migrations/20261207002800_overseer_task_extension_requests.sql}"
ROLLBACK="$REPO/supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null

echo "→ the real functions, cut from their migrations"
for spec in \
  "20260901214902_collections_rls_honor_additional_roles_v2.sql public._has_functional_role" \
  "20261203155500_overseer_lock_fail_closed.sql public.overseer_lock_applies" \
  "20261117180100_recurring_tasks.sql public.can_manage_recurring_tasks" \
  "20261117180100_recurring_tasks.sql public.task_recurring_task_guard" \
  "20261203040000_overseer_portal_core.sql public.task_walkthrough_item_guard" \
  "20261203181000_mar_check.sql public.task_mar_check_item_guard" \
  "20260909120001_task_ack_reassign_department.sql public.task_reassignment_request_touch" \
  "20261023160843_weekly_insurance_check_checklist_pcp.sql public.weekly_insurance_platform_owner" \
  "20261109171449_effective_actor_identity_mapping.sql public.effective_actor_uuid"; do
  set -- $spec
  body="$(python3 -I "$T/extract_fn.py" "$REPO/supabase/migrations/$1" "$2")" || { echo "could not extract $2 from $1" >&2; exit 2; }
  printf '%s\n' "$body" | run -q -f - >/dev/null
done
run -q -f "$T/01c_live_only_functions.sql" >/dev/null
run -q -f "$T/01b_grants_and_policies.sql" >/dev/null

echo "→ seed + the three live guards"
run -q -f "$T/02_triggers_and_seed.sql" >/dev/null

echo "→ baseline (what live does today, before the migration)"
run -q -f "$T/03_baseline.sql" >/dev/null

echo "→ migration"
run -q -f "$MIG" >/dev/null 2>"$WORK/mig.err" || { cat "$WORK/mig.err" >&2; exit 1; }
echo "→ the same migration applied a second time (must be a clean re-run)"
run -q -f "$MIG" >/dev/null 2>"$WORK/mig2.err" || { cat "$WORK/mig2.err" >&2; echo "re-run failed" >&2; exit 1; }

echo "→ checks (one transaction, always rolled back)"
RAW="$(run -t -A -f "$T/04_checks.sql" 2>&1 || true)"
OUT="$(printf '%s\n' "$RAW" | grep -E '^(PASS|FAIL|SUMMARY|ERROR|psql:)' || true)"
printf '%s\n' "$OUT"
if printf '%s\n' "$OUT" | grep -qE '^(FAIL|ERROR|psql:)'; then echo "FAILED" >&2; exit 1; fi
printf '%s\n' "$OUT" | grep -q '^SUMMARY: [0-9]* pass, 0 fail' || { echo "no clean SUMMARY; raw output:" >&2; printf '%s\n' "$RAW" >&2; exit 1; }

LEFT="$(run -t -A -c "select (select count(*) from public.task_extension_request) || '/' || (select count(*) from public.task_event where event like 'extension_%')")"
[ "$LEFT" = "0/0" ] || { echo "the checks left rows behind: $LEFT" >&2; exit 1; }

if [ -f "$ROLLBACK" ]; then
  echo "→ rollback file, then the migration again"
  run -q -f "$ROLLBACK" >/dev/null 2>"$WORK/rb.err" || { cat "$WORK/rb.err" >&2; echo "rollback failed" >&2; exit 1; }
  GONE="$(run -t -A -c "select coalesce(to_regclass('public.task_extension_request')::text,'-') || '/' || (select count(*) from information_schema.columns where table_name='task' and column_name='original_due_date') || '/' || (select count(*) from pg_trigger where tgname in ('trg_task_due_date_guard','trg_task_event_append_only')) || '/' || (select count(*) from pg_policies where tablename='task_event' and policyname in ('task_event_update','task_event_delete'))")"
  [ "$GONE" = "-/0/0/2" ] || { echo "rollback did not restore the old state: $GONE" >&2; exit 1; }
  run -q -f "$MIG" >/dev/null 2>"$WORK/mig3.err" || { cat "$WORK/mig3.err" >&2; echo "re-apply after rollback failed" >&2; exit 1; }
  echo "rollback restores the old state (no table, no column, no trigger, old task_event policies back) and the migration re-applies"
fi
echo "OK"
