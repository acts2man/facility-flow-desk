-- Rolled-back proof for 20261216072500_placement_company_payment_methods.sql.
-- Run the migration text first in the same call, then this block. It always ends in RAISE EXCEPTION, so nothing persists.
-- Seats: an executive_director (payout seat) and a resident_services_coordinator (not a payout seat).
do $proof$
declare
  v_exec uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  v_rsc  uuid := '2d118e7e-a3c5-43d1-930e-699a13c570e0';
  v_llc1 text; v_llc2 text; r jsonb; v_id uuid; v_fail int := 0; v_out text := '';
begin
  select llc_id into v_llc1 from public.llc order by llc_id limit 1;
  select llc_id into v_llc2 from public.llc order by llc_id offset 1 limit 1;

  -- 1. exec: save, list, duplicate refused, details rule, edit, remove
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  r := public.placement_company_payment_method_save('  All About Seniors ', v_llc1, 'zelle', '916-555-0100', 'text first');
  v_id := (r->>'id')::uuid;
  perform public.placement_company_payment_method_save('all about seniors', v_llc2, 'check');
  r := public.placement_company_payment_methods('ALL ABOUT SENIORS');
  if jsonb_array_length(r) = 2 then v_out := v_out || 'PASS list=2; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL list ' || r::text || '; '; end if;
  begin
    perform public.placement_company_payment_method_save('All About Seniors', v_llc1, 'zelle', 'x');
    v_fail := v_fail + 1; v_out := v_out || 'FAIL duplicate allowed; ';
  exception when sqlstate '22023' then v_out := v_out || 'PASS duplicate refused; '; end;
  begin
    perform public.placement_company_payment_method_save('All About Seniors', v_llc2, 'invoice_link', '  ');
    v_fail := v_fail + 1; v_out := v_out || 'FAIL blank link allowed; ';
  exception when sqlstate '22023' then v_out := v_out || 'PASS details required; '; end;
  perform public.placement_company_payment_method_save('All About Seniors', v_llc1, 'zelle', 'pay@example.com', null, v_id);
  r := public.placement_company_payment_methods('All About Seniors');
  if r @> jsonb_build_array(jsonb_build_object('id', v_id, 'details', 'pay@example.com')) then v_out := v_out || 'PASS edit; ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL edit; '; end if;
  r := public.placement_company_payment_method_remove(v_id);
  if jsonb_array_length(public.placement_company_payment_methods('All About Seniors')) = 1 then v_out := v_out || 'PASS remove (soft); ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL remove; '; end if;

  -- 2. direct table read refused for a signed-in login
  begin
    perform count(*) from public.placement_company_payment_method;
    v_fail := v_fail + 1; v_out := v_out || 'FAIL direct read allowed; ';
  exception when insufficient_privilege then v_out := v_out || 'PASS direct read 42501; '; end;
  reset role;

  -- 3. RSC (not a payout seat): every function refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_rsc, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  begin perform public.placement_company_payment_methods(null); v_fail := v_fail + 1; v_out := v_out || 'FAIL rsc list; ';
  exception when insufficient_privilege then v_out := v_out || 'PASS rsc list 42501; '; end;
  begin perform public.placement_company_payment_method_save('X', v_llc1, 'ach'); v_fail := v_fail + 1; v_out := v_out || 'FAIL rsc save; ';
  exception when insufficient_privilege then v_out := v_out || 'PASS rsc save 42501; '; end;
  begin perform public.placement_company_payment_method_remove(gen_random_uuid()); v_fail := v_fail + 1; v_out := v_out || 'FAIL rsc remove; ';
  exception when insufficient_privilege then v_out := v_out || 'PASS rsc remove 42501; '; end;
  reset role;

  -- 4. anon has no execute
  if has_function_privilege('anon', 'public.placement_company_payment_methods(text)', 'execute') then
    v_fail := v_fail + 1; v_out := v_out || 'FAIL anon execute; ';
  else v_out := v_out || 'PASS anon no execute; '; end if;

  raise exception 'ROLLED BACK: % failed. %', v_fail, v_out;
end $proof$;
