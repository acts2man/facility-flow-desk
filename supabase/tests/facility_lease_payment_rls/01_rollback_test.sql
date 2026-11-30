-- facility_lease_payment RLS proof. Run as ONE batch: <migration 20261130235900_*.sql>; <this DO block>.
-- The block always ends in RAISE EXCEPTION, so nothing persists (the exception text is the report).
-- Every seat is a throwaway login (auth user + active profile + functional_assignment, all rolled back), SIM not REAL, so no live
-- person's account is touched. Each acts through request.jwt.claims (own auth.uid()) with role authenticated.
do $t$
declare
  v_pass int := 0; v_fail int := 0; v_rep text := '';
  seat text; v_uid uuid; v_email text; v_lease uuid; v_row uuid; v_row2 uuid; n int; ok boolean; st text;
  uids jsonb := '{}';
  seats text[] := array['executive_director','app_manager','office_manager','accounting_manager','compliance_manager','placement_agent','none'];
  allowed jsonb := '{"executive_director":true,"app_manager":true,"office_manager":true,"accounting_manager":false,"compliance_manager":false,"placement_agent":false,"none":false}';
begin
  -- structure
  if exists (select 1 from pg_policies where schemaname='public' and tablename='facility_lease_payment' and (qual='true' or with_check='true'))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL open policy left;'; else v_pass:=v_pass+1; end if;
  select count(*) into n from pg_policies where schemaname='public' and tablename='facility_lease_payment';
  if n = 4 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL policy count '||n||';'; end if;
  if (select relrowsecurity from pg_class where oid='public.facility_lease_payment'::regclass) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL rls off;'; end if;
  if exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p where has_table_privilege('anon','public.facility_lease_payment',p))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon privilege;'; else v_pass:=v_pass+1; end if;
  if exists (select 1 from unnest(array['TRUNCATE','REFERENCES','TRIGGER']) p where has_table_privilege('authenticated','public.facility_lease_payment',p))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL authenticated extra privilege;'; else v_pass:=v_pass+1; end if;

  -- fixtures (as table owner): one lease, two seeded installments
  select id into v_lease from public.facility_lease limit 1;
  if v_lease is null then raise exception 'no facility_lease row to hang a test installment on'; end if;
  insert into public.facility_lease_payment (lease_id, installment_number, amount) values (v_lease, 901, 1.00) returning id into v_row;
  insert into public.facility_lease_payment (lease_id, installment_number, amount) values (v_lease, 902, 2.00) returning id into v_row2;

  foreach seat in array seats loop
    v_uid := gen_random_uuid(); v_email := 'zz-proof-'||seat||'@example.invalid';
    insert into auth.users (id, instance_id, aud, role, email) values (v_uid,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',v_email);
    update user_profile set is_active = true where id = v_uid;
    if seat <> 'none' then insert into functional_assignment (user_email, assigned_role) values (v_email, seat); end if;
    uids := uids || jsonb_build_object(seat, v_uid);
  end loop;

  foreach seat in array seats loop
    ok := (allowed->>seat)::boolean;
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);

    -- READ
    select count(*) into n from public.facility_lease_payment where id in (v_row, v_row2);
    if (ok and n = 2) or (not ok and n = 0) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL read %s saw %s;',seat,n); end if;

    -- INSERT
    begin
      insert into public.facility_lease_payment (lease_id, installment_number, amount) values (v_lease, 903, 3.00);
      if ok then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL insert allowed for %s;',seat); end if;
    exception when others then
      get stacked diagnostics st = returned_sqlstate;
      if (not ok) and st = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL insert %s sqlstate %s;',seat,st); end if;
    end;

    -- UPDATE
    update public.facility_lease_payment set amount = 10.00 where id = v_row;
    get diagnostics n = row_count;
    if (ok and n = 1) or (not ok and n = 0) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL update %s rows %s;',seat,n); end if;

    -- UPDATE that would move a row out of the gate is not possible (check = same gate); DELETE:
    delete from public.facility_lease_payment where id = v_row2;
    get diagnostics n = row_count;
    if (ok and n = 1) or (not ok and n = 0) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL delete %s rows %s;',seat,n); end if;

    perform set_config('role','postgres',true);
    -- put the deleted fixture back (as owner) so the next seat sees two rows again
    insert into public.facility_lease_payment (id, lease_id, installment_number, amount) values (v_row2, v_lease, 902, 2.00) on conflict (id) do nothing;
    update public.facility_lease_payment set amount = 1.00 where id = v_row;
  end loop;

  -- anon cannot even reach the table
  perform set_config('role','anon',true);
  begin
    perform 1 from public.facility_lease_payment limit 1;
    v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon select allowed;';
  exception when insufficient_privilege then v_pass:=v_pass+1; end;
  perform set_config('role','postgres',true);

  raise exception E'facility_lease_payment proof: % PASS, % FAIL.%\n(rolled back; nothing persisted)', v_pass, v_fail, case when v_rep='' then ' none failed' else v_rep end;
end
$t$;
