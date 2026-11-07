-- supabase/tests/backfill_payment_merge/01_pairs_report.sql
--
-- READ-ONLY report. Lists the 145 batch-vs-check backfill payment duplicates on
-- `contractor_payment`, per the pairing rule set in the owner's task
-- (2026-11-07):
--
--   payee     = coalesce(contractor_payment.staff_id, vendor.staff_id via vendor_id)
--   same     : payee + llc_id
--   amount   : check row net_amount = batch row coalesce(gross, net_amount)
--   dates    : abs(pay_date difference) <= 6 days
--   status   : both <> 'voided'
--
-- The 3,736 'disbursement_backfill' rows recorded what was EARNED (from payout
-- batches: period, days, rate, gross; method 'other'). The 264
-- 'check_register_backfill' rows recorded how it was PAID (method 'check',
-- check register entry attached, net_amount only). When a check paid a batch
-- payout, both rows exist — i.e. the payment is recorded twice and
-- `get_staff_1099_totals()` sums every non-voided taxable row, inflating 1099s.
--
-- This script does NOT modify data. Run on live via the Supabase MCP or the
-- SQL editor; it ends with no COMMIT / ROLLBACK (pure SELECTs).
--
-- Sections:
--   1. Pair-detail listing (person, company, check #, check date, batch date,
--      amount, c.id, d.id)
--   2. Per-company subtotal + pair count
--   3. Grand total + overall pair count + structural counts
--   4. The 11 "close-but-mismatched" check rows (<=3 days from a batch row at
--      a DIFFERENT amount): for the owner to eyeball; the merge never touches
--      them
--   5. The multi-twin flag (any batch row matched by more than one check row).
--      Under the stated rule the owner asserts 1:1; this section is the proof
--      that still holds, or the evidence that it does not.
--
-- Everything is derived; nothing is cached.

\echo ''
\echo '=============================================================='
\echo 'SECTION 1 — 145 pair detail'
\echo '=============================================================='

with d as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         coalesce(cp.gross, cp.net_amount) as batch_amount,
         cp.pay_date
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'disbursement_backfill'
     and cp.status <> 'voided'
), c as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         cp.net_amount as check_amount,
         cp.pay_date,
         cp.reference,
         cp.check_register_id
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'check_register_backfill'
     and cp.status <> 'voided'
)
select s.first_name || ' ' || s.last_name as person,
       l.name                              as company,
       c.reference                         as check_number,
       c.pay_date                          as check_date,
       d.pay_date                          as batch_date,
       c.check_amount                      as amount,
       c.id                                as c_id,
       d.id                                as d_id
  from c
  join d
    on d.payee_staff_id = c.payee_staff_id
   and d.llc_id         = c.llc_id
   and d.batch_amount   = c.check_amount
   and abs(c.pay_date - d.pay_date) <= 6
  left join public.staff s on s.id = c.payee_staff_id
  left join public.llc   l on l.llc_id = c.llc_id
 order by l.name, s.last_name, s.first_name, c.pay_date, c.reference;

\echo ''
\echo '=============================================================='
\echo 'SECTION 2 — per-company subtotal'
\echo '=============================================================='

with d as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         coalesce(cp.gross, cp.net_amount) as batch_amount,
         cp.pay_date
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'disbursement_backfill'
     and cp.status <> 'voided'
), c as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         cp.net_amount as check_amount,
         cp.pay_date
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'check_register_backfill'
     and cp.status <> 'voided'
), pairs as (
  select c.id as c_id, d.id as d_id, c.llc_id, c.check_amount
    from c join d
      on d.payee_staff_id = c.payee_staff_id
     and d.llc_id         = c.llc_id
     and d.batch_amount   = c.check_amount
     and abs(c.pay_date - d.pay_date) <= 6
)
select l.name                       as company,
       count(*)                     as pair_count,
       round(sum(p.check_amount),2) as subtotal
  from pairs p
  left join public.llc l on l.llc_id = p.llc_id
 group by l.name
 order by l.name;

\echo ''
\echo '=============================================================='
\echo 'SECTION 3 — grand totals and structural counts'
\echo '=============================================================='

with d as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         coalesce(cp.gross, cp.net_amount) as batch_amount,
         cp.pay_date
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'disbursement_backfill'
     and cp.status <> 'voided'
), c as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         cp.net_amount as check_amount,
         cp.pay_date
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'check_register_backfill'
     and cp.status <> 'voided'
), pairs as (
  select c.id as c_id, d.id as d_id, c.check_amount
    from c join d
      on d.payee_staff_id = c.payee_staff_id
     and d.llc_id         = c.llc_id
     and d.batch_amount   = c.check_amount
     and abs(c.pay_date - d.pay_date) <= 6
)
select
  count(*)                            as pair_rows,
  count(distinct c_id)                as distinct_check_rows,
  count(distinct d_id)                as distinct_batch_rows,
  (select count(*) from (select c_id from pairs group by c_id having count(*) > 1) x)
                                      as check_rows_with_multiple_batch_twins,
  (select count(*) from (select d_id from pairs group by d_id having count(*) > 1) x)
                                      as batch_rows_with_multiple_check_twins,
  round(sum(check_amount),2)          as grand_total
  from pairs;

