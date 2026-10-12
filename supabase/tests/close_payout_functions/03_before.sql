-- The "before" picture: the live text, the live grants. Every login, no-user
-- and anon included, reaches the pay data.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select public.cpf_snap('before');
set role authenticated;
select public.cpf_run('before');
reset role;
set role anon;
select public.cpf_run_anon('before');
reset role;

select '--- before the migration ---' as t;
select fn, role, r from cpf_result where phase = 'before' order by fn, role;

do $$
declare x record;
begin
  -- The leak: a caregiver and a call with no user get the same pay rows as the
  -- payroll tier from every function (no role check anywhere). get_payout_runs
  -- is the one partial exception: its preview columns already come back empty
  -- outside the tier (get_period_payout_preview, #909), but the run rows and
  -- their totals off disbursement_batch still reach everyone.
  for x in select a.fn, a.r ra, b.r rb from cpf_result a
             join cpf_result b on b.fn = a.fn and b.phase = 'before' and b.role = 'app_manager'
            where a.phase = 'before' and a.role in ('caregiver','no_user') loop
    if (x.fn <> 'get_payout_runs' and x.ra <> x.rb) or (x.ra->>'rows')::int < 1 then
      raise exception 'FAILED: the before picture is not the leak it should be: % % vs %', x.fn, x.ra, x.rb;
    end if;
  end loop;
  -- anon: the SECURITY DEFINER readers hand it everything.
  for x in select fn, r from cpf_result where phase = 'before' and role = 'anon'
             and fn in ('get_staff_payout_entries','get_staff_payment_history','check_ach_enrollment_gaps') loop
    if x.r ? 'err' or (x.r->>'rows')::int < 1 then
      raise exception 'FAILED: anon should reach % before the migration: %', x.fn, x.r;
    end if;
  end loop;
  raise notice 'before: caregiver and no-user get the same pay rows as app_manager from all nine; anon reads the definer functions';
end $$;
