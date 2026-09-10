# Migration CI Gate

> **⚠️ SUPERSEDED IN PART (2026-09-10).** The premise below — that `apply-prod`
> (`supabase db push --db-url`) is the single production applier *instead of* the
> Supabase GitHub integration — was **reversed**. Diagnosis showed the integration
> is live and correct; it was failing only because the repo's migration history
> could not build from empty (see [`MIGRATION_CUTOVER_PLAN.md`](MIGRATION_CUTOVER_PLAN.md)).
> The fix is a committed **baseline**, after which the integration applies cleanly.
> **`apply-prod.yml` has been removed** (a second applier would race the
> integration). `verify-migrations.yml` and `scripts/lint-migrations.mjs` remain.
> This document is retained for the **credential/history** detail (how
> `SUPABASE_DB_URL` is built, the reconcile split) — treat its "single applier"
> framing as historical. Current plan: `MIGRATION_CUTOVER_PLAN.md`.

This repo applies Postgres migrations to the production Supabase project through
**GitHub Actions**, not through Supabase's GitHub integration. The goal is a
single, deterministic applier so a broken migration turns `main` **red** instead
of silently vanishing.

There is **no staging Supabase project** yet. This gate is honest about what that
means: it catches most migration failures (syntax, bad references, ordering, and
the specific privileged-catalog mistake that bit us) but it **cannot** catch
permission-class failures before merge. That gap is tracked as a follow-up (see
[Standing up staging](#standing-up-staging-follow-up)).

---

## The three pieces

| Piece | File | When | What it does |
|---|---|---|---|
| **apply-prod** | `.github/workflows/apply-prod.yml` | push → `main` | The **only** applier. Runs `supabase db push --db-url "$SUPABASE_DB_URL"` against prod (a direct connection string — **no access token**). A migration error fails the run (main goes red). |
| **verify** | `.github/workflows/verify-migrations.yml` (job `verify`) | pull request | Replays the repo's SQL proof suites on a throwaway Postgres as a **local superuser**. Catches syntax / bad refs / ordering / behavioural regressions. **Does NOT catch permission errors** (it is a superuser). |
| **lint** | `.github/workflows/verify-migrations.yml` (job `lint`) → `scripts/lint-migrations.mjs` | pull request | Static guard. Fails on (a) direct writes to a privileged catalog (`cron.job`), and (b) new duplicate migration versions. |

Run the lint locally any time:

```bash
node scripts/lint-migrations.mjs
```

### Why the verify job is honestly limited

`verify` runs against a throwaway cluster with `trust` auth, i.e. as a Postgres
**superuser**. A superuser can write anything, so a migration like

```sql
update cron.job set active = false where jobname = '…';   -- privileged catalog
```

**succeeds** in verify but **fails** against production, where the migration role
is not privileged. That is precisely how a migration can pass local checks and
still fail (or, under the old silent auto-apply, disappear). The `lint` job
guards the **known** cases of this class; the **general** case can only be caught
by applying against a database with production's real permission model — i.e. a
staging project.

The job name and its log both state this blind spot on every run.

### The privileged-catalog lint

`scripts/lint-migrations.mjs` fails the build if a migration issues an
`insert` / `update` / `delete` against `cron.job` or `cron.job_run_details`
(including inside dynamic `execute '…'` SQL and dollar-quoted bodies). The
supported way to manage pg_cron jobs is the API:

```sql
select cron.schedule(name, schedule, command);   -- create / replace
select cron.unschedule(name);                     -- remove
select cron.alter_job(jobid, active := false);    -- change (e.g. disable)
```

If you find another catalog that migrations must not touch directly, add it to
`PRIVILEGED_PATTERNS` in that script.

The lint also fails on **new** duplicate 14-digit version prefixes. Ten
pre-existing collisions are grandfathered (they are already live); every new
migration must have a unique version so `supabase db push` applies it.

---

## Credentials

**apply-prod uses a direct database connection string (`SUPABASE_DB_URL`), not a
Supabase account access token. There is no expiring credential and nothing to
renew.**

### Why not the access token

`supabase db push` can authenticate two ways:

1. A **linked project + account access token** (`supabase link` +
   `SUPABASE_ACCESS_TOKEN`) — the token is an *account-wide* personal access
   token, and Supabase caps its lifetime at **one year maximum** (there is no
   "never expire" option). That means an annual manual renewal, and a silent
   time-bomb: when it lapses, apply-prod starts failing on an auth error a year
   after anyone last thought about it.
2. A **direct connection string** (`db push --db-url "$SUPABASE_DB_URL"`) — the
   CLI connects straight to Postgres. No `link`, no account token. Supabase's own
   docs confirm this path (`db push`/`db pull` accept `--db-url`).

We use (2). The connection string carries the **database password**, which does
**not** expire on a clock — it only changes if someone deliberately rotates it.
So there is no annual renewal and no credential that quietly ages out.

This is not a security trade-down — it's the tighter option. An account access
token would act across the **entire Supabase account** via the Management API
(create/delete projects, read settings, etc.); the connection string is scoped
to **one database**. No access token was ever provisioned for this project, so
`SUPABASE_DB_URL` is the whole credential surface — one secret, scoped to one
database, with nothing that expires.

### Building `SUPABASE_DB_URL` (do this once, carefully)

Use the **Supavisor session-mode pooler** string, not the direct host:

```
postgresql://postgres.<PROJECT_REF>:<URL-ENCODED-PASSWORD>@aws-<REGION>.pooler.supabase.com:5432/postgres
```

Get it from **Supabase dashboard → Connect → Session pooler** and substitute the
password. Two gotchas that will otherwise bite:

- **It must be the pooler host, port 5432 (session mode) — not
  `db.<ref>.supabase.co`.** GitHub-hosted runners are **IPv4-only** (Supabase
  lists GitHub Actions explicitly), and the direct `db.<ref>` host is IPv6-only
  unless the paid IPv4 add-on is enabled. The session pooler is IPv4 on every
  tier. Do **not** use transaction mode (port `6543`): it does not support the
  prepared statements the migration tooling issues.
- **URL-encode the password.** If it contains `@ : / ? # & % +` etc., encode them
  (`@`→`%40`, `#`→`%23`, `/`→`%2F`, …) or the URL parses wrong and you get a
  confusing auth/connection error.

Test it before arming, without touching prod, via
**Actions → apply-prod → Run workflow** (`workflow_dispatch`) while
`APPLY_PROD_ENABLED` is still unset — the job is skipped by the interlock, so use
the reconcile/`supabase migration list --db-url "$SUPABASE_DB_URL"` locally to
confirm the string connects.

### If apply-prod fails on connection/auth

The workflow distinguishes the two failure classes in its log so a red run is
legible:

- **"could NOT CONNECT / auth"** → the `SUPABASE_DB_URL` secret is wrong or
  stale. Usual causes: the DB password was rotated, the project moved region (the
  pooler hostname changed), or someone pasted a non-pooler/IPv6 host. Rebuild the
  secret from **Connect → Session pooler** and re-encode the password. **This is
  not a token-expiry problem — there is no token.**
- **"MIGRATION FAILED"** → it connected fine; a migration's SQL or permission
  failed. Fix forward with a new migration.

### Legacy access-token path (fallback only — not used)

This project has **never** provisioned a Supabase access token, and apply-prod
does not use one. `SUPABASE_DB_URL` is the entire credential story. There is
nothing to revoke and nothing to delete.

The `link` + `SUPABASE_ACCESS_TOKEN` approach is documented only as a fallback in
case someone ever deliberately needs it. If you go that route, be aware that a
Supabase access token expires **at most one year out** (there is no "never"
option), so it becomes a credential that must be manually renewed on a clock, and
apply-prod would fail with an auth error the day it lapses. That is exactly what
the `--db-url` path avoids — prefer it and provision no token at all.

---

## One-time setup (do these in order)

> ⚠️ Order matters. Do **not** merge these workflows to `main` with
> `APPLY_PROD_ENABLED=true` before the reconcile has run.

### 1. Set secrets and variables

**Repo → Settings → Secrets and variables → Actions.**

**Secret** (tab: *Secrets*):

| Secret | Value | Where to get it |
|---|---|---|
| `SUPABASE_DB_URL` | The production project's **IPv4 session-mode pooler connection string** (see [Credentials](#credentials)) | Supabase → Project → **Connect** → *Session pooler*. Replace `[YOUR-PASSWORD]` with the DB password, **URL-encoded**. |

That is the **only** secret apply-prod needs. It replaces the old
`SUPABASE_ACCESS_TOKEN` + `SUPABASE_DB_PASSWORD` + `SUPABASE_PROJECT_ID` trio —
see [Credentials](#credentials) for why, and for the exact string format and its
gotchas.

**Variable** (tab: *Variables*):

| Variable | Value | Purpose |
|---|---|---|
| `APPLY_PROD_ENABLED` | `true` | Safety interlock. **Leave unset until step 3 is done.** apply-prod is skipped while this is not `true`. |

### 2. Turn OFF the Supabase GitHub integration's auto-apply

This is a Supabase-side setting and **cannot be changed from this repo** — it
must be done in the dashboard so the integration and apply-prod don't race:

- **Supabase → Project → Integrations → GitHub** → disable "automatically run
  migrations" / disconnect the auto-deploy on `main`.
- If Lovable is configured to push schema changes through its own Supabase
  connection, disable that path too. From now on, **migrations reach prod only
  through a committed file + push to `main`**.

### 3. Reconcile migration history (once)

Prod's history was written by the old integration under re-stamped version
numbers, so `db push` would otherwise try to re-run everything. Mark the repo's
migrations as already-applied (records history only; runs no SQL):

```bash
export SUPABASE_DB_URL='...'           # same connection string as the secret
./scripts/reconcile-migration-history.sh
supabase migration list --db-url "$SUPABASE_DB_URL"   # confirm: nothing pending
```

(The script still accepts the legacy `SUPABASE_ACCESS_TOKEN` +
`SUPABASE_DB_PASSWORD` + `SUPABASE_PROJECT_REF` trio as a fallback if
`SUPABASE_DB_URL` is unset, but `SUPABASE_DB_URL` is preferred — it is token-free
and matches apply-prod.)

The script does **not** blindly repair everything. It splits the migrations into
two columns (see the appendix for the full reasoning and evidence):

- **mark-applied (90 versions)** — repaired so they never re-run. This includes
  ~85 already live under integration-renamed versions, **plus 5 that were never
  applied and must never run** (verified against prod 2026-09-10):
  - `20260703000000_med_import_staging` — abandoned half-built feature (edge fn
    exists, no PR-2 UI, tables never created). Suppress; resurrect via a fresh
    migration + the missing UI if ever wanted.
  - `20260731000000_vendor_active_deprecated` — renames `vendor.active`, which
    `record_contractor_payment` and `mark_disbursement_entry_paid` still read
    (`COALESCE(v.is_active, v.active, true)`). Running it **breaks contractor
    payments**. Needs a coordinated fix that updates those functions too.
  - `20260731120000_atomic_discharge_resident` — repo/live divergence; needs a
    coordinated frontend release.
  - `20260720130100_cash_not_deposited_reconcile_guard` — superseded (see below).
  - `20260824140400_pni_cash_not_deposited_reconcile_guard` — superseded (below).
- **will-run (1 version)** — held back so `db push` applies it:
  - `20260910170000_reconcile_deposit_guard_pni_and_payment_cash` — installs the
    payment + PNI cash-not-deposited guards **on top of the current live**
    `reconcile_deposit_to_payments`. Verified: the live function already has the
    written-off / voided / deleted / txn_type PNI guards and the payment
    is_soft_deleted guard; this migration's only delta from live is the two
    cash-not-deposited guards, so no live hand-fix is rolled back. It supersedes
    the two guard migrations above.

Not part of this repo/reconcile, but **will-run when their PRs merge** (do this
only AFTER the reconcile + arming): `#753 20260907130000_payout_preview_approved_days_only`,
`#788 20260910150000_discharge_accounting_task`, `#793 20260910160000_reserve_budget_engine`.
(#793 was already renamed off its original `20260910150000` collision with #788;
nothing further to rename.) It is safe to re-run the reconcile.

### 4. Arm apply-prod

Only after step 3 shows the 90 repaired versions applied and the will-run
version(s) still pending, set the `APPLY_PROD_ENABLED` variable to `true`. The
next push to `main` that touches `supabase/migrations/**` applies the will-run
migration(s) through GitHub Actions. Merge the held PRs (#753/#788/#793) only
after this point.

---

## Day-to-day, after setup

1. Add a migration `supabase/migrations/<unique-14-digit>_name.sql`.
2. Open a PR → `lint` + `verify` run. Green means no syntax/ref/ordering/known-
   privileged-catalog problems (but **not** a guarantee against permission
   errors — review those by hand until staging exists).
3. Merge → `apply-prod` applies it to prod. If it fails, `main` goes red; fix
   forward with a new migration.

Merging still does **not** publish the frontend — Lovable does that on
Publish/Update, unchanged.

---

## Known realities this gate works within

- **The repo `migrations/` folder is a partial history.** Prod has ~230 applied
  migrations; the repo has 102 files (90 unique versions). Many prod objects
  (e.g. `accounting_invoice`, `accounting_payment`, `task`, `staff`, `llc`) are
  **altered** by repo migrations but were **created** by migrations that only
  ever lived in the integration, never as files. Consequences:
  - A naive "replay the whole `migrations/` folder from empty" is impossible —
    which is why `verify` runs the repo's **fixture-backed proof suites** rather
    than a full replay.
  - `apply-prod` is still correct for **new** migrations: prod already has the
    base schema, so `db push` only applies genuinely new files.
- **Duplicate version prefixes exist** (10, grandfathered). New ones are blocked
  by the lint.

---

## Standing up staging (follow-up)

A staging Supabase project is the only thing that catches **permission-class**
failures before merge (by applying migrations with production's real,
non-superuser permission model instead of a local superuser). It is deferred,
not dismissed — tracked as a GitHub issue. Until then, `verify`'s job name and
logs state the blind spot on every run, and the `lint` job covers the known
privileged-catalog case.

---

## Appendix — versions repaired (mark-applied) by the reconcile

How the split was derived: every repo migration filename was matched against
prod's `schema_migrations` history; the 35 that had no name match were then
**schema-verified against the live DB** (does the migration's table/column/
function/constraint actually exist?). Only 5 came back genuinely absent — the
suppressed set listed in step 3. The 14-digit prefixes that share a version (10
grandfathered collisions) are repaired once each.

The 90 unique versions marked applied by `scripts/reconcile-migration-history.sh`
(it excludes the will-run `20260910170000`; derived from the files, so the list
stays in sync automatically):

```
20260622000000  20260623120000  20260625000000  20260626000000  20260629000000
20260630000000  20260702000000  20260702010000  20260703000000  20260703120000
20260705000000  20260708000000  20260720000000  20260720130000  20260720130100
20260721000000  20260722000000  20260724000000  20260724120000  20260725000000
20260726000000  20260727000000  20260728000000  20260729000000  20260730000000
20260730100000  20260731000000  20260731120000  20260803000000  20260806000000
20260806000100  20260806000200  20260807000000  20260807000100  20260807000200
20260807000300  20260808120000  20260810130000  20260811120000  20260811120100
20260824120000  20260824120100  20260824140000  20260824140100  20260824140200
20260824140300  20260824140400  20260825120000  20260826120000  20260826130000
20260826140000  20260826180000  20260827120000  20260827160000  20260829120000
20260830000000  20260830000100  20260901120000  20260902120000  20260902120100
20260902120200  20260902120300  20260902130000  20260902130100  20260902130200
20260902130300  20260903120000  20260903130000  20260903150000  20260903160000
20260903160100  20260904120000  20260904120100  20260904130000  20260904133000
20260904140000  20260905120000  20260905120100  20260905120200  20260905140000
20260905140100  20260905140200  20260907120000  20260908120000  20260908120100
20260909120000  20260909120100  20260910120000  20260910130000  20260910140000
```
