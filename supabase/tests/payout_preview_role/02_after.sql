-- Behavioural proof of 20261012033513_payout_preview_role_check, run after
-- 01_before.sql and the migration. Same logins, same probe, as `authenticated`.
--
--   1. caregiver / accounting_manager / home_director /
--      resident_services_coordinator / no signed-in user: 0 rows.
--   2. app_manager / executive_director / office_manager: the same rows as
--      before, byte for byte (same count and md5 of the whole result).
--   3. anon can no longer execute it; PUBLIC has no grant.
--   4. Signature, return type, SECURITY INVOKER, STABLE, search_path and the
--      authenticated / service_role grants are unchanged.

\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

set role authenticated;
insert into pp_result select 'after', l.role, public.pp_probe(l.uid) from pp_logins l;
reset role;

select '--- after the migration, as authenticated ---' as t;
select a.role, a.r->>'tier' as tier, b.r->>'rows' as rows_before, a.r->>'rows' as rows_after,
       a.r->>'md5' = b.r->>'md5' as same_md5
  from pp_result a join pp_result b on b.role = a.role and b.phase = 'before'
 where a.phase = 'after' order by a.role;

do $$
declare x record;
begin
  for x in select a.role, a.r ra, b.r rb from pp_result a
             join pp_result b on b.role = a.role and b.phase = 'before' where a.phase = 'after' loop
    if x.role in ('caregiver','accounting_manager','home_director','resident_services_coordinator','no_user') then
      if (x.ra->>'tier')::boolean or (x.ra->>'rows')::int <> 0 then
        raise exception 'FAILED: % still gets the payout preview: %', x.role, x.ra;
      end if;
    else
      if not (x.ra->>'tier')::boolean or x.ra->>'rows' <> x.rb->>'rows' or x.ra->>'md5' <> x.rb->>'md5' then
        raise exception 'FAILED: % lost or changed rows (before %, after %)', x.role, x.rb, x.ra;
      end if;
    end if;
  end loop;
  raise notice 'after: non-tier logins and no-user get 0 rows; tier logins get the identical result set';
end $$;

-- anon: refused outright.
do $$
begin
  set local role anon;
  begin
    perform count(*) from public.get_period_payout_preview('2026-08-22','2026-09-04');
    raise exception 'FAILED: anon can still execute get_period_payout_preview';
  exception when insufficient_privilege then
    raise notice 'anon: permission denied (as intended)';
  end;
  reset role;
end $$;

do $$
declare f record;
begin
  select p.prosecdef, p.provolatile, p.proconfig, pg_get_userbyid(p.proowner) as owner,
         pg_get_function_identity_arguments(p.oid) as args,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         has_function_privilege('service_role', p.oid, 'execute') as svc_x,
         has_function_privilege('anon', p.oid, 'execute') as anon_x,
         exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public_x
    into f from pg_proc p where p.oid = 'public.get_period_payout_preview(date,date)'::regprocedure;
  if f.prosecdef or f.provolatile <> 's' or f.proconfig <> array['search_path=public']
     or f.args <> 'p_start date, p_end date'
     or not f.auth_x or not f.svc_x or f.anon_x or f.public_x then
    raise exception 'FAILED: function shape or grants wrong: %', row_to_json(f);
  end if;
  raise notice 'shape unchanged (SECURITY INVOKER, STABLE, search_path=public, same args); authenticated + service_role keep EXECUTE; anon and PUBLIC have none';
end $$;
