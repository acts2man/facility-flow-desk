-- Admission catch-up for a start date in the future — rollback proof for
-- migration 20261031150815_admission_catchup_future_start.sql.
-- Runs against LIVE inside a transaction that ends in ROLLBACK, so nothing
-- persists (claim_invoice_number writes invoice_sequence, a table, so the
-- claimed number is released by the rollback too). Not part of the CI suite.
--
-- How to run (Supabase MCP execute_sql, or psql as postgres), ONE call:
--   begin;
--   set local lock_timeout = '10s';
--   \i supabase/tests/admission_catchup/00_capture_live_defs.sql
--   \i supabase/migrations/20261031150815_admission_catchup_future_start.sql
--   \i supabase/tests/admission_catchup/01_future_start_rollback_test.sql
--   rollback;
-- With execute_sql, paste the three files between "begin;" and "rollback;";
-- the last SELECT is the result. Afterwards confirm the throwaway resident
-- does not exist (select count(*) from resident where id = 'eeeeeeee-…0031').
--
-- Case: a throwaway resident placed in a free bed of a regular home with an
-- ACTIVE assignment starting 3 days after today (Pacific), activated with
-- MasterCare Long-Term primary (rate 6734.96) + Private Pay (Resident's
-- Portion) secondary (2165.04/month), run date = today. Expected:
--   (a) one prorated_admission invoice on the PP profile, period start_date
--       through the day before the first full period, amount = segment math;
--   (b) two billing_audit_log rows, action 'admission_catchup' (primary:
--       MC LT has no stub; secondary: the invoice);
--   (c) PP next_invoice_date = the anchor of the first full period after the
--       window (billing_period_start(nid) = period_end + 1).

create temp table zz_out(seq serial, k text, v text);

-- 0. Line diff of the replaced functions vs live (needs 00_capture_live_defs).
insert into zz_out(k, v)
select 'diff ' || o.proname || ' ' || d.side, d.line
from zz_old_defs o
join lateral (
  select '-' as side, l as line from (
    select regexp_split_to_table(o.def, E'\n') l
    except all
    select regexp_split_to_table(replace(pg_get_functiondef(p.oid), E'\r', ''), E'\n')
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = o.proname) x
  union all
  select '+', l from (
    select regexp_split_to_table(replace(pg_get_functiondef(p.oid), E'\r', ''), E'\n') l
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = o.proname
    except all
    select regexp_split_to_table(o.def, E'\n')) y
) d on true
order by o.proname, d.side;

-- 1. Throwaway resident + future assignment.
set local app.suppress_duplicate_check = 'on';
create temp table zz_ctx as
select 'eeeeeeee-0000-4000-8000-000000000031'::uuid as resident_id,
       b.id as bed_id, f.id as facility_id, f.name as facility_name, f.llc_id,
       (now() at time zone 'America/Los_Angeles')::date as today,
       (now() at time zone 'America/Los_Angeles')::date + 3 as move_in
from bed b join room r on r.id = b.room_id join facility f on f.id = r.facility_id
where f.llc_id is not null and f.status = 'active'
  and coalesce(f.facility_type, '') not in ('bed_lease', 'room_and_board')
  and not exists (select 1 from assignment a where a.bed_id = b.id
                  and (a.end_date is null or a.end_date >= (now() at time zone 'America/Los_Angeles')::date))
order by b.id limit 1;

insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, assigned_facility_id)
select resident_id, 'ZZTEST', 'Catchup Future Start', date '1940-01-01', 'zztest-catchup-future-start', 'active', facility_id
from zz_ctx;
insert into assignment (resident_id, bed_id, start_date, status)
select resident_id, bed_id, move_in, 'active' from zz_ctx;

insert into zz_out(k, v)
select 'setup', format('today=%s move_in=%s bed=%s home=%s llc=%s', today, move_in, bed_id, facility_name, llc_id) from zz_ctx;

-- 2. Activate (real run, not dry run).
create temp table zz_act as
select activate_resident(
  p_resident_id      => c.resident_id,
  p_payer_alias_id   => (select id from payer_alias where canonical = 'mastercare_long_term' and active limit 1),
  p_activation_mode  => 'new_move_in',
  p_rate_amount      => 6734.96,
  p_secondary_type   => 'private_pay',
  p_secondary_amount => 2165.04,
  p_dry_run          => false) as r
from zz_ctx c;
insert into zz_out(k, v) select 'activate_resident result', r::text from zz_act;

-- 3. Profiles.
insert into zz_out(k, v)
select 'profile', format('%s | %s | start=%s | next_invoice_date=%s | rate=%s %s | billing_period_start(nid)=%s',
  bp.id, bp.payer_name, bp.start_date, bp.next_invoice_date, bp.rate_type, bp.rate_amount,
  billing_period_start(bp.next_invoice_date, coalesce(bp.recurring_frequency, 'monthly'),
                       coalesce(pa.billing_period_direction, 'forward') = 'reverse'))
from billing_profile bp join payer_alias pa on pa.id = bp.payer_alias_id
where bp.resident_id = (select resident_id from zz_ctx) order by bp.created_at, bp.payer_name;

