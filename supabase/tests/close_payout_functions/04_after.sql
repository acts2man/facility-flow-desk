-- The "after" proof for 20261012133157_close_open_payout_functions.
--   1. caregiver / accounting_manager / home_director /
--      resident_services_coordinator / no signed-in user: zero rows ('[]' for
--      the two jsonb helpers), or 42501 from generate_disbursement_batch.
--   2. office_manager / app_manager / executive_director: the same result as
--      before, byte for byte (same rows and md5).
--   3. anon: 42501 from all nine; PUBLIC and anon hold no grant on the nine
--      or on the six cron-only definers; authenticated and service_role keep
--      theirs.
--   4. The two alert checks: non-tier p_dry_run => false is refused (42501);
--      the cron path (postgres, no SET ROLE, no JWT) and service_role still run.
--   5. Signature, return type, volatility, SECURITY DEFINER/INVOKER and
--      search_path unchanged on all nine.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select public.cpf_snap('after');
set role authenticated;
select public.cpf_run('after');
reset role;
set role anon;
select public.cpf_run_anon('after');
reset role;

select '--- after the migration: rows / md5 before -> after ---' as t;
select a.fn, a.role, b.r->>'rows' as rows_before, coalesce(a.r->>'rows', 'refused ' || (a.r->>'err')) as after,
       a.r->>'md5' = b.r->>'md5' as same_md5
  from cpf_result a join cpf_result b on b.fn = a.fn and b.role = a.role and b.phase = 'before'
 where a.phase = 'after' order by a.fn, a.role;

do $$
declare x record;
begin
  for x in select a.fn, a.role, a.r ra, b.r rb, l.tier from cpf_result a
             join cpf_result b on b.fn = a.fn and b.role = a.role and b.phase = 'before'
             left join cpf_logins l on l.role = a.role
            where a.phase = 'after' loop
    if x.role = 'anon' then
      if x.ra->>'err' is distinct from '42501' then
        raise exception 'FAILED: anon still executes %: %', x.fn, x.ra; end if;
    elsif x.tier then
      if x.ra <> x.rb then
        raise exception 'FAILED: % lost or changed % (before %, after %)', x.role, x.fn, x.rb, x.ra; end if;
    elsif x.fn = 'generate_disbursement_batch' then
      if x.ra->>'err' is distinct from '42501' then
        raise exception 'FAILED: % can still build a payout run: %', x.role, x.ra; end if;
    else
      if x.ra ? 'err' or (x.ra->>'rows')::int <> 0 then
        raise exception 'FAILED: % still gets % rows: %', x.role, x.fn, x.ra; end if;
    end if;
  end loop;
  raise notice 'after: non-tier logins and no-user get 0 rows (42501 from generate_disbursement_batch); tier logins get the identical results; anon refused by all nine';
end $$;

-- Writer paths of the two alert checks, outside the tier: refused.
do $$
declare f text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub','0591e9bb-18d4-41e9-857d-5457b8c0260f','role','authenticated')::text, true);
  foreach f in array array['ach','unbacked'] loop
    begin
      if f = 'ach' then perform count(*) from public.check_ach_enrollment_gaps(false);
      else perform count(*) from public.check_unbacked_paid_timecards(false, false); end if;
      raise exception 'FAILED: caregiver ran the % check with p_dry_run => false', f;
    exception when insufficient_privilege then null;
    end;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('role','authenticated')::text, true);
  begin
    perform count(*) from public.check_ach_enrollment_gaps(false);
    raise exception 'FAILED: a signed-in request with no user ran check_ach_enrollment_gaps(false)';
  exception when insufficient_privilege then null;
  end;
  reset role;
  if exists (select 1 from system_alert) then
    raise exception 'FAILED: a refused call wrote system_alert'; end if;
  raise notice 'alert checks: caregiver and no-user p_dry_run => false refused (42501), nothing written';
end $$;

-- The cron path: postgres, no SET ROLE, no JWT (exactly how pg_cron runs jobs 14 and 40).
select set_config('request.jwt.claims', '', false);
select current_setting('role') as role_setting, session_user;
do $$
declare n int; m int;
begin
  select count(*) into n from public.check_ach_enrollment_gaps(false);
  select count(*) into m from public.check_unbacked_paid_timecards(false, false);
  if n < 1 or m < 1 then
    raise exception 'FAILED: the cron path got % / % rows', n, m; end if;
  if (select count(*) from system_alert where context_key like 'ach_gap:%') <> n
     or (select count(*) from system_alert where context_key like 'unbacked_paid:%') <> m then
    raise exception 'FAILED: the cron path did not write its alerts'; end if;
  raise notice 'cron path (postgres, no JWT): check_ach_enrollment_gaps(false) % rows, check_unbacked_paid_timecards(false,false) % rows, alerts written', n, m;
end $$;

-- A service-role call (PostgREST with the service key: SET ROLE service_role, no sub).
do $$
declare n int; m int;
begin
  set local role service_role;
  perform set_config('request.jwt.claims', json_build_object('role','service_role')::text, true);
  select count(*) into n from public.check_ach_enrollment_gaps(true);
  select count(*) into m from public.check_unbacked_paid_timecards(true, false);
  reset role;
  if n < 1 or m < 1 then raise exception 'FAILED: service_role got % / % rows', n, m; end if;
  raise notice 'service_role: both alert checks still return rows (% / %)', n, m;
end $$;

-- Grants and shape.
do $$
declare f record; bad text := '';
begin
  for f in select p.oid::regprocedure::text sig,
                  has_function_privilege('anon', p.oid, 'execute') anon_x,
                  exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) public_x,
                  has_function_privilege('authenticated', p.oid, 'execute') auth_x,
                  has_function_privilege('service_role', p.oid, 'execute') svc_x
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in (
              'get_staff_payout_entries','get_staff_payment_history','payout_adjustment_lines',
              'payout_adjustment_lines_by_ids','payout_rate_at_home','get_payout_runs',
              'check_ach_enrollment_gaps','check_unbacked_paid_timecards','generate_disbursement_batch',
              'check_mismatched_timesheet_links','check_missing_timesheet_links',
              'check_orphaned_timesheet_links','check_pay_period_coverage','ensure_pay_periods',
              'drain_timesheet_link_dispatch') loop
    if f.anon_x or f.public_x or not f.auth_x or not f.svc_x then bad := bad || ' ' || f.sig; end if;
  end loop;
  if bad <> '' then raise exception 'FAILED: wrong grants on%', bad; end if;
  if (select count(*) from cpf_shape where phase = 'after') <> 9
     or exists (select sig, secdef, vol, cfg, rettype, args from cpf_shape where phase = 'before'
                except select sig, secdef, vol, cfg, rettype, args from cpf_shape where phase = 'after') then
    raise exception 'FAILED: a function''s signature, return type, volatility, security or search_path changed';
  end if;
  raise notice 'grants: anon and PUBLIC have no EXECUTE on the 15; authenticated + service_role keep it. Shape of the 9 unchanged.';
end $$;
