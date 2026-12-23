#!/usr/bin/env bash
# Prove 20261218142500_payout_import_hold on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   runuser -u postgres -- bash scripts/verify-payout-import-hold-sql.sh   (PostgreSQL refuses to run as root)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/payout_import_hold"
MIG="$REPO/supabase/migrations/20261218142500_payout_import_hold.sql"
RB="$REPO/supabase/rollbacks/20261218142500_rollback_payout_import_hold.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55533}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -X -d t "$@"; }
q() { run -tA -c "$1"; }
out="$WORK/out.txt"; : > "$out"
say() { if [ "$1" = "$2" ]; then echo "PASS: $3 ($1)"; else echo "FAIL: $3 (got $1, want $2)"; fi | tee -a "$out"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -q -f "$T/00_fixture.sql" >/dev/null
# Before: the live function (from the rollback file, minus its drops) raises 3 alerts.
sed '/^drop /d' "$RB" | run -q >/dev/null
q "select count(*) from public.check_unbacked_paid_timecards(false)" >/dev/null
say "$(q "select count(*) from system_alert where alert_type='paid_without_payment_record' and resolved_at is null")" 3 "before: 3 open alerts"
run -q -f "$MIG" >/dev/null
say "$(q "select count(*) from payout_import_hold where status='awaiting_import'")" 3 "seed: 3 groups held"
say "$(q "select sum(timecard_count) from payout_import_hold")" 6 "seed: 6 timecards held"
say "$(q "select count(*) from system_alert where alert_type='paid_without_payment_record' and resolved_at is null")" 0 "migration resolves the 3 alerts"
say "$(q "select count(*) from public.check_unbacked_paid_timecards(false)")" 0 "check: held timecards are not reported"
say "$(q "select count(*) from system_alert where alert_type='paid_without_payment_record' and resolved_at is null")" 0 "check: no alert reopened"
# A new unbacked timecard outside the hold still alerts.
q "insert into timecard (staff_id, facility_id, work_date, status, pay_days) values ('00000000-0000-0000-0000-00000000c001','00000000-0000-0000-0000-00000000f001','2026-12-01','paid',1)" >/dev/null
say "$(q "select count(*) from public.check_unbacked_paid_timecards(false)")" 1 "check: a new unbacked timecard still alerts"
# Import: Ann exact ($300), Bob differs ($250), Cy not imported.
q "insert into contractor_payment (id, gross, status) values ('00000000-0000-0000-0000-00000000aa01', 300, 'paid'), ('00000000-0000-0000-0000-00000000aa02', 250, 'paid')" >/dev/null
q "update timecard set contractor_payment_id='00000000-0000-0000-0000-00000000aa01' where staff_id='00000000-0000-0000-0000-00000000c001' and work_date<'2026-07-01'" >/dev/null
q "update timecard set contractor_payment_id='00000000-0000-0000-0000-00000000aa02' where staff_id='00000000-0000-0000-0000-00000000c002'" >/dev/null
say "$(q "select string_agg(new_status, ',' order by staff_id) from payout_import_hold_reconcile(true)")" "matched,amount_differs" "reconcile dry run: Ann matched, Bob differs, Cy waits"
say "$(q "select count(*) from payout_import_hold where status<>'awaiting_import'")" 0 "dry run writes nothing"
q "select count(*) from payout_import_hold_reconcile(false)" >/dev/null
say "$(q "select count(*) from system_alert where alert_type='payout_import_discrepancy' and resolved_at is null")" 1 "real run: one discrepancy alert (Bob)"
say "$(q "select status from payout_import_hold where staff_id='00000000-0000-0000-0000-00000000c003'")" awaiting_import "Cy still waiting before the final run"
q "select count(*) from payout_import_hold_reconcile(false, true)" >/dev/null
say "$(q "select status from payout_import_hold where staff_id='00000000-0000-0000-0000-00000000c003'")" still_unpaid "final run: Cy still unpaid"
say "$(q "select count(*) from system_alert where alert_type='payout_import_discrepancy' and resolved_at is null")" 2 "final run: two discrepancy alerts"
q "select count(*) from payout_import_hold_reconcile(false, true)" >/dev/null
say "$(q "select count(*) from system_alert where alert_type='payout_import_discrepancy'")" 2 "re-running adds no duplicates"
# Access.
say "$(run -tA -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2',false); select payout_import_hold_reconcile(true);" 2>&1 | grep -c 'Not authorized')" 1 "a non-payroll login cannot run the reconcile"
q "grant select on all tables in schema public to authenticated" >/dev/null
q "revoke all on public.payout_import_hold from authenticated; grant select on public.payout_import_hold to authenticated" >/dev/null
say "$(run -tA -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2',false); select count(*) from payout_import_hold;" | tail -1)" 0 "a non-payroll login reads no hold rows"
say "$(run -tA -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2',false); insert into payout_import_hold (staff_id, llc_id, period_start, timecard_ids, timecard_count) values (gen_random_uuid(),'x','2026-01-01','{}',0);" 2>&1 | grep -c 'permission denied')" 1 "no signed-in login can write the hold"
say "$(q "select has_function_privilege('anon','public.payout_import_hold_reconcile(boolean,boolean)','execute')")" f "anon cannot run the reconcile"
run -q -f "$MIG" >/dev/null
say "$(q "select count(*) from payout_import_hold")" 3 "re-applying the migration adds nothing"
run -q -f "$RB" >/dev/null
say "$(q "select count(*) from pg_class where relname='payout_import_hold'")" 0 "rollback removes the table"
! grep -q FAIL "$out" || { echo "FAIL found"; exit 1; }
echo "ALL PROOFS PASSED ($(grep -c PASS "$out") checks)"
