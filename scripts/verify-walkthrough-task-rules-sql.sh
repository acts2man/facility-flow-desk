#!/usr/bin/env bash
# Prove 20261212167000_walkthrough_task_rules on a THROWAWAY PostgreSQL cluster, ON TOP OF the #1450 migration. Nothing here touches the live database.
#   bash scripts/verify-walkthrough-task-rules-sql.sh
# Order: #1450 fixture + the REAL functions cut from their migrations -> #1450 migration -> the five functions this PR replaces are fingerprinted ->
# new migration (twice) -> every #1450 check again (the rules must still hold) -> seed -> the new checks (one transaction, ROLLBACK) ->
# the switch-ON flow checks -> rollback file (the five functions must have exactly their old text, new objects gone) -> migration again -> checks again.
# MIGRATION_FILE / BASE_MIGRATION_FILE let scripts/mutate-maintenance-proof-sql.sh feed a deliberately broken copy: the proof MUST then fail.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T1="$REPO/supabase/tests/maintenance_proof"
T="$REPO/supabase/tests/walkthrough_task_rules"
M="$REPO/supabase/migrations"
BASE="${BASE_MIGRATION_FILE:-$M/20261212124700_maintenance_proof_photos.sql}"
MIG="${MIGRATION_FILE:-$M/20261212167000_walkthrough_task_rules.sql}"
RB="$REPO/supabase/rollbacks/20261212167000_rollback_walkthrough_task_rules.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55452}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; PGRUN="runuser -u postgres --"; else PGRUN=""; fi
$PGRUN initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -n "$PGRUN" ] && chown postgres "$WORK/run"
$PGRUN pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
fail=0
load() { python3 -I "$T1/extract_fn.py" "$M/$1" "$2" | run -q -f - >/dev/null || { echo "could not load $2 from $1" >&2; exit 2; }; }

echo "→ #1450 fixture"; run -q -f "$T1/01_fixture.sql" >/dev/null
echo "→ the real functions, cut from their migrations"
for spec in \
  "20261109171449_effective_actor_identity_mapping.sql effective_actor_uuid" \
  "20261203040000_overseer_portal_core.sql overseer__role" "20261203040000_overseer_portal_core.sql overseer__is_leadership" \
  "20261203040000_overseer_portal_core.sql overseer__is_member" "20261203040000_overseer_portal_core.sql overseer__photo_ok" \
  "20261203040000_overseer_portal_core.sql overseer__setting" "20261203040000_overseer_portal_core.sql overseer_can_upload_photo" \
  "20261203040000_overseer_portal_core.sql overseer_can_read_photo" "20261203040000_overseer_portal_core.sql task_walkthrough_item_guard" \
  "20261203040000_overseer_portal_core.sql maintenance_close" "20261203155500_overseer_lock_fail_closed.sql overseer_lock_applies" \
  "20261203120100_overseer_portal_storage_locks.sql overseer_visible_doc_types" "20261203120100_overseer_portal_storage_locks.sql overseer_url_decode" \
  "20261203120100_overseer_portal_storage_locks.sql overseer_can_read_object" "20261203120100_overseer_portal_storage_locks.sql overseer_can_add_object" \
  "20261203120100_overseer_portal_storage_locks.sql overseer_can_change_object"; do
  set -- $spec; load "$1" "$2"
done
run -q -f "$T1/01b_policies_and_helpers.sql" >/dev/null
echo "→ extra fixture + the real helpers the new migration calls (work days, duty rules, overseer homes, repair list)"
run -q -f "$T/00_fixture_extra.sql" >/dev/null
for spec in \
  "20261203040000_overseer_portal_core.sql overseer__is_overseer" "20261203040000_overseer_portal_core.sql overseer__my_homes" \
  "20261203040000_overseer_portal_core.sql overseer__home_ok" "20261203040000_overseer_portal_core.sql overseer__today" \
  "20261203040000_overseer_portal_core.sql overseer__week_start" \
  "20261117180100_recurring_tasks.sql is_work_day" "20261117180100_recurring_tasks.sql add_work_days" \
  "20261207051500_overseer_duty_engine.sql overseer__duty_rule" "20261207051500_overseer_duty_engine.sql overseer__duty_late_days" \
  "20261207051500_overseer_duty_engine.sql overseer__duty_gate" "20261207051500_overseer_duty_engine.sql overseer__duty_gate_key" \
  "20261207222000_walkthrough_task_reassign_and_ask.sql maintenance_repair_list"; do
  set -- $spec; load "$1" "$2"
done
run -q -c "revoke all on function public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid), public.overseer__today(), public.overseer__week_start(date) from public, anon, authenticated" >/dev/null
run -q -c "grant execute on function public.maintenance_repair_list(text) to authenticated" >/dev/null
run -q -f "$T1/02_seed.sql" >/dev/null
echo "→ #1450 migration"; run -q -f "$BASE" >/dev/null 2>"$WORK/b.err" || { cat "$WORK/b.err" >&2; exit 1; }
fp() { run -qAt -c "select p.proname || ' ' || md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('task_walkthrough_item_guard','maintenance_proof_submit','maintenance_proof_review_queue','maintenance_repair_list','resolve_alert_tasks') order by 1"; }
fp > "$WORK/fp_before.txt"; echo "   fingerprinted $(wc -l < "$WORK/fp_before.txt") functions before"

