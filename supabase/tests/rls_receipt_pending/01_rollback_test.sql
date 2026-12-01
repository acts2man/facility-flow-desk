-- Run as ONE batch: BEGIN; <migration>; <this block>; ROLLBACK. Always ends in RAISE EXCEPTION, so nothing persists.
-- Live run 2026-11-25: pass=26 fail=0 (no home_admin login exists, so that seat was skipped).
do $t$
declare v_pass int:=0; v_fail int:=0; v_rep text:=''; v_n bigint; v_tot bigint; v_uid uuid; seat text; tok text; apptok text; res jsonb; st text; fac uuid; llc text;
begin
  select count(*) into v_tot from public.receipt_pending;
  select submission_token, llc_id into tok, llc from public.receipt_pending where status='pending' limit 1;
  select submission_token into apptok from public.receipt_pending where status='approved' limit 1;
  select id into fac from public.facility where llc_id = llc limit 1;
  foreach seat in array array['accounting_manager','executive_director','caregiver','home_director','placement_agent','home_admin'] loop
    select up.id into v_uid from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email) where up.is_active and normalize_role(fa.assigned_role)=seat limit 1;
    if v_uid is null then v_rep:=v_rep||' NOSEAT '||seat||';'; continue; end if;
    perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    select count(*) into v_n from public.receipt_pending;
    if seat in ('accounting_manager','executive_director') then
      if v_n=v_tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s table read %s/%s;',seat,v_n,v_tot); end if;
    else
      if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s sees table rows %s;',seat,v_n); end if;
    end if;
    res := public.receipt_submission_get(tok);
    if res is not null and (res->>'amount') is not null then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL '||seat||' get by token;'; end if;
    if public.receipt_submission_get('not-a-real-token-123456') is null then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL '||seat||' bad token returned data;'; end if;
    begin delete from public.receipt_pending; v_fail:=v_fail+1; v_rep:=v_rep||' FAIL '||seat||' delete allowed;'; exception when insufficient_privilege then v_pass:=v_pass+1; end;
    perform set_config('role','postgres',true);
  end loop;
  select up.id into v_uid from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email) where up.is_active and normalize_role(fa.assigned_role)='caregiver' limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
  perform set_config('role','authenticated',true);
  perform public.receipt_submission_submit(tok,'https://example.invalid/r1.jpg','["https://example.invalid/r1.jpg"]'::jsonb,'6100',fac,'test note',null);
  begin perform public.receipt_submission_submit(apptok,'u','["u"]'::jsonb,'6100',null,'x',null); v_fail:=v_fail+1; v_rep:=v_rep||' FAIL approved row overwritten;'; exception when sqlstate '22023' then v_pass:=v_pass+1; end;
  begin perform public.receipt_submission_submit('bad-token-bad-token-1','u','["u"]'::jsonb,'6100',null,'x',null); v_fail:=v_fail+1; v_rep:=v_rep||' FAIL bad token submit;'; exception when sqlstate '22023' then v_pass:=v_pass+1; end;
  begin perform public.receipt_submission_submit(tok,'u','["u"]'::jsonb,'6100','00000000-0000-0000-0000-000000000000'::uuid,'x',null); v_fail:=v_fail+1; v_rep:=v_rep||' FAIL foreign home accepted;'; exception when sqlstate '22023' then v_pass:=v_pass+1; end;
  perform set_config('role','postgres',true);
  select status into st from public.receipt_pending where submission_token=tok;
  if st='submitted' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL status after submit;'; end if;
  perform set_config('role','anon',true);
  begin perform public.receipt_submission_get(tok); v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon get;'; exception when insufficient_privilege then v_pass:=v_pass+1; end;
  begin perform 1 from public.receipt_pending limit 1; v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon table;'; exception when insufficient_privilege then v_pass:=v_pass+1; end;
  perform set_config('role','postgres',true);
  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_rep;
end $t$;
