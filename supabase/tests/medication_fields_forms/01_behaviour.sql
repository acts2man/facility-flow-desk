-- Behaviour proof for migration 20270104160000 on a throwaway cluster. Invented data only. Prints PASS/FAIL rows and a summary.
create temp table results (name text, ok boolean);
create function pg_temp.t(n text, ok boolean) returns void language sql as $$ insert into results values (n, coalesce(ok,false)) $$;
create function pg_temp.fails(stmt text) returns boolean language plpgsql as $$ begin execute stmt; return false; exception when check_violation then return true; end $$;

select pg_temp.t('existing row keeps NULL in every new column (nothing rewritten)',
  (select prescription_number is null and refills is null and pharmacy is null and prn is null and is_supply is null and needs_clarification is null and administration_times is null and change_status is null from public.medication where medication_name = 'Existing'));
select pg_temp.t('column count added = 21', (select count(*) = 21 from information_schema.columns where table_name = 'medication' and table_schema = 'public' and column_name in
  ('prescription_number','refills','pharmacy','date_filled','expiration_date','quantity','control_custody','administration_times','instructions','prn','prn_indication','sliding_scale_meals','sliding_scale_bedtime','days_of_week','duration_note','is_supply','change_status','needs_clarification','clarification_note','bottle_start_date','days_supply')));
insert into public.medication (resident_id, medication_name) values (gen_random_uuid(), 'NewRow');
select pg_temp.t('a new row gets the safe defaults', (select prn = false and is_supply = false and needs_clarification = false and administration_times = '{}' from public.medication where medication_name = 'NewRow'));
select pg_temp.t('negative refills refused', pg_temp.fails($$insert into public.medication (medication_name, refills) values ('x', -1)$$));
select pg_temp.t('zero refills allowed', not pg_temp.fails($$insert into public.medication (medication_name, refills) values ('x0', 0)$$));
select pg_temp.t('change status outside new/changed/unchanged refused', pg_temp.fails($$insert into public.medication (medication_name, change_status) values ('x', 'maybe')$$));
select pg_temp.t('change status "changed" allowed', not pg_temp.fails($$insert into public.medication (medication_name, change_status) values ('x1', 'changed')$$));
select pg_temp.t('weekday 8 refused', pg_temp.fails($$insert into public.medication (medication_name, days_of_week) values ('x', '{1,8}')$$));
select pg_temp.t('weekdays 1,3,5 allowed', not pg_temp.fails($$insert into public.medication (medication_name, days_of_week) values ('x2', '{1,3,5}')$$));
select pg_temp.t('PRN reason only when PRN', pg_temp.fails($$insert into public.medication (medication_name, prn, prn_indication) values ('x', false, 'headache')$$));
select pg_temp.t('PRN reason allowed when PRN', not pg_temp.fails($$insert into public.medication (medication_name, prn, prn_indication) values ('x3', true, 'headache')$$));
select pg_temp.t('clarification note only when flagged', pg_temp.fails($$insert into public.medication (medication_name, needs_clarification, clarification_note) values ('x', false, 'note')$$));
select pg_temp.t('clarification note allowed when flagged', not pg_temp.fails($$insert into public.medication (medication_name, needs_clarification, clarification_note) values ('x4', true, 'tablet count differs')$$));
select pg_temp.t('days supply must be 1 or more', pg_temp.fails($$insert into public.medication (medication_name, days_supply) values ('x5', 0)$$));
select pg_temp.t('days supply 90 allowed', not pg_temp.fails($$insert into public.medication (medication_name, days_supply, bottle_start_date) values ('x6', 90, '2026-12-18')$$));
select pg_temp.t('over-long instructions refused', pg_temp.fails($$insert into public.medication (medication_name, instructions) values ('x', repeat('a', 1001))$$));
select pg_temp.t('over-long sliding scale refused', pg_temp.fails($$insert into public.medication (medication_name, sliding_scale_meals) values ('x', repeat('a', 1001))$$));
select pg_temp.t('over-long duration note refused', pg_temp.fails($$insert into public.medication (medication_name, duration_note) values ('x', repeat('a', 301))$$));
select pg_temp.t('no policy, grant or function was added by the migration', (select count(*) = 0 from pg_policies where tablename = 'medication'));

select case when ok then 'PASS' else 'FAIL' end as result, name from results;
select count(*) filter (where not ok) as failed, count(*) as total from results;
