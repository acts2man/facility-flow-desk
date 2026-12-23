-- LOCAL variant of 01_rollback_test.sql for the throwaway cluster (fixture ids; creates its own leads).
-- Run by 02_local.sh. Always ends in RAISE EXCEPTION.
create or replace function public.placement_payout_today() returns date language sql stable as $$ select date '2027-02-01' $$;

do $proof$
declare
  v_exec uuid := '00000000-0000-0000-0000-0000000000e1';
  v_lead uuid := '432bea49-e347-473e-9ed3-95f979337849';      -- converted lead, no payout yet
  v_res  uuid := '3c28991c-3716-4ff3-825d-19bbe3749d92';
  v_lead2 uuid := '56d52bb3-95a4-49ca-b613-052773a2bc58';
  v_res2  uuid := 'fae1a5f9-1649-4ce9-900d-4e36f8032ab6';
  v_p uuid; v_p2 uuid; r jsonb; v_bank text; v_line uuid; v_fail int := 0; v_out text := '';
begin
  insert into public.resident (id, first_name, last_name) values (v_res, 'ZZPay', 'One'), (v_res2, 'ZZPay', 'Two');
  insert into public.lead (id, first_name, last_name, status, source, converted_resident_id) values
    (v_lead, 'ZZPay', 'One', 'placed', 'Self', v_res), (v_lead2, 'ZZPay', 'Two', 'placed', 'Self', v_res2);
  -- pure rules
  if public.placement_payout_individual_payee('2026-12-31', 'Mike Her') is null
     and public.placement_payout_individual_payee('2027-01-01', '  cortney HUNLEY ') = 'Cortney Hunley'
     and public.placement_payout_individual_payee('2027-01-02', null) is null
     and public.placement_payout_individual_payee('2027-01-02', 'Someone Else') is null
     and public.placement_payout_needs_agent('2027-01-02', '') and not public.placement_payout_needs_agent('2026-12-31', '')
  then v_out := v_out || 'PASS rules; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL rules; '; end if;
  if public.placement_payee_vendor_id('Cortney Hunley') is not null and public.placement_payee_mechanism('Cortney Hunley') = 'contractor'
  then v_out := v_out || 'PASS Cortney vendor+contractor; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL Cortney vendor; '; end if;

  -- a 2027 record whose lead names Jose: one $500 line to Jose
  insert into public.placement_payout (lead_id, resident_id, move_in_date, status, source_snapshot, using_agent_snapshot,
                                       assigned_agent_snapshot, amount_rule, total_amount)
  values (v_lead, v_res, '2027-01-05', 'active', 'Self', false, 'Jose Aranda', 'no_outside_fee', 500) returning id into v_p;
  perform public.placement_payout_make_lines(v_p);
  if (select count(*) from public.placement_payout_line where payout_id = v_p) = 1
     and exists (select 1 from public.placement_payout_line where payout_id = v_p and payee = 'Jose Aranda' and amount = 500)
  then v_out := v_out || 'PASS 2027 one line $500; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL 2027 line; '; end if;

  -- a 2026 record still splits
  insert into public.placement_payout (lead_id, resident_id, move_in_date, status, source_snapshot, using_agent_snapshot,
                                       assigned_agent_snapshot, amount_rule, total_amount)
  values (v_lead2, v_res2, '2026-12-20', 'active', 'Self', false, 'Jose Aranda', 'no_outside_fee', 500) returning id into v_p2;
  perform public.placement_payout_make_lines(v_p2);
  if (select count(*) from public.placement_payout_line where payout_id = v_p2 and amount = 250) = 2
  then v_out := v_out || 'PASS 2026 split 250/250; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL 2026 split; '; end if;

  -- recheck: a 2027 record with no advisor stays Needs review; naming Cortney makes it one $500 Cortney line
  delete from public.placement_payout_line where payout_id = v_p2;
  update public.placement_payout set move_in_date = '2027-01-06', status = 'needs_review', amount_rule = 'needs_review',
         total_amount = null, assigned_agent_snapshot = null where id = v_p2;
  update public.lead set source = 'Self', using_agent = false, assigned_agent = null where id = v_lead2;
  update public.resident set move_in_date = '2027-01-06' where id = v_res2;  -- payout's move-in must match the resident's
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform set_config('request.jwt.claim.sub', v_exec::text, true);
  set local role authenticated;
  r := public.placement_payout_recheck(v_p2);
  if r->>'status' = 'needs_review' then v_out := v_out || 'PASS no advisor -> needs review; ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL no advisor ' || r::text || '; '; end if;
  reset role;
  update public.lead set assigned_agent = 'Cortney Hunley' where id = v_lead2;
  set local role authenticated;
  r := public.placement_payout_recheck(v_p2);
  reset role;
  if r->>'status' = 'active' and (r->>'total_amount')::numeric = 500
     and (select count(*) from public.placement_payout_line where payout_id = v_p2) = 1
     and exists (select 1 from public.placement_payout_line where payout_id = v_p2 and payee = 'Cortney Hunley' and amount = 500)
  then v_out := v_out || 'PASS recheck -> Cortney $500; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL recheck Cortney ' || r::text || '; '; end if;

  -- pay preview for Cortney's line (dry run): 1099 contractor, ACH, from LLC-0014
  select id into v_line from public.placement_payout_line where payout_id = v_p2;
  set local role authenticated;
  select b->>'id' into v_bank from jsonb_array_elements(public.placement_payout_pay_options()->'banks') b where b->>'llc_id' = 'LLC-0014' and b->>'last_four' = '2327' limit 1;
  r := public.record_placement_payout(p_kind => 'line', p_id => v_line, p_llc_id => 'LLC-0014', p_pay_date => '2027-02-01',
         p_method => 'ach', p_reference => null, p_bank_account_id => v_bank::uuid, p_notes => null, p_dry_run => true);
  reset role;
  if (r->>'ok')::boolean and r->>'payee_name' = 'Cortney Hunley' and r->>'mechanism' = 'contractor'
     and (r->>'amount')::numeric = 500 and r->'writes' ? 'contractor_payment'
  then v_out := v_out || 'PASS Cortney pay preview; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL pay preview ' || r::text || '; '; end if;

  -- the line CHECK still refuses anyone else
  begin
    insert into public.placement_payout_line (payout_id, resident_id, payee, amount) values (v_p, v_res, 'Someone Else', 1);
    v_fail := v_fail + 1; v_out := v_out || 'FAIL other payee allowed; ';
  exception when check_violation then v_out := v_out || 'PASS other payee refused; '; end;

  -- a move-in corrected across 2027-01-01 re-makes the unpaid lines (v_p: 2027 one line to Jose)
  update public.placement_payout set move_in_date = '2026-12-30' where id = v_p;
  if (select count(*) from public.placement_payout_line where payout_id = v_p and amount = 250) = 2
     and (select count(*) from public.placement_payout_line where payout_id = v_p) = 2
  then v_out := v_out || 'PASS 2027->2026 re-split; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL 2027->2026 re-split; '; end if;
  update public.placement_payout set move_in_date = '2027-01-03' where id = v_p;
  if (select count(*) from public.placement_payout_line where payout_id = v_p) = 1
     and exists (select 1 from public.placement_payout_line where payout_id = v_p and payee = 'Jose Aranda' and amount = 500)
  then v_out := v_out || 'PASS 2026->2027 one line; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL 2026->2027 one line; '; end if;
  update public.placement_payout set move_in_date = '2026-12-30', assigned_agent_snapshot = null where id = v_p;
  update public.placement_payout set move_in_date = '2027-01-03' where id = v_p;
  if (select status from public.placement_payout where id = v_p) = 'needs_review'
     and not exists (select 1 from public.placement_payout_line where payout_id = v_p)
  then v_out := v_out || 'PASS 2027 no advisor -> needs review; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL era no advisor; '; end if;

  raise exception 'ROLLED BACK: % failed. %', v_fail, v_out;
end $proof$;
