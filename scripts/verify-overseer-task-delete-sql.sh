#!/usr/bin/env bash
# Prove 20261207011500_overseer_task_delete_rule on a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-overseer-task-delete-sql.sh
#
# Order: fixture (live shapes) -> the REAL functions cut out of their migrations -> live-only helpers -> policies -> seed -> baseline (what
# live does TODAY) -> migration (twice) -> checks (one transaction, ROLLBACK) -> direct-insert checks (top-level statements, ROLLBACK)
# -> rollback file -> baseline again (must equal the first) -> migration again -> checks again.
set -euo pipefail

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/overseer_task_delete"
MIG="${MIGRATION_FILE:-$REPO/supabase/migrations/20261207011500_overseer_task_delete_rule.sql}"
ROLLBACK="$REPO/supabase/rollbacks/20261207011500_rollback_overseer_task_delete_rule.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55442}"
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
  "20261023160843_weekly_insurance_check_checklist_pcp.sql public.weekly_insurance_platform_owner" \
  "20261109171449_effective_actor_identity_mapping.sql public.effective_actor_uuid"; do
  set -- $spec
  body="$(python3 -I "$T/extract_fn.py" "$REPO/supabase/migrations/$1" "$2")" || { echo "could not extract $2 from $1" >&2; exit 2; }
  printf '%s\n' "$body" | run -q -f - >/dev/null
done
run -q -f "$T/01c_live_only_functions.sql" >/dev/null
run -q -f "$T/01b_grants_and_policies.sql" >/dev/null

echo "→ seed + the live guards"
run -q -f "$T/02_triggers_and_seed.sql" >/dev/null

echo "→ baseline (what live does today, before the migration)"
run -q -v phase=before -f "$T/03_baseline.sql" >/dev/null

echo "→ migration"
run -q -f "$MIG" >/dev/null 2>"$WORK/mig.err" || { cat "$WORK/mig.err" >&2; exit 1; }
echo "→ the same migration applied a second time (must be a clean re-run)"
run -q -f "$MIG" >/dev/null 2>"$WORK/mig2.err" || { cat "$WORK/mig2.err" >&2; echo "re-run failed" >&2; exit 1; }

check() {  # $1 = file, $2 = label, $3 = number of stderr lines this file is EXPECTED to print (the deliberate 42501 refusals in 05)
  local RAW OUT ERRN BAD
  RAW="$(run -t -A -f "$T/$1" 2>"$WORK/stderr" || true)"
  OUT="$(printf '%s\n' "$RAW" | grep -E '^(PASS|FAIL|SUMMARY)' || true)"
  printf '%s\n' "$OUT"
  ERRN="$(grep -c 'ERROR:' "$WORK/stderr" || true)"
  BAD="$(grep -vcE 'created_by_user_id is set once, by the database|^CONTEXT:' "$WORK/stderr" || true)"
  if [ "$ERRN" != "${3:-0}" ] || [ "$BAD" != "0" ]; then echo "unexpected stderr from $1 ($2): $ERRN lines, $BAD unexpected" >&2; cat "$WORK/stderr" >&2; exit 1; fi
  if printf '%s\n' "$OUT" | grep -q '^FAIL'; then echo "FAILED ($2)" >&2; exit 1; fi
  printf '%s\n' "$OUT" | grep -q '^SUMMARY: [0-9]* pass, 0 fail' || { echo "no clean SUMMARY ($2); raw output:" >&2; printf '%s\n' "$RAW" >&2; exit 1; }
}
echo "→ checks (one transaction, always rolled back)"
check 04_checks.sql checks 0
echo "→ direct-insert checks (top-level statements, always rolled back)"
check 05_direct_checks.sql direct 2

LEFT="$(run -t -A -c "select (select count(*) from public.task where title like 'direct %') || '/' || (select count(*) from public.task where created_by_user_id is not null)")"
[ "$LEFT" = "0/0" ] || { echo "the checks left rows or stamps behind: $LEFT" >&2; exit 1; }

if [ -f "$ROLLBACK" ]; then
  echo "→ rollback file, then the baseline again (must equal the first one, pair for pair)"
  run -q -f "$ROLLBACK" >/dev/null 2>"$WORK/rb.err" || { cat "$WORK/rb.err" >&2; echo "rollback failed" >&2; exit 1; }
  GONE="$(run -t -A -c "select (select count(*) from information_schema.columns where table_name='task' and column_name='created_by_user_id') || '/' || (select count(*) from pg_trigger where tgname in ('trg_task_stamp_created_by','trg_task_created_by_immutable')) || '/' || (select count(*) from pg_proc where proname in ('overseer_can_delete_task','task_stamp_created_by','task_created_by_immutable')) || '/' || (select count(*) from pg_policies where policyname='task_comment_overseer_delete_lock') || '/' || (select count(*) from pg_policies where tablename='task' and policyname='task_delete' and qual like '%overseer%')")"
  [ "$GONE" = "0/0/0/0/0" ] || { echo "rollback did not remove everything: $GONE" >&2; exit 1; }
  run -q -v phase=rollback -f "$T/03_baseline.sql" >/dev/null
  DIFF="$(run -t -A -c "select count(*) from proof.attempts a join proof.attempts b on b.label = a.label and b.phase = 'rollback' where a.phase = 'before' and a.result is distinct from b.result")"
  N="$(run -t -A -c "select count(*) from proof.attempts where phase = 'rollback'")"
  [ "$DIFF" = "0" ] && [ "$N" -gt 0 ] || { echo "after the rollback the delete answers differ from the original baseline in $DIFF of $N pairs" >&2; exit 1; }
  echo "rollback restores the old state: object count 0, and $N delete attempts answer exactly as they did before the migration"
  run -q -f "$MIG" >/dev/null 2>"$WORK/mig3.err" || { cat "$WORK/mig3.err" >&2; echo "re-apply after rollback failed" >&2; exit 1; }
  echo "→ checks again after re-applying the migration"
  check 04_checks.sql checks-again 0
  check 05_direct_checks.sql direct-again 2
fi
echo "OK"
