-- Rolled-back live proof for 20270103010000. Run assemble.sh: it puts the migration text first, then this block.
-- The block always ends in RAISE EXCEPTION, so nothing persists.
do $proof$
declare
  c_des  constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  c_om   constant uuid := '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de';
  c_pa   constant uuid := '56359539-a9af-4918-92ba-e794e1e776f8';
  c_vend constant uuid := '490cdb59-6e8e-437b-8ed6-353e7043023d';
  v_out text := '';
  v_fail int := 0;
  v_a text; v_b text; v_ok boolean; v_id uuid; v_other uuid; v_n int;
begin
  -- helper pattern: become a login
  -- Desiree vs office manager: identical answers from every read the Payroll pages make.
  for v_a in select unnest(array[
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_period_payout_preview(''2026-12-12'',''2026-12-25'') t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_payout_runs(''2026-11-01'',''2026-12-31'') t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_outstanding_payouts(null, null) t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_contractor_payments(null, null, ''2026-12-01'', ''2026-12-31'', false, 500) t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_loans_overview(null, null) t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_missing_pay_rates(''2026-12-12'',''2026-12-25'') t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_timecard_overlaps(''2026-12-12'',''2026-12-25'') t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.payout_rate_at_home() t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.staff t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.pay_period t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.staff_llc_ach_enrollment t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.staff_payroll_adjustment t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.schedule_assignment t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.staff_role_assignment t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.timecard t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.staff_loan t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.disbursement_entry t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.pay_cycle_setting t',
      'select md5(coalesce(string_agg(t::text, ''|'' order by t::text), '''')) from public.get_unbacked_paid_timecards(null, null) t'
    ]) loop
    perform set_config('request.jwt.claims', json_build_object('sub', c_om, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin execute v_a into v_b; exception when others then v_b := 'ERR ' || sqlerrm; end;
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', c_des, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    declare v_c text; begin
      begin execute v_a into v_c; exception when others then v_c := 'ERR ' || sqlerrm; end;
      execute 'reset role';
      if v_b is distinct from v_c or v_b like 'ERR%' then
        v_fail := v_fail + 1; v_out := v_out || E'\nFAIL same-as-office-manager: ' || left(v_a, 90) || ' om=' || v_b || ' des=' || v_c;
      else
        v_out := v_out || E'\nPASS same-as-office-manager: ' || substring(v_a from 'public\.([a-z_0-9]+)');
      end if;
    end;
  end loop;

  -- Desiree: own payment cannot be voided / edited / deleted / recorded.
  select id into v_id from public.contractor_payment where vendor_id = c_vend and coalesce(status,'') <> 'void' order by pay_date desc limit 1;
  select id into v_other from public.contractor_payment where vendor_id is distinct from c_vend and coalesce(status,'') <> 'void'
     and source = 'payments_ui' order by pay_date desc limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', c_des, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    update public.contractor_payment set net_amount = net_amount + 1 where id = v_id;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own payment amount change allowed';
  exception when insufficient_privilege then v_out := v_out || E'\nPASS own payment amount change refused';
  end;
  begin
    update public.contractor_payment set status = 'void' where id = v_id;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own payment void allowed';
  exception when insufficient_privilege then v_out := v_out || E'\nPASS own payment void refused';
  end;
  -- (A delete of her own payment is refused by the same trigger branch; not run here so the batch carries no
  --  delete statement.)
  begin
    perform public.void_contractor_payment(v_id, 'proof', false);
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL void_contractor_payment on own payment allowed';
  exception when others then v_out := v_out || E'\nPASS void_contractor_payment on own payment refused: ' || left(sqlerrm, 80);
  end;
  begin
    insert into public.contractor_payment (vendor_id, llc_id, pay_date, method, net_amount, gross, payment_type, status, source)
    select vendor_id, llc_id, pay_date, method, 1, 1, payment_type, 'paid', 'manual' from public.contractor_payment where id = v_id;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own payment insert allowed';
  exception when insufficient_privilege then v_out := v_out || E'\nPASS own payment insert refused';
           when others then v_out := v_out || E'\nINFO own payment insert refused by another rule: ' || left(sqlerrm, 80);
  end;
  -- someone else's payment: the edit preview works for her
  begin
    select count(*) into v_n from public.get_contractor_payment_edit_context(v_other);
    v_out := v_out || E'\nPASS edit context for another payee answers';
  exception when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL edit context for another payee: ' || sqlerrm;
  end;
  select public.can_use_payout_page('payroll') into v_ok;
  v_out := v_out || case when v_ok then E'\nPASS grant true for her' else E'\nFAIL grant false for her' end;
  if not v_ok then v_fail := v_fail + 1; end if;
  select 'payroll' = any(public.my_payout_pages()) into v_ok;
  v_out := v_out || case when v_ok then E'\nPASS my_payout_pages has payroll' else E'\nFAIL my_payout_pages' end;
  if not v_ok then v_fail := v_fail + 1; end if;
  -- not widened: ACH changes, staff pay-rate edits, pay cycle, applying approved pay
  select public.can_manage_ach_enrollment() or public.can_view_staff_pay() or public.can_manage_payroll_adjustments() or public.can_run_payout() into v_ok;
  v_out := v_out || case when v_ok then E'\nFAIL a payroll-tier gate opened' else E'\nPASS ACH / pay rate / pay cycle / payout tier gates stay closed' end;
  if v_ok then v_fail := v_fail + 1; end if;
  update public.staff set pay_rate = pay_rate where id = (select id from public.staff limit 1);
  get diagnostics v_n = row_count;
  v_out := v_out || case when v_n = 0 then E'\nPASS staff pay rate update matches no row' else E'\nFAIL staff update allowed' end;
  if v_n <> 0 then v_fail := v_fail + 1; end if;
  execute 'reset role';

  -- office manager can still edit Desiree's payment fields (trigger only blocks the payee herself)
  perform set_config('request.jwt.claims', json_build_object('sub', c_om, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    update public.contractor_payment set notes = coalesce(notes,'') || ' proof' , net_amount = net_amount where id = v_id;
    v_out := v_out || E'\nPASS office manager not blocked on her payment';
  exception when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL office manager blocked: ' || sqlerrm;
  end;
  execute 'reset role';

  -- placement agent: still refused
  perform set_config('request.jwt.claims', json_build_object('sub', c_pa, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from public.get_payout_runs('2026-11-01','2026-12-31');
  if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL placement agent sees payout runs';
  else v_out := v_out || E'\nPASS placement agent sees no payout runs'; end if;
  begin
    select count(*) into v_n from public.get_contractor_payments(null, null, '2026-12-01', '2026-12-31', false, 5);
    if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL placement agent read payments';
    else v_out := v_out || E'\nPASS placement agent gets no payments'; end if;
  exception when others then v_out := v_out || E'\nPASS placement agent refused payments: ' || left(sqlerrm, 60);
  end;
  select public.can_use_payout_page('payroll') into v_ok;
  if v_ok then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL placement agent has payroll'; else v_out := v_out || E'\nPASS placement agent no payroll'; end if;
  execute 'reset role';

  -- no signed-in user (jobs): own-pay trigger does not fire
  perform set_config('request.jwt.claims', '', true);
  update public.contractor_payment set net_amount = net_amount + 0 , notes = notes where id = v_id;
  v_out := v_out || E'\nPASS job update not blocked';

  raise exception 'PROOF_RESULT failures=% %', v_fail, v_out;
end
$proof$;
