#!/usr/bin/env bash
# Local proof for 20261224061300_payout_import_2026_batch2.sql on a throwaway PostgreSQL 16 database.
# Needs the dry run's proof_setup.sql (contractor_payment + its live triggers and fixtures). That file
# carries payee names, so it is NOT committed; pass its path as $1.
# Usage: runuser -u postgres -- bash supabase/tests/payout_import_2026/run_proof_batch2.sh /path/to/proof_setup.sql /path/to/extra.sql
# Batch 1 is applied first, so the proof starts from the state live is in now.
set -euo pipefail
SETUP="$1"
EXTRA="$2"   # batch-2 holds + the two vendor-only payees, ids and initials only (not committed)
HERE="$(cd "$(dirname "$0")" && pwd)"
MIG="$HERE/../../migrations/20261224061300_payout_import_2026_batch2.sql"
DB=pi2026_batch2_proof
P="psql -X -q -v ON_ERROR_STOP=1 -d $DB"
dropdb --if-exists $DB; createdb $DB
$P -f "$SETUP" >/dev/null
$P -f "$EXTRA" >/dev/null

STATS="select count(*) rows, coalesce(sum(net_amount),0) total,
  count(*) filter (where covered_timecard_ids is not null) rows_linking_cards,
  (select count(*) from timecard where contractor_payment_id is not null) cards_linked,
  count(*) filter (where notes not like '2026 bank payout import (bank_txn %), split %') off_format_notes
  from contractor_payment;"
RECON="select status, count(*) holds from (
  select h.id, case when exists (select 1 from timecard t where t.id = any(h.timecard_ids) and t.contractor_payment_id is null) then 'still_unpaid'
     when abs((select coalesce(sum(coalesce(cp.gross, cp.net_amount)),0) from contractor_payment cp
               where cp.status <> 'voided' and cp.id in (select t.contractor_payment_id from timecard t where t.id = any(h.timecard_ids)))
              - h.estimated) <= 1 then 'matched' else 'amount_differs' end status
  from payout_import_hold h) s group by 1 order by 1;"

echo "== Before =="; $P -c "$STATS"
echo "== Run 1 =="; $P -f "$MIG" 2>&1
$P -c "$STATS"
$P -c "select payment_type, method, count(*), sum(net_amount) from contractor_payment group by 1,2 order by 1,2;"
$P -c "select llc_id, count(*), sum(net_amount) from contractor_payment group by 1 order by 1;"
echo "-- reconcile emulation (same rule as payout_import_hold_reconcile: linked gross within \$1 of estimate)"
$P -c "$RECON"
echo "-- the 2 batch-2 holds"
$P -c "select left(h.id::text,8) hold, h.estimated, (select sum(cp.gross) from contractor_payment cp where cp.id in (select t.contractor_payment_id from timecard t where t.id=any(h.timecard_ids))) linked_gross
  from payout_import_hold h order by 1;"
echo "-- 1099 side effects in this model"
$P -c "select (select count(*) from staff_llc_ach_enrollment) ach_enrollment_rows, (select count(*) from vendor_flag_calls) auto_flag_calls;"
echo "== Run 2 (must be a no-op) =="; $P -f "$MIG" 2>&1
$P -c "$STATS"

echo "== Guard: a time card already linked =="
dropdb $DB; createdb $DB; $P -f "$SETUP" >/dev/null; $P -f "$EXTRA" >/dev/null
$P -c "insert into contractor_payment(id,staff_id,llc_id,pay_date,method,net_amount,status) values('11111111-1111-4111-8111-111111111111','1a19e582-6834-450a-a33c-3a01a5581353','LLC-0008','2026-08-13','ach',1,'cleared');
       update timecard set contractor_payment_id='11111111-1111-4111-8111-111111111111' where id='bb65991c-bf6f-47fb-a0d6-da774e34a8fc';"
$P -f "$MIG" 2>&1
$P -c "$STATS"

echo "== Guard: a payee missing =="
dropdb $DB; createdb $DB; $P -f "$SETUP" >/dev/null; $P -f "$EXTRA" >/dev/null
$P -c "alter table contractor_payment drop constraint if exists contractor_payment_vendor_id_fkey; delete from vendor where id='6c54ee62-3374-4513-9ce0-f22a3151c32b';"
$P -f "$MIG" 2>&1
$P -c "$STATS"

echo "== Guard: a target row id already exists =="
dropdb $DB; createdb $DB; $P -f "$SETUP" >/dev/null; $P -f "$EXTRA" >/dev/null
$P -c "insert into contractor_payment(id,staff_id,llc_id,pay_date,method,net_amount,status) values(md5('payout_import_2026:020b58bd-091b-4b09-9ad5-a196000cc995:1/1')::uuid,'1a19e582-6834-450a-a33c-3a01a5581353','LLC-0008','2026-08-13','ach',1,'cleared');"
$P -f "$MIG" 2>&1
$P -c "$STATS"

echo "== Rollback: an error inside the block (post-check style) leaves nothing =="
dropdb $DB; createdb $DB; $P -f "$SETUP" >/dev/null; $P -f "$EXTRA" >/dev/null
$P -c "alter table contractor_payment add constraint proof_force_fail check (net_amount <> 2080.00);"
$P -f "$MIG" 2>&1
$P -c "$STATS"
dropdb $DB
echo "== done =="
