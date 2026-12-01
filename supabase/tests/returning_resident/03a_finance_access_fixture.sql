-- What the finance gate needs that the returning-resident fixture does not model: an invoice `number`, the
-- finance_access_grant table, a real has_finance_access(), and one login per seat the gate must judge.
--
-- This file is applied BEFORE the migration under test, because can_suggest_billing_rate() is `language sql` and so
-- PostgreSQL resolves has_finance_access() when the function is CREATED. On live that dependency has existed since
-- the finance-access work; here it has to be put in place first. Keeping the predicate `language sql` is deliberate:
-- a missing dependency should fail loudly at apply time rather than at the first call.
\set ON_ERROR_STOP 1
-- What the fixture does not model yet. `has_finance_access()` is reproduced with LIVE'S OWN THREE ARMS (platform
-- admin, the accounting department, a current finance_access_grant); only the container type differs, because this
-- fixture models `departments` as text[] where live uses jsonb. The predicate under test
-- (can_suggest_billing_rate) is the real one from the migration, not a stub.
alter table public.accounting_invoice add column if not exists number text;
alter table public.accounting_invoice add column if not exists is_soft_deleted boolean default false;
create table if not exists public.finance_access_grant (
  user_id uuid, starts_on date, expires_on date, revoked_at timestamptz);
create or replace function public.has_finance_access() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from user_profile up
     where up.id = auth.uid() and up.is_active
       and (up.role = 'admin' or up.department = 'accounting'
            or (up.departments is not null and 'accounting' = any(up.departments)))
  ) or exists (
    select 1 from finance_access_grant g
      join user_profile up on up.id = g.user_id and up.is_active
     where g.user_id = auth.uid() and g.revoked_at is null
       and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$$;

-- The seats. Ids are stable so each assertion names who it is acting as.
insert into public.user_profile (id, email, is_active, role, department, departments) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'acct@example.test',      true, 'user',  'accounting',        null),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'platadmin@example.test', true, 'admin', null,                null),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'rsc2@example.test',      true, 'user',  'resident_services', null),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'caregiver@example.test', true, 'user',  'care',              null),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'agent@example.test',     true, 'user',  'placement',         null),
  ('aaaaaaaa-0000-0000-0000-000000000006', 'granted@example.test',   true, 'user',  'placement',         null),
  ('aaaaaaaa-0000-0000-0000-000000000007', 'inactive@example.test',  false,'admin', 'accounting',        null),
  ('aaaaaaaa-0000-0000-0000-000000000008', 'deptarr@example.test',   true, 'user',  null,                array['accounting'])
on conflict (id) do nothing;
insert into public.finance_access_grant (user_id, starts_on, expires_on, revoked_at) values
  ('aaaaaaaa-0000-0000-0000-000000000006', current_date - 1, current_date + 30, null);

-- A resident with one payer, one full-month invoice: the figure the wizard prefills.
insert into public.billing_profile (id, resident_id, payer_alias_id, status, billing_active, is_soft_deleted)
values ('bbbbbbbb-0000-0000-0000-000000000001', '66666666-6666-6666-6666-666666666666',
        'cccccccc-0000-0000-0000-000000000001', 'ended', false, false);
insert into public.accounting_invoice (resident_id, billing_profile_id, period_start, period_end, total, number, status)
values ('66666666-6666-6666-6666-666666666666', 'bbbbbbbb-0000-0000-0000-000000000001',
        '2026-05-01', '2026-05-31', 6500, 'LLC01-INV-2026-0042', 'paid');

