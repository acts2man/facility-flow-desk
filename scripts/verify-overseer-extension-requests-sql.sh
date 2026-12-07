#!/usr/bin/env bash
# Prove 20261207002800_overseer_task_extension_requests on a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-overseer-extension-requests-sql.sh
#
# Order: fixture (live shapes) -> the REAL functions cut out of their migrations -> live-only helpers -> policies -> seed -> the assembled rolled-back proof batch (supabase/tests/overseer_extension_requests/05_live_rollback_proof.template.sql) -> the migration for real, twice.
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

echo "→ the rolled-back proof batch (migration twice, every check as real roles, rollback, re-apply) on the fixture cluster"
BATCH="$WORK/batch.sql"
bash "$T/assemble_proof.sh" "$BATCH" >/dev/null
RAW="$(run -t -A -f "$BATCH" 2>&1 || true)"
printf '%s\n' "$RAW" > "${PROOF_OUT:-$WORK/proof.out}"
OUT="$(printf '%s\n' "$RAW" | grep -E '^(PASS|FAIL|INFO|PR1422 PROOF)' || true)"
printf '%s\n' "$OUT"
printf '%s\n' "$OUT" | grep -q '^PR1422 PROOF: [0-9]* pass, 0 fail' || { echo "proof did not finish clean; raw output:" >&2; printf '%s\n' "$RAW" | head -80 >&2; exit 1; }
if printf '%s\n' "$OUT" | grep -qE '^FAIL'; then echo "FAILED" >&2; exit 1; fi

echo "→ the proof left nothing behind (it always rolls back)"
LEFT="$(run -t -A -c "select coalesce(to_regclass('public.task_extension_request')::text, '-') || '/' || (select count(*) from information_schema.columns where table_name='task' and column_name='original_due_date')")"
[ "$LEFT" = "-/0" ] || { echo "the proof persisted something: $LEFT" >&2; exit 1; }

echo "→ migration (for real, on the throwaway cluster), then again"
run -q -f "$MIG" >/dev/null 2>"$WORK/mig.err" || { cat "$WORK/mig.err" >&2; exit 1; }
run -q -f "$MIG" >/dev/null 2>"$WORK/mig2.err" || { cat "$WORK/mig2.err" >&2; echo "re-run failed" >&2; exit 1; }
echo "OK"
