#!/usr/bin/env bash
# Proof for supabase/migrations/20261210151500_appointment_overseer_tasks.sql on a THROWAWAY PostgreSQL cluster.
# Nothing here touches the live database. It:
#   1. starts an empty cluster,
#   2. loads a small fixture (the real tables and roles this engine reads, with the real committed bodies of every
#      function it depends on cut out of their own migrations, so a change to any of them is tested and not assumed),
#   3. runs supabase/tests/appointment_overseer_tasks/01_live_rolled_back_proof.sql.in with the migration embedded, in one
#      transaction that ALWAYS ends in RAISE EXCEPTION, and reports its PASS / FAIL lines,
#   4. then applies the migration for real TWICE (re-applying must be clean) and applies the rollback.
# usage: runuser -u postgres -- bash scripts/verify-appointment-overseer-tasks-sql.sh      (initdb refuses to run as root)
#        PROOF_OUT=<path> to write the result file somewhere the running user can write
set -uo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
d="$root/supabase/tests/appointment_overseer_tasks"
mig="$root/supabase/migrations/20261210151500_appointment_overseer_tasks.sql"
rb="$root/supabase/rollbacks/20261210151500_rollback_appointment_overseer_tasks.sql"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
[ -x "$PGBIN/initdb" ] || { echo "no initdb at $PGBIN - set PGBIN"; exit 1; }
work="$(mktemp -d)"; data="$work/pg"; sock="$work/sock"; mkdir -p "$sock"
cleanup() { "$PGBIN/pg_ctl" -D "$data" -s -m immediate stop >/dev/null 2>&1; rm -rf "$work"; }
trap cleanup EXIT

echo "== starting a throwaway cluster in $work"
"$PGBIN/initdb" -D "$data" -U postgres --auth=trust >"$work/initdb.log" 2>&1 \
  || { tail -20 "$work/initdb.log"; exit 1; }
"$PGBIN/pg_ctl" -D "$data" -o "-k $sock -h '' -c fsync=off" -l "$work/pg.log" -w start >/dev/null 2>&1 \
  || { tail -20 "$work/pg.log"; exit 1; }
export PGHOST="$sock" PGUSER=postgres PGDATABASE=postgres
psql_q() { psql -v ON_ERROR_STOP=1 -q "$@"; }

echo "== fixture"
psql_q -f "$d/00_local_fixture.sql" || exit 1

echo "== the REAL committed bodies of the functions this engine depends on"
fn() { # fn <migration basename> <public.name>
  python3 -I "$d/extract_fn.py" "$root/supabase/migrations/$1" "$2" \
    || { echo "could not cut $2 out of $1"; exit 1; }
}
{
  fn 20261203155500_overseer_lock_fail_closed.sql            public.overseer_lock_applies
  fn 20261203040000_overseer_portal_core.sql                 public.overseer__my_homes
  fn 20261117180100_recurring_tasks.sql                      public.recurring_task_platform_owner
  fn 20261207002800_overseer_task_extension_requests.sql     public.task_assignee_is_overseer
  fn 20261207002800_overseer_task_extension_requests.sql     public.task_due_date_guard
  fn 20260910044646_20260909120100_insurance_verification_tasks.sql public.task_sync_completed_flag
} > "$work/real_fns.sql" || exit 1
grep -c 'create or replace function' "$work/real_fns.sql" | sed 's/^/   real functions cut from their own migrations: /'
psql_q -f "$work/real_fns.sql" || exit 1
psql_q -f "$d/01c_live_only_functions.sql" || exit 1
psql_q -f "$d/03_task_policies.sql" || exit 1
psql_q -f "$d/02_live_triggers.sql" || exit 1

echo "== the rolled-back proof (the migration runs inside it and is rolled back with everything else)"
bash "$d/assemble.sh" > "$work/proof.sql" || exit 1
grep -q 'create or replace function public.appointment_task_sync' "$work/proof.sql" \
  || { echo "the assembled proof does not contain the migration"; exit 1; }
psql -q -f "$work/proof.sql" > "$work/proof.out" 2>&1
sed 's/^psql:[^ ]* //; s/^ERROR:  //' "$work/proof.out" | grep -E '^(PASS|FAIL|SKIP|SUMMARY|APPOINTMENT)' > "$work/proof.txt"
cat "$work/proof.txt"
if ! grep -q '^SUMMARY' "$work/proof.txt"; then
  echo; echo "the proof did not reach its summary - raw output:"; cat "$work/proof.out"; exit 1
fi
npass="$(grep -c '^PASS' "$work/proof.txt")"; nfail="$(grep -c '^FAIL' "$work/proof.txt")"

echo
echo "== nothing was kept: the proof's transaction rolled back"
left="$(psql -tAc "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname like 'appointment_task%'")"
alerts="$(psql -tAc "select count(*) from public.system_alert")"
echo "   appointment_task* functions still present: $left (want 0); system_alert rows: $alerts (want 0)"
[ "$left" = "0" ] || nfail=$((nfail + 1))

echo
echo "== applying the migration for real, then again (re-applying must be clean)"
psql_q -f "$mig" || { echo "FAIL the migration does not apply"; nfail=$((nfail + 1)); }
psql_q -f "$mig" || { echo "FAIL the migration is not re-appliable"; nfail=$((nfail + 1)); }
sw="$(psql -tAc "select value::text from public.overseer_rule where key='appointment_tasks_enabled'")"
echo "   the switch after two applies: $sw (want false - re-applying never turns it on)"
[ "$sw" = "false" ] || nfail=$((nfail + 1))

echo "== applying the rollback"
psql_q -f "$rb" || { echo "FAIL the rollback does not apply"; nfail=$((nfail + 1)); }
after="$(psql -tAc "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname like 'appointment_task%'")"
trg="$(psql -tAc "select count(*) from pg_trigger where tgname='trg_appointment_overseer_tasks'")"
idx="$(psql -tAc "select count(*) from pg_class where relname='uq_task_appointment_pair_once'")"
row="$(psql -tAc "select count(*) from public.overseer_rule where key='appointment_tasks_enabled'")"
echo "   after the rollback - functions: $after, trigger: $trg, index: $idx, switch row: $row (all want 0)"
[ "$after$trg$idx$row" = "0000" ] || nfail=$((nfail + 1))

echo
echo "================================================================"
echo "RESULT: $npass pass, $nfail fail"
out="${PROOF_OUT:-$d/LOCAL_PROOF_RESULT.txt}"
if { echo "verify-appointment-overseer-tasks-sql.sh on a throwaway PostgreSQL 16 cluster, $(date -u +%Y-%m-%dT%H:%M:%SZ)";
     echo "RESULT: $npass pass, $nfail fail"; echo; cat "$work/proof.txt"; } > "$out" 2>/dev/null; then
  echo "written: $out"
else
  echo "(could not write $out - run with PROOF_OUT=<a writable path>)"
fi
[ "$nfail" = "0" ] || exit 1