-- 4. (a) Invoices + line items.
insert into zz_out(k, v)
select 'invoice', format('%s | %s | type=%s | status=%s | date=%s | due=%s | period %s → %s | subtotal=%s total=%s balance=%s | llc=%s | delivery=%s | notes=%s',
  i.number, bp.payer_name, i.invoice_type, i.status, i.date, i.due_date, i.period_start, i.period_end,
  i.subtotal, i.total, i.balance, i.llc_id, i.delivery_status, i.notes)
from accounting_invoice i join billing_profile bp on bp.id = i.billing_profile_id
where i.resident_id = (select resident_id from zz_ctx) order by i.number;
insert into zz_out(k, v)
select 'line item', format('%s | qty=%s unit=%s amount=%s | %s → %s', li.description, li.quantity, li.unit_price, li.amount, li.period_start, li.period_end)
from invoice_line_item li where li.resident_id = (select resident_id from zz_ctx);

-- Expected amount recomputed independently: per calendar month in the window,
-- days × monthly rate / days in that month, summed at full precision, rounded once.
insert into zz_out(k, v)
select 'expected PP segment math', format('window %s → %s | segments %s | sum %s | rounded %s',
  w.ps, w.pe, string_agg(format('%s→%s %sd×%s/%s=%s', s.s, s.e, (s.e - s.s + 1), 2165.04, s.dim,
    round((s.e - s.s + 1) * 2165.04 / s.dim, 6)), '; ' order by s.s),
  round(sum((s.e - s.s + 1) * 2165.04 / s.dim), 6), round(sum((s.e - s.s + 1) * 2165.04 / s.dim), 2))
from (select c.move_in as ps,
             billing_period_start(compute_next_invoice_date_from_start(c.move_in, '20th_of_month', null), 'monthly', false) - 1 as pe
      from zz_ctx c) w
cross join lateral (
  select greatest(m::date, w.ps) as s, least((m + interval '1 month - 1 day')::date, w.pe) as e,
         extract(day from (m + interval '1 month - 1 day'))::int as dim
  from generate_series(date_trunc('month', w.ps), date_trunc('month', w.pe), interval '1 month') m) s
group by w.ps, w.pe;

-- 5. (b) Audit rows.
insert into zz_out(k, v)
select 'audit ' || l.action, format('entity=%s %s | performed_by=%s | notes=%s | field_changes=%s',
  l.entity_type, l.entity_id, l.performed_by, l.notes, l.field_changes)
from billing_audit_log l
where l.resident_id = (select resident_id::text from zz_ctx) and l.action = 'admission_catchup'
order by l.field_changes::jsonb->>'profile_role';

-- 6. Checks.
insert into zz_out(k, v)
select 'CHECK (a) one prorated_admission invoice on PP covering move_in → day before first full period',
  case when count(*) = 1
        and min(i.period_start) = (select move_in from zz_ctx)
        and min(i.period_end) = billing_period_start(min(bp.next_invoice_date), 'monthly', false) - 1
       then 'PASS' else 'FAIL' end
from accounting_invoice i join billing_profile bp on bp.id = i.billing_profile_id
where i.resident_id = (select resident_id from zz_ctx) and i.invoice_type = 'prorated_admission'
  and bp.payer_name = 'Private Pay (Resident''s Portion)';
insert into zz_out(k, v)
select 'CHECK (a) amount = independent segment math',
  case when (select i.total from accounting_invoice i where i.resident_id = c.resident_id and i.invoice_type = 'prorated_admission')
          = (select round(sum((least((m + interval '1 month - 1 day')::date, pe) - greatest(m::date, c.move_in) + 1) * 2165.04
                    / extract(day from (m + interval '1 month - 1 day'))), 2)
             from (select billing_period_start(compute_next_invoice_date_from_start(c.move_in, '20th_of_month', null), 'monthly', false) - 1 as pe) w,
                  generate_series(date_trunc('month', c.move_in), date_trunc('month', w.pe), interval '1 month') m)
       then 'PASS' else 'FAIL' end
from zz_ctx c;
insert into zz_out(k, v)
select 'CHECK (b) two admission_catchup audit rows (primary + secondary), PP row created=true',
  case when count(*) = 2
        and count(*) filter (where l.field_changes::jsonb->>'profile_role' = 'secondary'
                               and (l.field_changes::jsonb->>'created')::boolean) = 1
       then 'PASS' else 'FAIL' end
from billing_audit_log l where l.resident_id = (select resident_id::text from zz_ctx) and l.action = 'admission_catchup';
insert into zz_out(k, v)
select 'CHECK (c) PP next_invoice_date anchors the first full period right after the window',
  case when billing_period_start(bp.next_invoice_date, 'monthly', false)
            = (select i.period_end + 1 from accounting_invoice i where i.billing_profile_id = bp.id and i.invoice_type = 'prorated_admission')
        and bp.next_invoice_date > (select today from zz_ctx)
       then 'PASS' else 'FAIL' end
from billing_profile bp where bp.resident_id = (select resident_id from zz_ctx) and bp.payer_name = 'Private Pay (Resident''s Portion)';

select seq, k, v from zz_out order by seq;
