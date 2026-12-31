-- Rolled-back live proof for 20270103010000. Run assemble.sh: it puts the migration text first, then this block.
-- The block always ends in RAISE EXCEPTION, so nothing persists.
do $proof$
declare
  c_des  constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  c_om   constant uuid := '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de';
  c_pa   constant uuid := '56359539-a9af-4918-92ba-e794e1e776f8';
  c_vend constant uuid := '490cdb59-6e8e-437b-8ed6-353e7043023d';
  c_bk   constant uuid := '2d118e7e-a3c5-43d1-930e-699a13c570e0';
  v_cr uuid; v_vo uuid; v_adj uuid; v_newv uuid;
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

  -- Review fixes: Check Register, name-matched vendor, void <-> cleared, unguarded columns, adjustments, pay periods,
  -- time cards, and a backup accountant.
  select id into v_cr from public.check_register where vendor_id = c_vend and coalesce(status,'') not in ('void','voided')
   order by check_date desc limit 1;
  select id into v_vo from public.contractor_payment where vendor_id = c_vend and status = 'voided' limit 1;
  select id into v_adj from public.staff_payroll_adjustment where applied = false limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', c_des, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  if v_cr is not null then
    begin
      update public.check_register set amount = amount + 1 where id = v_cr;
      v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own check amount change allowed';
    exception when insufficient_privilege then v_out := v_out || E'\nPASS own check amount change refused';
    when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL(other error) own check amount change refused: ' || left(sqlerrm, 120);
    end;
    begin
      update public.check_register set matched_at = matched_at where id = v_cr;
      v_out := v_out || E'\nPASS own check bank-match field still writable';
    exception when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own check match refused: ' || sqlerrm;
    end;
  else
    v_out := v_out || E'\nINFO no live check to her';
  end if;
  begin
    insert into public.check_register (check_number, llc_id, vendor_id, amount, check_date, status, check_type, method)
    select 'PROOF1', llc_id, c_vend, 5, check_date, 'outstanding', 'payment', method from public.check_register where llc_id is not null limit 1;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL check to her own vendor allowed';
  exception when insufficient_privilege then v_out := v_out || E'\nPASS check to her own vendor refused';
    when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL(other error) check to her own vendor refused: ' || left(sqlerrm, 120);
  end;
  begin
    insert into public.vendor (name, display_name) values ('desiree  MORALES ', 'x') returning id into v_newv;
    insert into public.check_register (check_number, llc_id, vendor_id, amount, check_date, status, check_type, method)
    select 'PROOF2', llc_id, v_newv, 5, check_date, 'outstanding', 'payment', method from public.check_register where llc_id is not null limit 1;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL check to a new vendor in her name allowed';
  exception when insufficient_privilege then v_out := v_out || E'\nPASS check to a new vendor in her name refused';
    when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL(other error) check to a new vendor in her name refused: ' || left(sqlerrm, 120);
  end;
  if v_vo is not null then
    begin
      update public.contractor_payment set status = 'cleared' where id = v_vo;
      v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own voided payment restored';
    exception when insufficient_privilege then v_out := v_out || E'\nPASS own voided payment cannot be restored';
    when others then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL(other error) own voided payment cannot be restored: ' || left(sqlerrm, 120);
    end;
  end if;
  begin
    update public.contractor_payment set notes = coalesce(notes,'') || 'x' where id = v_id;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL own payment notes change allowed';
  exception when insufficient_privilege then v_out := v_out || E'\nPASS own payment notes change refused';
  end;
  begin
    insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, llc_id, applied)
    select staff_id, period_start, period_end, adjustment_type, 1, llc_id, true from public.staff_payroll_adjustment limit 1;
    v_fail := v_fail + 1; v_out := v_out || E'\nFAIL adjustment insert allowed';
  exception when others then v_out := v_out || E'\nPASS adjustment insert refused';
  end;
  if v_adj is not null then
    begin
      update public.staff_payroll_adjustment set amount = amount + 1 where id = v_adj;
      get diagnostics v_n = row_count;
      if v_n = 0 then v_out := v_out || E'\nPASS adjustment amount change matches no row';
      else v_fail := v_fail + 1; v_out := v_out || E'\nFAIL adjustment amount change allowed'; end if;
    exception when insufficient_privilege then v_out := v_out || E'\nPASS adjustment amount change refused';
    end;
  end if;
  update public.pay_period set pay_date = pay_date where id = (select id from public.pay_period limit 1);
  get diagnostics v_n = row_count;
  if v_n = 0 then v_out := v_out || E'\nPASS pay period update matches no row';
  else v_fail := v_fail + 1; v_out := v_out || E'\nFAIL pay period update allowed'; end if;
  update public.timecard set notes = notes where id = (select id from public.timecard limit 1);
  get diagnostics v_n = row_count;
  if v_n = 0 then v_out := v_out || E'\nPASS time card update matches no row';
  else v_fail := v_fail + 1; v_out := v_out || E'\nFAIL time card update allowed'; end if;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', c_bk, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select public.can_use_payout_page('payroll') or public.payroll_full_grant_holder() into v_ok;
  if v_ok then v_fail := v_fail + 1; v_out := v_out || E'\nFAIL backup accountant got the grant';
  else v_out := v_out || E'\nPASS backup accountant has no grant'; end if;
  select count(*) into v_n from public.staff_llc_ach_enrollment;
  v_out := v_out || E'\nINFO backup accountant ACH rows visible: ' || v_n;
  execute 'reset role';

  raise exception 'PROOF_RESULT failures=% %', v_fail, v_out;
end
$proof$;