\echo ''
\echo '=============================================================='
\echo 'SECTION 4 — the 11 close-but-mismatched check rows'
\echo '           (<=3 days from a batch row at a DIFFERENT amount)'
\echo '           NO CHANGE: for the owner to eyeball only'
\echo '=============================================================='

with d_all as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         coalesce(cp.gross, cp.net_amount) as batch_amount,
         cp.pay_date
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'disbursement_backfill'
     and cp.status <> 'voided'
), c_all as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         cp.net_amount as check_amount,
         cp.pay_date,
         cp.reference
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'check_register_backfill'
     and cp.status <> 'voided'
), c_matched as (
  select distinct c.id as c_id
    from c_all c join d_all d
      on d.payee_staff_id = c.payee_staff_id
     and d.llc_id         = c.llc_id
     and d.batch_amount   = c.check_amount
     and abs(c.pay_date - d.pay_date) <= 6
), c_unmatched as (
  select c.*
    from c_all c
   where not exists (select 1 from c_matched m where m.c_id = c.id)
), nearby as (
  select c.id as c_id, c.payee_staff_id, c.llc_id,
         c.check_amount, c.pay_date as check_date, c.reference,
         (select array_agg(row(d.pay_date, d.batch_amount)::text order by abs(d.pay_date - c.pay_date))
            from d_all d
           where d.payee_staff_id = c.payee_staff_id
             and d.llc_id         = c.llc_id
             and abs(d.pay_date - c.pay_date) <= 3
             and d.batch_amount <> c.check_amount) as nearby_batches
    from c_unmatched c
)
select s.first_name || ' ' || s.last_name as person,
       l.name                              as company,
       n.reference                         as check_number,
       n.check_amount,
       n.check_date,
       n.nearby_batches
  from nearby n
  left join public.staff s on s.id = n.payee_staff_id
  left join public.llc   l on l.llc_id = n.llc_id
 where n.nearby_batches is not null
 order by l.name, s.last_name, s.first_name, n.check_date;

\echo ''
\echo '=============================================================='
\echo 'SECTION 5 — the multi-twin flag'
\echo '           (any batch row matched by more than one check row,'
\echo '            OR any check row matched by more than one batch row)'
\echo '=============================================================='

with d as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         coalesce(cp.gross, cp.net_amount) as batch_amount,
         cp.pay_date, cp.period_start, cp.period_end, cp.days
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'disbursement_backfill'
     and cp.status <> 'voided'
), c as (
  select cp.id,
         coalesce(cp.staff_id, v.staff_id) as payee_staff_id,
         cp.llc_id,
         cp.net_amount as check_amount,
         cp.pay_date, cp.reference, cp.check_register_id
    from public.contractor_payment cp
    left join public.vendor v on v.id = cp.vendor_id
   where cp.source = 'check_register_backfill'
     and cp.status <> 'voided'
), pairs as (
  select c.id as c_id, d.id as d_id, c.payee_staff_id, c.llc_id,
         c.check_amount, c.pay_date as check_date, d.pay_date as batch_date,
         abs(c.pay_date - d.pay_date) as day_gap, c.reference as c_ref,
         d.period_start, d.period_end, d.days
    from c join d
      on d.payee_staff_id = c.payee_staff_id
     and d.llc_id         = c.llc_id
     and d.batch_amount   = c.check_amount
     and abs(c.pay_date - d.pay_date) <= 6
), multi_d as (
  select d_id, count(*) as twins from pairs group by d_id having count(*) > 1
), multi_c as (
  select c_id, count(*) as twins from pairs group by c_id having count(*) > 1
)
select 'batch-row-with-multiple-check-twins' as flag,
       p.d_id, p.c_id,
       s.first_name || ' ' || s.last_name   as person,
       l.name                                as company,
       p.check_amount, p.check_date, p.batch_date, p.day_gap,
       p.c_ref                               as check_number,
       p.period_start, p.period_end, p.days  as batch_days
  from pairs p
  join multi_d m on m.d_id = p.d_id
  left join public.staff s on s.id = p.payee_staff_id
  left join public.llc   l on l.llc_id = p.llc_id
 union all
select 'check-row-with-multiple-batch-twins' as flag,
       p.d_id, p.c_id,
       s.first_name || ' ' || s.last_name   as person,
       l.name                                as company,
       p.check_amount, p.check_date, p.batch_date, p.day_gap,
       p.c_ref                               as check_number,
       p.period_start, p.period_end, p.days  as batch_days
  from pairs p
  join multi_c m on m.c_id = p.c_id
  left join public.staff s on s.id = p.payee_staff_id
  left join public.llc   l on l.llc_id = p.llc_id
 order by 1, 2, 3;
