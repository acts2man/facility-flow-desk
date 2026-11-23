-- Proof for 20261123034500_billing_profile_limited_read.sql.
-- Runs after 00_fixture.sql, the write-gate migration and this migration.
-- Every write below is rolled back; the file ends in ROLLBACK.
begin;

\set ON_ERROR_STOP on
set client_min_messages to notice;

create or replace function pg_temp.ck(p_label text, p_got boolean) returns void
language plpgsql as $$
begin
  if p_got then raise notice 'PASS %', p_label;
  else raise notice 'FAIL %', p_label;
  end if;
end $$;

-- ---------------------------------------------------------------- the objects
select pg_temp.ck('the read gate exists, is SECURITY DEFINER and is not callable by anon',
  (select p.prosecdef and not has_function_privilege('anon', p.oid, 'execute')
                       and has_function_privilege('authenticated', p.oid, 'execute')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_read_billing_data'));

select pg_temp.ck('the view exists and anon cannot read it',
  (select not has_table_privilege('anon', 'public.billing_profile_operational', 'select')
      and has_table_privilege('authenticated', 'public.billing_profile_operational', 'select')));

-- The contract: the view exposes these nine columns and no others. A new
-- sensitive column reaching it is the failure this catches.
select pg_temp.ck('the view exposes exactly the nine agreed non-sensitive columns',
  (select array_agg(column_name::text order by column_name::text) =
          array['billing_active','billing_type','id','is_soft_deleted','recoup_override',
                'recoup_start_date','resident_id','start_date','status']
     from information_schema.columns
    where table_schema = 'public' and table_name = 'billing_profile_operational'));

select pg_temp.ck('the view carries no amount, contact, exception, LOA or note column',
  (select count(*) = 0 from information_schema.columns
    where table_schema = 'public' and table_name = 'billing_profile_operational'
      and (column_name like '%rate%' or column_name like '%amount%'
        or column_name like '%email%' or column_name like '%phone%'
        or column_name like '%contact%' or column_name like '%loa%'
        or column_name like '%exception%' or column_name like '%note%'
        or column_name like '%purchase_order%' or column_name like '%payer_name%')));

-- Not security_invoker: the view is the door a non-writing seat is allowed, so
-- it must not inherit the base table's narrowed policy.
select pg_temp.ck('the view does not run as the invoker, so a gated seat can still read it',
  (select coalesce(not (c.reloptions::text like '%security_invoker=true%'), true)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'billing_profile_operational'));

-- ---------------------------------------------------------------- policies
select pg_temp.ck(
  format('%s reads are gated on can_read_billing_data() and no open SELECT policy remains', t),
  (select count(*) filter (where cmd = 'SELECT' and qual = 'can_read_billing_data()') = 1
      and count(*) filter (where cmd = 'SELECT' and qual = 'true') = 0
     from pg_policies where schemaname = 'public' and tablename = t))
from (values ('billing_profile'), ('payer_alias')) v(t);

-- accounting_invoice is untouched by THIS migration. 20261123041500 gates it
-- afterwards (owner decision 2026-11-23) and 03_invoice_read_gate.sql asserts
-- that; at this point in the replay it must still be open.
select pg_temp.ck('accounting_invoice reads are still open at this point in the sequence',
  (select count(*) = 1 from pg_policies
    where schemaname = 'public' and tablename = 'accounting_invoice'
      and cmd = 'SELECT' and qual = 'true'));

select pg_temp.ck('the three write policies from the write-gate migration are unchanged',
  (select count(*) = 9 from pg_policies
    where schemaname = 'public'
      and tablename in ('billing_profile', 'accounting_invoice', 'payer_alias')
      and cmd in ('INSERT', 'UPDATE', 'DELETE')
      and coalesce(qual, with_check) = 'can_write_billing_data()'));

-- ------------------------------------------------- what each seat really sees
-- The fixture's seats, by the role each was given in 00_fixture.sql.
do $$
declare
  r record;
  v_base int;
  v_view int;
  v_gate boolean;
begin
  for r in
    select up.id, coalesce(fa.assigned_role, '(none)') as seat
      from public.user_profile up
      left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active = true
     order by 2, 1
  loop
    -- Become that seat the way 00_fixture.sql defines auth.uid(): it reads the
    -- `test.uid` setting, NOT request.jwt.claims.
    perform set_config('test.uid', r.id::text, true);
    set local role authenticated;

    select public.can_read_billing_data() into v_gate;
    begin
      select count(*) into v_base from public.billing_profile;
    exception when others then v_base := -1;
    end;
    begin
      select count(*) into v_view from public.billing_profile_operational;
    exception when others then v_view := -1;
    end;

    reset role;

    -- A seat that fails the gate reads NOTHING from the base table (RLS
    -- filters rows rather than erroring, so the count is 0), and a seat that
    -- passes reads rows. Either way the view is readable, because that is the
    -- interface both Dashboard and SystemHealth now use.
    if v_gate then
      perform pg_temp.ck(format('%s passes the read gate and still reads the base table (%s rows)', r.seat, v_base), v_base > 0);
    else
      perform pg_temp.ck(format('%s fails the read gate and reads NO base billing_profile row', r.seat), v_base = 0);
    end if;
    perform pg_temp.ck(format('%s can read the limited view, so its dashboard alerts still work (%s rows)', r.seat, v_view), v_view > 0);
  end loop;
end $$;

-- anon reaches neither.
do $$
declare v int;
begin
  perform set_config('test.uid', '', true);
  set local role anon;
  begin
    select count(*) into v from public.billing_profile;
  exception when others then v := -1;
  end;
  reset role;
  perform pg_temp.ck('anon reads no billing_profile row', v <= 0);
end $$;

-- service_role still bypasses RLS, so the billing engine and the schedulers are
-- unaffected by the narrowed read.
do $$
declare v int;
begin
  set local role service_role;
  select count(*) into v from public.billing_profile;
  reset role;
  perform pg_temp.ck('service_role still reads billing_profile freely', v > 0);
end $$;

rollback;
