-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ── 1. An agreed payment day, per billing profile ──────────────────────────
-- Two residents pay around the 20th by agreement, but the due date comes from
-- the payer alias and is the 4th. Changing the due date would be wrong: the
-- money IS due the 4th and the invoice must say so. What differs is when we
-- start treating it as late.
alter table billing_profile
  add column if not exists expected_payment_day int,
  add column if not exists expected_payment_note text;

alter table billing_profile drop constraint if exists billing_profile_expected_day_chk;
alter table billing_profile add constraint billing_profile_expected_day_chk
  check (expected_payment_day is null or expected_payment_day between 1 and 31);

comment on column billing_profile.expected_payment_day is
  'Day of the month this payer has AGREED to pay, where that differs from the
   invoice due date. The invoice still states its real due date. Collections
   simply does not treat the account as late until this day has passed, and no
   late fee applies before it. Null = the ordinary due date and grace apply.';

-- ── 2. Payment plans ───────────────────────────────────────────────────────
create table if not exists collection_payment_plan (
  id                 uuid primary key default gen_random_uuid(),
  collection_case_id uuid not null references collection_case(id) on delete cascade,
  resident_id        uuid references resident(id),
  -- NULL means "they will send what they can". That is a real arrangement, not
  -- a missing value: the commitment is THAT they pay, not how much.
  expected_amount    numeric(12,2),
  frequency          text not null default 'monthly',
  expected_day       int,
  starts_on          date not null default (now() at time zone 'America/Los_Angeles')::date,
  ends_on            date,
  status             text not null default 'active',
  agreed_with        text,
  agreed_on          date,
  terms_note         text,
  consecutive_misses int not null default 0,
  last_met_period    date,
  created_by         text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint cpp_frequency_chk check (frequency in ('monthly','twice_monthly','weekly')),
  constraint cpp_status_chk check (status in ('active','completed','broken','cancelled')),
  constraint cpp_day_chk check (expected_day is null or expected_day between 1 and 31)
);

create unique index if not exists cpp_one_active_per_case
  on collection_payment_plan (collection_case_id) where status = 'active';

comment on table collection_payment_plan is
  'A negotiated arrangement to pay a balance down over time. While a plan is
   active AND current, its case does NOT appear in the collections queue at all
   — the arrangement is working and there is nothing to chase. It surfaces only
   when a period is missed.

   A payment arriving under a plan is NEVER logged as a collection_effort. The
   accountant did not make that happen, and crediting it would put work on the
   performance scoreboard that nobody did.';

alter table collection_payment_plan enable row level security;
create policy cpp_read on collection_payment_plan for select to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager','resident_services_coordinator']));
create policy cpp_write on collection_payment_plan for all to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']))
  with check (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']));

create trigger cpp_touch before update on collection_payment_plan
  for each row execute function set_updated_at();

-- ── 3. Has this plan's current period been met? ────────────────────────────
-- With an expected amount, met = at least that much received in the period.
-- With NO expected amount, ANY payment meets it, because "we will send what we
-- can" is a promise to send, not a promise of a figure.
create or replace function payment_plan_period_status(p_plan_id uuid, p_as_of date default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  pl record; cc record;
  v_start date; v_due date; v_paid numeric; v_met boolean; v_balance numeric;
  v_months_left numeric;
begin
  select * into pl from collection_payment_plan where id = p_plan_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'plan not found'); end if;
  select * into cc from collection_case where id = pl.collection_case_id;

  v_start := date_trunc('month', v_as_of)::date;
  v_due := case when pl.expected_day is null then (v_start + interval '1 month - 1 day')::date
                else least(v_start + (pl.expected_day - 1), (v_start + interval '1 month - 1 day')::date) end;

  select coalesce(sum(p.amount),0) into v_paid
  from accounting_payment p
  join accounting_invoice ai on ai.id = p.invoice_id
  where coalesce(p.is_soft_deleted,false) = false
    and ai.resident_id = cc.resident_id
    and ai.payer_alias_id = cc.payer_alias_id
    and p.payment_date >= v_start
    and p.payment_date < (v_start + interval '1 month')::date;

  v_met := case when pl.expected_amount is null then v_paid > 0
                else v_paid >= pl.expected_amount end;

  select coalesce(balance_due,0) into v_balance from collection_case where id = pl.collection_case_id;
  v_months_left := case when coalesce(pl.expected_amount,0) > 0 and v_balance > 0
                        then ceil(v_balance / pl.expected_amount) else null end;

  return jsonb_build_object(
    'ok', true, 'plan_id', pl.id, 'period_start', v_start, 'expected_by', v_due,
    'expected_amount', pl.expected_amount, 'received_this_period', v_paid,
    'met', v_met, 'overdue_in_period', (not v_met and v_as_of > v_due),
    'balance', v_balance, 'months_to_clear', v_months_left,
    'consecutive_misses', pl.consecutive_misses, 'status', pl.status);
end $$;

grant execute on function payment_plan_period_status(uuid, date) to authenticated;
