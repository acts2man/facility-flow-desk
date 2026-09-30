# Migration Cutover — Record & Standing Rules

The cutover is **done**: the first successful production deploy since 2026-07-05 ran
on **2026-09-10 ~22:0x UTC**. This file is the verified record of what was wrong and
how it was fixed, plus the standing rules and the remaining held-PR sequence.

Quick rules live in [`../CLAUDE.md`](../CLAUDE.md) §0A. This is the fuller record.

---

## What was actually wrong (verified against live)

- **Supabase branching was enabled 2026-07-05.** Branching builds every PR **preview
  branch** by replaying all repo migrations **from empty**. The base tables
  (`accounting_invoice`, `task`, `staff`, `llc`, `vendor`, and ~20 others) predate
  the ledger and exist in **no committed migration file**, so a from-empty replay
  dies on the 2nd file — `20260623120000_intercompany_transfer` →
  `relation "public.accounting_invoice" does not exist`. Preview branches could
  never succeed while the history was partial.
- **"Deploy to production" was ON the whole time** (screenshot-confirmed). Production
  deploys are **incremental** — they apply only pending files against the live DB, so
  they did **not** replay from empty. They still **failed**: first because the repo's
  files didn't match the ledger, then (2026-09-10) on **duplicate version prefixes**
  (`schema_migrations_pkey` collision on `20260705000000`, which had two files).
  Production deploys were **failing, not absent.**
- **Why nobody noticed:** Claude sessions kept production moving by applying
  migrations **directly through the Supabase MCP**. The MCP authenticates as the
  owner's account, so those rows are stamped `created_by = <owner account>`. That is
  why **239 applied migrations existed in the ledger with no committed file.**
- **Pre-branching track record:** the automated applier ran cleanly for only
  **7 migrations over 10 days** (2026-06-22 → 2026-07-02, `created_by = null` with
  real statements), then branching replaced it on 2026-07-05. It was never "a year."

## How it was fixed

1. **#806** — recovered all **239** MCP-applied migrations verbatim from
   `schema_migrations.statements` into `supabase/migrations/`, so the repo history
   matches production and no from-empty/mismatch gap remains.
2. **#808** — renamed the **12** duplicate-version files to unique versions (each
   verified APPLIED at the object level first; a ledger marker inserted for each),
   made `scripts/lint-migrations.mjs` fail on **any** duplicate version (no
   grandfathering), and added the frozen content-guard exemption list
   `.github/recovered-migrations.txt`.
3. Result: `ledger − files = 0`, and the only files not yet applied were the two
   intended pending migrations. Merging #808 triggered the **first successful deploy**
   (`20260910150000_discharge_accounting_task` + `20260910170000_reconcile_deposit_guard_pni_and_payment_cash`);
   `create_discharge_billing_review_task` and its trigger now exist in live.

## Current configuration — do not undo

- **Branching: OFF.** Do **NOT** re-enable it without first committing a baseline
  schema dump; otherwise every preview branch fails from-empty again.
- **"Deploy to production": ON.** This is the applier — incremental `db push` on
  merge to `main`. There is **no `apply-prod` GitHub Action** (removed) and **no
  `SUPABASE_DB_URL` secret** — do not re-add one; nothing needs it.
- **2026-09-30: `.github/workflows/deploy-migrations.yml` added** — `supabase db push`
  on push to `main` (paths `supabase/migrations/**`) + manual run (dry-run by default),
  concurrency-serialized, secrets `SUPABASE_ACCESS_TOKEN` / `SUPABASE_DB_PASSWORD`.
  Added because #855's two migrations merged but never reached the ledger. Only one
  applier should be active: if the integration's "Deploy to production" is still ON,
  turn one off.
- **No baseline exists**, and none is required for production applies (they're
  incremental). A baseline is only needed if branching/preview DBs are ever wanted.

## Standing rules (also in CLAUDE.md §0A)

1. Every direct DB change → committed file **+** ledger row, **same session** (MCP
   `apply_migration` + commit the identical SQL).
2. **No duplicate version prefixes, ever** (lint enforces).
3. A new migration's version must be **later than `max(version)` in the live ledger
   at merge time** — real current UTC timestamp, re-checked just before merge.
4. After any merge carrying a migration, **verify the objects exist in live** and
   report it.
5. Distinguish automated deploy (`created_by = null` + real `statements`) from MCP
   apply (`created_by = <owner account>`) and marker (`created_by = null` + empty
   `statements`).

## Remaining held PRs — one at a time, verified before the next

Merge order, each re-checked against the live ledger max immediately before merge
(rename its migration to a fresh current UTC timestamp if it is older):

- [ ] **#753** — `payout_approved_days_only` (migration `20260907130000`, older than
  ledger max → renamed to a current stamp; patches `get_period_payout_preview` +
  `get_payout_runs`, seeds `app_config.payout_require_approved_timecard='off'`).
- [ ] **#793**
- [ ] **#796** — display-only (LLC DBA-name UI); carries no migration. The
  `llc.dba_name` column already ships via the recovered
  `20260730091031_add_dba_name_to_llc.sql`, so nothing here to sequence.
- [ ] **#801** — must first replace its direct `cron.job` write with
  `cron.alter_job(...)` (or `cron.schedule`/`cron.unschedule`); the lint fails on it.

## Status

- [x] Reconcile (2026-09-10, via MCP; 244→327)
- [x] #806 recovery merged (239 files)
- [x] #808 dedup + lint hardening merged (ledger 341); branching OFF, Deploy-to-prod ON
- [x] First successful production deploy 2026-09-10 ~22:0x UTC (ledger 343)
- [ ] Held PRs #753 · #793 · #796 · #801 merged one at a time, each verified in live
