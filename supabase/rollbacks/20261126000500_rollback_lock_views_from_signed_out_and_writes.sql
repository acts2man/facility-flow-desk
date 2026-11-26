-- Rollback for 20261126000500. This RESTORES the exposure (signed-out read on
-- seven views, and write privileges on nine). Use only if a screen breaks, then
-- fix the screen and lock again. Not run automatically.
do $$
declare v text;
begin
  foreach v in array array['accounting_corrections_weekly','legacy_import_drift_check','v_active_resident_holds','v_delivery_queue','v_insurance_verification_targets','v_payout_summary','v_task_metrics'] loop
    execute format('grant select on public.%I to anon', v);
  end loop;
end $$;
-- Write privileges are deliberately NOT restored here: nothing in src/ writes to these views.
