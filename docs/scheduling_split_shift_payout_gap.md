# Split shifts are recorded but not paid on — `is_pay_home` is ignored by payout (REPORT ONLY)

**Status: reported, deliberately NOT fixed.** This is payout math. It belongs in
its own PR with its own before/after against real periods, not bundled into the
scheduling-board guardrails work that surfaced it.

---

## What was checked

Whether `get_period_payout_preview(p_start, p_end)` — the function every payout
preview and payout run reads — honours the split-shift columns on
`schedule_assignment`.

## What was found

**It does not reference them at all.**

In the repository, the current definition
(`supabase/migrations/20260905120100_payout_preview_supplemental_lines.sql`, and
every earlier definition back through
`20260904120100_payout_preview_confirmed_semantics.sql` and
`20260902130200_payout_preview_llc_aware.sql`) contains no mention of
`is_pay_home` or `split_group_id`. Confirmed against production on 2026-09-05:

```sql
select (pg_get_functiondef(p.oid) ilike '%is_pay_home%')   as mentions_is_pay_home,
       (pg_get_functiondef(p.oid) ilike '%split_group_id%') as mentions_split_group
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'get_period_payout_preview';
-- mentions_is_pay_home = false, mentions_split_group = false
```

## Why that pays a split day twice

The function builds days from a union of approved timecards and unsettled
schedule rows, then counts them:

```sql
tc     as (... one row per (staff_id, facility_id, work_date) ...),
sched  as (... schedule rows with no timecard for (staff_id, service_date) ...),
agg    as (select ... count(*) d ... from base b
             group by b.sid, b.w, b.ak, b.pl, b.pm, b.r),   -- b.pl = paying LLC
...
(r.d * r.r) as gross
```

A caregiver who genuinely splits a day across two homes produces **two** rows —
one per home — and `count(*)` counts two days. The caregiver is paid one daily
rate per day, so this is one day's work billed as two.

- **Both homes in the SAME company** — both rows land in one `(worker, paying
  LLC)` group, `d` becomes 2, and the single payout row is `2 × rate`.
- **Two DIFFERENT companies** — two `(worker, paying LLC)` rows, one day each,
  and the caregiver is paid a full day by each company.

`is_pay_home` says which one of those two should pay. Nothing reads it.

## Scale, measured on production 2026-09-05

```sql
with d as (
  select t.staff_id, t.work_date,
         count(distinct t.facility_id) as homes,
         count(distinct coalesce(st.payout_llc_override, f.llc_id)) as llcs
    from timecard t
    join facility f  on f.id  = t.facility_id
    join staff    st on st.id = t.staff_id
   where t.work_date >= date '2026-07-01'
     and coalesce(t.is_time_off, false) = false
     and t.status in ('approved', 'paid')
     and coalesce(t.pay_code, 'regular') = 'regular'
   group by t.staff_id, t.work_date
)
select count(*) filter (where homes >= 2)              as same_day_two_home_days,
       count(*) filter (where homes >= 2 and llcs = 1) as same_company_days
  from d;
-- same_day_two_home_days = 19, same_company_days = 1
```

**19** caregiver-days since 2026-07-01 carry approved or paid time at two homes
on one date. One of those has both homes in the same company (the shape that
doubles a single payout line); the other 18 split across two companies and pay a
full day from each.

And the marking that would let payout tell a split from a double-booking is
effectively unused: `schedule_assignment` has **8 rows ever** carrying a
`split_group_id` (4 groups, 4 of them flagged `is_pay_home`), the most recent on
**2026-08-04**. Every one of the 19 days above is therefore an *unmarked* pair,
indistinguishable at the database from an ordinary double-booking.

## What this PR did about it

Only the recording half, which is the half that was missing input:

- A split built from the board now **requires** the paying home to be chosen —
  it cannot be saved without one — and writes it as `is_pay_home` on that row,
  with both rows sharing one `split_group_id`.
- Nothing in the payout path was touched.

So from here forward there is a marked, unambiguous population to fix the math
against. Fixing the math without it would have had nothing to key on.

## One semantic note for whoever does the payout PR

`docs/scheduling_split_shift_migration.md` describes `is_pay_home` as "TRUE on
the **start** home row (the 07:00 clock)". The move-or-split confirmation added
in this PR lets the office pick **either** home as the payer, independently of
which one the day starts at — a caregiver can start at one home for two hours
and spend ten at the other, and the office decides who carries the day.

**Read `is_pay_home` as authoritative. Do not infer the payer from shift order.**

## What the follow-up PR needs

1. Make `get_period_payout_preview` count a split day **once**, on the row for
   the LLC of the `is_pay_home` home.
2. Decide what an *unmarked* two-home day does. It cannot silently become one
   day — that would quietly cut real pay for the 18 cross-company days above if
   any of them are genuinely two separate arrangements. Most likely: leave the
   count alone and surface the day for a human, which the board's existing
   double-booking detection already identifies.
3. Before/after totals per worker and per LLC for at least the periods covering
   2026-07-01 onward, with the 19 days named.
4. `get_period_loan_attachment()` and the payout-run close read the same
   attachment rule; keep them in step.
