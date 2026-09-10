# Migration CI Gate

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
| **apply-prod** | `.github/workflows/apply-prod.yml` | push → `main` | The **only** applier. Runs `supabase db push` against prod. A migration error fails the run (main goes red). |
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

## One-time setup (do these in order)

> ⚠️ Order matters. Do **not** merge these workflows to `main` with
> `APPLY_PROD_ENABLED=true` before the reconcile has run.

### 1. Set secrets and variables

**Repo → Settings → Secrets and variables → Actions.**

**Secrets** (tab: *Secrets*):

| Secret | Value | Where to get it |
|---|---|---|
| `SUPABASE_ACCESS_TOKEN` | A Supabase personal access token | supabase.com/dashboard → Account → Access Tokens |
| `SUPABASE_DB_PASSWORD` | The production project's **database password** | Supabase → Project → Settings → Database → Database password (reset if unknown) |
| `SUPABASE_PROJECT_ID` | The production **project ref** | Supabase → Project → Settings → General → *Reference ID* (also the `db.<ref>.supabase.co` subdomain) |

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
export SUPABASE_ACCESS_TOKEN=...      # same token as the secret
export SUPABASE_DB_PASSWORD=...        # same db password as the secret
export SUPABASE_PROJECT_REF=...        # same ref as SUPABASE_PROJECT_ID
./scripts/reconcile-migration-history.sh
supabase migration list                # confirm: nothing pending
```

The script repairs the **90 unique versions** currently in `supabase/migrations/`
(see the appendix). It is safe to re-run.

### 4. Arm apply-prod

Only after step 3 shows nothing pending, set the `APPLY_PROD_ENABLED` variable to
`true`. The next push to `main` that touches `supabase/migrations/**` will apply
through GitHub Actions.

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

## Appendix — versions repaired by the reconcile

The 90 unique migration versions marked applied by
`scripts/reconcile-migration-history.sh` (derived from the files, so this list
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
