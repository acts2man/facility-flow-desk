# Migration Cutover Plan

Some migrations are held back from the normal merge flow and run together at a
coordinated **cutover**, rather than the moment their PR merges. Deployment is
through Lovable (see `CLAUDE.md` §11), so merging a PR to `main` does not by
itself apply a migration to the live Supabase database; the cutover is the
point at which the migrations below are actually run against live.

A migration belongs on this list when it changes schema in a way that wants to
be sequenced deliberately against the others landing the same day — not because
it is risky in isolation, but because several PRs carry same-day migrations and
we want one controlled moment to apply them in timestamp order.

## Will run at cutover

Listed in the order they must run (ascending migration timestamp).

| Migration file | PR | What it does |
|---|---|---|
| `20260910150000_discharge_accounting_task.sql` | #788 | On active→discharged/deceased, creates one accounting task listing open invoices with the forward-stands / reverse-prorate rule applied. |
| `20260910160000_reserve_budget_engine.sql` | #793 | Reserve budget engine. |
| `20260910180000_llc_dba_name.sql` | (this PR) | Adds `llc.dba_name` (nullable). Reconciles the migration history with live, where the column already exists and application code already SELECTs it. No data change; no backfill. |

> Timestamp note: `20260910150000` collided between two PRs earlier the same
> day, and `20260910170000` is a reconcile-guard migration that already merged
> on the CI-gate branch. `llc.dba_name` therefore uses `20260910180000` to sit
> after all of them and avoid a fourth collision.

## Already applied

- `20260910170000` — reconcile-guard migration (merged on the CI-gate branch).
