# Migration Cutover Plan

The ordered sequence for getting from **today's silent-drift state** (repo holds
~90 unique migrations; live DB has ~240 applied; a from-empty replay dies on the
2nd file with `relation "public.accounting_invoice" does not exist` — the PR #788
error) to a **baseline + drift-detection** end state where `supabase db diff`
produces a clean, trustworthy result.

This file exists so the **order** survives between sessions. Doing these steps out
of order — most importantly baselining/squashing while migration-carrying PRs are
still in flight — rewrites the ground under those PRs and creates conflicts on
every one.

- Mechanics of the gate (apply-prod, verify, lint, credentials): [`docs/MIGRATION_CI_GATE.md`](MIGRATION_CI_GATE.md)
- Why this is needed (the recon + empirical proof): the drift rules in [`../CLAUDE.md`](../CLAUDE.md) §0A

---

## The sequence — do these IN ORDER. Do not skip ahead.

### (a) Finish the CI-gate cutover
The single deterministic applier (`apply-prod`) must be live before anything else,
so every migration from here on lands loudly (main goes red on failure) instead of
vanishing. Per `MIGRATION_CI_GATE.md` → *One-time setup*:

1. Set the `SUPABASE_DB_URL` secret (IPv4 session-mode pooler string, URL-encoded password).
2. Turn OFF the Supabase GitHub integration's auto-apply (and any Lovable schema-push path).
3. Run the history reconcile — marks the already-live migrations applied so
   `db push` won't try to re-run them. **DONE 2026-09-10** — executed directly
   against prod via the Supabase MCP (not `scripts/reconcile-migration-history.sh`,
   which needs the CLI + `SUPABASE_DB_URL` that a web session lacks). The MCP path
   is equivalent: it inserted the same 90-version marker rows into
   `supabase_migrations.schema_migrations` (`statements='{}'`, no SQL executed).
   Result: ledger 244 → 327 (83 inserted, 7 already present); `20260910170000`
   correctly left pending; the 5 suppressed versions now recorded as applied so
   they never run (`20260703000000`, `20260720130100`, `20260731000000`,
   `20260731120000`, `20260824140400`). Pre-reconcile snapshot committed at
   `docs/ledger-snapshot-pre-reconcile.txt` (244 rows, md5-verified) for reversal.
   Idempotent — safe if ever re-run.
4. Arm the interlock: set repo variable `APPLY_PROD_ENABLED=true`.

**Gate:** `supabase migration list --db-url "$SUPABASE_DB_URL"` shows the repaired
versions applied and only the intended will-run migration(s) pending.

### (b) Merge the held migration-carrying PRs — one at a time, verifying each
Five PRs are currently held, each carrying migration file(s): **#753, #788, #793,
#796, #801**. Merge them **one at a time**. After each merge:

1. Wait for `apply-prod` to run on `main`.
2. **Confirm the migration's object actually exists in the LIVE database** — the
   table/column/function/constraint/policy the migration was supposed to create
   (`list_migrations` / `list_tables` / a `select`). This is CLAUDE.md §0A rule 3:
   merging ≠ applied. Eight migrations failed silently July–Sept 2026; this step is
   how that never happens unnoticed again.
3. Only then merge the next one.

**Gate:** all five merged, every migration verified present in live, migration
queue empty.

### (c) Baseline + squash — with the queue empty (its own reviewed PR)
Only once (b) is complete and no migration-carrying PR is open. This rewrites the
migrations folder, so it is the single most destructive step in the whole effort
and gets its **own reviewed PR** with the safety requirements below. It makes a
from-empty replay succeed, which is what `db diff` needs.

### (d) Drift detection — daily, once the diff can produce a clean result
Only after the baseline exists and a from-empty replay succeeds (so `db diff`
returns empty when there is no drift). Then stand up the **daily** scheduled drift
sentinel (Part 3) and the capture backstop (Part 2). See *Drift detection* below.

---

## Baseline + squash — safety requirements (step (c))

Rewriting `supabase/migrations/` is destructive and must be **reversible** and
**verified**. Non-negotiable requirements:

1. **Its own reviewed PR.** Not bundled with feature work. Nothing else in the diff.
2. **Archive, don't delete.** The 103 existing migration files **move to an archive
   directory** (e.g. `supabase/migrations_archive/`), they are **not deleted**. If
   the baseline turns out wrong, the full history still exists to fall back to.
3. **Generated in CI from prod, committed unmodified.** The baseline schema dump is
   produced by a GitHub Action using the `SUPABASE_DB_URL` secret (the credential
   exists only in CI) — e.g. `supabase db dump --db-url "$SUPABASE_DB_URL"`
   (schema-only). It is committed **exactly as generated**. **No hand-editing of the
   dump.** Hand edits are how a baseline silently diverges from reality.
4. **Report before committing.** State the dump's **size** and **object count**, and
   **confirm it includes RLS policies, functions, triggers and indexes — not just
   tables.** A baseline missing RLS is worse than no baseline: it would look
   complete while dropping the security model. If the dump lacks any of these,
   stop and fix the dump command before committing.
5. **Verify after — replay onto an empty Postgres.** Apply the baseline (plus any
   post-baseline migrations) to a throwaway empty Postgres cluster and confirm it
   **succeeds end to end**. This is the exact test that currently fails on file #2
   (`intercompany_transfer` → `relation "public.accounting_invoice" does not exist`);
   a clean replay is the proof the baseline worked.
6. **Mark the baseline applied in prod's ledger** (same `migration repair` / reconcile
   mechanism) so `apply-prod`'s `db push` never tries to run the full dump against
   production.

---

## Drift detection & capture (steps (d))

Design decisions already made (build only after (c)):

- **Cadence: daily.** The silent-integration failure went undetected for ~2 months;
  daily caps the blast radius of any future drift at one day. Weekly does not.
- **Detection opens a GitHub ISSUE — never a bot comment, never an auto-apply.** A
  bot comment is exactly how PR #788's failure went unread for two months. The issue
  names the exact objects that differ. A human decides what to do.
- **Never auto-apply a diff to production, and never revert a direct change.** If
  something was fixed directly at 2am, the repo conforms to the database, not the
  reverse. Detect and capture; a human decides.
- **Capture (Part 2):** for changes Claude itself makes, the per-session rule in
  CLAUDE.md §0A rule 2 already applies (`apply_migration` + committed file, same
  session). The automated backstop is a scheduled job that generates the capture
  migration and commits it to a branch/PR for a human to merge — it is **not**
  owner-run and requires nothing to be run locally.

---

## Status checklist (update as steps complete)

- [ ] (a) CI-gate cutover finished — `SUPABASE_DB_URL` set, integration auto-apply OFF, ~~reconcile run~~ **✅ reconcile done 2026-09-10 (via MCP; 244→327)**, `APPLY_PROD_ENABLED=true`
- [ ] (b) Held PRs merged one at a time, each migration verified present in live: `#753` · `#788` · `#793` · `#796` · `#801`
- [ ] (c) Baseline + squash PR merged (archived history, CI-generated dump, RLS/functions/triggers/indexes confirmed, empty-DB replay succeeds)
- [ ] (d) Daily drift sentinel + capture backstop live
