-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- The agreed payment DAY moves off billing_profile and into the arrangement
-- table with everything else.
--
-- WHY: due dates and terms are dictated by the payer alias on purpose, so that
-- nobody editing a resident's billing profile can quietly change what is owed
-- or when. Putting an "expected payment day" field on that screen reopens the
-- exact door that design closed — and it would sit next to the rate, which is
-- where the costly mistakes happen.
--
-- An arrangement is a COLLECTIONS fact, not a billing fact. It changes nothing
-- about the invoice: same amount, same due date, same terms. It only changes
-- when we start chasing. So it belongs here, behind the finance-role RLS on
-- this table, with the agreement, the date, and who agreed it recorded beside it.
alter table collection_payment_plan
  add column if not exists kind text;

update collection_payment_plan
set kind = case when expect_full_by_day is not null then 'split_payment' else 'pay_down' end
where kind is null;

alter table collection_payment_plan alter column kind set not null;
alter table collection_payment_plan alter column kind set default 'pay_down';

alter table collection_payment_plan drop constraint if exists cpp_kind_chk;
alter table collection_payment_plan add constraint cpp_kind_chk
  check (kind in ('pay_down','split_payment','agreed_date'));

comment on column collection_payment_plan.kind is
  'pay_down      - an old balance paid down over time (Grace: $25/mo, may never clear)
   split_payment - each month''s invoice paid in instalments, cleared in full (Raymundo)
   agreed_date   - NOT a plan. Full amount, later day. The invoice is unchanged;
                   collections simply does not chase before that day (Linda: 20th).';

-- Linda moves from the billing profile to an arrangement record.
insert into collection_payment_plan
  (collection_case_id, resident_id, kind, expected_amount, expected_day, frequency,
   starts_on, agreed_with, terms_note, created_by)
select '16a7034f-a673-41de-b952-72548593a59e', cc.resident_id, 'agreed_date', null, 20, 'monthly',
  '2026-09-01', 'Resident''s son',
  'Pays the full amount, but not until around the 20th. A 30-day notice is often needed to get it. Do not chase before the 20th; do chase ON the 20th.',
  'system - moved off the billing profile'
from collection_case cc where cc.id='16a7034f-a673-41de-b952-72548593a59e'
on conflict do nothing;

update billing_profile
set expected_payment_day = null, expected_payment_note = null
where id = 'ac85c9ce-6a93-4745-ab62-357c9574264e';

comment on column billing_profile.expected_payment_day is
  'DEPRECATED - do not use. Payment arrangements live in collection_payment_plan
   (kind = ''agreed_date''). Due dates and terms are dictated by the payer alias
   deliberately, and this column let an arrangement be set on the billing screen
   next to the rate, which is where costly edits happen.';
