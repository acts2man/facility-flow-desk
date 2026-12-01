-- `suggest_billing_rate` now refuses a caller who is neither finance nor a seat that may reactivate a resident.
-- Three callers are tested: anonymous, an unprivileged signed-in login, and each authorized seat.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck5(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.err5(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.ck5(boolean, text) to anon, authenticated, service_role;
grant execute on function pg_temp.err5(text, text, text) to anon, authenticated, service_role;

-- 1. The body is live's, with the gate as the only addition ------------------------------------------------------------
do $$
declare v_src text; v_back text;
begin
  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'suggest_billing_rate';
  v_back := replace(v_src,
    E'  if not public.can_suggest_billing_rate() then\n    raise exception ''Not authorized: a suggested billing rate is for finance or resident services only.''\n      using errcode = ''42501'';\n  end if;\n', '');
  perform pg_temp.ck5(md5(v_back) = '0ec60d3266f625682f537dbd32c6e337',
    'with the gate substituted back out, the body is byte-identical to live (md5 of prosrc)');
  perform pg_temp.ck5(length(v_back) = 1477, 'and the same length, 1477 bytes');
  perform pg_temp.ck5(v_src <> v_back, 'the gate really is present in what was committed');
end $$;

-- 2. ANONYMOUS ---------------------------------------------------------------------------------------------------------
set role anon;
select pg_temp.err5(
  'select public.suggest_billing_rate(''66666666-6666-6666-6666-666666666666''::uuid, ''cccccccc-0000-0000-0000-000000000001''::uuid)',
  '%permission denied%', 'anon cannot execute it at all (the EXECUTE grant is revoked)');
reset role;
-- And even if a grant were ever restored by mistake, the check refuses: anon has no auth.uid().
set test.uid = '';
select pg_temp.err5(
  'select public.suggest_billing_rate(''66666666-6666-6666-6666-666666666666''::uuid, ''cccccccc-0000-0000-0000-000000000001''::uuid)',
  '%Not authorized%', 'and with no signed-in identity the check refuses it as well: two independent barriers');
reset test.uid;

-- 3. UNPRIVILEGED SIGNED-IN --------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select * from (values
      ('aaaaaaaa-0000-0000-0000-000000000004', 'a caregiver'),
      ('aaaaaaaa-0000-0000-0000-000000000005', 'a placement agent'),
      ('aaaaaaaa-0000-0000-0000-000000000007', 'an INACTIVE accounting admin'),
      ('22222222-2222-2222-2222-222222222222', 'the fixture''s plain placement login')) t(uid, who)
  loop
    perform set_config('test.uid', r.uid, true);
    perform pg_temp.ck5(public.can_suggest_billing_rate() = false, r.who || ' is not authorized');
    perform pg_temp.err5(
      'select public.suggest_billing_rate(''66666666-6666-6666-6666-666666666666''::uuid, ''cccccccc-0000-0000-0000-000000000001''::uuid)',
      '%Not authorized%', r.who || ' cannot retrieve another resident''s rate or invoice number');
  end loop;
end $$;

-- 4. AUTHORIZED --------------------------------------------------------------------------------------------------------
do $$
declare r record; v jsonb;
begin
  for r in select * from (values
      ('aaaaaaaa-0000-0000-0000-000000000001', 'the accounting department'),
      ('aaaaaaaa-0000-0000-0000-000000000008', 'a login whose departments array holds accounting'),
      ('aaaaaaaa-0000-0000-0000-000000000002', 'a platform administrator'),
      ('aaaaaaaa-0000-0000-0000-000000000006', 'a login with a current finance_access_grant'),
      ('aaaaaaaa-0000-0000-0000-000000000003', 'a resident-services seat with NO finance access'),
      ('11111111-1111-1111-1111-111111111111', 'the fixture''s resident-services coordinator')) t(uid, who)
  loop
    perform set_config('test.uid', r.uid, true);
    perform pg_temp.ck5(public.can_suggest_billing_rate(), r.who || ' is authorized');
    v := public.suggest_billing_rate('66666666-6666-6666-6666-666666666666', 'cccccccc-0000-0000-0000-000000000001');
    perform pg_temp.ck5((v->>'rate')::numeric = 6500 and (v->>'requires_manual_entry')::boolean = false
                        and v->>'source' like 'Invoice LLC01-INV-2026-0042%',
      r.who || ' still gets the prefill, so the reactivation workflow keeps working');
  end loop;
end $$;

-- The resident-services arm is the one that keeps the workflow alive: that seat may reactivate (and therefore write
-- the rate) but holds no finance access, so has_finance_access() alone would have broken the wizard for it.
do $$
begin
  perform set_config('test.uid', 'aaaaaaaa-0000-0000-0000-000000000003', true);
  perform pg_temp.ck5(public.has_finance_access() = false,
    'and that resident-services seat genuinely has NO finance access - the second arm is load-bearing');
end $$;

-- 5. No client-supplied identity can substitute for the server check ---------------------------------------------------
do $$
begin
  perform set_config('test.uid', 'aaaaaaaa-0000-0000-0000-000000000004', true);  -- caregiver
  perform pg_temp.ck5((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                        where n.nspname = 'public' and p.proname = 'can_suggest_billing_rate'
                          and pg_get_functiondef(p.oid) ilike '%auth.uid()%') = 1,
    'the predicate reads auth.uid() on the server');
  perform pg_temp.ck5((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                        where n.nspname = 'public' and p.proname in ('can_suggest_billing_rate','suggest_billing_rate')
                          and pg_get_function_identity_arguments(p.oid) ilike '%role%') = 0,
    'and neither function takes a role or user id as an argument, so a caller cannot assert its own authority');
end $$;
reset test.uid;
