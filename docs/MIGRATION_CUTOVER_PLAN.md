# Migration Cutover Plan

How to get from **today's silent-drift state** to a state where migrations apply
cleanly and failures are loud. Read the record below before re-diagnosing anything.

- Why a baseline is needed (recon + empirical proof): [`../CLAUDE.md`](../CLAUDE.md) §0A
- Credentials / historical gate mechanics: [`docs/MIGRATION_CI_GATE.md`](MIGRATION_CI_GATE.md)

---

## What was actually wrong — the record (so nobody re-diagnoses it wrong)

The repo's `supabase/migrations/` is a **partial history**: ~90 unique migrations
are committed, but the live DB has ~240 applied. Base tables (`accounting_invoice`,
`task`, `staff`, `llc`, `vendor`, ~20 others) were created by migrations that only
ever lived in Lovable and were **never committed**. So replaying the repo's
migrations onto an empty database dies on the **2nd file**
(`20260623120000_intercompany_transfer`, at `alter table public.accounting_invoice
add column ... collections_hold_until`) with `relation "public.accounting_invoice"
does not exist (SQLSTATE 42P01)`.

**The applier is the Supabase GitHub / branching integration** (it is *not* retired —
it is live). Supabase branching builds every PR preview branch, and the production
`main` branch, by replaying the repo's migrations from empty — so it hits exactly
that wall. The authoritative evidence is the **branch status**, not a PR comment:

- Production branch `main` (project `ntkmjjfjlipdqxkykrtw`): **`MIGRATIONS_FAILED`
  since 2026-07-05** (confirmed 2026-09-10 via `list_branches`). That is the real
  record of what has been broken for ~2 months.
- ⚠️ The Supabase bot comment on **PR #788** showing this same error is on the PR's
  **ephemeral preview branch** (`unofzkspftatacuthgak`), timestamped at PR-open
  (2026-09-10 13:28 UTC) — a **different database**, and stale relative to the
  history reconcile. It was **misread once as production evidence**; it is not.
  Do not cite it as proof of the production state. Use the branch status.

**Conclusion:** the integration is not broken or misconfigured — it faithfully
replays a history that cannot build itself. A committed **baseline** is the only
real fix; everything else was working around it. **Do NOT disable the integration.**

---

## Applier decision (2026-09-10): keep the integration, drop apply-prod

Once the baseline un-sticks the integration, it applies migrations correctly AND
already reports failures (branch status + a PR comment). A second GitHub-native
applier (`apply-prod`, `supabase db push --db-url`) would then be **redundant and a
source of races** — both would fire on merge to `main` against the same pending
migration. So:

- **`apply-prod.yml` is REMOVED** (folded into the baseline PR). It was never armed
  (`APPLY_PROD_ENABLED` was never set), so removing it changes nothing operationally.
- **`verify-migrations.yml` stays** — it is a pre-merge proof/lint gate, not an
  applier, so it does not race anything.
- **Loudness is replaced**, not lost: a check opens a GitHub **issue** when a
  migration fails, so a failure can never again sit unread in a comment (see
  *Drift detection* below).

---

## The sequence — do these IN ORDER

### 1. Baseline FIRST (its own reviewed PR) — the fix for everything above
The queue is effectively empty for baseline purposes: the only pending migrations
are the will-run ones, and they layer cleanly on top of the baseline. Safety
requirements (all non-negotiable) are in the next section.

### 2. Re-run #788's migration and confirm it LANDS
`20260910150000_discharge_accounting_task` is merged to `main` but did **not** apply
(verified 2026-09-10: `create_discharge_billing_review_task` absent, not in ledger,
count 327). Once the baseline makes the branch buildable, get this one to apply and
**confirm the function + trigger exist in live** (CLAUDE.md §0A rule 3). It is the
canary: if it lands, the integration is fixed.

### 3. Merge the remaining held PRs — one at a time, verifying each
`#753`, `#793`, `#796`, `#801` (and any others carrying migrations). After each
merge: confirm the migration's object exists in the **live** DB before merging the
next. Merging ≠ applied.

> **#801 has a pre-existing blocker unrelated to the baseline:** its `verify`/`lint`
> was failing because its migration writes `cron.job` **directly**, which
> `scripts/lint-migrations.mjs` rejects (privileged catalog). Fix it before merge
> regardless of the baseline — replace the direct write with the pg_cron API
> (`cron.schedule` / `cron.unschedule` / `cron.alter_job(jobid, active := …)`), per
> `MIGRATION_CI_GATE.md` → *The privileged-catalog lint*. A green baseline does not
> make this migration safe; the lint must pass on its own.

### 4. Drift detection — daily
Stand up detection only once the baseline makes a clean diff possible. See below.

---

