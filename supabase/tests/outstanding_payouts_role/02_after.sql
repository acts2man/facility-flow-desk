-- Behavioural proof of 20261012013412_outstanding_payouts_role_check, run after
-- 01_before.sql and the migration. Same logins, same probe, as `authenticated`.
--
--   1. caregiver / accounting_manager / home_director: 0 rows (all workers and
--      one worker).
--   2. app_manager / executive_director / office_manager: the same rows as
--      before, byte for byte (same count and md5 of the whole result).
--   3. Signature, return type, SECURITY DEFINER, search_path, owner and grants
--      are unchanged.

\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

set role authenticated;
insert into op_result select 'after', l.role, public.op_probe(l.uid) from op_logins l;
reset role;

select '--- after the migration, as authenticated ---' as t;
select a.role, a.r->>'tier' as tier, b.r->>'rows' as rows_before, a.r->>'rows' as rows_after,
       a.r->>'one' as one_worker_after, a.r->>'md5' = b.r->>'md5' as same_md5
  from op_result a join op_result b on b.role = a.role and b.phase = 'before'
 where a.phase = 'after' order by a.role;

do $$
declare x record;
begin
  for x in select a.role, a.r ra, b.r rb from op_result a
             join op_result b on b.role = a.role and b.phase = 'before' where a.phase = 'after' loop
    if x.role in ('caregiver','accounting_manager','home_director') then
      if (x.ra->>'tier')::boolean or (x.ra->>'rows')::int <> 0 or (x.ra->>'one')::int <> 0 then
        raise exception 'FAILED: % still gets outstanding payouts: %', x.role, x.ra;
      end if;
    else
      if not (x.ra->>'tier')::boolean or x.ra->>'rows' <> x.rb->>'rows'
         or x.ra->>'md5' <> x.rb->>'md5' or x.ra->>'one' <> x.rb->>'one' then
        raise exception 'FAILED: % lost or changed rows (before %, after %)', x.role, x.rb, x.ra;
      end if;
    end if;
  end loop;
  raise notice 'after: non-tier logins get 0 rows; tier logins get the identical result set';
end $$;

do $$
declare f record;
begin
  select p.prosecdef, p.provolatile, p.proconfig, pg_get_userbyid(p.proowner) as owner,
         pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as res,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         has_function_privilege('service_role', p.oid, 'execute') as svc_x,
         has_function_privilege('anon', p.oid, 'execute') as anon_x
    into f from pg_proc p where p.oid = 'public.get_outstanding_payouts(text,uuid)'::regprocedure;
  if not f.prosecdef or f.provolatile <> 's' or f.proconfig <> array['search_path=public']
     or f.args <> 'p_llc_id text, p_staff_id uuid'
     or f.res <> 'TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days numeric, rate numeric, gross numeric, unapplied_adjustments numeric, open_loan_installment numeric, est_net numeric, payment_method text, ach_status text, days_unsettled integer, worked_at text, unsettled_dates date[])'
     or not f.auth_x or not f.svc_x or f.anon_x then
    raise exception 'FAILED: function shape or grants changed: %', row_to_json(f);
  end if;
  raise notice 'shape unchanged: SECURITY DEFINER, STABLE, search_path=public, same args/result, grants unchanged (owner %)', f.owner;
end $$;
