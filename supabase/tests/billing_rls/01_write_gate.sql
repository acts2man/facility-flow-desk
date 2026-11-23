-- Writes to billing_profile / accounting_invoice / payer_alias are gated; reads are not. One case per seat the audit
-- named, plus the inactive and no-role shapes, plus anon, plus service_role.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck7(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.ck7(boolean, text) to anon, authenticated, service_role;

-- Can this seat write each table? Each attempt is made FOR REAL and then undone inside its own subtransaction, by
-- raising a sentinel the block catches. So a reported WROTE means the write was genuinely permitted, and the fixture
-- rows are left exactly as they were - which the assertion after section 3 checks.
create or replace function pg_temp.try_writes(p_uid uuid) returns text language plpgsql as $$
declare v_out text := ''; t text; v_msg text; v_n int;
begin
  perform set_config('test.uid', coalesce(p_uid::text, ''), true);
  foreach t in array array['billing_profile','accounting_invoice','payer_alias'] loop
    begin
      case t
        when 'billing_profile' then
          update public.billing_profile set rate_amount = 1 where id = 'bbbbbbbb-0000-0000-0000-000000000001';
        when 'accounting_invoice' then
          update public.accounting_invoice set balance = 0 where id = 'aaaaaaaa-0000-0000-0000-000000000001';
        else
          update public.payer_alias set active = false where id = 'cccccccc-0000-0000-0000-000000000001';
      end case;
      get diagnostics v_n = row_count;
      -- Undo it: the sentinel rolls this subtransaction back, so a permitted write leaves nothing behind.
      raise exception 'UNDO:%', v_n;
    exception when others then
      get stacked diagnostics v_msg = message_text;
      if v_msg like 'UNDO:%' then
        v_out := v_out || t || case when substring(v_msg from 6) = '0' then '=blocked ' else '=WROTE ' end;
      else
        v_out := v_out || t || '=refused ';
      end if;
    end;
  end loop;
  return btrim(v_out);
end $$;
grant execute on function pg_temp.try_writes(uuid) to authenticated;

-- 1. Reads are UNCHANGED for every signed-in seat -------------------------------------------------------------------
set role authenticated;
do $$
declare r record; v_n int;
begin
  for r in select id, email from public.user_profile where is_active order by email loop
    perform set_config('test.uid', r.id::text, true);
    select count(*) into v_n from public.billing_profile;
    if v_n <> 1 then raise exception 'FAIL % cannot read billing_profile any more (%)', r.email, v_n; end if;
    select count(*) into v_n from public.accounting_invoice;
    if v_n <> 1 then raise exception 'FAIL % cannot read accounting_invoice any more', r.email; end if;
    select count(*) into v_n from public.payer_alias;
    if v_n <> 1 then raise exception 'FAIL % cannot read payer_alias any more', r.email; end if;
  end loop;
  perform pg_temp.ck7(true, 'every active signed-in seat still reads all three tables - reads are untouched');
end $$;

-- 2. The seats the app lets reach a billing page may still WRITE ------------------------------------------------------
do $$
declare r record; v text;
begin
  for r in select * from (values
      ('00000000-0000-0000-0000-000000000001'::uuid, 'executive_director'),
      ('00000000-0000-0000-0000-000000000002'::uuid, 'office_manager'),
      ('00000000-0000-0000-0000-000000000003'::uuid, 'compliance_manager (unrestricted nav)'),
      ('00000000-0000-0000-0000-000000000004'::uuid, 'app_manager'),
      ('00000000-0000-0000-0000-000000000005'::uuid, 'accounting_manager'),
      ('00000000-0000-0000-0000-000000000006'::uuid, 'resident_services_coordinator'),
      ('00000000-0000-0000-0000-000000000007'::uuid, 'placement_agent (reaches /residents/:id)'),
      ('00000000-0000-0000-0000-000000000012'::uuid, 'a platform administrator'),
      ('00000000-0000-0000-0000-000000000013'::uuid, 'the accounting department'),
      ('00000000-0000-0000-0000-000000000014'::uuid, 'a current finance_access_grant')) t(uid, who)
  loop
    perform set_config('test.uid', r.uid::text, true);
    perform pg_temp.ck7(public.can_write_billing_data(), r.who || ' may write');
    v := pg_temp.try_writes(r.uid);
    perform pg_temp.ck7(v = 'billing_profile=WROTE accounting_invoice=WROTE payer_alias=WROTE',
      r.who || ' really can change all three: ' || v);
  end loop;
end $$;

-- 3. The seats that never reach a billing page may NOT write -----------------------------------------------------------
do $$
declare r record; v text;
begin
  for r in select * from (values
      ('00000000-0000-0000-0000-000000000008'::uuid, 'a caregiver'),
      ('00000000-0000-0000-0000-000000000009'::uuid, 'a home director'),
      ('00000000-0000-0000-0000-000000000010'::uuid, 'a home admin'),
      ('00000000-0000-0000-0000-000000000011'::uuid, 'IT'),
      ('00000000-0000-0000-0000-000000000015'::uuid, 'an INACTIVE executive director'),
      ('00000000-0000-0000-0000-000000000016'::uuid, 'an INACTIVE platform admin'),
      ('00000000-0000-0000-0000-000000000017'::uuid, 'a login with no functional role'),
      (null::uuid,                                   'nobody (no signed-in identity)')) t(uid, who)
  loop
    perform set_config('test.uid', coalesce(r.uid::text, ''), true);
    perform pg_temp.ck7(public.can_write_billing_data() = false, r.who || ' may not write');
    v := pg_temp.try_writes(r.uid);
    perform pg_temp.ck7(v = 'billing_profile=blocked accounting_invoice=blocked payer_alias=blocked',
      r.who || ' cannot change a rate, an invoice balance or a payer rule: ' || v);
  end loop;
end $$;

-- 4. Nothing was actually changed by any of the above -------------------------------------------------------------------
reset role;
select pg_temp.ck7((select rate_amount from public.billing_profile where id = 'bbbbbbbb-0000-0000-0000-000000000001') = 6500
                   and (select balance from public.accounting_invoice where id = 'aaaaaaaa-0000-0000-0000-000000000001') = 6500
                   and (select active from public.payer_alias where id = 'cccccccc-0000-0000-0000-000000000001'),
  'the allowed writes were rolled back, so the fixture rows are untouched');

-- 5. INSERT and DELETE are gated too, not only UPDATE ---------------------------------------------------------------------
set role authenticated;
do $$
declare v_msg text; v_n int;
begin
  perform set_config('test.uid', '00000000-0000-0000-0000-000000000008', true);  -- caregiver
  begin
    insert into public.billing_profile (resident_id, rate_amount, status) values (gen_random_uuid(), 99, 'active');
    raise exception 'FAIL a caregiver inserted a billing profile';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    if v_msg like 'FAIL%' then raise; end if;
    perform pg_temp.ck7(v_msg ilike '%row-level security%', 'a caregiver cannot INSERT a billing profile: ' || v_msg);
  end;
  delete from public.accounting_invoice where id = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics v_n = row_count;
  perform pg_temp.ck7(v_n = 0, 'nor DELETE an invoice');
  begin
    insert into public.payer_alias (name, canonical) values ('Invented payer', 'invented');
    raise exception 'FAIL a caregiver inserted a payer alias';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    if v_msg like 'FAIL%' then raise; end if;
    perform pg_temp.ck7(v_msg ilike '%row-level security%', 'nor INSERT a payer rule');
  end;
end $$;
reset role;

-- 6. anon and service_role ------------------------------------------------------------------------------------------------
set role anon;
do $$
declare v_n int; v_msg text;
begin
  select count(*) into v_n from public.billing_profile;
  perform pg_temp.ck7(v_n = 0, 'anon reads nothing (a table grant with no policy), exactly as before');
  begin
    insert into public.billing_profile (resident_id, rate_amount) values (gen_random_uuid(), 1);
    raise exception 'FAIL anon inserted a billing profile';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    if v_msg like 'FAIL%' then raise; end if;
    perform pg_temp.ck7(true, 'and anon cannot write: ' || left(v_msg, 60));
  end;
end $$;
reset role;
set role service_role;
do $$
declare v_n int;
begin
  update public.payer_alias set active = active where id = 'cccccccc-0000-0000-0000-000000000001';
  get diagnostics v_n = row_count;
  perform pg_temp.ck7(v_n = 1, 'service_role still writes freely, so the billing engine and the schedulers are unaffected');
end $$;
reset role;

-- 7. The shape of what was installed --------------------------------------------------------------------------------------
do $$
declare t text; v_sel int; v_write int; v_all int;
begin
  foreach t in array array['billing_profile','accounting_invoice','payer_alias'] loop
    select count(*) filter (where polcmd = 'r'), count(*) filter (where polcmd in ('a','w','d')),
           count(*) filter (where polcmd = '*')
      into v_sel, v_write, v_all
      from pg_policy where polrelid = ('public.' || t)::regclass;
    perform pg_temp.ck7(v_sel = 1 and v_write = 3 and v_all = 0,
      t || ' has one SELECT policy and three write policies, and no FOR ALL policy standing for both');
  end loop;
  perform pg_temp.ck7(not has_function_privilege('anon', 'public.can_write_billing_data()'::regprocedure, 'EXECUTE'),
    'the predicate is not callable by anon');
end $$;