## Baseline — safety requirements (step 1)

Rewriting `supabase/migrations/` is the single most destructive step in this effort.
It must be **reversible** and **verified**.

1. **Its own reviewed PR.** Nothing else in the diff except the baseline, the
   archived history, the doc updates, and the apply-prod removal.
2. **Archive, don't delete.** The existing migration files whose effects are already
   in the baseline **move to `supabase/migrations_archive/`** — never deleted. The
   not-yet-applied files (`20260910150000` #788, `20260910170000`, and any newly
   merged will-run) **stay active** so they run on top of the baseline.
   Rule for each file: archive it if its version is in prod's
   `supabase_migrations.schema_migrations`; keep it active if not.
3. **Generated in CI from prod, committed unmodified.** Produced by
   `.github/workflows/baseline-dump.yml` (`supabase db dump --db-url "$SUPABASE_DB_URL"`)
   — the credential exists only in CI. Committed **exactly as generated. No
   hand-editing.**
4. **Report before committing.** State the dump's **size** and **object counts**,
   and **confirm it includes RLS policies, functions, triggers and indexes — not
   just tables** (a baseline missing RLS is worse than none — it looks complete
   while dropping the security model). The dump workflow **fails itself** if any of
   those counts is zero.
5. **Verify after — replay onto an empty Postgres and prove it succeeds** where the
   current history fails on file #2. The throwaway cluster must first be seeded with
   the Supabase roles (`anon`, `authenticated`, `service_role`, `supabase_admin`, …)
   and required extensions, because a raw prod dump references them; then the
   baseline (plus the still-active migrations) must apply end to end.
6. **Mark the baseline applied on prod** (insert its version into
   `supabase_migrations.schema_migrations` via the Supabase MCP — the same technique
   as the reconcile) so the integration does **not** try to CREATE tables that
   already exist on the production branch. Preview branches are fresh, so they will
   run the baseline to build the schema — which is correct.

---

## Drift detection & capture (step 4)

- **Cadence: daily.** The failure went undetected for ~2 months; daily caps the
  blast radius at one day.
- **Failure → GitHub ISSUE, never a silent comment, never an auto-apply.** The whole
  root cause was a failure comment nobody read. The pre-merge detector reads the
  Supabase bot's failure comment / branch status and opens an issue — it can run on
  `GITHUB_TOKEN` alone, needing **no Supabase credential**.
- **Out-of-band (dashboard) drift** — a scheduled detector that compares live schema
  to the repo catches changes made straight in Supabase. This one needs a **read
  credential**; its exact shape (short-lived vs. standing) is decided when we build
  step 4, so no standing credential is created before then.
- **Never revert a direct change.** If something was fixed directly at 2am, the repo
  conforms to the database, not the reverse. Detect and capture; a human decides.
- **Capture (Claude's own changes):** the per-session rule in CLAUDE.md §0A rule 2
  applies — the change is recorded in the live ledger (MCP `apply_migration`) and
  committed as a migration file in the same session.

---

## Credential scope

- **`SUPABASE_DB_URL`** is needed **only for the one-off baseline dump** once
  apply-prod is removed. Set it, run `baseline-dump.yml` once, then **delete it** —
  nothing standing uses it afterward.
- **No Supabase access token** is needed or provisioned.

---

## Reconcile — already done (2026-09-10)

The history reconcile ran via the Supabase MCP: it inserted the 90 already-applied
repo versions into prod's `supabase_migrations.schema_migrations` (`statements='{}'`,
no SQL executed), so the production-branch apply skips them. Ledger 244 → 327 (83
inserted, 7 already present); `20260910170000` left pending; the 5 suppressed
versions (`20260703000000`, `20260720130100`, `20260731000000`, `20260731120000`,
`20260824140400`) recorded so they never run. Pre-reconcile snapshot:
`docs/ledger-snapshot-pre-reconcile.txt` (244 rows, md5-verified) for reversal.
Idempotent. It remains useful under the integration-as-applier decision (it is what
lets the production branch skip the already-live history).

---

## Status checklist

- [x] Reconcile done 2026-09-10 (via MCP; 244→327)
- [ ] 1. Baseline PR merged (CI-generated dump, RLS/functions/triggers/indexes confirmed, history archived, empty-DB replay succeeds, baseline marked applied on prod, apply-prod removed, docs updated)
- [ ] 2. #788 `20260910150000` re-run and confirmed present in live
- [ ] 3. Remaining held PRs merged one at a time, each verified in live: `#753` · `#793` · `#796` · `#801` (⚠️ `#801` must first fix its direct `cron.job` write to pass the lint)
- [ ] 4. Daily drift detection (failure→issue) live
- [ ] `SUPABASE_DB_URL` deleted after the baseline dump
