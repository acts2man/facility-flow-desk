-- DRY RUN for 20261202230000_card_checkout_log.sql. ALWAYS ROLLED BACK.
-- Run on live only with the owner: `begin;`, the migration text, then THIS file, in one call. The last statement is
-- RAISE EXCEPTION, so the migration, rows, objects and probes all roll back; the report is the error text.
-- Afterwards: select to_regclass('public.card_checkout') is null;  -- must be true
--
-- Covers the acceptance criteria:
--  1 allowed seat checks out an active card on hand  -> open row with who + when
--  2 a second checkout of the same card is refused (23505)
--  3 check-in needs >= 1 receipt that exists in the private bucket; card returns to on hand
--  4 a login outside the seat gets 42501 from both RPCs and no rows from the table
--  5 anon has no privilege on the table, the functions or the bucket policies
--  6 the bucket is private

create temp table zz_r(seq serial, label text, ok boolean, detail text);
grant all on zz_r to public;
grant usage on sequence zz_r_seq_seq to public;

do $t$
declare
  v_seat uuid; v_seat_email text; v_other uuid; v_card uuid; v_co uuid; v_state text; v_n int; v_path text;
begin
  -- an active executive_director (allowed seat) and an active caregiver (not allowed)
  select up.id, up.email into v_seat, v_seat_email
    from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'executive_director' limit 1;
  select up.id into v_other
    from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'caregiver' and up.role <> 'admin'
     and coalesce(up.tab_access, '[]'::jsonb) = '[]'::jsonb limit 1;
  insert into public.card_holder (card_last_four, card_nickname, active)
    values ('0000', 'ZZ test card', true) returning id into v_card;

  -- 1 + 2 as the allowed seat
  perform set_config('request.jwt.claims', json_build_object('sub', v_seat, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_co := public.card_checkout_start(v_card, 'ZZ errand');
  insert into zz_r(label, ok) select 'allowed seat checks out', exists
    (select 1 from public.card_checkout where id = v_co and checked_in_at is null and checked_out_at is not null and checked_out_by is not null);
  begin
    perform public.card_checkout_start(v_card, 'ZZ again');
    insert into zz_r(label, ok, detail) values ('second checkout refused', false, 'no error');
  exception when unique_violation then
    insert into zz_r(label, ok) values ('second checkout refused', true);
  end;

  -- 3 check-in without a receipt, with a missing file, then a real one
  begin
    perform public.card_checkout_return(v_co, '{}');
    insert into zz_r(label, ok, detail) values ('check-in with no receipt refused', false, 'no error');
  exception when others then
    insert into zz_r(label, ok) values ('check-in with no receipt refused', true);
  end;
  v_path := v_co::text || '/' || gen_random_uuid()::text || '.pdf';
  begin
    perform public.card_checkout_return(v_co, array[v_path]);
    insert into zz_r(label, ok, detail) values ('check-in with a missing file refused', false, 'no error');
  exception when others then
    insert into zz_r(label, ok) values ('check-in with a missing file refused', true);
  end;
  reset role;
  insert into storage.objects (bucket_id, name, owner) values ('card-receipts', v_path, v_seat);
  perform set_config('request.jwt.claims', json_build_object('sub', v_seat, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.card_checkout_return(v_co, array[v_path]);
  insert into zz_r(label, ok) select 'check-in with receipt returns card to on hand', exists
    (select 1 from public.card_checkout where id = v_co and checked_in_at is not null and cardinality(receipt_paths) = 1)
    and not exists (select 1 from public.card_checkout where card_id = v_card and checked_in_at is null);
  reset role;

  -- 4 a login outside the seat
  if v_other is null then
    insert into zz_r(label, ok, detail) values ('outside login probes', false, 'no caregiver login found to probe');
  else
    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      perform public.card_checkout_start(v_card, 'ZZ nope');
      insert into zz_r(label, ok, detail) values ('outside login start -> 42501', false, 'no error');
    exception when insufficient_privilege then
      insert into zz_r(label, ok) values ('outside login start -> 42501', true);
    end;
    begin
      perform public.card_checkout_return(v_co, array[v_path]);
      insert into zz_r(label, ok, detail) values ('outside login return -> 42501', false, 'no error');
    exception when insufficient_privilege then
      insert into zz_r(label, ok) values ('outside login return -> 42501', true);
    end;
    select count(*) into v_n from public.card_checkout;
    insert into zz_r(label, ok, detail) values ('outside login sees no rows', v_n = 0, v_n::text);
    reset role;
  end if;

  -- no direct client writes for the allowed seat either
  perform set_config('request.jwt.claims', json_build_object('sub', v_seat, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    insert into public.card_checkout (card_id, checked_out_by, purpose) values (v_card, v_seat, 'direct');
    insert into zz_r(label, ok, detail) values ('direct insert refused', false, 'no error');
  exception when insufficient_privilege then
    insert into zz_r(label, ok) values ('direct insert refused', true);
  end;
  reset role;
end $t$;

-- 5 + 6 anon / bucket
insert into zz_r(label, ok)
select 'anon has no table privilege', not has_table_privilege('anon', 'public.card_checkout', 'select')
   and not has_table_privilege('anon', 'public.card_checkout', 'insert');
insert into zz_r(label, ok)
select 'anon cannot execute the RPCs', not has_function_privilege('anon', 'public.card_checkout_start(uuid,text,uuid)', 'execute')
   and not has_function_privilege('anon', 'public.card_checkout_return(uuid,text[])', 'execute')
   and has_function_privilege('authenticated', 'public.card_checkout_start(uuid,text,uuid)', 'execute');
insert into zz_r(label, ok)
select 'bucket is private', exists (select 1 from storage.buckets where id = 'card-receipts' and public = false);
insert into zz_r(label, ok)
select 'receipt policies are not open to anon', not exists (
  select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname like 'card_receipts_%' and (roles && array['anon','public']::name[]));

do $report$
declare v text;
begin
  select string_agg(format('%s %s%s', case when ok then 'PASS' else 'FAIL' end, label, coalesce(' (' || detail || ')', '')), E'\n' order by seq)
    into v from zz_r;
  raise exception E'card_checkout dry run (rolled back):\n%\nfailed: %', v, (select count(*) from zz_r where not ok);
end $report$;