echo "→ this PR's migration"; run -q -f "$MIG" >/dev/null 2>"$WORK/m1.err" || { cat "$WORK/m1.err" >&2; exit 1; }
echo "→ the same migration a second time (must be a clean re-run)"; run -q -f "$MIG" >/dev/null 2>"$WORK/m2.err" || { cat "$WORK/m2.err" >&2; echo "re-run failed" >&2; exit 1; }
fp > "$WORK/fp_after.txt"
if diff -q "$WORK/fp_before.txt" "$WORK/fp_after.txt" >/dev/null; then echo "FAIL  the migration did not change the five functions"; fail=1; else echo "PASS  the five functions changed (as intended)"; fi

echo "→ every #1450 check, again, with this PR's migration applied"
run -q -f "$T1/04_checks.sql" | tee "$WORK/c1450.txt" | grep -E '^ *(FAIL|[0-9]+ \| *[0-9]+)' || true
grep -q '^ *PASS' "$WORK/c1450.txt" || fail=1
if grep -q '^ *FAIL' "$WORK/c1450.txt"; then fail=1; fi
echo "   #1450 checks: $(grep -c '^ *PASS' "$WORK/c1450.txt") pass, $(grep -c '^ *FAIL' "$WORK/c1450.txt" || true) fail"

echo "→ seed for the new checks"; run -q -f "$T/01_seed_local.sql" >/dev/null
echo "→ new checks (switch OFF: the walkthrough task rules are on regardless)"
{ echo "begin;"; cat "$T/02_checks.sql"; echo "reset role;"; echo "select (case when ok then 'PASS' else 'FAIL' end) || '  ' || name || case when ok then '' else '   [' || detail || ']' end as result from public.proof_res order by n;"; echo "rollback;"; } > "$WORK/new1.sql"
run -q -f "$WORK/new1.sql" > "$WORK/new1.txt" || { cat "$WORK/new1.txt"; echo "checks script errored" >&2; exit 1; }
grep -E '^ *(PASS|FAIL)' "$WORK/new1.txt" | grep -v '^ *PASS' || true
echo "   new checks: $(grep -c '^ *PASS' "$WORK/new1.txt") pass, $(grep -c '^ *FAIL' "$WORK/new1.txt" || true) fail"
grep -q '^ *PASS' "$WORK/new1.txt" || fail=1
if grep -q '^ *FAIL' "$WORK/new1.txt"; then fail=1; fi

echo "→ switch-ON flow (alert link, review queue); local cluster only"
{ echo "begin;"; cat "$T/03_checks_switch_on.sql"; echo "reset role;"; echo "select (case when ok then 'PASS' else 'FAIL' end) || '  ' || name || case when ok then '' else '   [' || detail || ']' end as result from public.proof_res order by n;"; echo "rollback;"; } > "$WORK/new2.sql"
run -q -f "$WORK/new2.sql" > "$WORK/new2.txt" || { cat "$WORK/new2.txt"; echo "switch-on checks errored" >&2; exit 1; }
grep -E '^ *(PASS|FAIL)' "$WORK/new2.txt" | grep -v '^ *PASS' || true
echo "   switch-ON checks: $(grep -c '^ *PASS' "$WORK/new2.txt") pass, $(grep -c '^ *FAIL' "$WORK/new2.txt" || true) fail"
grep -q '^ *PASS' "$WORK/new2.txt" || fail=1
if grep -q '^ *FAIL' "$WORK/new2.txt"; then fail=1; fi

echo "→ rollback file"; run -q -f "$RB" >/dev/null 2>"$WORK/rb.err" || { cat "$WORK/rb.err" >&2; exit 1; }
fp > "$WORK/fp_rb.txt"
if diff -u "$WORK/fp_before.txt" "$WORK/fp_rb.txt"; then echo "PASS  after rollback the five functions have exactly their old text"; else echo "FAIL  rollback does not restore the five functions"; fail=1; fi
left="$(run -qAt -c "select count(*) from pg_proc where proname in ('repair_review_url','maintenance_review_scope_ok','walkthrough_task_cancel','walkthrough_task_escalation_sweep','walkthrough_escalation__on')") $(run -qAt -c "select count(*) from public.overseer_rule where key = 'walkthrough_escalation_enabled'")"
if [ "$left" = "0 0" ]; then echo "PASS  rollback leaves no new function and no switch row"; else echo "FAIL  rollback left objects: $left"; fail=1; fi
echo "→ migration again after the rollback, checks again"
run -q -f "$MIG" >/dev/null
{ echo "begin;"; cat "$T/02_checks.sql"; echo "reset role;"; echo "select (case when ok then 'PASS' else 'FAIL' end) || '  ' || name || case when ok then '' else '   [' || detail || ']' end as result from public.proof_res order by n;"; echo "rollback;"; } > "$WORK/new3.sql"
run -q -f "$WORK/new3.sql" > "$WORK/new3.txt"
if grep -q '^ *FAIL' "$WORK/new3.txt"; then echo "FAIL  second run of the new checks"; grep '^ *FAIL' "$WORK/new3.txt"; fail=1; else echo "PASS  second run: $(grep -c '^ *PASS' "$WORK/new3.txt") new checks pass"; fi
[ "$fail" = 0 ] && echo "ALL GOOD" || { echo "FAILURES"; exit 1; }
