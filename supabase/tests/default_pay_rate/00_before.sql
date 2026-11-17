-- Live dry run for 20261104162900_default_pay_rate.sql — PART 1 of 3.
--
-- HOW TO RUN: ONE execute_sql call containing, in order:
--   this file, the migration file's full text, 01_rollback_test.sql.
-- One implicit transaction. 01 always ends in RAISE EXCEPTION, so the
-- migration, the fixtures and every temp table are rolled back; the report
-- comes back as the error text. Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname in ('get_missing_pay_rates','get_timecard_overlaps','payout_prep_window'); -- 0
--   select count(*) from staff where first_name = 'ZZDRYRUN';                                                         -- 0
--
-- Signed in as Troy (app_manager, payroll tier) so the gated functions answer.
select set_config('request.jwt.claim.sub', '41e48971-5109-4b7f-b81c-02177f6cf06a', true);
select set_config('request.jwt.claims', '{"sub":"41e48971-5109-4b7f-b81c-02177f6cf06a","role":"authenticated"}', true);

-- Payout Preview with the CURRENT (old) functions: current period + the two before it.
create temp table _pv_before on commit drop as
  select p.ps, p.pe, v.*
    from (values (date '2026-10-03', date '2026-10-16'),
                 (date '2026-10-17', date '2026-10-30'),
                 (date '2026-10-31', date '2026-11-13')) p(ps, pe)
    cross join lateral public.get_period_payout_preview(p.ps, p.pe) v;

-- Every (worker, home) rate and basis with the OLD helpers.
create temp table _old_rate on commit drop as
  select r.staff_id, r.facility_id, r.pay_rate, t.pay_rate_type
    from public.payout_rate_at_home() r
    join public.payout_rate_type_at_home() t using (staff_id, facility_id);

create temp table _staff_before on commit drop as
  select id, first_name || ' ' || last_name as worker, pay_rate, pay_rate_type from staff;
create temp table _sra_before on commit drop as
  select id, staff_id, facility_id, staff_role, pay_rate, pay_rate_type from staff_role_assignment;
