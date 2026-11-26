-- Live proof (run on live; ends in RAISE EXCEPTION so nothing persists).
-- Paste the migration first inside the same transaction, then this block.
-- begin; <migration>; <this DO block>; rollback;
do $$
declare
  v text; n bigint; pass int := 0; fail int := 0; out text := '';
begin
  -- anon: every one of the seven is refused
  set local role anon;
  foreach v in array array['accounting_corrections_weekly','legacy_import_drift_check','v_active_resident_holds','v_delivery_queue','v_insurance_verification_targets','v_payout_summary','v_task_metrics'] loop
    begin
      execute format('select count(*) from public.%I', v) into n;
      fail := fail + 1; out := out || 'FAIL anon read ' || v || '; ';
    exception when insufficient_privilege then pass := pass + 1; end;
  end loop;
  begin
    execute 'update public.legacy_import_drift_check set total = total where false';
    fail := fail + 1; out := out || 'FAIL anon update drift view; ';
  exception when insufficient_privilege then pass := pass + 1; end;
  begin
    execute 'delete from public.legacy_import_drift_check where false';
    fail := fail + 1; out := out || 'FAIL anon delete drift view; ';
  exception when insufficient_privilege then pass := pass + 1; end;
  reset role;

  -- authenticated: write refused, read still allowed
  set local role authenticated;
  foreach v in array array['legacy_import_drift_check','billing_profile_operational','v_invoice_remittance_state','v_task_metrics'] loop
    begin
      execute format('delete from public.%I where false', v);
      fail := fail + 1; out := out || 'FAIL auth delete ' || v || '; ';
    exception when insufficient_privilege then pass := pass + 1; end;
  end loop;
  begin
    execute 'update public.billing_profile_operational set status = status where false';
    fail := fail + 1; out := out || 'FAIL auth update billing_profile_operational; ';
  exception when insufficient_privilege then pass := pass + 1; end;
  reset role;
  raise exception 'RESULT pass=% fail=% %', pass, fail, out;
end $$;
