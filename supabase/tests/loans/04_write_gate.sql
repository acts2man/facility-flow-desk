-- PART 2 of 20261012013412_outstanding_payouts_role_check: the advances write
-- gate. assert_loan_write_access() now checks can_run_payout() instead of
-- has_finance_access().
--
-- Runs in the throwaway cluster from scripts/verify-loan-sql.sh, AFTER
-- 03_rls.sql (whose live role chain, logins and loans it reuses) and after the
-- migration. Touches nothing outside that cluster.
--
-- has_finance_access() in this fixture is a GUC stub (app.finance). It is set
-- to TRUE for every call below, i.e. every login "has finance access" the old
-- way, so a refusal here can only come from the new can_run_payout() check.
--
-- What it proves, for EACH of the six writers (create, pause, resume,
-- set_installment, record_cash_payment, write_off), called as `authenticated`:
--   * accounting_manager, resident_services_coordinator, caregiver: 42501
--     'Not authorized to change worker loans'.
--   * app_manager, executive_director, office_manager: not refused. Every
--     successful write is rolled back inside the probe, so the loans are the
--     same afterwards.

\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

-- A resident_services_coordinator login (placement department in live).
insert into user_profile (id, email, role, is_active) values
  ('a0000000-0000-0000-0000-000000000007','rsc@test','staff',true);
insert into functional_assignment (user_email, assigned_role, additional_roles) values
  ('rsc@test','resident_services_coordinator','[]');

select set_config('app.finance','true', false);

-- One active loan to act on, and its worker.
create table public.wg_target as
  select id as loan_id, staff_id from staff_loan where status = 'active' order by created_at limit 1;
grant select on public.wg_target to authenticated;
create table public.wg_before as select md5(string_agg(l::text, '|' order by l.id)) as h from staff_loan l;

create or replace function public.wg_probe(p_uid uuid) returns jsonb
language plpgsql as $$
declare o jsonb := '{}'; t record; k text;
begin
  perform set_config('app.test_uid', p_uid::text, true);
  select * into t from wg_target;
  foreach k in array array['create','pause','resume','set_installment','record_cash_payment','write_off'] loop
    begin
      case k
        when 'create' then perform staff_loan_create(t.staff_id, 'LLC-A', 100, 50, 2);
        when 'pause' then perform staff_loan_pause(t.loan_id, 'gate test');
        when 'resume' then perform staff_loan_resume(t.loan_id, 'gate test');
        when 'set_installment' then perform staff_loan_set_installment(t.loan_id, 10, 'gate test');
        when 'record_cash_payment' then perform staff_loan_record_cash_payment(t.loan_id, 1, '2026-10-01');
        when 'write_off' then perform staff_loan_write_off(t.loan_id, 'gate test');
      end case;
      raise exception 'undo' using errcode = 'P0099';
    exception
      when sqlstate 'P0099' then o := o || jsonb_build_object(k, 'allowed');
      when others then o := o || jsonb_build_object(k, SQLSTATE || ' ' || SQLERRM);
    end;
  end loop;
  return o;
end $$;
grant execute on function public.wg_probe(uuid) to authenticated;

set role authenticated;
create temp table wg_result as
select v.role, public.wg_probe(v.uid) as r
  from (values
    ('caregiver',                     'a0000000-0000-0000-0000-000000000001'::uuid),
    ('accounting_manager',            'a0000000-0000-0000-0000-000000000002'::uuid),
    ('resident_services_coordinator', 'a0000000-0000-0000-0000-000000000007'::uuid),
    ('app_manager',                   'a0000000-0000-0000-0000-000000000004'::uuid),
    ('executive_director',            'a0000000-0000-0000-0000-000000000005'::uuid),
    ('office_manager',                'a0000000-0000-0000-0000-000000000006'::uuid)) v(role, uid);
reset role;

select '--- six advance writers per role, as authenticated (has_finance_access stub = true) ---' as t;
select role, r->>'create' as "create", r->>'pause' as pause, r->>'resume' as resume,
       r->>'set_installment' as set_inst, r->>'record_cash_payment' as cash, r->>'write_off' as write_off
  from wg_result order by role;

do $$
declare x record; k text; v text;
begin
  for x in select role, r from wg_result loop
    foreach k in array array['create','pause','resume','set_installment','record_cash_payment','write_off'] loop
      v := x.r->>k;
      if x.role in ('caregiver','accounting_manager','resident_services_coordinator') then
        if v is distinct from '42501 Not authorized to change worker loans' then
          raise exception 'FAILED: % was not refused by staff_loan_%: %', x.role, k, v;
        end if;
      else
        if v is null or v like '42501%' then
          raise exception 'FAILED: % was refused by staff_loan_%: %', x.role, k, v;
        end if;
      end if;
    end loop;
  end loop;
  if (select h from wg_before) is distinct from
     (select md5(string_agg(l::text, '|' order by l.id)) from staff_loan l) then
    raise exception 'FAILED: the probe left a write behind';
  end if;
  raise notice 'write gate: caregiver / accounting_manager / resident_services_coordinator refused (42501) by all six writers; app_manager / executive_director / office_manager not refused; nothing left behind';
end $$;
