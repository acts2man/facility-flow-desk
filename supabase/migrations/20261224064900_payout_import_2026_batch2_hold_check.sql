-- Run the payout import hold check once, after batch 2 of the 2026 bank payout import (20261224061300).
-- payout_import_hold_reconcile(false, false) only touches held groups whose time cards ALL have a payment
-- (p_final stays false, so a group still waiting for a later import is left alone). Rolled-back read on live
-- 2026-12-23: 2 groups, estimate $2,240.00 = imported $2,240.00, all 'matched', so no alert is raised.
-- Writes payout_import_hold status/note only. A failure raises a WARNING and never fails the deploy.
do $do$
declare
  v_matched int;
  v_other int;
begin
  select count(*) filter (where new_status = 'matched'), count(*) filter (where new_status <> 'matched')
    into v_matched, v_other
    from public.payout_import_hold_reconcile(false, false);
  raise notice 'payout import hold check: % matched, % other', v_matched, v_other;
exception when others then
  raise warning 'payout import hold check skipped: %', sqlerrm;
end
$do$;
