# Split-shift columns — one-time migration (REPORT ONLY, not applied)

Per the working rule (**no migrations without asking first**), this PR does **not**
add a migration or touch live Supabase data. The split-shift feature is fully
wired and degrades gracefully until these two additive columns exist on
`schedule_assignment`. The moment they are added, splits light up with **no
further code change** (the board reads them through a best-effort query that
returns empty while the columns are absent).

## Columns needed

```sql
-- Additive, nullable, reversible. Safe to run on the live table.
alter table public.schedule_assignment
  add column if not exists split_group_id uuid,
  add column if not exists is_pay_home    boolean not null default false;

-- Fast lookup of a split's two rows.
create index if not exists schedule_assignment_split_group_idx
  on public.schedule_assignment (split_group_id)
  where split_group_id is not null;
```

## What they mean

| Column | Meaning |
|---|---|
| `split_group_id` | Links the caregiver's **two** rows for one split day (one row per home). `NULL` = a normal, single-home day. |
| `is_pay_home` | `TRUE` on the **start** home row — the 07:00 clock — which is the home whose LLC pays the single daily rate. Stored **explicitly**, never inferred from row ordering. |

Leave/arrive times reuse the existing `shift_end` (leave the pay home) and
`shift_start` (arrive at the second home) instants — **no new time columns**.

## Rollback

```sql
drop index if exists public.schedule_assignment_split_group_idx;
alter table public.schedule_assignment
  drop column if exists split_group_id,
  drop column if exists is_pay_home;
```

## After applying

Nothing else to deploy for the frontend. Splitting a day writes `split_group_id`
+ `is_pay_home` (and the leave/arrive instants); the board then stops counting
that day as **double-booked** and shows it as an intentional purple **split**.
