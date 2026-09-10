# Migration Cutover Plan

Tracks the order in which pending (unmerged) Supabase migrations are applied, and
resolves **duplicate version stamps** so two files never share a `YYYYMMDDHHMMSS`
prefix. Duplicate stamps make apply order ambiguous and can cause a migration to be
skipped, which is why the in-flight cutover is renumbering the existing colliding
files. **Do not add a new file that reuses an existing stamp.**

> Scope note: a broader effort is renumbering ~12 already-merged files that share
> stamps. This document records the **new, unmerged** migrations and the collisions
> among them; reconcile it with that broader renumbering when the two meet.

## Duplicate-stamp resolution (new migrations)

| Original stamp | File | PR | Resolution |
|---|---|---|---|
| `20260910150000` | `20260910150000_discharge_accounting_task.sql` | #788 | **Keeps** `20260910150000` (first to claim it). |
| `20260910150000` | `20260910150000_reserve_budget_engine.sql` | #793 | **Renamed** → `20260910160000_reserve_budget_engine.sql` to remove the collision. |

## Will-run list (apply in this order)

Pending migrations from open PRs, ordered by (post-resolution) timestamp. Each is
independent — none depends on another — so timestamp order is the apply order.

| # | Stamp | File | PR | Status |
|--:|---|---|---|---|
| 1 | `20260907130000` | `20260907130000_payout_preview_approved_days_only.sql` | #753 | Pending merge |
| 2 | `20260910150000` | `20260910150000_discharge_accounting_task.sql` | #788 | Pending merge (held for cutover) |
| 3 | `20260910160000` | `20260910160000_reserve_budget_engine.sql` | #793 | Pending merge (held for cutover) |

## Notes per migration

- **#788 — `20260910150000_discharge_accounting_task.sql`**: adds a trigger on
  `resident` + a partial unique index + a `SECURITY DEFINER` function. No dependency
  on the reserve migration.
- **#793 — `20260910160000_reserve_budget_engine.sql`**: adds three columns to
  `expense_category` (`reserve_class`, `cost_scope`, `reserve_smoothing_months`) with a
  data backfill, and creates the `get_reserve_targets(date, integer)` RPC. Reads
  existing finance tables only; creates no tables. No dependency on #788. Safe to apply
  before or after #788; listed last only because its stamp is latest.

## Hold status

Both #788 and #793 carry migrations and are **held for the cutover** — do not merge
until the duplicate-stamp renumbering lands and the apply order above is confirmed.
