-- "Checks to cut" list — the day-before-payout live-check prep list for Accounting.
--
-- WHAT THIS IS
-- Someone hand-builds a CSV of the live checks to prep and emails it to the
-- accountant the day before each payout. This migration makes that list
-- derivable and the send automatable. It READS and FORMATS payout data — it
-- never computes or records a payout. get_period_payout_preview stays the one
-- source of who is owed; this file only shapes its live-check rows into the
-- accountant's list.
--
-- SCOPE OF THIS MIGRATION (PR "a" of three)
--   1. US federal banking-holiday helpers — a pay_date on one is surfaced, never
--      moved (moving it is the owner's call).
--   2. public.payout_check_list(start, end) — the enriched rows for one pay
--      period: the live checks to cut (grouped by paying LLC, name within),
--      each worker's multi-check "paperclip" marks, and a SEPARATE tail section
--      of workers owed money whose payment_method is unset (surface, never cut).
--   3. public.payout_check_list_dispatch — an idempotency + audit log so the
--      daily scheduled send fires at most once per period, and every manual send
--      is recorded.
--   4. A pg_cron job, registered DISABLED, that at 07:05 PT calls the
--      send-payout-check-list edge function for any period paying TOMORROW.
--
-- CUTOVER HOLD: like the insurance-verification generator, nothing here runs on
-- its own. The migration is applied at cutover; the cron job is created
-- inactive; the edge function is deployed separately; and only then is the job
-- switched on AFTER a reviewed dry run. This session does NOT apply it.
--
-- CHECK-vs-ACH: the filter is staff.payment_method ('live_check' | 'direct_deposit'
-- | NULL). disbursement_entry.payment_method is unpopulated in live data and is
-- NOT used. NULL is neither cut nor dropped — it lands in the tail section.
--
-- 1099 CORRECTNESS: the amount is the GROSS payout. Where a worker advance is
-- being recovered, the gross and the deduction are shown in separate columns and
-- the net (what the check is written for) alongside — never a single netted
-- figure that would under-report 1099 income.

begin;

-- ── 1. US federal banking-holiday helpers ────────────────────────────────────
-- Federal Reserve observance: a fixed-date holiday on SUNDAY is observed the
-- following Monday (banks closed Monday); on SATURDAY the Fed does NOT close and
-- banks are open the preceding Friday (so no bank holiday for a Saturday date or
-- its Friday). Floating Monday/Thursday holidays are on their weekday already.
-- Immutable and pure so they can back a generated column or an index later.

-- The Fed closure date for a fixed-date holiday in year y, or NULL if that
-- year's occurrence causes no closure (fell on a Saturday).
create or replace function public._fed_fixed_closure(p_year int, p_month int, p_day int)
returns date
language sql
immutable
as $$
  select case extract(isodow from d)
           when 7 then d + 1     -- Sunday  -> observed Monday
           when 6 then null      -- Saturday-> Fed open Friday, no closure
           else d
         end
  from (select make_date(p_year, p_month, p_day) as d) x;
$$;

-- The n-th p_dow (ISO 1=Mon..7=Sun) of a month.
create or replace function public._nth_dow_of_month(p_year int, p_month int, p_dow int, p_n int)
returns date
language sql
immutable
as $$
  select (make_date(p_year, p_month, 1)
          + (((p_dow - extract(isodow from make_date(p_year, p_month, 1))::int) + 7) % 7)
          + (p_n - 1) * 7)::date;
$$;

-- The last p_dow of a month.
create or replace function public._last_dow_of_month(p_year int, p_month int, p_dow int)
returns date
language sql
immutable
as $$
  select (le - (((extract(isodow from le)::int - p_dow) + 7) % 7))::date
  from (select (date_trunc('month', make_date(p_year, p_month, 1)) + interval '1 month - 1 day')::date as le) x;
$$;

-- The name of the US federal banking holiday on d, or NULL. Covers all eleven
-- federal holidays with correct Fed observance. All pay_dates are Fridays, so in
-- practice only the fixed-date holidays can collide, but the floating ones are
-- included so the function is correct for any date the UI might test.
create or replace function public.us_federal_banking_holiday_name(d date)
returns text
language sql
immutable
as $$
  with y as (select extract(year from d)::int yr)
  select case
    when d = public._fed_fixed_closure(yr, 1, 1)   then 'New Year''s Day'
    when d = public._nth_dow_of_month(yr, 1, 1, 3)  then 'Birthday of Martin Luther King, Jr.'
    when d = public._nth_dow_of_month(yr, 2, 1, 3)  then 'Washington''s Birthday'
    when d = public._last_dow_of_month(yr, 5, 1)    then 'Memorial Day'
    when d = public._fed_fixed_closure(yr, 6, 19)  then 'Juneteenth National Independence Day'
    when d = public._fed_fixed_closure(yr, 7, 4)   then 'Independence Day'
    when d = public._nth_dow_of_month(yr, 9, 1, 1)  then 'Labor Day'
    when d = public._nth_dow_of_month(yr, 10, 1, 2) then 'Columbus Day'
    when d = public._fed_fixed_closure(yr, 11, 11)  then 'Veterans Day'
    when d = public._nth_dow_of_month(yr, 11, 4, 4) then 'Thanksgiving Day'
    when d = public._fed_fixed_closure(yr, 12, 25)  then 'Christmas Day'
    else null
  end
  from y;
$$;

create or replace function public.is_us_federal_banking_holiday(d date)
returns boolean
language sql
immutable
as $$ select public.us_federal_banking_holiday_name(d) is not null; $$;

comment on function public.us_federal_banking_holiday_name(date) is
  'US federal banking (Federal Reserve) holiday name for the date, or NULL. '
  'Fixed-date holidays: Sunday observed Monday; Saturday not observed (Fed open '
  'the preceding Friday). Pure/immutable.';

-- ── 2. The list ───────────────────────────────────────────────────────────────
-- One row per live check to cut, plus a tail section (category='method_unset')
-- of workers owed money whose payment_method is not set. Direct-deposit workers
-- are excluded entirely. Supplemental "pay as its own transaction" preview rows
-- are excluded — they are not part of this run's checks.
create or replace function public.payout_check_list(p_period_start date, p_period_end date)
returns table (
  category           text,      -- 'check' | 'method_unset'
  seq                integer,   -- 1..n within the category, in display order
  paying_llc         text,
  llc_label          text,
  worker             text,
  gross              numeric,   -- days x rate — the 1099 figure
  deduction          numeric,   -- loan installment recovered (advance payback)
  adjustments        numeric,   -- other payroll adjustments, signed
  net_check          numeric,   -- what the check is written for (gross - deduction + adjustments)
  memo               text,      -- "Pay period MM/DD/YY-MM/DD/YY"
  checks_for_worker  integer,   -- live checks this worker gets this period
  check_index        integer,   -- 1..checks_for_worker
  multi              boolean,    -- worker gets more than one check
  other_llcs         text,      -- the other paying LLCs this worker also has a check from
  note               text       -- paperclip + adjustment explanation, ready to print
)
language sql
stable
set search_path to 'public'
as $$
  with pv as (
    select v.worker, v.paying_llc, v.gross, v.loan_deduction, v.adjustments, v.net_payout, v.payment_method
    from public.get_period_payout_preview(p_period_start, p_period_end) v
    where coalesce(v.supplemental, false) = false
  ),
  memo as (
    select 'Pay period ' || to_char(p_period_start, 'MM/DD/YY') || '-' || to_char(p_period_end, 'MM/DD/YY') as txt
  ),
  checks as (
    select p.* from pv p
    where p.payment_method = 'live_check' and coalesce(p.net_payout, 0) <> 0
  ),
  checks_enriched as (
    select c.*,
           count(*)      over (partition by c.worker)                                  as checks_for_worker,
           row_number()  over (partition by c.worker order by c.paying_llc, c.net_payout desc) as check_index,
           (select string_agg(distinct public.payout_llc_label(c2.paying_llc), ', ')
              from checks c2
             where c2.worker = c.worker and c2.paying_llc is distinct from c.paying_llc) as other_llcs
    from checks c
  ),
  check_rows as (
    select
      'check'::text as category,
      row_number() over (order by public.payout_llc_label(ce.paying_llc), lower(ce.worker), ce.check_index)::int as seq,
      ce.paying_llc,
      public.payout_llc_label(ce.paying_llc) as llc_label,
      ce.worker,
      round(coalesce(ce.gross, 0), 2)          as gross,
      round(coalesce(ce.loan_deduction, 0), 2) as deduction,
      round(coalesce(ce.adjustments, 0), 2)    as adjustments,
      round(coalesce(ce.net_payout, 0), 2)     as net_check,
      (select txt from memo)                   as memo,
      ce.checks_for_worker::int,
      ce.check_index::int,
      (ce.checks_for_worker > 1)               as multi,
      ce.other_llcs,
      trim(both ' ' from
        case when ce.checks_for_worker > 1
             then 'PAPERCLIP: check ' || ce.check_index || ' of ' || ce.checks_for_worker
                  || coalesce(' (also ' || ce.other_llcs || ')', '') || '. '
             else '' end
        ||
        case when coalesce(ce.loan_deduction, 0) <> 0
             then 'Gross ' || to_char(coalesce(ce.gross,0), 'FM999999990.00')
                  || ' less advance recovery ' || to_char(coalesce(ce.loan_deduction,0), 'FM999999990.00') || '. '
             else '' end
        ||
        case when coalesce(ce.adjustments, 0) <> 0
             then 'Net includes ' || (case when ce.adjustments > 0 then '+' else '' end)
                  || to_char(ce.adjustments, 'FM999999990.00') || ' adjustment. '
             else '' end
      ) as note
    from checks_enriched ce
  ),
  unset_rows as (
    select
      'method_unset'::text as category,
      row_number() over (order by public.payout_llc_label(p.paying_llc), lower(p.worker))::int as seq,
      p.paying_llc,
      public.payout_llc_label(p.paying_llc) as llc_label,
      p.worker,
      round(coalesce(p.gross, 0), 2)          as gross,
      round(coalesce(p.loan_deduction, 0), 2) as deduction,
      round(coalesce(p.adjustments, 0), 2)    as adjustments,
      round(coalesce(p.net_payout, 0), 2)     as net_check,
      (select txt from memo)                  as memo,
      0::int  as checks_for_worker,
      0::int  as check_index,
      false   as multi,
      null::text as other_llcs,
      'Payment method not set — confirm with Leadership before paying.'::text as note
    from pv p
    where p.payment_method is null and coalesce(p.gross, 0) > 0
  )
  select * from check_rows
  union all
  select * from unset_rows
  order by 1 desc, 2;   -- 'method_unset' sorts after 'check' (desc), seq within
$$;

comment on function public.payout_check_list(date, date) is
  'The day-before-payout live-check prep list for one pay period, from '
  'get_period_payout_preview. category=check are the checks to cut (grouped by '
  'paying LLC, name within, multi-check rows marked for paperclipping). '
  'category=method_unset are workers owed money with no payment_method set — '
  'surface only, never cut. Direct-deposit workers are excluded. Reads only.';

revoke all on function public.payout_check_list(date, date) from public;
grant execute on function public.payout_check_list(date, date) to authenticated, service_role;

-- ── 3. Dispatch log — idempotency + audit ────────────────────────────────────
-- One row per send. A scheduled send is idempotent: the partial unique index
-- means the daily cron can only create ONE scheduled row per period, so running
-- it twice sends once. Manual sends ('manual' / a "send to me" test) are always
-- allowed and always recorded — that is the point of the manual trigger.
create table if not exists public.payout_check_list_dispatch (
  id                 uuid primary key default gen_random_uuid(),
  period_start       date not null,
  period_end         date not null,
  pay_date           date,
  mode               text not null check (mode in ('scheduled', 'manual')),
  recipient_email    text,
  sent_to_self       boolean not null default false,
  live_check_count   integer not null default 0,
  method_unset_count integer not null default 0,
  total_gross        numeric not null default 0,
  total_net          numeric not null default 0,
  pay_date_holiday   text,
  task_id            uuid,
  dispatched_by      uuid,
  resend_id          text,
  sandbox            boolean not null default false,
  created_at         timestamptz not null default now()
);

create unique index if not exists idx_payout_check_list_dispatch_scheduled_once
  on public.payout_check_list_dispatch (period_start, period_end)
  where mode = 'scheduled';

create index if not exists idx_payout_check_list_dispatch_period
  on public.payout_check_list_dispatch (period_start, period_end, created_at desc);

alter table public.payout_check_list_dispatch enable row level security;

-- Read is payroll-gated; the edge function writes as service_role (bypasses RLS).
drop policy if exists payout_check_list_dispatch_read on public.payout_check_list_dispatch;
create policy payout_check_list_dispatch_read on public.payout_check_list_dispatch
  for select to authenticated
  using (public.can_run_payout());

grant select on public.payout_check_list_dispatch to authenticated;
grant all on public.payout_check_list_dispatch to service_role;

comment on table public.payout_check_list_dispatch is
  'Audit + idempotency log for the checks-to-cut send. One scheduled row per '
  'period (partial unique index); manual sends always allowed and logged.';

-- ── 4. Schedule — registered DISABLED ─────────────────────────────────────────
-- pg_cron is UTC. '5 14 * * *' = 07:05 PDT (06:05 PST). The edge function, in
-- scheduled mode, finds every pay_period paying TOMORROW (Pacific) and sends its
-- list — so e.g. the 09/25 payout's list goes the morning of 09/24. A period
-- with no live checks sends nothing. The daily job is safe to run every day;
-- most days it finds no payout tomorrow and does nothing.
--
-- Created active = false. It sends NOTHING until switched on — a deliberate step
-- AFTER a reviewed dry run. Toggle it through the supported pg_cron API, NOT a
-- direct write to the cron.job catalog: that catalog is owned by a privileged
-- role, so a direct DML write ('update cron.job set active …') fails under the
-- non-superuser migration applier — the exact silent-drop the migration CI lint
-- guards against.
--     -- preview a period, writes nothing:
--     select * from public.payout_check_list('2026-09-05','2026-09-18');
--     -- then, to enable:
--     select cron.alter_job((select jobid from cron.job where jobname = 'payout-check-list-daily'), active := true);
--     -- to pause:
--     select cron.alter_job((select jobid from cron.job where jobname = 'payout-check-list-daily'), active := false);
--
-- The net.http_post shape (service-role key + shared cron token from vault) is
-- this repo's established cron→edge pattern (send-alert-task-emails / send-invoices).
do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here — payout-check-list-daily not scheduled';
    return;
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise notice 'pg_net is not installed here — payout-check-list-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'payout-check-list-daily') then
    perform cron.unschedule('payout-check-list-daily');
  end if;
  v_jobid := cron.schedule(
    'payout-check-list-daily',
    '5 14 * * *',
    $job$
    select net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-payout-check-list',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || trim(both '<>' from
          (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'))),
      body := jsonb_build_object(
        'mode', 'scheduled',
        'cron_token', trim(both '<>' from
          (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))),
      timeout_milliseconds := 110000);
    $job$
  );
  -- Register the job DISABLED via the supported API (never a direct cron.job write).
  perform cron.alter_job(v_jobid, active := false);
  raise notice 'payout-check-list-daily registered but INACTIVE — enable it after a reviewed dry run';
end $$;

commit;

-- PostgREST caches the schema; without this the new functions/table 404 until
-- the API restarts on its own.
notify pgrst, 'reload schema';
