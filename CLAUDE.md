# CLAUDE.md — Sacramento Senior Care CRM
## Project Briefing for Claude Code

---

## 0. READ FIRST — Current Platform (Supabase + Netlify)

> **⚠️ Base44 is RETIRED.** This app no longer runs on Base44. The live backend is **Supabase**, and the frontend is built and published by **Netlify** on every merge to `main`. All Base44-specific text below and in `docs/BASE44_PLATFORM_GUIDE.md` is **historical context only** — do NOT follow it as current instructions. It is kept for archaeology (old incidents, migration provenance), not operation.

**Read [`docs/CRM_MAP.md`](docs/CRM_MAP.md) first.** It is the end-to-end map of how the CRM works (modules, data model, every main flow from screen to database to scheduled job, and the business rules to decide how to build something), checked against the code and live Supabase. This file holds the binding rules and the dated decision log; the map tells you where things are and how they connect. **Any PR that changes how the CRM behaves (a module, a flow, a table or RPC a flow depends on, a role rule, a scheduled job, a business rule) updates the affected section of `docs/CRM_MAP.md` in the same PR.**

**Current stack in one line:** React + Tailwind + shadcn/ui frontend, data layer on **Supabase (Postgres)**, frontend deployed by **Netlify** (auto-publishes on merge to `main`).

Rules that apply today:

1. **The data layer is Supabase.** All entity reads/writes go through [`src/api/supabaseEntities.js`](src/api/supabaseEntities.js), which wraps the Supabase client. Tables are Postgres tables (snake_case, e.g. `accounting_payment`, `accounting_invoice`).
2. **`@/api/base44Client` is a LEGACY ALIAS.** The import name is historical — it now points at the **Supabase** client, not Base44. `base44.entities.*` calls in the codebase resolve to Supabase reads/writes. Treat the `base44` name purely as an alias; the backend is Supabase.
3. **There is no separate "internal schema database."** Schemas are Postgres — managed in Supabase (migrations / the Supabase dashboard), not via a Base44 `write_file` tool or an `entities/*.json` sync. The `base44/entities/*.jsonc` files remain **dead documentation** (never read by anything; retained only for reference).
4. **Deployment is via Netlify — merge = live.** See **Section 11**. Merging a PR to `main` publishes the frontend automatically; no Lovable publish step is involved. Treat every merge to `main` as a production release.

**Before any bulk operation or destructive action:** back up first (CSV/SQL export of the affected Supabase tables), dry-run any destructive function, and confirm you are pointed at the intended Supabase project/environment before mutating.

**Before any work on the task module (acknowledge, reassignment, department routing, insurance verification, Error Found), read [`docs/TASK_ROUTING_AND_VERIFICATION.md`](docs/TASK_ROUTING_AND_VERIFICATION.md) and [`docs/TASK_ERROR_FOUND_ROUTING.md`](docs/TASK_ERROR_FOUND_ROUTING.md).** Only `executive_director`, `app_manager` or the `operations` token may change `task.assigned_to`.

**Before any work on payments, vendors, CheckRegister, staff payouts, or 1099 reporting, read [`docs/PAYMENT_1099_ARCHITECTURE.md`](docs/PAYMENT_1099_ARCHITECTURE.md).** It defines the single source of truth (the sacred quad on payment records) and the non-negotiable rules. **Do not add stored derived totals.**

**Conversational rule for every working session:**
> "This session is read-only for the live Supabase data. Any write you want to make must be explicitly confirmed by me first."

<details>
<summary><strong>Historical (RETIRED) — Base44 platform reference</strong></summary>

The following described the retired Base44 backend. Kept for historical context; **not current guidance.**

- **Authoritative platform reference (historical):** `docs/BASE44_PLATFORM_GUIDE.md`.
- Schemas lived in Base44's internal database, deployed via the Base44 AI `write_file` tool (`entities/EntityName.json`) or an unverified GitHub two-way sync (see FU-28).
- The `base44/entities/*.jsonc` files were dead documentation even then (FU-24).
- Base44 had three data environments — Production (`environment: null`), a separate persistent Test DB, and an ephemeral Dev shard (`data_env="dev"`). See FU-23 and the May 14 2026 incident log in the platform guide.
- The old rule was to verify Production by reading any record and confirming `environment: null`. This no longer applies — data now lives in Supabase Postgres.

</details>

---

## 0A. DATABASE MIGRATIONS — MANDATORY (how deploys work, and the rules)

> **Verified record (2026-09-10).** For ~2 months production migrations were **failing, not absent**:
> - **Supabase branching was enabled 2026-07-05.** Branching builds every PR *preview branch* by replaying all repo migrations **from empty** — but the base tables (`accounting_invoice`, `task`, `staff`, `llc`, `vendor`, …) predate the ledger and exist in **no committed file**, so a from-empty replay dies on the 2nd file (`intercompany_transfer` → `relation "public.accounting_invoice" does not exist`). Preview branches could never succeed.
> - **"Deploy to production" was ON the whole time** — production deploys are **incremental** (apply only pending files), so they did NOT replay from empty, but they still **failed**: first on the repo/ledger mismatch, then (2026-09-10) on **duplicate version prefixes** (`schema_migrations_pkey` collision on `20260705000000`).
> - Production never *visibly* stalled because **Claude sessions applied migrations directly via the Supabase MCP** — stamped `created_by = <owner account>` — which is why **239 applied migrations had no committed file**.
> - **Fixed:** #806 recovered the 239 files verbatim from `schema_migrations`; #808 renamed the 12 duplicate-version files + added ledger markers, made the lint fail on **any** duplicate, and froze a content-guard exemption list. **First successful production deploy: 2026-09-10 ~22:0x UTC.**
> - **Branching is now OFF. Do NOT re-enable it without first committing a baseline schema dump** — otherwise every preview branch fails from-empty again.
> - Pre-branching automated track record was **7 migrations over 10 days** (Jun 22 – Jul 2), not "a year."
> - **No baseline was created. No `SUPABASE_DB_URL` secret exists — nobody should re-add one.** The production applier is the Supabase GitHub integration's **"Deploy to production"** (incremental, on merge to `main`); there is **no `apply-prod` GitHub Action**.

**Standing rules — every session:**

0. **A migration that alters a busy table starts with `set local lock_timeout = '3s';`** (`resident`, `task`, `staff`, `lead`, `timecard`, `accounting_invoice`, `accounting_payment`, `communication_*`, `system_alert`, anything read on every page load). `ALTER TABLE` takes an ACCESS EXCLUSIVE lock; if it has to wait behind a long query, every request after it queues behind it. A short lock_timeout makes the migration fail fast (and retry on the next merge) instead of stalling the app. On 2026-12-29 the database stopped answering for about 45 minutes starting seconds after a migration that altered `resident` merged (cause not proven; see the session notes). Keep one such change per migration file.

1. **Schema reaches production ONLY by merging a migration file to `main`.** Never use the Supabase MCP `apply_migration`, and never run DDL through `execute_sql`. Allowed over MCP: read-only `select`s (ledger, logs, live objects) and dry runs wrapped in a transaction that ends in `ROLLBACK`. Why: the deploy runs on every merge to `main` and refuses to run while the ledger holds any version that has no file on `main` ("Remote migration versions not found in local migrations directory"). An MCP apply creates exactly that state, so every merge after it fails, code-only merges included, until a file with the identical version lands. That happened on 2026-09-30: `20260930152034` was applied via MCP at 22:20 UTC and every deploy after it failed until the file for that version was committed. DDL via `execute_sql` doesn't block the deploy, but it changes live with no record at all, which is worse. The 239 uncommitted migrations recovered in #806 came from direct applies. It happened again on 2026-11-05: the two AI Developer queue migrations were applied via MCP as `20261105144944` / `20261105151709` while their files were committed as `…223000` / `…234500`, so the #1011 and #1012 deploys both failed; the files were renamed to the ledger versions (contents byte-identical, md5 checked against `statements`).
2. **No duplicate version prefixes, ever.** Two files sharing a 14-digit version collide on `schema_migrations_pkey` and fail the deploy. `scripts/lint-migrations.mjs` fails on any duplicate (no grandfathering).
3. **A new migration's version must be LATER than `max(version)` in the live ledger at merge time.** `db push` refuses a pending file older than the newest applied version. MCP applies carry wall-clock timestamps, so hand-picked round stamps fall behind — use a real current UTC timestamp and re-check against the ledger immediately before merge.
4. **After any merge that carries a migration, verify the objects exist in live** (`list_tables` / `list_migrations` / a `select`) and report it. Merging ≠ applied.
   A merge made while the database is down (outage 2026-12-29 ~18:42-19:26 UTC, PR #1993) applies nothing; its file waits until the NEXT merge to `main` runs the deploy. Check the ledger, never assume.
5. **Tell automated deploys from MCP applies by `created_by`:** `created_by = null` **with** non-empty `statements` = the automated "Deploy to production"; `created_by = <owner account>` = an MCP/direct apply. (Empty `statements` + null = a reconcile/dedup marker.)
6. **Recovered files** (listed in `.github/recovered-migrations.txt`) are exempt from the content guard (direct `cron.job` write) **only** — verbatim, already applied, never re-run. Every other guard still applies to them; new files get the full guard set; never add to that frozen list.
7. **Break-glass exception: the only time `apply_migration` is allowed.** Use it only when production is broken and waiting for a merge isn't acceptable. Then, in the SAME session:
   1. Apply via MCP.
   2. Read back the version the ledger actually recorded (`select version, name, created_by from supabase_migrations.schema_migrations order by version desc limit 5`). An MCP apply records its OWN version (the apply time), not your filename's.
   3. Open a PR with a file at exactly that version whose contents are the ledger's `statements`, byte for byte.
   4. **Hold every other merge until that recovery PR lands.** The deploy is red from the apply until that PR merges. Any PR merged before it fails to deploy, and its migrations wait behind it.

   **Don't assume ledger versions from MCP applies are UTC.** MCP stamped `20260930152034` (15:20:34) for an apply logged at **22:20:34 UTC**, which is Pacific daylight time, 7 hours behind UTC. Read a version as an ordering key, not a UTC timestamp. Name new files from current UTC (rule 3), which always sorts after a Pacific stamp from the same moment.

**Who may WRITE a migration (owner decision 2026-12-02).** The AI developer writes migrations itself: `supabase/migrations/**` and
`supabase/tests/**` are **`open`** tier in `infra/agent/lib/policy.mjs`, not `review`. Adding a feature normally needs a column, a table
or a function, and holding every one of those for a person's approval stopped most tickets from ever being finished - TKT-01027, 01039,
01056 and 01060 all stalled on exactly that. None of the rules above changed: a migration still reaches production **only** when a person
merges it to `main`, the version must still be later than the live ledger max, and `apply_migration` over MCP is still forbidden.

Two things still hold a migration, and both are read from the migration's own **text** at the release gate
(`scripts/agent/lib/releasePolicy.mjs`), never from the agent's judgement:

- it names a **billing object** (`accounting_invoice`, `accounting_payment`, `billing_profile`, `payer_alias`, `invoice_line_item`,
  `collection_case`, `intercompany_transfer`, the engine's `generate_*invoice` / `claim_invoice_number` / `next_invoice_date` /
  `run_late_fees`, recuperative or hold-notification objects) -> `FILE_PROTECTED`;
- it is **destructive** (`drop table`, `drop schema`, `drop column`, `drop type`, `drop database`, `truncate`, `delete from`, or retyping
  a column with `alter column ... type`) -> `DESTRUCTIVE_SCHEMA_CHANGE`. Adding is feature work; destroying is not, and before this
  decision **nothing checked for it at all** - the blanket review tier was doing that job by accident.

The billing check deliberately keys on the **path**, not on the review rule. It used to hang off
`reviewReason(name).rule === "schema-change"`; once migrations left the review tier that condition could never be true again, which
would have silently un-held every billing migration. `src/lib/__tests__/agentV1/changeTiers.test.js` pins that, and the destructive list,
and that a migration is `open`.

`scripts/lint-secure-by-default.mjs` and `scripts/lint-definer-grants.mjs` still run on every migration, and both live on paths the agent
cannot edit, so a new table that is left open or a new definer function that `anon` can call still fails CI.

Full record + the remaining held-PR sequence: [`docs/MIGRATION_CUTOVER_PLAN.md`](docs/MIGRATION_CUTOVER_PLAN.md). ([`docs/MIGRATION_CI_GATE.md`](docs/MIGRATION_CI_GATE.md) is **historical only** — the `apply-prod` design it describes was never used and has been removed.)

**Keep this current:** if a PR changes how migrations or deploys work and this section doesn't mention it, the PR isn't finished.

---

## 0B. SECURE BY DEFAULT — MANDATORY

**Everything new is locked in the same migration or PR that creates it. There is no later security cleanup.**

Nothing starts out open and gets closed afterwards. Half this database is already waiting to be closed, and every one
of those tables now needs its own owner decision. That is the cost this rule exists to stop repeating.

Applies to every new **table, view, function, edge function and storage bucket**:

1. **New public table** — row security ON; `anon` and PUBLIC revoked; TRUNCATE, REFERENCES and TRIGGER revoked from
   `authenticated`; one policy per command, each limited to the roles that need it.
   **"Any signed-in login can do anything" (`authenticated_all`, `using (true)`) is not allowed on a new table.**
2. **New SECURITY DEFINER function** — PUBLIC and `anon` revoked. (It runs as its owner, so it ignores row security.)
3. **New view** — `security_invoker = true`, unless the PR says why not. Without it the view reads its tables as the
   view's OWNER, which hands the reader rows row security would have refused.
4. **New edge function** — `verify_jwt` on, unless the PR description names the reason it must be public and Troy
   approves it.
5. **New storage bucket** — private. Hand out signed URLs; never a public bucket.

6. **The second sign-in step (aal2) is enforced in the database** (migration `20261216061000`, 2026-12-16):
   PostgREST's pre-request function `public.mfa_request_gate()` refuses every `authenticated` request without aal2,
   and restrictive `mfa_aal2_required` policies cover `storage.objects` and the realtime tables. Never unset
   `pgrst.db_pre_request` or add a path exception to the gate. **A table added to the `supabase_realtime`
   publication gets its own `mfa_aal2_required` policy in the same migration** (Realtime does not run the gate).

**Every PR that adds one of these says, in plain words, who can read it and who can write it, and how that was tested
with real roles.** "The screens don't show it" is not a test. A signed-in login can go around the screens.

**Never leave something open "to lock later."**

Checked automatically by `scripts/lint-secure-by-default.mjs` (the `lint (migration guards)` job), for migrations
stamped after `20261124033500` only — older ones are the existing backlog, not a new PR's fault. Reviewed exceptions,
one written reason per line, approved by merging: [`.github/open-table-exceptions.txt`](.github/open-table-exceptions.txt)
(a new table every signed-in login really must read) and
[`.github/public-edge-functions.txt`](.github/public-edge-functions.txt) (a function that must answer without a login).
The check reads files, so it cannot see DDL applied straight to the database, a function deployed by hand, whether a
gate is actually tight, which columns a readable row exposes, a bucket made in the dashboard, or a view without
`security_invoker`. Passing it is the floor, not the proof.

---

## WHAT THIS SYSTEM IS

A **Senior Care / RCFE (Residential Care Facility for the Elderly) Operations & Finance CRM** built for a multi-facility, multi-LLC senior care organization operating in California. It manages the full business lifecycle: prospect intake → clinical assessment → resident placement → daily care operations → workforce management → multi-entity billing → AR/collections → executive reporting.

**Platform:** Netlify (build/deploy, auto on merge to `main`) + Supabase (Postgres data layer) — React + Tailwind CSS + shadcn/ui frontend. _(Retired: Base44 + Deno serverless backend functions.)_
**Domain:** https://sacseniorcarecrm.com
**GitHub Repo:** acts2man/facility-flow-desk _(historical name: sac-senior-care-crm-v2)_
**External Services:** Supabase (Postgres database + file storage), Telnyx (IVR phone), Resend (all email, inbound and outbound). SMS is not connected. Pingram is retired (checked 2026-12-15: nothing in the CRM uses it).
**Data Model:** 100+ entities, 80+ pages, 90+ backend functions

---

## 1. GIT WORKFLOW — MANDATORY

### Branch Rules
- NEVER push directly to `main`
- NEVER reuse a branch that has already been merged into main
- Before starting ANY work, run:
  ```bash
  git log --oneline -5
  git branch
  git status
  ```
- If the current branch has already been merged, create a new branch immediately before making any changes

### Branch Naming Convention
- Bug fixes: `fix/short-description` (e.g. `fix/communications-sender-name`)
- New features: `feature/short-description` (e.g. `feature/department-inbox-routing`)
- Audits/refactors: `audit/short-description` (e.g. `audit/communications-system`)

> **What the branch name does and does not control (corrected 2026-11-22, issue #1081).**
> **Protected-code review no longer depends on the branch name.** The `policy` job in `.github/workflows/care-hub-pr.yml` runs on
> **every** pull request and asks `scripts/agent/pr-policy-check.mjs` what the diff touches: nothing protected → it passes, a protected
> path → it fails and names the files. Before this, both jobs were guarded by `startsWith(head.ref, 'claude/') || contains(body,
> 'care-hub-ref:')`, so a pull request from a `fix/` branch — **the convention this very section documents** — skipped the check, and a
> skipped check is neither a pass nor a fail, so the pull request reported `mergeable_state: clean` while changing protected files.
> PR #1079 did exactly that; #1080 (identical tree, `claude/` branch) was correctly held. Pinned by
> `src/lib/__tests__/protectedCodeGate.test.js`, which fails if the condition returns in any form.
>
> A `claude/` prefix still matters for two things, both deliberate:
> - **`care-hub tests (vitest and build)`** only runs for `claude/` branches (or a `care-hub-ref:` body marker). That is a **cost**
>   decision — metered Actions minutes on a private repo — not a security one. A non-`claude/` pull request gets no CI-executed
>   vitest/build evidence; run the suite locally and say so in the PR.
> - **The automatic release gate** requires the prefix independently (`scripts/agent/release-policy.json` `branchPrefix`, enforced in
>   `scripts/agent/lib/releasePolicy.mjs`, which also treats a `skipped` **required** check as a blocker). Widening the policy job cannot
>   make a human pull request eligible for automatic release.
>
> **Never add a `care-hub-ref:` line by hand to make a check run.** That marker is the CRM's provenance interface
> (`supabase/functions/_shared/githubHandoff.ts`); writing it on a human pull request misrepresents provenance and can draw the PR into
> the release gate's consideration. Rename the branch instead, or simply accept the documented scoping.

### Workflow for Every Session
1. Check current branch and status before touching anything
2. Create a new branch if needed
3. Make changes
4. Commit with a clear descriptive message
5. Push to the feature branch only
6. Open a PR to main
7. Report the PR URL. Do nothing else to get it merged: every `claude/` PR merges itself once every check is green (see "Auto-merge" below). Open it as a **draft** (or add the `hold` label) only if it needs Troy's decision
8. Do not call the merge API yourself and do not post merge cards

### PR Requirements
Every PR must include:
- A clear title describing what was changed
- A bullet list of every change made
- A test checklist so the reviewer knows what to verify after merging

### Auto-merge (added 2026-12-15) and commit stranding
**Claude session PRs merge themselves, by default (changed 2026-12-15 the same day: a session's safety layer could refuse even adding a label, so no session step is needed any more).** `.github/workflows/pr-automation.yml` (every 5 minutes and after each PR check workflow, always from `main`) merges a PR when ALL hold (rules: `scripts/agent/lib/autoMergePolicy.mjs`, pinned by `src/lib/__tests__/autoMerge.test.js`):
- it does **not** carry the **`hold` label**, and it was opened by the repository owner's account (Claude sessions act as that account);
- its body carries **one of this project's thread links** (`code/project/chan_01BBSp2khKDvoXQK8gh3mtky`, or `code/project/chan_013QVNQ1ZG2xk6YWQLZHTA2h` since the project's 2026-12-15 upgrade; from the attribution line every PR here starts with; list: `projectMarkers`). Claude PRs from other projects (Nina's included) use claude/ branches from the same account and are never merged by this. No label is needed; an old `automerge` label changes nothing;
- open, not a draft, base `main`, a `claude/` branch in this repository (never a fork);
- no `care-hub-ref:` line in the body (AI Developer assignments stay with the release gate, which asks the CRM);
- it changes nothing under `.github/` and not the auto-merge code (those still need Troy's tap; GITHUB_TOKEN cannot merge a workflow change anyway);
- GitHub says it merges cleanly, and every check run and commit status on the head commit has finished green (the four required ones: `care-hub tests (vitest and build)`, `lint (fetch-limit guard)`, `lint (import cycles + TDZ)`, `lint (migration guards)`; the Netlify deploy preview included). It merges that exact head commit (merge commit).

The **protected-code review is informational for these PRs**: it still runs and still names protected files, but Troy's standing approval covers merging protected files, so its failure does not hold the PR.

**Opting out:** a PR that needs Troy's decision (one that directly stops automatic billing or changes the billing cycle, deletes data or cannot be undone, or that you want him to look at) is opened as a **draft**, or gets the `hold` label (`gh api -X POST repos/acts2man/facility-flow-desk/issues/<n>/labels -f 'labels[]=hold'`), and you ask him. Removing `hold` or marking the PR ready lets it merge on the next green run. **Bundle every commit before opening a non-draft PR** (RULE 1 below): it can merge within minutes of its checks going green. A failed check is fixed by pushing to the branch; the next run re-evaluates the new head. When the default switched on, the seven older non-draft `claude/` PRs that were never meant to merge as they stand (#926, #938, #1058, #1073, #1096, #1222, #1314) were labelled `hold`.

**The protected-code review moved here too.** GitHub blocks `pull_request_target` by default in public repositories since 2026-12-02. This repository has been public since 2026-06-05 (the repo's PublicEvent); its `pull_request_target` runs still worked until 2026-12-15 ~18:06 UTC, and from ~18:10 UTC (right after a repository settings change at 18:07) every one ended in `startup_failure`, so the review never ran. (The header of `scripts/agent/pr-automation.mjs` says the repo "became public" that day; that is wrong, it only changed settings.) The same workflow now runs the same base-branch `scripts/agent/pr-policy-check.mjs` against every open PR's head (fetched and read, never executed) and publishes a check run with the SAME name, so the CRM and the release gate read it as before.

The real risk is **commit stranding**: once a PR is opened, commits pushed to its branch afterward will NOT be included in that PR if it has already been merged. This is standard Git/GitHub behavior, not a repo quirk — the merge commit captures the snapshot at merge time, and subsequent branch updates are invisible to it.

- **RULE 1 — Bundle before opening.** Push every commit you intend to ship, run `git log --oneline origin/<branch>` to confirm the remote has them all, and only THEN open the PR. The PR is the terminal action of a unit of work.
- **RULE 2 — Mid-thread additions.** If more work is requested after a PR is open, check its status first with the PR-read tool. If `merged: false` AND `state: open`, pushing to the head branch is still safe. If `merged: true` or `state: closed`, STOP — cut a new branch from current `origin/main`, recreate the work there, and open a separate PR. Never push to a merged/closed PR's branch expecting inclusion.
- **RULE 3 — High-risk multi-step work.** Open the PR as a draft (`draft: true`), push all follow-up commits, then mark ready (`draft: false`). A draft PR cannot be merged, which is the one reliable brake on premature merge.
- **RULE 4 — Never amend/force-push** a feature branch whose PR is already merged.
- **RULE 5 — Picking up cross-session work.** Run `git fetch origin && git log --oneline origin/main -5` and check whether the prior session's PR is merged. If merged, treat its feature branch as terminal and start fresh from `origin/main`.

---

## 2. VERIFY BEFORE DECLARING DONE

This is non-negotiable. Before reporting any fix as complete:

1. **Read the actual file** — do not assume the edit was applied correctly
2. **Trace the logic** — follow the code path end to end
3. **Check both branches** — if a fix applies to supervisor view AND regular user view, verify BOTH
4. **Confirm no regressions** — check that fixing one thing didn't break another
5. **Report exactly what lines were changed** and what the code now says

If a fix cannot be fully verified (e.g. no network to run tests), say so explicitly. Never say "this is fixed" without reading back the changed code.

---

## 3. ABSOLUTE ARCHITECTURE RULES
> These are non-negotiable. Never violate them in any fix or new feature.

1. **Assignment is the source of truth for placement.** A resident's current bed, room, and facility are ALWAYS derived from: `Assignment → Bed → Room → Facility`. Never trust `Bed.status` alone. Never trust `Resident.assigned_facility_id` as source of truth.

2. **Billing never controls occupancy.** `BillingProfile` records never affect roster counts or placement status.

3. **`LLC.llc_id` is the canonical key for all finance.** Every invoice, bank account, and transaction MUST reference a valid `llc_id`. Derive LLC from: `Assignment → Facility → llc_id`. Do NOT use `Resident.llc_id` as source of truth — it is a denormalized convenience copy only. New LLCs created via the `/llc-directory` UI auto-generate this code (`LLC-NNNN` pattern, computed off the current max sequence — see `src/lib/llcIdGenerator.js`). Direct `LLC.create` calls and seed scripts must also set it.

4. **Denormalized fields require sync discipline.** `Resident.assigned_facility_id` and `Resident.llc_id` are convenience copies. Always sync via `syncResidentFromAssignment()` after any transfer.

5. **Invoice status is immutable once written.** Payments reduce `invoice.balance`. They never retroactively modify historical periods.

6. **Billing is assignment-driven, not profile-driven.** `Billing = BillingProfile × Assignment Segments`. Profiles persist across facilities and are NOT cloned on transfer.

7. **FacilityDirectory is legacy/unused.** The live system uses the `Facility` entity everywhere. Do not reference or write to `FacilityDirectory`.

8. **Facility names in PDFs must strip the `#NN` prefix.** The `#23` prefix is a UI-only label. PDFs, invoices, and statements use clean names only. Use: `name.replace(/^#\d+\s*/, '').trim()`

9. **1 AccountingPayment row = 1 invoice.** Multi-invoice payments are represented as multiple `AccountingPayment` rows sharing the same `reference_number`. There is NO junction table.

10. **Calendar dates are derived in Postgres, in Pacific Time — never from a UTC ISO slice.** Supabase runs in UTC, so `current_date` / `now()::date` and JS `new Date().toISOString().slice(0,10)` / `.split("T")[0]` all yield the **UTC** date, which rolls forward to "tomorrow" between ~4pm PT and midnight (and back a day at month/year boundaries). This corrupts billing, invoice numbers, payment dates, compliance-expiry windows, and alert/email timing.
    - **In SQL:** derive calendar dates as `(now() at time zone 'America/Los_Angeles')::date`. Never bare `current_date` / `now()::date` / `CURRENT_TIMESTAMP::date`.
    - **On the client:** import `todayLA()` from [`src/lib/dateLA.js`](src/lib/dateLA.js) — the single source of truth. Never write the `Intl` conversion inline.
    - **In edge functions (Deno, runs in UTC):** use a local `todayLA()`/`todayPT()` helper (see `triggerCatchUpOnProfileCreate/index.ts`), never `new Date().toISOString().slice(0,10)`.
    - An ESLint rule (`no-restricted-syntax` in `eslint.config.js`) **errors** on `.toISOString().slice(0, 10)` and `.toISOString().split("T")[0]`. Do not weaken it; fix the call site with `todayLA()` or Postgres instead.

---

## 4. SOURCE OF TRUTH MAP

| Concept | Authoritative Table |
|---|---|
| Resident identity | `Resident` |
| Current placement | `Assignment` |
| Bed/facility occupancy | `Assignment` (derived) |
| Billing/payer rules | `BillingProfile` + `PayerAlias` |
| LLC attribution | `Assignment → Facility → llc_id` |
| Revenue / AR | `AccountingInvoice` |
| Remaining balance | `invoice.balance` (pre-reduced at write time) |
| Facility for payments | `payment.facility_id` OR derive from `invoiceMap[payment.invoice_id]?.facility_id` |
| Collection activity | `CollectionCase` + `CollectionEffort` |
| Pipeline stage | `Lead.status` |

---

## 5. TECH STACK DETAILS

```
Frontend:  React + Tailwind CSS + shadcn/ui + Framer Motion + TanStack React Query + React Router
Backend:   Supabase (Postgres). Data access wrapped by src/api/supabaseEntities.js
Database:  Supabase Postgres (accessed via base44.entities.* — LEGACY ALIAS; see below)
Storage:   Supabase (photos, docs, PDFs, audio)
Email:     Resend (inbound and outbound)
SMS:       not connected (Pingram retired 2026-12-15)
Inbound Email: Resend (inbox.sacseniorcarecrm.com)
IVR:       Telnyx
Build/Deploy: Netlify (builds and publishes on every merge to main; deploy previews on every PR)
Import:    base44 from "@/api/base44Client"  (legacy alias — resolves to the Supabase client)
UI Kit:    @/components/ui/* (shadcn components)
Icons:     lucide-react
Dates:     date-fns
```

**Import pattern used throughout codebase** — note `base44Client` is a **legacy alias for the Supabase client** (name is historical; the backend is Supabase). `base44.entities.*` calls read/write Supabase Postgres tables:
```javascript
import base44 from "@/api/base44Client"; // legacy alias → Supabase client
import { Button } from "@/components/ui/button";
import { format, parseISO } from "date-fns";
```

---

## 6. BILLING SYSTEM — CRITICAL KNOWLEDGE

### Two Billing Paths (driven by `PayerAlias.billing_type`)

**`calendar_based`** (e.g. Private Pay):
- Full calendar month, no proration
- Facility determined by assignment active on `period_start`
- No splitting across facilities
- No retroactive adjustments

**`usage_based`** (e.g. MasterCare):
- Billed by actual days of occupancy
- Period split into segments per Assignment
- Each segment carries its own `facility_id` and `llc_id`
- Hold adjustments applied per segment

### PayerAlias Configurations
| Alias | billing_type | prepaid | proration_allowed | hold_adjustment_type |
|---|---|---|---|---|
| Private Pay (Resident's Portion) | calendar_based | true | false | none |
| Private Pay (Full) | calendar_based | true | false | none |
| MasterCare Recuperative | usage_based | false | true | recuperative_rules |
| MasterCare Long-Term | usage_based | false | true | long_term_rules |

### Hold Rules (MasterCare ONLY — non-MasterCare payers always bill in full)
- **Recuperative:** First 24h billed normally → then $0. At 48h, automated notification email sent.
- **Long-Term:** 100% billing days 1–15 → 50% days 16–31 → $0 day 32+. Notification at 48h mark.
- Hold history stays inside **ONE** hold record (append to `hold_reason_history`, never create duplicate records)
- Hold status flow: `ER → Hospital → SNF`
- Hold logic must be **clipped to each assignment segment's date range**, never applied globally

### Invoice Idempotency (CRITICAL — prevents duplicate invoices)
Uniqueness key: `(resident_id, payer_alias_id, facility_id, period_start, period_end)`
Always check for existing invoice before creating. Do NOT advance `next_invoice_date` until ALL segments for a payer are generated successfully.

### Invoice Number Format
`LLC_CODE-INV-YEAR-SEQ` (e.g. `LLC01-INV-2025-0042`)
Always use `claimInvoiceNumber()` — never generate manually.

### Outstanding A/R Calculation
```javascript
// CORRECT:
SUM(invoice.balance WHERE status IN ['open','overdue'] AND balance > 0)
// WRONG — never sum invoice.total:
SUM(invoice.total) // ignores payments already made
```

---

## 7. KNOWN BUGS & ISSUES TO FIX

> **Status (checked 2026-12-14):** items 1, 2 and 4 are handled by the live `generate_invoices_for_profile` (holds clipped per segment, `next_invoice_date` advances only when every segment is created or covered, overlap/exact-period checks). Item 3 is per profile, not per run. See `docs/CRM_MAP.md` §6.2 and §9.

### CRITICAL — Billing Engine

1. **Hold logic not clipped to segments** — Hold adjustments must be clipped to each assignment segment's date range. If hold is Apr 5–12 and a transfer happened Apr 10, Facility A gets hold Apr 5–10, Facility B gets hold Apr 11–12.

2. **`next_invoice_date` advancing too early** — Must NOT advance until ALL segments for ALL payers in the run succeed. Partial advancement causes missed invoices silently.

3. **Multi-payer atomicity missing** — If any payer fails during `recurringBillingRun`, no payer's `next_invoice_date` should advance. Currently may partially complete.

4. **Duplicate invoice protection** — The idempotency check `(resident_id, payer_alias_id, facility_id, period_start, period_end)` must be in place before any production billing run.

### CRITICAL — Transfers

5. **Transfer billing gap** — When a resident transfers, the system must: (a) generate pro-rated final invoice for old facility via `generateTransferFinalInvoice()`, (b) start billing at new facility from transfer date, (c) ensure NO double-billing and NO billing gap. BillingProfiles must NOT be cloned.

6. **`syncResidentFromAssignment()` must run after every transfer** — Failure to do so leaves `Resident.assigned_facility_id` and `Resident.llc_id` stale.

### IMPORTANT — Payments

7. **Partial payment allocation undefined** — No enforced rule for how partial payments are allocated (oldest-first vs user-selected). Needs policy decision + implementation.

8. **Smarter payment screen needed** — Allow user to enter one payment event and apply across multiple invoices. Behind the scenes, must create multiple `AccountingPayment` rows (one per invoice). Must NOT break the 1-payment-1-invoice architecture.

### IMPORTANT — Responsible Party / Conservators

9. **Conservator support missing** — Many residents have conservators. The responsible party section needs to support distinct roles: `resident`, `responsible_party`, `conservator`, `guarantor`, `billing_contact`, `legal_representative`, `payer_organization`. Each needs: name, relationship, email, phone, address, financial_responsibility flag, document upload.

### IMPORTANT — Scheduler / Automations

10. **Scheduler idempotency** — `holdNotificationCheck`, `invoiceDelivery`, and `collectionsAutomation` must have "already processed" guards. Running twice should be safe (idempotent).

11. **Return notification email must send only once** — Use `return_notification_sent` flag. Currently at risk of sending duplicates.

12. **Timezone consistency** — All time calculations must use consistent timezone (Pacific Time). Schedulers must handle DST. Hold threshold calculations (24h, 48h, day 16, day 32) must be consistently calculated.

### PENDING FEATURES (not bugs)

13. **Global search** — Resident lookup from dashboard, search bar in resident directory.

14. **Statement readiness** — Statements must show: opening balance, charges, credits, payments, write-offs, adjustments, aging/due status, closing balance.

15. **Segment-based billing engine rewrite** — `recurringBillingRun` needs to be rewritten to use assignment segments as the source of billing truth.

---

## 8. COMMUNICATIONS SYSTEM

### Key Backend Functions
| Function | Purpose |
|----------|---------|
| `resendInboundWebhook` | Receives inbound emails from Resend |
| `processInboundEmail` | Routes inbound emails to correct department/user inbox |
| `crmSendMessage` | Sends outbound email or SMS |

### Inbox Access Control — HARD RULES
Enforced by the app's query scoping + the `filterThreadsByAccess()` safety net, applied on every query, component and code path. **Not** by database RLS — `communication_thread` / `communication_message` carry a single `authenticated_all` (`qual = true`) policy, so the DB returns every thread to any authenticated caller; access is an application concern. ("Query level" above means the client's query construction.)

- **Supervisors (= "executives": primary functional role `executive_director` / `app_manager`, legacy `executive` / `director`, or platform role `admin`):** full access to all threads, all five team inboxes incl. Admin. `isSupervisorAccess()`.
- **Everyone else** sees:
  - `inbox_type = "personal"` AND `assigned_to` = their own id/email; and
  - `inbox_type = "team"` AND `department_key ∈ getAccessibleDepartments(user, functionalRole)`.
- **`getAccessibleDepartments()`** (`src/lib/threadAccess.js`) is the single source of truth for the sidebar list, the per-inbox thread fetch (`Communications.jsx`), the Sent scopes (`buildSentScopes`) and the `filterThreadsByAccess` net. It returns the user's own `departments` PLUS **role-based grants** (owner decision 2026-11-03, built by ROLE so a new hire inherits them — no per-user department edits):
  - `accounting_manager`, `resident_services_coordinator` → **Billing, Accounting, Resident Services, Placement** (the four non-admin inboxes).
  - `office_manager` → **all five, Admin included** (owner-tier seat). It **also** gets the LLC/workforce timesheet inboxes — see the workforce bullet below.
  - everyone else → only their own `departments`.
- **Admin inbox:** supervisors + `office_manager` only. **No plain `departments` membership can grant Admin** — `getAccessibleDepartments` strips `admin` for anyone who is not a supervisor or `office_manager`. So a placement agent / home director / compliance / IT / caregiver never sees Admin in any view (All, Emails, search, unread counts, Sent — all derive from the same scoped/filtered set).
- A placement agent must NEVER see billing threads and vice versa.
- The grants are keyed on the **primary** functional role (`additional_roles` are not used), matching every other gate in `permissions.js`. Pinned by `src/lib/__tests__/threadAccess.test.js` (one case per live login role + an Admin-leak guard across filter and Sent scopes).
- **The workforce / LLC "timesheet" inboxes stay on their own path** (`getWorkforceInboxScope` / `WORKFORCE_INBOX_ROLES`: `home_director`, `compliance_manager` and `office_manager` each see every LLC inbox). This path grants the LLC/timesheet inboxes ONLY and never any of the five standard inboxes; conversely the standard-inbox grants above never grant an LLC inbox. `office_manager` is the only role in both lists (all five standard + Admin, and all LLC inboxes).
- **DB twin:** `public.email_recipient_access()` (email-suggestions feature, PR #992) mirrors these rules in SQL and **must carry the same role grants + Admin gate** — see that PR / its migration. Keep the two in sync.

### Inbox Routing Rules
- Emails to personal addresses (e.g. `djohnson@inbox.sacseniorcarecrm.com`) → `inbox_type = "personal"`, `assigned_to` = matched user ID
- Emails to department addresses (e.g. `placement@inbox.sacseniorcarecrm.com`) → `inbox_type = "team"`, `assigned_to` = null
- Internal chat threads → `inbox_type = "internal"`

### Recipient suggestions and "Save as contact" (added 2026-11-01)
- To / CC / BCC in Compose and in the reply box suggest addresses as you type (`RecipientAutocomplete`, helpers in `src/lib/emailRecipients.js`, calls in `src/lib/emailRecipientsApi.js`). Server suggestions come from `public.email_recipient_suggestions(q, limit)` (migration `20261103140457_email_recipient_suggestions.sql`): addresses in past emails of threads the caller can open, plus saved contacts, ranked typed-prefix first, then recent + frequent use (each use weighs 0.5^(age days / 30)). Asked from 2 typed characters. CRM `sacseniorcarecrm.com` and no-reply addresses are left out. The old browser-side lists (team members, contacts, resident and billing contacts) still fill the rest.
- **Access is decided in the database** by `public.email_recipient_access()`, the SQL twin of `src/lib/threadAccess.js` as changed by PR #996 (needed because `communication_thread` / `communication_message` RLS is `authenticated_all`): supervisors see everything; everyone else gets own departments + role grants (`accounting_manager` / `resident_services_coordinator` → billing, accounting, resident_services, placement; `office_manager` → those four + admin), with admin removed for anyone but supervisors and `office_manager`; `home_director` / `compliance_manager` / `office_manager` see every LLC/workforce thread (office_manager added by #996 commit 23eced7). Primary functional role only. `emailRecipients.test.js` checks the SQL grants per live seat and, once #996 is in the branch, against `getAccessibleDepartments` / `getWorkforceInboxScope` directly. Change both sides together. **Merge #996 before (or with) #992**, or suggestions would offer those role grants before the inbox shows them.
- **Save as contact:** one checkbox per valid To / CC / BCC address that is not already a saved contact. Ticked addresses are saved **after** a successful send via `public.save_communication_contact(email, name)`, which checks for an existing contact first and never updates one. Unique index `communication_contact_email_lower_uniq` on `lower(btrim(email))` (blank emails excluded) makes a duplicate impossible, including from the manual Add Contact form, which now errors on a duplicate address. Writes `communication_contact` only. All three functions are SECURITY INVOKER, no anon grant.
- Live proof: `supabase/tests/email_recipient_suggestions/01_rollback_test.sql` (migration + checks in one batch that always ends in RAISE EXCEPTION, so it rolls back).

### Department List
- placement, accounting, resident_services, billing, admin

### Email Infrastructure
**Inbound subdomain:** `inbox.sacseniorcarecrm.com` — managed by Resend
**Webhook endpoint:** `https://sacseniorcarecrm.com/api/functions/resendInboundWebhook`
All addresses `*@inbox.sacseniorcarecrm.com` are automatically caught. No additional subdomain config needed for new addresses.

---

## 9. TELNYX / IVR RULES

> **Stale (checked 2026-12-14):** no `telnyxVoiceWebhook` or `processCallRecording` exists in the repo or on live; these endpoints describe the retired Base44 setup. Only the IVR configuration screens remain, and SMS is not connected. See `docs/CRM_MAP.md` §6.7.

**Webhook endpoint:** `https://sacseniorcarecrm.com/api/functions/telnyxVoiceWebhook`
**Recording endpoint:** `https://sacseniorcarecrm.com/api/functions/processCallRecording`

- Recording starts at `call.bridged` (not `call.answered`) so IVR greeting is excluded
- Recording uses `channels: "single"` (mono)
- Caller number captured at `call.initiated` and stored in `client_state`
- `call.recording.saved` handler extracts caller number from decoded `client_state`
- Do NOT change `telnyxVoiceWebhook` auth or client initialization — will break IVR
- `processCallRecording` uses direct API key auth (not `asServiceRole`)

---

## 10. USER ROLES AND ACCESS

| Role | Access Level |
|---|---|
| App Manager (Troy Johnson) | Full access, always active, cannot be deactivated |
| Executive Director | Full system access + communications supervisor view |
| Accounting Manager | Full billing + finance |
| Home Director | Full facility-level management |
| Home Admin | Scheduling, timecards, staff, compliance |
| Caregiver | Clock in/out, own timesheet, care notes |
| Placement Coordinator | Pipeline, leads, assessments + placement inbox only |
| Compliance Manager | Documents, compliance queue |
| Operations Supervisor (`office_manager`) | Owner/executive tier — full system access, in `FULL_ACCESS_ROLES`, and included in `canViewPayRates` (see `src/lib/permissions.js`). Not merely "Admin department + personal inbox only" despite the title. |

> **Confirmed intentional (2026-09-11).** The `office_manager` functional role was flagged as a possible documentation/code mismatch during the check-entry-safeguards work (`#819`): the role name "Operations Supervisor" reads as a limited role, but the code grants it owner-level access everywhere `canViewPayRates`/`FULL_ACCESS_ROLES` is checked, including the payroll-guard override on Check Register/Record Payment. The owner (Troy) confirmed this is intentional — the role was designed with owner-level access and is assigned on purpose — and it may change later. This table row and the note above were updated to match the code, not the other way around.

### Bed Lease access

> **Confirmed intentional (2026-09-16).** `accounting_manager` and `resident_services_coordinator` have **full** Bed Lease access — view *and* every write action (Record Payout, Mark as Wrapped, Add Placement, Stop Payouts, SBA Cover Sheet, Edit/Add/Delete Home). Not a read-only tier. Confirmed by the owner for Esther Waqalala and Desiree Morales (`accounting_manager`) and Alyssa Kerswell (`resident_services_coordinator`).
>
> The feature has **no write gate at any layer** and that is deliberate: the action buttons carry no role check, every RPC behind them (`record_bed_lease_payout`, `wrap_bed_lease_resident`, `create_bed_lease_placement`, `stop_bed_lease_payouts`) is `SECURITY DEFINER` granted to `authenticated` with no role test, `bed_lease_facility` has a blanket authenticated policy and the other `bed_lease_*` tables have RLS off. **Reaching the route is the access.** Do not add a `canWriteBedLease`-style gate without an explicit decision to overturn this — `src/lib/__tests__/permissions.facilitiesNav.test.js` pins it, including a check that no `src/components/bedlease/*` file has grown a role gate.

### Care-home Operations records: role gate (utilities, insurance, services, maintenance, associations, partner facilities)

> **Added 2026-12-17 (owner decision, Troy).** Migration `20261217020000_facility_ops_records_role_gate.sql`, rollback `supabase/rollbacks/20261217020000_rollback_facility_ops_records_role_gate.sql`, local proof `supabase/tests/facility_ops_records/01_local_pg16_proof.sql` (`PROOF_RESULT.txt`), pinned by `facilityOpsRecordsGate.test.js`. Six tables carried one policy (FOR ALL, true / true). Now read AND write need `public.can_use_facility_ops_records()` (active login, primary role `accounting_manager`, `executive_director`, `app_manager`, `office_manager`, `home_director` or `compliance_manager`); client twin `canViewFacilityOpsRecords()`. Policies were altered in place. **One read-only exception:** `resident_services_coordinator` can still SELECT utility accounts, insurance policies and partner facilities (`can_read_facility_ops_reserve_records()`), because `get_reserve_targets()` is SECURITY INVOKER and sums them; the screens hide those tabs from that seat. Seats outside the list see the five Operations tabs and the maintenance log removed, and zero rows from the API. Health flags stay open on purpose (owner: all staff incl. overseers and caregivers). Incident reports and income pathways await an owner answer.

### Income pathway templates and incident reports: role gate

> **Added 2026-12-17 (owner decision, Troy).** Migration `20261217050000_income_pathway_incident_role_gate.sql`, rollback `supabase/rollbacks/20261217050000_rollback_income_pathway_incident_role_gate.sql`, local proof `supabase/tests/income_incident_gate/` (`PROOF_RESULT.txt`), pinned by `incomeIncidentGate.test.js`. `income_pathway` / `income_pathway_step` (the saved plans): read and write = primary role `resident_services_coordinator`, `accounting_manager`, `executive_director`, `app_manager`, `office_manager` (`can_manage_income_pathways()`); seats that can open resident records keep READ only, because the resident Income tab lists the plans by name. `incident_report`: read, update and delete = `home_director`, `compliance_manager`, `executive_director`, `app_manager`, `office_manager`, `home_overseer` ("for now", all homes) (`can_use_incident_reports()`); INSERT stays open to any active login with a role, because caregivers file incidents from the phone wizard (they can no longer read the list: the caregiver home's "open incidents" card shows none). Client twins `canViewIncidentReports()` / `canManageIncomePathways()`; the care-home Incidents tab is hidden for other roles. Nothing dropped.

### Facility leases (`facility_lease`): role gate

> **Added 2026-12-02 (draft; pending owner approval; not live until merged and the migration is applied).** Migration `20261212191500_facility_lease_role_gate.sql`, rollback `supabase/rollbacks/20261212191500_rollback_facility_lease_role_gate.sql` (outside `supabase/migrations`, restores the open policy exactly), proof `bash scripts/verify-facility-lease-role-gate-sql.sh` (throwaway PostgreSQL: the real `can_run_payout()` / `_has_functional_role()` / `normalize_role()` bodies md5-pinned to live; 18 simulated logins + anon x read / insert / update / delete at six stages; then seven deliberately broken copies of the migration must each be rejected) and `src/lib/__tests__/facilityLeaseGate.test.js`, `LeaseTab.gate.test.jsx`, `ReservePlanningSection.test.jsx`.
>
> The table (29 rows, one active lease per home: landlord contact, rent, deposit, portal login email and notes, bank memo) carried one policy, `authenticated_all` (FOR ALL, true / true). Now one policy per command behind two SECURITY DEFINER gates (PUBLIC and anon revoked): **WRITE** (`can_write_facility_lease()`) = `can_run_payout()` AND an active login, i.e. primary role `app_manager`, `executive_director`, `office_manager`; **READ** (`can_read_facility_lease()`) = those three plus an active login whose PRIMARY role is `accounting_manager` or `resident_services_coordinator`. Everyone else and anon: zero rows, INSERT refused (42501), UPDATE / DELETE match nothing. Client twins `canViewFacilityLease()` / `canWriteFacilityLease()` in `permissions.js`; `canViewOperationsTab("lease", role)` hides the Lease tab for a seat that cannot read.
> - **`can_run_payout()` is reused as written, not changed.** It counts `additional_roles` and does not check `is_active`; the new write gate adds the active check, so a deactivated login that still holds a role is refused here. A caregiver with additional role `office_manager` still passes (the proof shows it). The two read-only seats are matched on the PRIMARY role only, so an additional role of either grants nothing. Live 2026-12-02: no active login gets in through `additional_roles` alone.
> - **Screens.** `LeaseTab`: a read-only seat sees the cards and history with a "View only" line and no Add / Edit; a seat that cannot read never queries and never sees "No lease on file" / "Add lease" (the database would answer with zero rows, which would be a false statement). Saves go through `updateLeaseRow()`, which fails loudly when row security matched no row (the generic `updateRow()` reports success on zero rows). **Reserve Planning** (`get_reserve_targets` is SECURITY INVOKER and reads `facility_lease`): a seat that cannot read leases (today the two `compliance_manager` logins, who reach `/finance-dashboard` by role) sees ONLY "Reserve planning is not available for your role." - no list, no figure - and the RPC is not requested for it. **Why the whole section, not just the rent column:** measured on live with a rolled-back dry run (2026-12-02), the function lists a home as operating when a lease, payroll, utility or coded-spend row is visible to the caller, so a `compliance_manager` got **29 homes before the lock and 1 home after it** - a locked-out role would have seen 1 home instead of 29 with nothing saying so. The five lease seats get identical results before and after (41 homes).
> - **Seats that lose the Lease tab:** `compliance_manager` (Team Lead), `placement_agent`, and a `home_director` who reaches the care-home page through a `Facilities:care-homes` grant. `accounting_manager` and `resident_services_coordinator` keep the tab but lose Add / Edit.
> - **Not closed here (named follow-ups):** the parent `facility` table and its `ON DELETE CASCADE` to `facility_lease` (a cascade ignores row security on the child); `facility_lease_payment` (#1288); `facility_document` rows with `entity_type 'lease'` and their storage objects; row security is row-level, so a seat that may read a lease receives every column, including the portal login email and notes.
> - A new reader or writer of `facility_lease` must change BOTH the migration's gate and the two lists in `permissions.js` in one PR; `facilityLeaseGate.test.js` fails if the read-only list drifts.

### Executive section & Lawsuits access

> **Added 2026-10-09 (Lawsuits PR 1).** The sidebar group formerly labelled "Administrative" is now **"Executive"**. Only the label changed; every page in it keeps its own gate (Administrative Personnel stays `canAccessAdminPersonnel` = platform role `admin`). Gates are **per page, never per group**, and "Executive" is not a `tab_access` token.
>
> **Lawsuits** (`/lawsuits`, `/lawsuits/:id`, the dashboard "Due for Monday review" tile) are for the **primary functional role `executive_director` or `app_manager`** only, the same seats as Cash Not Deposited. Client: `canViewLawsuits()`. Database: `public.is_legal_exec()`, the one predicate used by every `legal_*` table, the private `legal-documents` bucket, the lawsuit rows in `task` (task RLS is `CASE WHEN task_type = 'legal_case' THEN is_legal_exec() ELSE can_see_task(...)`), and `review_due_items()`. A `home_director` sees every other task but never a `legal_case` task.
>
> - Each case owns **one** review task (`task_type 'legal_case'`) with **every party column NULL**, pinned by the CHECK `task_legal_case_no_parties_check`. It shows in every Lawsuits seat's My Queue. The NULL parties also keep `task-reminder-sweep` off it, so it never writes the globally readable `system_alert` / `communication_thread` rows. **Do not give a lawsuit task an assignee or reviewer.**
> - Create, Log update, Move stage and Resolve run only through the `legal_case_*` RPCs. Direct writes to `legal_case.stage`/`task_id` and status changes on the task are refused.
> - Authors are stored as user ids only. A system-role author (app_manager / it_department) renders as **"CRM Admin"** in the Lawsuits screens and on lawsuit tasks in Tasks (`makeLegalAuthorLabel`).
> - Future Permits/Projects and Licensing tables must be **separate tables** with their own predicate. Never reuse `legal_*`.
> - **Parties and court dates (added 2026-10-12).** `legal_party` (side, our side, attorney, per-party default status) and `legal_court_date` (event, date/time, department, location, status), plus nullable `legal_case.judge / department / also_known_as / court_url`. Same gate (`is_legal_exec()` only, no anon grant). Written **only** through `legal_party_add / _update / _remove` and `legal_court_date_add / _update / _remove` (SECURITY INVOKER + the `app.legal_case_rpc` flag, like `legal_case_*`; a direct write is refused by `legal_child_stamp`). Remove is a soft delete; there is no delete grant. Audited in `legal_audit`. `legal_case_summary` adds `next_court_date` / `next_court_event` (earliest scheduled date on/after today, Pacific), `earliest_scheduled_court_date` (past included) and `default_party_count` (`default_entered` / `default_judgment_requested`). `review_due_items()`'s lawsuit block also counts a case whose earliest still-scheduled court date is within 14 days (or past); the status line leads with "Review", "Hearing Nov 4" or "Review + hearing Nov 4". The permit and licensing blocks are unchanged (a test pins them).
>
> - **Our strategy (added 2026-10-12).** `legal_case.our_strategy` (max 5000, NULL = none) + `strategy_updated_at` / `strategy_updated_by`, shown in the "Our strategy" card at the top of every case (resolved included). Written **only** through `legal_case_set_strategy(case_id, text)` (SECURITY INVOKER, `is_legal_exec()` first, the `app.legal_case_rpc` flag; trims, blank → NULL, stamps who/when). `legal_stamp_actor` refuses a direct change of the three columns. The text is deliberately **not** in `legal_case_summary`, `review_due_items()`, tasks, alerts, emails or search, and `legal_audit_write()` drops `our_strategy` from the old/new snapshots (who/when only). Last save wins.
>
> **Permits & Projects (added 2026-10-09, PR 2).** `/permits-projects`, `/permits-projects/:id`, sidebar item after Lawsuits, and a second card in the "Due for Monday review" tile. Same design as Lawsuits, in **separate** tables (`permit_item`, `permit_stage_event`, `permit_update`, `permit_document`, `permit_audit`, view `permit_item_summary`), RPCs `permit_item_create / _log_update / _move_stage / _resolve / _remove`, and the private bucket `permit-documents`.
>
> - Gate: `public.is_exec_projects_access()` (client `canViewPermitsProjects()`). **Today** it returns the same seats as `is_legal_exec()` (primary role `executive_director` / `app_manager`), but it is a separate function so it can be widened **without** moving lawsuit access. Lawsuits never widen.
> - One shared task per item (`task_type 'permit_item'`, every party NULL, CHECK `task_permit_item_no_parties_check`), the third branch of the `task` policies' CASE. The reminder sweep skips it (no parties).
> - Stages may move **backward**. Reaching **Final** does not close anything; the page asks "Resolve now?". **Resolve** (any stage) closes the task as approved; **Remove** (soft delete) closes it as cancelled and hides the item from the list, the tile and every queue, keeping updates, documents and audit.
> - With a home chosen, `llc_id` is **derived** from `facility.llc_id` by the stamp trigger; a client value is ignored.
> - Tasks page: permit tasks go through `src/lib/sharedExecTasks.js` (permits only). The lawsuit code paths in `Tasks.jsx` / `TasksNavBadge.jsx` were left as they were; folding lawsuits into that helper is a later refactor that needs the owner's OK.
>
> **Licensing (added 2026-10-09, PR 3).** `/licensing`, `/licensing/:id`, a **top-level** sidebar item (not in the Executive group), a third card in the "Due for Monday review" tile, and the same tile on the Home Director dashboard. Separate tables (`licensing_item`, `licensing_stage_event`, `licensing_update`, `licensing_document`, `licensing_audit`, view `licensing_item_summary`), RPCs `licensing_item_create / _log_update / _move_stage / _resolve / _remove`, private bucket `licensing-documents`.
>
> - **The first section wider than executives.** Gate: `public.is_licensing_access()` / client `canViewLicensing()` — primary role `executive_director`, `app_manager`, `home_director` or `compliance_manager` (Team Lead; added 2026-12-07, by role). **Remove** (soft delete) is narrower: `public.is_licensing_admin()` / `canRemoveLicensing()` — `executive_director` / `app_manager`, enforced inside `licensing_item_remove`. Neither touches `is_legal_exec()` or `is_exec_projects_access()`; a home_director gets no lawsuit or permit row from anything here, and no licensing object references `legal_*` / `permit_*` (tests pin it).
> - **Kinds and stage lists** (a proposal pending confirmation) live in exactly two places: `public.licensing_stages(kind)` and `STAGES_BY_KIND` in `src/lib/licensingItems.js`; `licensing.test.js` fails if they differ. To change a list, replace that one SQL function in a new migration and edit the constant. A CHECK keeps every item's stage inside its kind's list. The kind is fixed after creation. The last stage of a kind prompts "Resolve now?" and closes nothing.
> - **Tile:** a licensing item is due when its review date **or** its next deadline is today or past; because the tile's columns are shared, the reason leads the status line ("Review", "Deadline Oct 10", "Review + deadline Oct 10"). The lawsuit and permit blocks of `review_due_items()` are unchanged.
> - One shared task per item (`task_type 'licensing_item'`, every party NULL, CHECK `task_licensing_item_no_parties_check`), the fourth branch of the `task` policies' CASE. Tasks page: `src/lib/licensingTasks.js` (licensing only).
>
#### Licensing: Team Leads, Appeals / Annual Visits, responsible person

> **Team Leads, Appeals / Annual Visits, responsible person (added 2026-12-07, pending owner approval; not live until merged).** Migration `20261207210500_licensing_team_leads_kinds_responsible.sql`, proof `supabase/tests/licensing_team_leads/01_rollback_test.sql` (migration text first, then the block; always ends in RAISE EXCEPTION), pinned by `src/lib/__tests__/licensing.test.js`.
>
> - **Team Lead access.** `is_licensing_access()` / `canViewLicensing()` add `compliance_manager`, so the sidebar item, both routes, every `licensing_*` table, the documents bucket and the licensing tasks (shared My Queue) open for them. `is_licensing_admin()` / `canRemoveLicensing()` (Remove) and `is_facility_licensing_access()` (the care-home Licensing tab) are NOT changed. The access baseline `existing-roles-access.json` was regenerated: only the `compliance_manager` rows moved.
> - **Two new kinds.** `appeal` ("Appeals": preparing, filed, hearing_scheduled, decision_pending, decided) and `annual_visit` ("Annual Visits": scheduled, visit_completed, report_received, corrections_due, closed). The kind CHECK, `licensing_stages()`, `licensing_stage_label()`, `KINDS` and `STAGES_BY_KIND` carry them; `preparing` and `closed` are shared stage values with one label. The last stage of each still only offers "Resolve now?".
> - **Responsible person is a dropdown** (Add item and the Overview form): CRM people who can open Licensing (`executive_director`, `home_director`, `compliance_manager`; never `app_manager` / `it_department`, no one opted out of task assignment) plus "Other…" with a typed name. Same inputs and rules as the Tasks "Assign to" list (`makeUserVisibility`), narrowed to those roles (`licensingResponsibleCandidates`); the database re-checks with `licensing_assignable_user()`, which no browser value can bypass. `licensing_item.responsible_user_id` (nullable FK to `user_profile`) is new; `responsible_person` (text) stays: the typed name for "Other", the display name for a CRM person. No existing item was assigned.
> - **With a CRM person:** the rolling review task gets `assigned_to` (due date, review cadence and "open until resolved or removed" unchanged), and `next_deadline_date` / `target_date` each own a one-off task due that date (`<nickname> - deadline` / `<nickname> - target date`, tracked in `licensing_item.deadline_task_id` / `target_task_id`). A changed date moves the same task; a cleared date or a removed person cancels it; Resolve closes them as approved, Remove cancels them; a re-set date after a cancel makes a new task (the old one stays as history). Every create and reassign writes a `task_event`. **A deadline / target task can be ticked done (owner decision 2026-12-17, migration `20261217020500_licensing_deadline_task_mark_done.sql`, RPC `licensing_task_mark_done`, proof `supabase/tests/licensing_mark_done/`):** its assignee (or an `executive_director` / `app_manager`) presses "Mark done" in My Queue; the rolling review task cannot be ticked. A done task stays done while the item's date is unchanged (`licensing_sync_item_tasks` no longer opens a duplicate); a changed date opens a new task. It also still ends by clearing the date, or by Resolve / Remove. **With "Other" or nobody** nothing is assigned and the review task is shared exactly as before. An assigned task leaves the shared queue (`inSharedLicensingQueue` is false once it has an assignee) and sits in the assignee's own queue.
> - **The task CHECK** `task_licensing_item_no_parties_check` no longer pins `assigned_to` / `assigned_by` to NULL (reviewer, requested approver and escalated-to stay NULL). The source-entity pins and the no-delete / no-re-type guard `task_licensing_item_guard` are unchanged; all task creation stays inside the `licensing_item_*` RPCs (flag `app.licensing_item_rpc`). `assigned_by` is `effective_actor_uuid(auth.uid())`.
> - **Overview Save is now an RPC** (`licensing_item_update`); the stamp trigger refuses a direct write of `responsible_user_id`, the two task links, `next_deadline_date` and `target_date`, so a task can never drift from its item. An open browser tab on the old bundle must reload before saving those fields.
> - **Possible side effect (inferred from this file's other notes on `task-reminder-sweep`, which is hand-deployed and has no task-type filter; NOT run):** the sweep may now remind an assigned licensing task's assignee when it is due, like any task with an assignee. Unassigned ones are unchanged.
>
#### Care-home Licensing & Ombudsman Visits tab

> **Added 2026-12-22 (migration `20261222093100_facility_visits_tab.sql`, rollback-free additive; proof `bash scripts/verify-facility-visits-sql.sh`, pinned by `facilityVisits.test.js`).** A care-home tab (`visits`) over the SAME `facility_licensing_visit` / `facility_licensing_deficiency` tables. Seats: the five `is_facility_licensing_access()` roles plus an Administrator Overseer for her own homes (`can_use_facility_visits()`). **Every write goes through `facility_visit_save()`**, which keeps one task per citation and alerts leadership once per citation. **Since migration `20261230104500`:** Responsible = the home's overseer or one of its administrators only (an administrator with no login is saved as `responsible_staff_id` and the task goes to the home's overseer); the task is due ON the correction date for Type A and the day before for Type B; who was on site is `facility_visit_onsite_staff` (staff links), written only by `facility_visit_set_onsite()`. The overseer gets home-scoped READ only (restrictive `..._overseer_read_lock` + `no_insert/update/delete`), adds photos / documents to her homes' visits only through `facility_visit_attach_document()` (migration `20261230104500`; she cannot delete them), no allegations / penalties / licenses, no citation removal. **A scanned report can fill the form (migration `20261230111500`, edge function `read-visit-report`, declared, `verify_jwt` on):** it only fills blank boxes, saves nothing by itself, and `facility_visit_report_read` (service role only) stores no report text; the scan goes to an AI service. The Title 22 reason list in `src/lib/facilityVisits.js` is a starter list, unchecked against the official text. Details: `docs/CRM_MAP.md` (Care homes).

> **Citation types and civil penalties (2026-12-29, migrations `20261230161500` + `20261230161600`).** Citation types are Type A, Type B and Technical violation. Every licensing visit answers "Was a civil penalty imposed?"; Yes stores amount, due date and the notice photo in `facility_visit_civil_penalty` (+ `_file`, RLS on, no client grant), creates the overseer's `civil_penalty_invoice` task (due visit + 30 days), and approving THAT task (only the penalty's own mail task) creates accounting's `civil_penalty_payment` task, which closes only through Mark paid on Civil Penalties. `task_civil_penalty_guard` (migration `20261230161650`) refuses forged, re-typed or re-worded penalty tasks and a direct status change on the pay task; a penalty that is not taken off cannot be deleted by any route, cascades included (Delete asks to answer No first), and once it reached accounting only a penalty seat may change its amount, take it off or put it back. Payroll > Civil Penalties (`/civil-penalties`) is for `can_pay_civil_penalties()` = primary or backup role accounting_manager, office_manager, executive_director, app_manager (client twin `CIVIL_PENALTY_ROLES`, drift test `civilPenalties.test.js`; change both together). A record only: no money table is written. A repeat is flagged (immediate penalty), not acted on: since migration `20270103150700` it is the same EXACT violation (`facility_licensing_deficiency.violation`, required on the form, case and spaces ignored), not the same reason or code section, at the same home within `overseer_rule` `citation_repeat_window_months` (seeded 6, read by `citation_repeat_window_months()`; change the row, not code). Proof `bash scripts/verify-citation-exact-violation-sql.sh`. **Saved visits (migrations `20261230161700` + `20261230161800`):** listed newest visit date first, one header line each, a click shows everything with openable files; each citation is its own task whose title is the first step of the plan and whose body says WHAT HAPPENED / WHAT TO DO; Delete = `facility_visit_delete()` (licensing seats, not overseers; refused once the penalty is ready to pay; cancels the visit's open tasks). The Home #27 test visit was deleted by `20261230161800`.

> **Proof of correction by email (2026-12-29, migrations `20261230235500` + `20261230235600`).** Each licensing citation has a panel that emails the evaluator (`facility_licensing_visit.lpa_email`) the proof (photos, documents, signed "I, <name>, have read Title 22 CCR <section> and understand it." statements) from the home's COMPANY general address (`llc_sender`, one place: `facility_visit_correction_sender`), preview first, saved on a thread in that company's general inbox so the evaluator's replies show on the citation and give the task owner a `facility_visit_correction_reply` task. The database builds the text and refuses any "Sacramento Senior Care" in it. Sending marks the citation `poc_submitted` and completes its task. Gate `can_use_facility_visits(home)`; tables RLS-on, no client grant. Details: `docs/CRM_MAP.md` (Care homes).

#### Care-home licensing tables

> **Care-home licensing tables (added 2026-10-09).** The OLDER tables behind the care-home page — `facility_license` (incl. PIN, portal login and security-answer columns), `facility_licensing_visit`, `_allegation`, `_deficiency`, `_penalty` — plus `facility_document` rows with `entity_type = 'licensing_visit'` and their objects in the `facility-documents` bucket (folder `<facility_id>/licensing_visit/…`) are read and written only by `public.is_facility_licensing_access()` / client `canViewFacilityLicensing()`: primary role `executive_director`, `app_manager`, `home_director`, `compliance_manager` or `office_manager`. It is a **separate** function from `is_licensing_access()` (the `/licensing` section above); neither moves with the other. Every other `facility_document` row and object is unchanged (restrictive policies that are true for anything not `licensing_visit`). anon has no grant on any of the six tables.
> - UI: Operations → Licenses, Operations → Licensing and the header licensing chips show by role only (`canViewOperationsTab`), never by tab grant; a hidden tab falls back to the first visible one. Care-home page access is unchanged.
> - **Known gap (follow-up pending):** `reveal_facility_credential` / `save_facility_credential` are SECURITY DEFINER and still gate `'license'` lookups on `_can_access_ssn()` (+ PIN), not on `is_facility_licensing_access()`.

### Security Policies (`/security-policies`)

> **Added 2026-11-24 (pending owner approval; not live until merged and the migration is applied).** Migration `20261124032000_security_policies.sql`, proof `supabase/tests/security_policies/01_rollback_test.sql` (live, BEGIN … RAISE EXCEPTION; 324 PASS across 12 seats) and `bash scripts/verify-security-policies-sql.sh` (throwaway Postgres). Sidebar: Security group, directly after Access Reviews, **not** in `SECURITY_NAV_ITEMS` (that list is the whole `it_department` sidebar), and hidden for anyone whose `security_policy_my_access()` says they can see no document.
>
> - **Two levels per document (`visibility`).** `executives`: every executive seat (primary functional role `executive_director` / `app_manager`: Troy, Nina, Mark, Javier), generic policies. `technical`: ONLY the two logins in `security_policy_technical_viewer` (Troy `41e48971…`, Nina `7c46209b…`), for anything about building or running the backend (code, GitHub, Supabase, Netlify, the Plaid dashboard, access reviews, system incident response). Mark and Javier are front-end users and never receive a technical document from any query. A row loaded by hand with no visibility defaults to `technical` (fails closed). The allow-list is a table with RLS on and no grant (changes only by a migration, never `app_config`).
> - **Editors = the same two logins.** `security_policy_save(policy, title, body, effective_date, change_note, expected_version, visibility)` checks `is_security_policy_technical()` first; Mark and Javier read executives-level documents and change nothing. Only editors see or set the visibility on screen.
> - **Gates.** Client `canViewSecurityPolicies()` (executive seats, the Cash Not Deposited rule; `securityPolicies.test.js` pins it for every role) decides the route; the database decides what rows come back: `is_security_policy_exec()` (same body as `is_legal_exec()`, its own function) and `is_security_policy_technical()` (exec seat AND allow-list, by the REAL `auth.uid()`). No additional role, tab grant or platform `admin` widens either. `it_department`, Home Director, Team Lead, Office Manager, accounting, caregivers and anon get zero rows or 42501.
> - **Lock in the database:** one SELECT policy per table; no INSERT/UPDATE/DELETE policy or grant for any client role, no privilege for anon. History is append-only (trigger) and an edited policy cannot be deleted (FK RESTRICT). Direct changes to text, version or visibility without the save function are refused even for the table owner. **A version keeps the visibility it was saved with, and executives-level readers see it only while its policy is still at the executives level**, so opening a document up does not expose its older technical versions, and taking one back to technical hides all of its versions from Mark and Javier.
> - **Menu and screen:** `security_policy_my_access()` (SECURITY INVOKER, so the count is what row security lets that caller read) returns `{executive, editor, visible}`. The sidebars (desktop and mobile) show the item only when `visible > 0`; a non-editor with nothing visible gets no screen; Troy and Nina with nothing loaded yet still get the screen's empty state.
> - **Attribution - who REALLY made the change.** Every save records three identities on the document row and on the version row it archives, stamped by the database: `updated_by` / `saved_by` = `public.effective_actor_uuid(auth.uid())` (Troy -> the Executive Director seat, the standing attribution rule); **`updated_by_login` / `saved_by_login` = the REAL login, raw `auth.uid()` (Troy stays Troy; deliberate exception to the mapping rule for this table, owner decision 2026-11-24)**; `updated_view_as` / `saved_view_as` = the "view as" user the app reported during the save, else NULL (a client-reported claim checked only to be a real user; the session is always the real login). The page blocks editing while "View as" is on, and shows editors a "Saved by …" line. A hand load as owner leaves all three NULL ("loaded directly in the database").
> - **"View as" does not show another person's view here.** Impersonation is client state (`AuthContext`: `functionalRole`/`user` swap, `isReadOnly`); the database session stays the real login. So while Troy views as Mark this page still shows what TROY can see (technical documents included); only a real login as Mark shows Mark's view. The page says so and refuses edits while "View as" is on.
> - **Loading a policy** (owner, after merge): `supabase/tests/security_policies/02_load_policy_template.sql`, one INSERT with an explicit `visibility`, inside a transaction the owner commits. There is no separate "first version row": version 1 IS the `security_policy` row; the history table gets its first row when the first edit is saved. Never insert a version-1 history row by hand.
> - **No policy text is inserted by the migration** (only the two allow-list ids). The owner loads policies by hand: `insert into security_policy (slug, title, body, effective_date, owner_name, visibility)`; say `visibility` explicitly. Added beyond the first column list: `security_policy.change_note` and `visibility` on both tables.
> - **PDF:** `src/lib/securityPolicyPdf.js`, browser-side jsPDF (already a dependency, same approach as `schedulePdf.js` / `payoutStatementPdf.js`). The pay-period timesheet PDF itself is a Deno edge function (`render-timesheet-pdf`) the browser cannot import, and a new edge function would be deployed by hand outside the merge flow, so it was not reused directly. An old version's PDF prints the policy's CURRENT owner (the version table has no owner column).

### Past-due time-report tasks for overseers

> **Added 2026-12-04 (draft; pending owner approval; not live until merged).** Migration `20261204017000_past_due_timesheet_tasks.sql`, doc [`docs/PAST_DUE_TIMESHEET_TASKS.md`](docs/PAST_DUE_TIMESHEET_TASKS.md), proofs `bash scripts/verify-past-due-timesheet-tasks-sql.sh` and `supabase/tests/past_due_timesheet_tasks/04_live_rollback_test.sql` (live, always rolled back).
>
> A weekday 7:00 AM Pacific task per Administrator Overseer listing past-due time reports at her homes (name, home, shift date, shift end). It **reuses** `pay_period_outstanding_shifts()` and `overseer__my_homes()`; it defines no third copy of "past due". `generate_past_due_timesheet_tasks(p_dry_run default true)`, task_type `past_due_timesheets`, one per overseer per day (md5 key + partial unique index), **due the next work day (Friday -> Monday, `past_due_task_due_date()`; weekday holidays not skipped)**, each morning's task replaces yesterday's, nobody past due = no task and her earlier open one is closed. Names only in the task description; **no `system_alert` is written and no email is sent**. Recipients come from the `home_overseer` role, never a name; `exclude_from_task_assignment` keeps a test login out. Cron `past-due-timesheet-tasks-daily` is registered **INACTIVE**.
> - **`task-reminder-sweep` has no task-type filter and would email this task. The repo copy is now the live v53 source (which carries the recurring-task rules `main` lacked) plus one skip; the function is hand-deployed: diff against live, deploy it, and only then activate the cron.**
> - The screen's Past due tab and the database rule differ in a few edge cases; they are listed in the doc.

### Appointment tasks for the Administrator Overseer

> **Added 2026-12-10 (draft; pending owner approval; not live until merged AND turned on). The switch ships OFF.** Migration `20261212124900_appointment_overseer_tasks.sql`, rollback `supabase/rollbacks/20261212124900_rollback_appointment_overseer_tasks.sql`, doc [`docs/APPOINTMENT_OVERSEER_TASKS.md`](docs/APPOINTMENT_OVERSEER_TASKS.md), local proof `runuser -u postgres -- bash scripts/verify-appointment-overseer-tasks-sql.sh` (throwaway PG16, real `anon` / `authenticated` roles: **54 pass, 0 fail** on 2026-12-10; `supabase/tests/appointment_overseer_tasks/LOCAL_PROOF_RESULT.txt` also lists what it does not show), live rolled-back batch `supabase/tests/appointment_overseer_tasks/assemble.sh` (**built, not run on live**), tests `src/lib/__tests__/appointmentTasks.test.js` (36).
>
> **Owner rule (2026-12-10):** every resident appointment creates TWO tasks for the Administrator Overseer of that resident's home - due the **calendar day before** ("Get ready for the appointment") and the **calendar day after** ("Mark the appointment completed or canceled"). **No money, no "who took them", no staff pay** - that is a separate PR.
>
> - **An appointment is `public.resident_transportation`**, written straight from the browser by `TransportationTab.jsx` (`base44.entities.ResidentTransportation.*`, no RPC), so an AFTER trigger is the only hook that sees every save. **The Transportation tab is not changed.** `resident.pcp_appointment_date` / `cheema_appt_date` are deliberately NOT used (15 residents hold a value, 0 dated today or later on 2026-12-10; `sync_motivecare_prep_alerts` already alerts on them).
> - **Nothing created tasks from appointments before this** (read live 2026-12-10): none of the five `resident_transportation` triggers writes a task, `generate_transportation_payment_tasks` is a twice-monthly PAYMENT task that reads no appointment row, and `task` holds 0 rows with `task_type like 'Appointment:%'` - so `src/components/carehome/AppointmentsTab.jsx` renders empty and is left alone.
> - **Switch:** `overseer_rule` key `appointment_tasks_enabled`, seeded `'false'` with `on conflict do nothing` (re-applying never turns it on), read only through `appointment_tasks_enabled()`. While it is false the trigger does nothing at all. **No cron job is created and nothing is backfilled** (3 appointments are dated today or later; they get their pair the next time somebody saves them).
> - **Who:** the home is `Assignment -> Bed -> Room -> Facility` on the ACTIVE assignment (never `resident.assigned_facility_id`), `facility_type 'main'`, active, numeric home number, **not home 5**. The overseer comes from `overseer__my_homes()`, asked once per active non-excluded `home_overseer` login by borrowing her claim for that one call - **by role, never by name**. **No overseer, or more than one: no task and nothing guessed.**
> - **STOP FOR TROY - the 15 homes with no overseer.** 4 active overseers; **29 active main homes, 14 have one, 15 have NONE, 0 have two**: #2, #5, #6, #7, #8, #10, #11, #15, #20, #23, #24, #25, #26, #27, #30 (~93 residents). **34 of the last 44 appointments (77%) were in a home with no overseer**, so as written only ~23% of appointments would make tasks. That is an assignment decision, not an engine one.
> - **Due dates are literal, Pacific: no weekend rule, because none was given.** A Monday appointment puts get-ready on the SUNDAY; a Friday appointment puts record-the-outcome on the SATURDAY. `past_due_task_due_date()`'s Friday->Monday shift is NOT reused.
> - **One pair per appointment** by partial unique index `uq_task_appointment_pair_once (source_entity_id, task_type)`. **Reschedule** moves both due dates and **clears `original_due_date`** (otherwise `task_due_date_guard` stamps it and `v_task_metrics.days_late` would score her against the old date). **Cancel** closes the day-before task and leaves the day-after task OPEN with its description rewritten; **completed** closes the day-after task; a delete, a lost placement or a home losing its overseer closes both with the reason. **A task she closed herself is never reopened.** No task row is ever deleted.
> - **EMAIL: none.** It writes **no `system_alert`**, thread or message. `task-reminder-sweep` has no task-type filter and would otherwise email on the due date and every 3rd day after; its walkthrough summary path is hard-coded to `walkthrough_item` and is not general, so both types go in `SKIP_SWEEP_TASK_TYPES` (skip = no email, no alert, no stamp). **That function is hand-deployed: the repo copy is v55, v54 IS live (2026-12-08 17:10 UTC). Deploy v55 BEFORE turning the switch on.** `promote_alerts_to_tasks` cannot reach these (nothing writes an alert).
> - **Reports:** `v_task_metrics` and `overseer_accountability_report`'s "tasks late" block have no task-type filter, so these tasks DO count towards her lateness there (hence `facility_id` is set). Scorecards and `overseer_tuesday_ranking` read walkthrough answers, not tasks, and are unaffected.
> - **A fault here can never stop an appointment saving:** the trigger wraps the sync in its own exception block and only raises a WARNING. `appointment_task_sync` is not executable by any signed-in login.
> - **Volume (reported, not gated on):** about 5.3 appointments a week over the last 9 weeks => 8-16 new tasks a week at full assignment.
> - **Not tested:** concurrency (two saves of one appointment in the same instant), the live rolled-back batch on live, and the deployed sweep's behaviour with v55.

### Ride delete confirm and delete log

> **Added 2026-12-12 (draft PR; pending owner approval; not live until merged and the migration is applied by the merge deploy).** Migration `20261212190700_ride_delete_log.sql`, rollback `supabase/rollbacks/20261212190700_rollback_ride_delete_log.sql`, doc [`docs/RIDE_DELETE_LOG.md`](docs/RIDE_DELETE_LOG.md), rolled-back live proof `supabase/tests/ride_delete_log/` (`bash assemble.sh`), tests `rideDeleteConfirm.test.js` and `deleteRideConfirm.dom.test.jsx`.
>
> - The trash icon on a ride (`TransportationTab`, also inside the overseer's resident view) opens "Delete this ride?" naming resident, date and time; only "Delete ride" deletes. A screen rule: a direct API delete skips it.
> - `resident_transportation_delete_log`: one row per deleted ride (who, when, ride, home, resident), written by an AFTER DELETE trigger, **fail closed** (a log fault fails the delete). Read: `executive_director` / `app_manager` only, via `can_view_resident_transportation_delete_log()`; no signed-in write; append-only. "Who" uses `effective_actor_uuid`, `System` when nobody is signed in.
> - **Nobody's ability to delete changed, and task behaviour is untouched.** A ride delete closes that ride's two open appointment tasks as cancelled **only while `appointment_tasks_enabled` is on**; with the switch off the tasks are left open (orphans). The smallest fix is in the doc and was deliberately not built.

### Overseer duty reminders and late alerts

> **Added 2026-12-07 (draft; pending owner approval; not live until merged AND turned on).** Migration `20261207051500_overseer_duty_engine.sql`, rollback `supabase/rollbacks/20261207051500_rollback_overseer_duty_engine.sql`, doc [`docs/OVERSEER_DUTY_ENGINE.md`](docs/OVERSEER_DUTY_ENGINE.md), proofs `TEST_LOGIN_EMAIL=... bash scripts/verify-overseer-duty-engine-sql.sh` and `bash scripts/mutate-overseer-duty-engine-sql.sh` (96 mutations, each must fail the proof), live rolled-back batch built by `supabase/tests/overseer_duty_engine/assemble_live.sh` (**built, not run on live**), twin test `src/lib/__tests__/overseerDutyEngine.test.js`.
>
> `overseer_duty_engine(p_dry_run default true, p_today)` runs once a day on work days at `overseer_rule.late_alert_hour` (Pacific). For each active overseer, each of her homes and each duty (walkthrough, MAR check, scorecard) that is **not submitted**: a reminder to the overseer on the due day, a day 1 alert to the `late_alert.day1_role` holders, a day 2 alert to the `day2_role` holders. **Every day, role, label, late-day count, start week and the hour is read from `overseer_rule`**; no role name or weekday is typed into the function (the twin test fails if one appears).
>
> - **Start weeks (owner decision 2026-12-07):** walkthrough = `walkthrough_late_start_week`; MAR check reminder = `mar_check_first_week`; MAR check late alerts and every scorecard alert = `late_flags_start_week`. Compared with the Monday of the week holding the due date. Holiday shift and work days reuse `recurring_task_shift()` / `is_work_day()` / `add_work_days()`; no second copy of a date rule.
> - **Writes `system_alert` only** (domain `overseer_duty`, `promotable = false`, no `task_id`), plus the switch row. Key `overseer_duty:<level>:<duty>:<week>:<home>:<overseer>` is never recreated once it exists, open or resolved, so a replay writes nothing. No reason text or answers in an alert. It closes only its own open alerts once the duty is submitted. It touches no billing table (count + hash of twelve money tables in the rolled-back batch).
> - **Excluded:** the test login (md5 in the migration, never the address), home `5`, practice homes, inactive or `exclude_from_task_assignment` overseers, inactive and non-`main` homes.
> - **Verify is NOT built** (no submission record exists; the question was skipped on 2026-12-07): it prints `skipped: verify is not built` and creates nothing. That is an open owner decision.
> - **OFF by default, twice.** Switch `overseer_rule 'duty_alerts_enabled'` seeded `false` (`on conflict do nothing`); cron `overseer-duty-engine-daily` registered **INACTIVE** (re-applying never changes it). Turn on only after a dry run and the owner's explicit go: set the switch to `true` AND `select cron.alter_job((select jobid from cron.job where jobname = 'overseer-duty-engine-daily'), active := true);`. The first run after turn-on creates any late alert inside the one-week catch-up window.
> - **No existing job emails these** (read 2026-12-07): `send-alert-task-emails` needs a `task_id`, `task-reminder-sweep` reads `task` only, and cron 37's `promote_alerts_to_tasks` allow-list has no engine type. **Caveat:** the live `promote_alerts_to_tasks` ignores `promotable`; the allow-list is the only barrier, so never call it with `p_alert_types => null`.
> - **Role alerts reach every holder of the role** (Team Lead: Julie and Pio Vunimatana; Home Director: Una Waqalala, read 2026-12-07), not one person per home.
> - **Not tested:** concurrency (the advisory lock is a deliberate surviving mutation), real pg_cron firing at `late_alert_hour`, the rolled-back batch on live.

### Administrator Overseer: calendar (database part)

> **Added 2026-12-22 (owner decision; screens follow; switch `overseer_rule 'page_open.calendar'` ships `"false"`).** Migration `20261223093700_overseer_calendar.sql`, rollback `supabase/rollbacks/20261223093700_rollback_overseer_calendar.sql`, proof `bash scripts/verify-overseer-calendar-sql.sh`. The calendar is a VIEW of the CRM: `calendar_read()` reads visits, duties, tasks, appointments, birthdays, licensing visits, time off and cover live; only activities / Leadership meetings are stored (`calendar_entry`, `calendar_entry_person`, `calendar_share`: RLS on, no client grant). Follow-ups and queue items are real tasks (`calendar_followup`, `calendar_entry`). Seats: active overseers and `overseer__is_leadership()`; overseers see each other only by opt-in sharing, without tasks or residents they cannot open. Details: `docs/CRM_MAP.md` 6.9. Do not add a second store for anything the CRM already records; read it in `calendar_read()`. **Round 2 (2026-12-23, migration `20261224180700`):** places (`calendar_places` suggests homes, the resident's doctor, places used before, ride destinations; no separate address book), Doctor's appointment kind, Other reason, requests to join (`calendar_invite` task with no resident; Accept / Decline via `calendar_entry_respond`; only accepted people check in), and `calendar_task_plan` (show a task on another day; its due date never moves). Details: `docs/CRM_MAP.md` 6.9. **Screens** (`/my-calendar`, `src/pages/OverseerCalendar.jsx`): overseer plus the four Leadership roles (`canViewOverseerCalendar`, twin of `calendar__is_seat`, drift-tested); an overseer only while the switch is `"true"` (or `"test"` for the test login); Leadership always. The resident-visit note is offered, never automatic. **Phone notifications (2026-12-23, migration `20261224223500`):** Web Push the morning of an activity and one hour before, to accepted people only, text without title / notes / resident; edge function `calendar-push` (declared, `verify_jwt` on, cron `calendar-push-reminders` every 5 minutes), push worker `/push-sw.js` at scope `/push-sw/` (never change `/sw.js` for it), signing key in Vault. Details: `docs/CRM_MAP.md` 6.9.

> **Calendar groups and "Block out" (2026-12-24, owner request; migration `20261225031500_calendar_groups_and_blocks.sql`, rollback `supabase/rollbacks/20261225031500_rollback_calendar_groups_and_blocks.sql`, proof `bash scripts/verify-calendar-groups-sql.sh`).** The same calendar now serves placement (`placement_agent`) and office (`office_manager`, `accounting_manager`, `resident_services_coordinator`); executives (`executive_director`, `app_manager`) see every calendar and pick a view (Everyone / Mine / Overseers / Placement / Office / one person); Home Director and Team Lead still see overseers only. Peers share only inside their own group, by opt-in. `calendar__is_seat` was widened, so the phone-notification eligibility follows it. New table `calendar_block` (RLS on, no client grant) written only by `calendar_block_save` / `calendar_block_cancel`: a person blocks days out (vacation, sick, personal, other); others see only "Out". Details: `docs/CRM_MAP.md` 6.9.

### Administrator Overseer: duties are issued before their due day

> **Added 2026-12-16 (owner rule).** Migration `20261216091000_overseer_upcoming_duties.sql`, rollback `supabase/rollbacks/20261216091000_rollback_overseer_upcoming_duties.sql`, tests `overseerUpcomingDuties.test.js` / `.dom.test.jsx`. `rhythm.walkthrough` and `rhythm.scorecard` gain `issue_work_days_before: 1` (walkthrough issued the Friday before its Monday, scorecards the Thursday before their Friday; holidays skipped). `overseer_upcoming_duties()` (read-only, overseer only, anon revoked) feeds "Coming up" on her Today tab. The duty engine and its late alerts (counted from the due date) are not changed. Change the day by editing the rule row, not code.

### Administrator Overseer: monthly filter task, birthday heads-up on

> **Added 2026-12-16 (owner rule).** Migration `20261216093000_overseer_filter_tasks_and_birthday_on.sql`, rollback `supabase/rollbacks/20261216093000_rollback_overseer_filter_tasks_and_birthday_on.sql`. On the first business day of each month every active, non-excluded overseer gets one `overseer_filter_change` task per home in `overseer__duty_homes()` (active main homes, not home 5), due 2 work days later; cron `overseer-filter-tasks-daily` is ACTIVE. The same file turns `birthday-heads-up-daily` ON (the generator is unchanged). Writes task rows only; `task-reminder-sweep` reminds on them like any task.

### Administrator Overseer: "My Reports" in the care-home Reports tab (stage 1, draft)

> **Added 2026-12-12 (draft; pending owner approval; not live until merged. The switch stays OFF).** Migration `20261212190800_overseer_my_reports.sql`, rollback `supabase/rollbacks/20261212190800_rollback_overseer_my_reports.sql`, live rolled-back proof `supabase/tests/overseer_my_reports/` (`assemble.sh`, `PROOF_RESULT.txt`), tests `src/lib/__tests__/myReports.test.js`, `myReports.dom.test.jsx`, `myReportsCareHome.dom.test.jsx`.
>
> - **What it is.** On a care-home page the overseer's **Reports** tab shows her own week instead of the old placeholder: late tasks, visits that ran over time, visit minutes, and a Scorecards section that is always drawn (a plain sentence when empty). Only while `overseer_rule` `page_open.my_reports` is `"true"` (shipped `"false"`) and only for the primary role `home_overseer` (`canSeeMyReports()`); every other role and the switch-off case keep the old `ReportsTab` exactly. It is not a new tab, so the tab allow-list is unchanged.
> - **Database.** `overseer_my_reports(p_week_start, p_facility_id, p_include_test)` is read-only (STABLE, SECURITY DEFINER, 42501 unless `overseer__is_overseer()`), returns only rows for HER homes (`overseer__my_homes()`), asking for another overseer's home raises 42501, and home 5 is hidden unless `p_include_test`. Tasks use the same lateness count as `overseer_accountability_report` (`v_task_metrics.days_late`, counting stops at her first submit). A section the database cannot answer is `not_tracked` with the reason, never a 0.
> - **Range ("this week forward").** Counted from the rule `my_reports_start_week` (seeded `"2026-12-07"`, `on conflict do nothing`); an earlier week answers "not tracked", a future week "has not started yet". `infinity` counts as a future week and `-infinity` as an earlier one, so neither reads as "none". This is an interpretation of the owner's words; change the rule row, not code.
> - **Scorecards belong to the home.** They are read through the existing per-home scorecard read (via `overseerReportApi.js`), which lets any overseer assigned to that home see them. Nothing here writes, scores or edits a scorecard, and the scorecard screen is untouched.
> - **Not in stage 1:** proof photos as pictures, PDF / Excel export, an executive view of an overseer's My Reports. Practice walkthroughs: a visit needs a home and practice walkthroughs have none, so none can appear (read live 2026-12-12).
> - Does not touch `care-home-files` or `overseer_lock_applies()`.

### Overseer accountability report (draft)

> **Added 2026-12-07 (draft; pending owner approval; not live until merged).** A report inside **Care Home Reports** (`/care-home-reports`, picker entry "Overseer accountability", group "Overseer Accountability", executives only: primary role `executive_director` / `app_manager`; see the Care Home Reports section below). It is not in Placement Reports. Migration `20261207034443_overseer_accountability_report.sql`, doc [`docs/OVERSEER_ACCOUNTABILITY_REPORT.md`](docs/OVERSEER_ACCOUNTABILITY_REPORT.md), proofs `bash scripts/verify-overseer-accountability-sql.sh` and `scripts/verify-overseer-accountability-mutations.sh`.
>
> - One read-only SQL function holds every rule (`overseer_accountability_report(week)`, gate `can_view_overseer_accountability()`, SQL twin of `canViewOverseerAccountability()`); the screen and CSV/Excel/PDF are built from its rows. Stores nothing, no email, no alert.
> - Four sections per overseer per week: unfinished walkthrough drafts, visits over time / photo skipped (derived, no stored flag), tasks late (`v_task_metrics.days_late`, buckets 1-7 / 8-14 / 15+, counting stops at her first submit), extension requests (`task_extension_request` read dynamically, so it works before and after #1422).
> - **A section with no data source yet is "Not tracked yet - <why>", never a 0.** Excluded everywhere: test login `9951dc70-...`, home 5, Practice.
> - Ordering: stamp is later than #1422 (`20261207002800`) and #1424 (`20261207011500`); re-check the ledger max before merging.

### Care Home Reports (`/care-home-reports`)

> **Added 2026-12-07 (draft with the accountability report; pending owner approval; not live until merged).** A Reports-menu page, "Care Home Reports", built like Financial Reports (header, one controls card, **Report Type** dropdown with group headings) with a **Home** picker and a **Week** picker where Financial Reports has "All Entities". Doc and "how to add a report": [`docs/CARE_HOME_REPORTS.md`](docs/CARE_HOME_REPORTS.md). Page `src/pages/CareHomeReports.jsx`, list `src/lib/careHomeReports.js`, pickers `src/lib/careHomeReportControls.js`, shared dropdown `src/components/reports/GroupedReportTypeSelector.jsx` (also used by Placement Reports, markup unchanged: hash-pinned test).
>
> - **A new report is one entry** in `CARE_HOME_REPORT_TYPES` (`id`, `label`, `group`, `roles`, `load: () => import(...)`). The page, the dropdown, the route gate and the sidebar item all read that list; no page edit.
> - **Access is per report, not per page.** `roles` = the PRIMARY functional roles that may open that report (additional roles, tab grants and platform admin never widen it). The route (`canAccess`, resolved totally before the blanket-role rules) and the sidebar item / search entry (`canViewCareHomeReports`) are open to a seat exactly when it can open at least one report. Today: `overseer_accountability` -> `executive_director` / `app_manager`. `careHomeReports.js` imports nothing (permissions.js imports it; the cycle lint).
> - **Home picker** = active homes with a home number (the same `facilitiesInScope` list Financial Reports' Home dropdown uses), minus home 5. It only narrows the rows already returned; the database function takes the week alone. 18 of 47 active homes had no home number on 2026-12-07 and are not offered (report rows identify a home by its number).
> - Placement Reports is back to Agent Performance + Former Residents; the "Executive" group no longer exists.
> - **Walkthrough timing (added 2026-12-30, migration `20261230191500`).** Group "Overseer Accountability"; roles `executive_director`, `app_manager`, `home_director`, `compliance_manager` (the first report wider than executives, so Home Directors and Team Leads now see the page with only this report). Read-only `walkthrough_timing_report(week, weeks)` (8 weeks ending on the picked week, max 26), gate `can_view_walkthrough_timing()` (`/* timing_roles */`, twin `WALKTHROUGH_TIMING_ROLES` in `src/lib/walkthroughTiming.js`, drift test `walkthroughTiming.test.js`). Excludes practice, home 5 and the test login like the accountability report. Proof `bash scripts/verify-walkthrough-timing-sql.sh`.

### Pharmacy on the MAR tab (draft)

> **Added 2026-12-09 (draft PR; pending owner approval; not live until merged and the migration is applied by the merge deploy).** Migration `20261209044500_resident_pharmacy.sql`, rollback `supabase/rollbacks/20261209044500_rollback_resident_pharmacy.sql`, proof `bash scripts/verify-pharmacy-sql.sh` (throwaway Postgres, real `anon` / `authenticated` roles, 45 checks, always rolled back; the same DO block runs unchanged on live via `supabase/tests/pharmacy/assemble.sh`; **not run on live**), tests `pharmacy.test.js`, `pharmacyGateDrift.test.js`, `pharmacyCard.dom.test.jsx`.
>
> - **`public.pharmacy`** (shared list: name unique ignoring case, address, phone, fax, email, sort_order, is_active). Seeded with Kaiser, VA, Waterfront Pharmacy, Galt Pharmacy, Folsom Pharmacy, contact columns empty. A pharmacy can't be named "Other" (that is the write-in choice). **Read:** every signed-in login (reviewed entry in `.github/open-table-exceptions.txt`). **Insert / update:** only `public.can_manage_sensitive_resident_data()`, the SQL twin of `canManageSensitiveResidentData()` (the rule that already lets people edit medications; primary role only, platform admin only when the login has no functional role). **No delete grant or policy**: retire with `is_active = false`. `anon` / PUBLIC have no privilege.
> - **`resident`** gains `pharmacy_id` (FK) and `pharmacy_other_name / _address / _phone / _fax / _email`, all nullable, no default, no row rewritten. CHECK: the write-in columns may only be filled while `pharmacy_id` is null (it covers all five, not only the name).
> - **Not DB-gated:** `resident`'s own policy is still `authenticated_all`, so the six new resident columns are writable by whoever can write a resident row today, like every other resident column. The MAR card only offers the picker to the medication-edit seats. Tightening that is a `resident`-wide decision, not made here.
> - **Screen:** `PharmacyCard` (`src/components/care/PharmacyCard.jsx`) at the top of both MAR tabs (desktop and phone), rules in `src/lib/pharmacy.js`. Saving a listed pharmacy's boxes writes the pharmacy row (every resident on it sees it); "Other" saves on the resident. Since 2026-12-29 (owner decision, migration `20261229202300`) the overseer may pick her residents' pharmacy (her own homes only, through `overseer_set_resident_pharmacy()`, the six pharmacy columns only); the shared list stays editor-only and the rest of her MAR tab stays view-only (`canOverseerEditMar()` is still false).
> - Gate drift: the JS role list and the SQL array are compared by `pharmacyGateDrift.test.js`. Change both together.

### Care home page: leadership "Scorecards" tab (draft)

> **Added 2026-12-08 (draft PR #1382; pending owner approval; no migration; closed until `overseer_rule` `page_open.report` is `"true"`, which is `"false"` on live).** Read-only tab on a care home page for primary roles `executive_director`, `app_manager`, `home_director` and `compliance_manager` (the database's `access.is_leadership`); never an overseer or any other role. Rule: `canSeeLeadershipScorecardTab` in `src/lib/overseerAccess.js`. It shows that home's three scorecards for one week (this Monday by default; Earlier / Later week), from `scorecard_week_overview`, keeping only that home's card; **home 5 (tester) IS shown on this tab (owner decision 2026-12-12, so the test login's scorecards can be seen); the all-homes reports still leave it out (`CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS`).** Home Directors see every home (owner decision; no database change). **On this branch that tab is the only thing `page_open.report` controls.** `LeadershipReport.jsx` (the all-homes report) is imported nowhere here, so the switch opens nothing in the Reports tab; draft PR #1379 would mount it there behind the same switch if it is ever merged, and merging both would then open both with one switch.

### Friday scorecard go-live (draft)

> **Added 2026-12-12 (draft PR; pending owner approval; no migration; every switch stays as it is).** Doc: [`docs/SCORECARD_GO_LIVE.md`](docs/SCORECARD_GO_LIVE.md); proof: `supabase/tests/scorecard_go_live/01_rolled_back_dry_run.sql` (one batch that always ends in RAISE EXCEPTION). The scorecard screens, RPCs and leadership tab already existed; this PR adds two screen changes only: the overseer Scorecard page offers **"This week" / "Last week, late"** (so the missed week of 2026-12-07 can still be started after Monday), and the leadership Scorecards tab **shows home 5**. Scoring (`score_points`, `item_bands`, `combine_rule`, gap rules) is untouched.
> - **Switches (not flipped here):** `page_open.scorecard` (jsonb STRING `"false"`), `duty_alerts_enabled` (jsonb BOOLEAN `false`), cron job 79 `overseer-duty-engine-daily` (inactive). The exact on/off statements are in the doc.
> - **Turning `duty_alerts_enabled` on also turns on the walkthrough and MAR-check rows**, not only the scorecard rows. The engine writes `system_alert` rows only (in-app Alert Center); read from the live database, nothing there emails them. The deployed edge functions were NOT read.
> - **Known gaps, not built:** leadership also sees an unfinished DRAFT scorecard; a second overseer sharing a home gets `already_exists` and cannot continue the first overseer's card on screen (only the owner writes).

### Administrator Overseer: extension requests instead of editing her own due date

> **Added 2026-12-07, rule changed the same day (draft PR #1422; pending owner approval; not live until merged).** Migration `20261207002800_overseer_task_extension_requests.sql`, rollback `supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql`, doc [`docs/OVERSEER_TASK_EXTENSIONS.md`](docs/OVERSEER_TASK_EXTENSIONS.md), proof `bash scripts/verify-overseer-extension-requests-sql.sh` (throwaway Postgres) and `supabase/tests/overseer_extension_requests/assemble_proof.sh` (the one rolled-back batch for live), mutation check `bash scripts/verify-overseer-extension-mutations.sh` (19 single-guard removals or changes, each must fail the proof), tests `src/lib/__tests__/taskExtensions.test.js` and `taskExtensionsPanel.dom.test.jsx`.
>
> - **She cannot change the due date of her own task, by any route** (trigger `task_due_date_guard`, 42501), **and cannot hand her own task to someone else** (closes reassign-then-edit; Operations and `service_role` can still reassign).
> - **Her one FREE extension on a task: she applies it herself** for a new date at most 7 days after the current due date, reason 20-500 characters (`task_extension_submit`). It moves the date at once, stamps `original_due_date`, clears `reminder_stage` / `last_reminder_at`, writes the `task_event`, and writes one heads-up alert (`task_extension_notice`, **no reason text**) per approver: Team Lead(s), Home Director, the `operations` token holder, never the requester.
> - **EVERY OTHER request: an approver decides** (a date more than 7 days out, a task already more than 7 days overdue, or any request after the free one was used; owner ruling 2026-12-07, second ruling, so there is no dead end). Filing creates an `approval_request` task (category `task_extension`) and a pending `task_extension_request`; the date does not move until `task_extension_decide` approves. A decline closes the approval task as `cancelled` with the reason in `review_note` and she may ask again. One request waits at a time. **Her free extension is used up only by a request that took the free route (a `self_service` row); an approval request, pending, approved or declined, never uses it up.**
> - **"First" is counted from the request records, never from the due date (owner rule 2026-12-07):** her free extension on a task is available while no `task_extension_request` row of kind `self_service` exists for it (`task_extension_free_available()`, the one definition the submit function and the screen both use; only `task_extension_submit()` writes such a row). A date change by an executive, the owner login, the Operations holder, `service_role` or the table owner neither uses it up nor makes the task look "already extended"; and once she has extended herself, her next request needs approval whatever anyone did to the date. One free extension per **task** (a task handed to another overseer after it was used needs approval).
> - **`task.original_due_date` is a record, not the counter:** the first original date, stamped by `task_due_date_guard()` on the first date change by any route (only that function writes it), read by `v_task_metrics.days_late`.
> - **Nobody approves it by a direct write:** `task_extension_approval_guard()` refuses any insert of, or change to the status / approver / category / type / assignee / dates of, an extension approval task, for everyone, unless the extension functions' flag is on (honoured only for a non-signed-in database role). On the Approvals tab the generic Approve / Decline are rerouted to `task_extension_decide` (`isExtensionApproval` in `src/lib/taskApprovals.js`).
> - **Approvers by role, never by name** (`task_extension_approvers`, `task_extension_deciders`); the executive tier (`executive_director` / `app_manager`) may also decide. **Excluded and inactive logins are skipped on every path; the requester never decides her own request; there is no platform-owner fallback** (the owner is an `app_manager`). Team Leads and the `operations` holder cannot see an approval task and decide from the **Requests for more time** card (`task_extension_inbox()`).
> - `task_extension_request` is SELECT-only for signed-in users; every write is a SECURITY DEFINER function. The category CHECK on `task` gains `'task_extension'` (apply off-hours); the new-approval form does not offer it. `v_task_metrics.days_late` reads `coalesce(original_due_date, due_date)`; `task_event` is append-only for signed-in users; walkthrough, MAR and recurring due dates are unchanged.
> - **Reminder sweep:** no separate change ships here. The skip for this approval task type goes into the **v54 hand-deploy** of `task-reminder-sweep` (hand-deployed, not in `config.toml`). Order against #1424 (overseer task delete, `20261207011500`) and the column-by-column overlap are in the doc.
> - **Open:** an overseer can still INSERT a task for herself with any date; after Operations moves a task she created to a colleague she can still edit its date; she can delete her own approval task until #1424 is live; `task_event` INSERT is still open; no e-mail is sent; the deployed `task-reminder-sweep` interaction was not run; `pastDueTimesheetTasks.test.js` and `overseerMoneyLock.test.js` pin "newest migration" and fail at the PR head.

### Walkthrough visit: pause and stop (database part)

> **Added 2026-12-07 (draft; pending owner approval; not live until merged; PR #1422, which it depends on, is merged and live).** Migration `20261207043500_walkthrough_pause_stop.sql`, rollback `supabase/rollbacks/20261207043500_rollback_walkthrough_pause_stop.sql`, doc [`docs/WALKTHROUGH_PAUSE_STOP.md`](docs/WALKTHROUGH_PAUSE_STOP.md), proofs `bash scripts/verify-walkthrough-interruption-sql.sh` (throwaway Postgres, real roles), `bash scripts/verify-walkthrough-interruption-mutations.sh` (70 mutations) and `supabase/tests/walkthrough_interruption/assemble_proof.sh` (the one rolled-back live batch; built, not run).
>
> - **`page_open.visit_guide` stays `"false"`.** `visit_interrupt` / `visit_resume` refuse while it is false and the migration never writes `overseer_rule`. No screens in this PR.
> - Owner only (the walkthrough's own overseer, real `auth.uid()`); table `walkthrough_visit_interruption` is RLS-on with no policy and no grant. Excused pause is capped at **60 minutes per visit** (the rest counts as active time); a stop is taken out in full; one stop per walkthrough. The reason rule (code + 20-500 trimmed characters + junk check) is ONE helper, also used by `visit_set_over_reason` and the check-out trigger: **when the switch is turned on, a reason text is required for every code, not only "other".**
> - A stop creates a `walkthrough_makeup` task (own guard, closes by itself on submit and on admin cancel) and alerts exactly the people `task_extension_approvers()` (PR #1422) returns: Team Lead(s), Home Director, operations holder. No reason text in any alert. Touches no billing table.

### Guided visit check-out: answers first, late entry, plain reasons (draft)

> **Added 2026-12-15 (draft; pending owner approval; not live until merged and the migration is applied).** Migration `20261215054500_walkthrough_departure_needs_answers.sql`, rollback `supabase/rollbacks/20261215054500_rollback_walkthrough_departure_needs_answers.sql`, rolled-back live proof `supabase/tests/walkthrough_departure_needs_answers/` (`assemble.sh`, `PROOF_RESULT.txt`, 0 failed checks), tests `checkoutReasons.test.js`, `GuidedVisit.dom.test.jsx`, `mfaVerifyScreen.dom.test.jsx`.
>
> - **Server guard.** `walkthrough_stamp_departure` and `visit_skip_departure` refuse a FIRST departure while the walkthrough has no answer row (`{ok:false, code:'no_answers', error:'Answer at least one item first.'}`). A retry of a recorded departure is unchanged. Live bodies plus one guard; PUBLIC and anon revoked.
> - **Late entry.** A departure freezes the visit row, not the answers: `walkthrough_save_answers` and `walkthrough_submit` already worked after departure, only the screen had no way back. "Add or change answers" now does, and arrival, departure and the visit row stay as they were (dry run on Diana's Home 21: visit row identical, only `status` and `submitted_at` change). The marker is DERIVED: `walkthrough_get` returns `entered_after_checkout {count, first_at, last_at}` for answers whose `created_at` is later than `departure_at`; nothing is stored, so it cannot be edited. Leadership sees it in the walkthrough detail.
> - **Screen.** Back to items before departure; Record departure and Finish show one plain reason line whenever grey; the save before the stamp gives up waiting after 20 seconds with a Try again button. Rules in `src/lib/checkoutReasons.js`.
> - **Going back a step.** "Previous step" (steps 2-5, before the departure) moves the screen back one step and saves no step time; a second Next tap within 1.5 seconds of a step change is ignored (Diana, Home 21, 2026-12-14: a double tap skipped the Walkthrough step and the screen had no way back).
> - **Sign-out.** The sign-in code screen's "Back to login" and the forced-enrollment "Sign out" end THIS device only (`scope: "local"`). A finished password reset (`ResetPassword`) and the explicit Log out (`base44Client.logout`) stay full sign-outs on purpose.

### Walkthrough photos: four settings (`walkthrough_item.photo_requirement`)

> **Added 2026-12-11 (client PR #1465, on top of #1462 and #1464).** An item's photo setting is `optional` (never needed), `required` (needed on every answer except N/A) or `required_if_problem` (needed only while the answer is Needs attention or Not met; Met and N/A are exempt, and changing a problem answer to Met lifts the requirement while keeping photos already taken). The server rule is the one condition in `walkthrough_submit`; the screen twin is `photoRequired()` in `src/lib/walkthroughAnswers.js`, and `walkthroughPhotoServerParity.test.js` fails if the two disagree on any of the 24 (setting x answer x photo) cases. N/A with no photo is allowed on a `required` item, on screen and at Submit (owner decision 2026-12-11). Which items carry which setting is data, set by the item-values migration (#1464), not code.
> **Overseer portal behaviour.** The camera button reads "Take photo (required)" only while a photo is needed for the answer on screen. The Submit blocker says what to do. A photo is shrunk to about 200 KB; if still over the bucket's 1 MB it falls back through 1200, 900, then 700 px at quality 0.35. A photo that still cannot fit, or cannot be read, shows the plain message with "Take or choose another photo" and Remove, never a Retry of the same file. The bucket's 1 MB limit is unchanged. Contract: `docs/overseer-portal/CONTRACT.md` sections 2 and 6.
> **Fourth setting `always` (2026-12-29, owner rule, migration `20261230190500_walkthrough_photos_food_monthly.sql`, proof `supabase/tests/walkthrough_photos_food_monthly/`).** A photo on EVERY answer, N/A included, and the item must be answered before Submit. Carried by EF00 (main photo of the front: yard, front, screens, door) and RX00 (main photo of the back). `walkthrough_submit` = the live body plus one block after the per-answer rule; the screen twin (`photoRequired`, `firstBlocker`, `allBlockers`) agrees on all 32 cases (`walkthroughPhotoServerParity.test.js`). Same migration: P25 food supply hint states 3 meals a day x beds x 2 days (perishable) / x 7 days (non-perishable) and the screen adds the home's own numbers from its bed rows (`foodSupplyLine`, capacity when beds cannot be read); new KD11 (leftovers dated, thrown out 2 days after) and HW12 (night lights); LR08 turned off (repeated P32); bedroom linen hint lists every piece + one spare set per resident; LIC 603 is its own resident form just before LIC 603A (no 2-week renew rule); the monthly overseer job adds a second task per home, `overseer_monthly_food_safety` (expired food + fire extinguisher on site), beside the filter check.
> **Outlets visual only, photo on every problem (2026-12-29 meetings, migration `20270103131700`).** The walkthrough never tests GFCIs (BA08 / RX12 off, KD05 and room outlet items are a look-only check). Every room item is `required_if_problem` or stricter; only `forms`, `compliance`, `resident_care` and `resident_check` items stay `optional`. Linen hint adds fitted and flat sheets; R10 repositioning must also be on the MAR.
> **Whole-room photo in every room (2026-12-29, owner rule, migration `20261230231500_walkthrough_whole_room_photos.sql`, proof `supabase/tests/walkthrough_whole_room_photos/`).** Each room section starts with a whole-room photo item, setting `always`: KD00 kitchen and dining, HW00 hallways, LR00 living room, L200 Living Room 2, B0100..B1000 bedrooms 1-10, BA00 bathrooms and SR00 caregiver room (one photo per bathroom / caregiver room on the one item). LD00 laundry and GA00 garage are `required` (N/A when the home has none). Not for compliance postings, toxins, forms, resident care or resident check. `walkthrough_submit` still owes EF00 / RX00 on every walkthrough; a room photo is owed only once something in that room's section was answered, because the screen hides bedrooms past the home's count, Living Room 2 unless added and the caregiver room when there is none (SR00 is hidden with SR02, `CAREGIVER_ROOM_ITEMS`). The screen asks for every room photo it shows before Submit ("A whole-room photo of this room is needed on every visit.").
> **Every room the home has owes its photo at Submit (2026-12-30, owner rule "at least one for every room", migration `20261230235700_walkthrough_room_photo_every_room.sql`, proof `supabase/tests/walkthrough_room_photo_every_room/`).** `walkthrough_submit` no longer waits for an answer in the room: it owes KD00 / HW00 / LR00 / BA00 always, B0100..B{N}00 where N = the home's active resident bedrooms in `public.room` (private / shared_male / shared_female, not inactive, max 10; a practice walkthrough counts 4), L200 when `home_setup.living_rooms` >= 2, SR00 unless `home_setup.staff_rooms` = 0, plus any room section with an answer (as before). Same rooms the screen draws (`itemsForHome`), drift-tested in `walkthroughRoomPhotoEveryRoom.test.js`; change both together. A home with no Home Setup saved gets a Review warning listing its rooms with no answer (`roomsNotChecked`, `RoomsNotCheckedNote`); it never stops Submit.

### Walkthrough "Ask to buy" (purchase approval from a finding)

> **Added 2026-12-31 (front end only).** A walkthrough answer marked Needs attention or Not met shows "Ask to buy", which opens the ordinary new-approval form on `/tasks` in a new tab through the existing deep link (`?new=1&approval=1&category=&home=&title=`, plus `details` and `from=walkthrough`, which add the description, a done-when line and a due date 3 days out). There is no second approval path: do not build a separate create function for it. Rules: `src/lib/purchaseApprovalLink.js`; test `walkthroughAskToBuy.dom.test.jsx`. Hidden on the Practice Home.

### Walkthrough task rules: cancel, escalation, repair-review link and scope

> **Added 2026-12-12 (draft PR; pending owner approval; not live until merged).** Migration `20261212190600_walkthrough_task_rules.sql`, rollback `supabase/rollbacks/20261212190600_rollback_walkthrough_task_rules.sql`, doc [`docs/WALKTHROUGH_TASK_RULES.md`](docs/WALKTHROUGH_TASK_RULES.md), proofs `bash scripts/verify-walkthrough-task-rules-sql.sh`, `bash scripts/mutate-maintenance-proof-sql.sh` (all three now in `verify-migrations.yml`, with #1450's own proof) and `supabase/tests/walkthrough_task_rules/PROOF_RESULT.txt` (live, rolled back).
>
> - **Cancel:** a `walkthrough_item` task is cancelled only through `walkthrough_task_cancel()`, by primary role `executive_director`, `app_manager`, `home_director` or `compliance_manager` (`overseer__is_leadership()`; `office_manager` is not in it). The guard refuses a direct `status = 'cancelled'` for every signed-in login. `resolve_alert_tasks()` skips `walkthrough_item` too, so a resolved `system_alert` row cannot cancel one (and, since `20261215065100`, a signed-in login can no longer link or resolve a task-linked alert that is not theirs; see the next section). JS twin `WALKTHROUGH_CANCEL_ROLES` (`src/lib/walkthroughTaskCancel.js`, drift test).
> - **Escalation (in-app only):** `walkthrough_task_escalation_sweep()` writes `system_alert` rows only (no task, no e-mail, no outbox) on the live `late_alert` ladder (Team Lead day 1, Home Director day 2) for overdue walkthrough tasks and for submitted repairs waiting for review. Switch `overseer_rule.walkthrough_escalation_enabled` ships false; cron `walkthrough-task-escalation-daily` ships INACTIVE; the duty engine and `task-reminder-sweep` are untouched.
> - **Link and scope:** the "repair proof submitted" alert opens `/care-home?facility_id=<home>&tab=today&repair=<task>` (`repair_review_url()`), not `/tasks`. `maintenance_review_scope_ok()` limits an overseer to her own homes in the repair review; leadership and Maintenance members see all. Nobody was widened.
> - **Protected-path edits made here:** `.github/workflows/verify-migrations.yml`, `src/lib/permissions.js` (`canCancelTask`), `scripts/**` and `supabase/rollbacks/*`, and this file.

### `system_alert`: a signed-in login cannot link an alert to a task or resolve someone else's task-linked alert

> **Added 2026-12-12 (draft; pending owner approval; not live until merged and the migration is applied by the merge deploy).** Migration `20261215065100_system_alert_task_link_lock.sql`, rollback `supabase/rollbacks/20261215065100_rollback_system_alert_task_link_lock.sql`, rolled-back live proof `supabase/tests/system_alert_task_link_lock/` (`assemble.py`, `PROOF_RESULT.txt`: 245 PASS, 0 FAIL on live), pinned by `src/lib/__tests__/systemAlertTaskLinkLock.test.js`.
>
> - **The hole (read on live 2026-12-12).** `system_alert` has one permissive policy `authenticated_all` (true / true), so any signed-in login could insert an alert carrying a `task_id`, or set `resolved_at` on one. `public.resolve_alert_tasks()` (SECURITY DEFINER, run daily by `promote_alerts_to_tasks`, cron job 37) cancels every open task whose linked alert is resolved, **except** `recurring_task` and `walkthrough_item`; the legal / licensing / permit tasks were already shielded by restrictive policies. Proven on live (rolled back): an overseer, a caregiver, a Team Lead, a Home Director and an executive could each cancel a victim task of types `task`, `approval_request`, `auth_renewal`, `billing_delivery`, `cash_envelope_pickup`, `collections`, `recup_wrap_followup`, `ach_enrollment_gap_rollup` and untyped. `anon` was already refused.
> - **The fix is one BEFORE INSERT OR UPDATE trigger, `system_alert_task_link_guard`, plus one yes/no helper.** No policy, table grant or existing writer was changed; `resolve_alert_tasks()` is untouched. The trigger acts ONLY on a direct signed-in statement (`current_user = 'authenticated'`, `auth.uid()` set, exactly one call frame, the `task_stamp_created_by()` test) and refuses with 42501: an INSERT carrying `task_id`; any change to `task_id`; any change to `assigned_role` / `notify_roles` / `assigned_to_user_id` on a task-linked alert; and setting or changing `resolved_at` on a task-linked alert unless `system_alert_may_resolve_task_alert()` says yes (the caller can see the task via `can_see_task`, or the alert is addressed to the caller, or the caller's PRIMARY functional role is the alert's `assigned_role` / in `notify_roles`; fail closed, and never a legal / permit / licensing task).
> - **Unchanged on purpose:** the owner, `service_role`, pg_cron, every SECURITY DEFINER function (all the `check_*` / `sync_*` / duty-engine / `task_sweep_issue` / approval writers) and the invoker functions (they add a call frame). Edge functions write with the service role. No browser code sends `task_id` on a `system_alert` write (the test fails if one starts to). 108 of the 5,240 live alerts carry a `task_id`; people resolving those promoted alerts through the Alert Center is intended and still works for the people it is addressed to.
> - **Screen:** `AlertCenter.jsx` "Clear all" now uses `Promise.allSettled`, so one alert the database refuses does not hide that the rest cleared ("N alert(s) left open").
> - **Not closed here:** a party to a promoted alert can still cancel their OWN task by resolving its alert (the sweep bypasses the task guards, including for `approval_request`); `system_alert` INSERT without a `task_id` is still open to any signed-in login (a forged promotable alert becomes a task for the addressee); other writers reach the table through trusted function frames. Protected paths touched: `CLAUDE.md`, `supabase/rollbacks/*`, `supabase/migrations/*`, `supabase/tests/*`.

### Weekly Birthday Report

> **Added 2026-10-16.** `/reports/birthdays` (read-only) and a Monday task "Send weekly birthday list to care homes", due that Friday, covering the FOLLOWING Monday–Sunday.
>
> - **Access** (page and `public.get_weekly_birthdays()`): primary functional role `resident_services_coordinator`, `accounting_manager`, `office_manager`, `executive_director`, `app_manager`, `compliance_manager` (Team Lead) or `home_director` ("care home director"; legacy `care_home_director` is normalized to it). Client `canViewBirthdayReport()` / `BIRTHDAY_REPORT_ROLES`, database `public.can_view_birthday_report()`; `weeklyBirthdays.test.js` checks the lists match. additional_roles, tab_access and platform admin don't widen it. Team Lead's sidebar stays tab_access-only; Team Leads open the report from the task's "Birthday report" chip.
> - **Who is listed (regular homes only, owner decision 2026-10-16):** `resident.status = 'active'`, not soft-deleted, the resident's own `placement_type` is not `bed_lease`, and they are placed via Assignment → Bed → Room → Facility in an **active home that has a home number and whose `facility_type` is neither `bed_lease` nor `room_and_board`**. Residents on hold are included under their home. LLCs shown = LLCs with such a home; an LLC with no birthdays still gets its block. Feb 29 → Feb 28 in non-leap years (`public.birthday_in_week`).
> - **Task assignees:** active logins whose primary role is in `app_config 'birthday_report_task_roles'` (default `resident_services_coordinator,compliance_manager`) plus the emails in `app_config 'birthday_report_extra_assignees'` (empty; the place for administrator overseers). One task per person per week (unique index), generator `public.generate_birthday_report_tasks(p_dry_run default true, p_date)`, cron `birthday-report-tasks-daily` (acts on Mondays, Pacific).
> - **One done closes all (cash-envelope pattern):** each copy's `reviewer_id` is its own assignee, so Mark done closes it straight to approved. Trigger `trg_task_close_birthday_report_siblings` then closes the other open copies for the same week (same `source_entity_id`) as approved with `review_note` "Closed automatically - sent by <name> on <Mon DD, h:mm AM> PT", one `task_event` each, and resolves their alerts and the completer's own. Each UPDATE re-checks the status, so a nested firing can't close or log a copy twice.

> **Overseer heads-up (added 2026-12-04, DRAFT, pending owner approval; not live until merged).** Migration `20261204018000_birthday_heads_up_overseers.sql`, rollback `supabase/rollbacks/20261204018000_rollback_birthday_heads_up_overseers.sql`, proof `bash scripts/verify-birthday-heads-up-sql.sh` (throwaway Postgres: 39 behaviour checks, the existing generator compared before and after, the SQL line format against the screen's JavaScript for every day of a leap year, and the assembled live batch) and `supabase/tests/birthday_heads_up/assemble_live.sh` (the live batch: migration + checks in one transaction that always ends in RAISE EXCEPTION). Pinned by `src/lib/__tests__/birthdayHeadsUp.test.js`.
>
> - **What it does.** `public.generate_birthday_heads_up_tasks(p_dry_run default true, p_date)` makes ONE task per active login that holds a `home_overseer` row, on the same Monday (Pacific) cadence as the report task: due that Friday, covering the FOLLOWING Monday-Sunday. The description lists, for HER homes only, `Home #N - Name - December 14th - turning 86`. It is a heads-up so she can plan; there is nothing to send. No task is made for an overseer with no birthdays that week.
> - **Reuse, no second copy.** Who is listed comes from `public.weekly_birthday_rows(week)`, the SAME function the report page and the report task read (regular homes only, bed lease and Room and Board out, residents on hold in, Feb 29 on Feb 28). Her homes come from `public.overseer__my_homes()` (it reads `auth.uid()`, so the generator borrows her id for the call and puts the sign-in claim back exactly as it was). Neither function is edited.
> - **Separate from the report task.** `task_type 'birthday_heads_up'` with its own week key (`md5('birthday_heads_up:' || week)`), so the "one done closes all" trigger (`trg_task_close_birthday_report_siblings`, report type only) never sees it: an overseer finishing hers leaves the RSC's and Team Lead's copies open, and finishing a report copy leaves every heads-up open. Unique index `uq_task_birthday_heads_up_once` on `(source_entity_id, assigned_to)` for that type; the generator uses `on conflict do nothing`. The reviewer is the assignee, so Mark done closes it (Rule 1).
> - **Privacy.** Resident names are in the task DESCRIPTION only. The title and the done-when line are generic. It writes **no** `system_alert`, `task_event`, thread, message or e-mail (system_alert is readable by every signed-in login). **Known side effect (inferred from the edge function source in the repo; live copies are deployed by hand):** `task-reminder-sweep` reminds on any open task from its title and done-when line only (priority `low` = on the due Friday and every 3 days after). Silencing that entirely is a hand-deployed edge function change, not part of this migration.
> - **Skips.** Logins with `user_profile.exclude_from_task_assignment = true` are skipped (that flag is global: it also removes the person from the report task, recurring tasks and the weekly-insurance RSC pick). A home number shared by two active homes is LEFT OUT with a visible warning row (matching by number would leak the other home's residents).
> - **Cron `birthday-heads-up-daily` (15:22 UTC) is registered INACTIVE.** Turn on only on the owner's OK: `select cron.alter_job((select jobid from cron.job where jobname = 'birthday-heads-up-daily'), active := true);`. Re-applying the migration never switches it back.
> - **Not changed:** the existing report generator, `weekly_birthday_rows`, `get_weekly_birthdays`, the sibling trigger, the report cron job and `app_config`. Dropping the overseers' homes from the RSC's list is a separate decision (recon only; not built).

### Recurring Tasks

> **Added 2026-10-31 (pending owner approval; not live until merged and turned on).** Migration `20261117180100_recurring_tasks.sql`, full description in [`docs/RECURRING_TASKS.md`](docs/RECURRING_TASKS.md), proof `supabase/tests/recurring_tasks/01_dry_run_rollback_test.sql` (BEGIN … ROLLBACK).
>
> - **Templates and holidays:** only primary role `executive_director` / `app_manager` (`public.can_manage_recurring_tasks()`). Work day = Mon–Fri not in `public.holidays`.
> - **Recipients by role:** same rule as `_has_functional_role` (`assigned_role` or `additional_roles` as "backup"; `include_backups` per template). `user_profile.department` is never used. Resolves to nobody → platform owner + `routing_warning`.
> - **Generated tasks:** `task_type 'recurring_task'`, `source 'auto'`, one `task_assigned` alert each, `acceptance_criteria` = instructions only, `reviewer_id` NULL unless the template names one.
> - **Guard (`task_recurring_task_guard`):** the app cannot insert, delete, re-type or re-link these rows. Non-managers (not `executive_director` / `app_manager`) cannot change a copy's due date, assignee (the active `operations` token holder excepted) or reviewer, and cannot cancel it. They may submit it only when it already has a reviewer, and approve it only as the assignee with no reviewer (Mark done) or as the reviewer after submit. The sweep's reminder updates are unchanged. **Tasks page (Part 1):** Delete is never offered on a recurring copy (`isRecurringTask`, `src/lib/recurringTasks.js`), and Reassign on a recurring copy moves the task **before** marking the request "reassigned" (`reassignRecurringCopy`, `src/lib/taskReassignment.js`). The reviewer is optional on every ordinary task; with none, Mark done closes it (hint text in `src/lib/taskCloseHint.js`).
> - **`resolve_alert_tasks()`** (live job that cancels tasks whose `task_id` alert was resolved) **skips `recurring_task`**: one added condition, every other type unchanged. Note: `discharge_billing_review` and the weekly-insurance PCP tasks appear exposed to the same hand-move cancel today (not changed).
> - **Daily copies:** replaced once their due date has passed. A current recipient's copy is a miss, and so is a copy a manager moved by hand away from a recipient (counted for the original person; `recurring_task_copy`). It is recorded as ONE row per template per day in the locked `recurring_task_miss` (no write grant to anon / authenticated / service_role), listing the assignees.
>   - Paused or ended templates' overdue copies are cancelled with "Template paused" / "Template ended" and are not counted. `skipped_day` and `merged_holiday` rows are logged, not counted.
>   - Weekly and monthly copies stay open.
> - **Non-work-day rule** per template (`non_work_day_rule`): `next` work day (default) or the business day `previous` (weekly / day-N monthly only).
> - **Cron `recurring-tasks-daily`** (14:07 UTC Mon–Fri) is **ACTIVE since 2026-12-16** and all 16 seed templates are unpaused (migration `20261216101700_recurring_tasks_turn_on.sql`, owner decision 2026-12-16). The generator only acts on today, so nothing back-dated was created. The `task-reminder-sweep` recurring rules are live (v56).
> - **Payout templates (migration `20261118044356_recurring_tasks_payout_templates.sql`, pending owner approval).** New cadence `every_other_week` (`weekday` + `anchor_date`, the first scheduled date; dates are anchor + 14·k, shifted by `non_work_day_rule`) and column `create_work_days_before` (0–10: the copy is created that many work days before the scheduled date; `due_work_days` still counts from creation). `generate_recurring_tasks()` now asks `recurring_task_creates_on(template, date)`; for every existing template (before = 0) that equals `recurring_task_occurs_on()`. Holiday `2027-07-05` (Independence Day observed). Three **paused** templates to `executive_director` (shared, no reviewer, normal): **Caregiver payout prep** (every other Friday from 2026-12-04, business day before, created 4 work days before payout, due 2 work days before), **Admin payout prep (5th)** / **(20th)** (business day before, created 3 work days before, due the work day before). Proof: `supabase/tests/recurring_tasks/03_payout_templates_rollback_test.sql`. The sweep branch reminds `every_other_week` copies (`REMINDED_CADENCES`).
> - **`task-reminder-sweep`:** a recurring-tasks-only change (no weekend/holiday reminders; none for daily copies) is **planned for its own PR** and is deployed by hand. It is not in the migration PR, and `main`'s copy of the function is unchanged. Until it is deployed, recurring copies get the sweep's normal reminders and "Due today" emails.

### Placement Reports (report picker) and Former Residents

> **Added 2026-10-23.** `/agent-metrics` (sidebar "Placement Reports") is now a report picker copied from the Financial Reports pattern (`ReportTypeSelector`): `src/pages/PlacementReports.jsx`, list in `src/lib/placementReports.js`, choice kept in `?report=`. **Agent Performance** (default, first) renders the original `src/pages/AgentMetrics.jsx` unchanged. **Former Residents** (second) is read-only.
>
> - **Access (owner decision X):** every report uses exactly the tab's own gate, `canAccess(…, "/agent-metrics")`, as `canViewPlacementReports()`. Database twin `public.can_view_placement_reports()`: an active login whose primary role is app_manager / executive_director / office_manager / compliance_manager; or who has a functional role and holds placement_agent (primary or additional) or a "Reports" tab grant; or who has no functional role and is platform admin. It is **not** `can_access_pipeline()` (that one adds resident_services_coordinator and the "Placement" tab). `placementReports.test.js` fails if the JS gate and the SQL lists disagree.
> - **Rules live in `public.placement_report_former_residents(p_from, p_to, p_all_time, p_include_deceased)`** (SECURITY DEFINER, 42501 for anyone failing the gate, no anon EXECUTE): `status = 'discharged'` only (never `resident_stay.is_current`); never `do_not_readmit`; deceased (status / discharge_type `deceased`, or reason matching passed away / passed on / died / deceased / death; not "hospice"/"expired") only with "Include deceased"; hidden when first/last/DOB exactly match an active resident; default last 60 days Pacific; no discharge date only under All time. Home = latest Assignment → Bed → Room → Facility, falling back to `resident.assigned_facility_id` only when the resident has no assignment; LLC from `facility.llc_id`. No health, SSN or income fields.
> - Exports (CSV / Excel / PDF via `src/lib/reportExporters.js`) are built from the on-screen rows by `toFormerResidentExport()`. Live proof: `supabase/tests/placement_reports/01_former_residents_rollback_test.sql` (BEGIN … ROLLBACK).

### Weekly Anthem Insurance Check

> **Added 2026-10-21 (PR 1 of 3: data + server functions; no UI, no cron).** Migration `20261021040047_weekly_insurance_check.sql`. Replaces the monthly `insurance_verification` tasks, whose cron `insurance-verification-daily` stays **inactive** (nothing deleted).
>
> - **Scope** (`public.weekly_insurance_check_scope()`, internal): active, not soft-deleted residents who are in `v_insurance_verification_targets` (139 on 2026-10-21) **or** have any non-soft-deleted `mastercare_recuperative` billing profile and are not in that view (19: 16 `ended` + 3 `inactive`). 158 total. All are treated as Anthem; `no_anthem_policy` flags those with no active/renewed "Anthem Blue Cross (Medi-Cal)" policy (6). The view itself is unchanged (`sync_insurance_renewal_due_alerts` reads it).
> - **Week** = Monday–Sunday Pacific, due Friday (`weekly_insurance_week_start()`).
> - **Access:** primary functional role `resident_services_coordinator`, `executive_director`, `office_manager`, `accounting_manager` or `app_manager` (`public.can_record_weekly_insurance_check()`; additional_roles, tab_access and platform admin don't widen it). Table `weekly_insurance_check` is SELECT-only under RLS; every write goes through `record_weekly_insurance_check()` (stamps `checked_by`/`checked_at` server-side; checks role, scope, outcome rules, that the screenshot exists in storage and was uploaded by the caller, one counting check per resident per week) or `mark_spot_check()`.
> - **Screenshots:** private bucket `insurance-check-proofs` (png/jpeg/webp, 5 MB), path `{week_start}/{resident_id}/{uuid}.{ext}`, signed URLs only, no update/delete policy. Health information: never public.
> - **Spot check:** the list is the table `weekly_insurance_spot_checkers` (`user_id`), seeded with Nina Johnson. RLS on, no policies, no grants to public/anon/authenticated: **it changes only by a migration**. Never move it to `app_config` (any signed-in user can write that table). `spot_check_pick_10()` / `mark_spot_check()` refuse anyone not listed or not active and never let a reviewer review their own check. `wrong` needs a note; it frees the slot and puts the name back on the list.
> - Proof: `supabase/tests/weekly_insurance_check/01_pr1_rollback_test.sql` (run on live inside BEGIN … ROLLBACK).
> - **Page (added 2026-10-22, PR 3a; no database change).** `/weekly-insurance-check`, sidebar "Weekly Insurance Check" directly under Compliance Queue. Route gate `canRecordWeeklyInsuranceCheck()` / `WEEKLY_INSURANCE_CHECK_ROLES` (same five primary roles; `weeklyInsuranceCheck.test.js` checks the list matches the SQL). **Launch switch (UI only):** `app_config 'weekly_insurance_check_visible_to'` = comma-separated login emails, or `all`. When the key is missing the default in `src/lib/weeklyInsuranceCheck.js` applies (Troy + Nina); anyone else in the five roles sees "Not available yet". To open it to all five roles: `insert into app_config (key, value) values ('weekly_insurance_check_visible_to','all') on conflict (key) do update set value = excluded.value, updated_at = now();`. `app_config` is writable by any signed-in user, so this switch is a convenience, not a security control; the database functions and bucket enforce access.
>   - Save uploads the screenshot to `insurance-check-proofs` (shrunk/converted in the browser to fit 5 MB), then calls `record_weekly_insurance_check()`. All calls live in `src/lib/weeklyInsuranceCheckApi.js` (no direct table writes; screenshots only via signed URLs).
>   - **Lapsed is not recorded from this page yet**: it shows a message pointing to the resident's Insurance tab. Do not connect it to `CoverageLapseDialog` until the lapse rules (PR 2) stop the dialog pausing billing on save.
>   - A screenshot uploaded whose record then fails stays in the bucket (no delete policy); that is expected.
> - **Checklist, DOB / Medi-Cal number, PCP tasks (added 2026-10-23, PR 3b).** Migration `20261023160843_weekly_insurance_check_checklist_pcp.sql`. Bucket, storage policies, `coverage_lapse_event`, billing, the monthly cron and `task-reminder-sweep` untouched.
>   - **"Verified active" needs all five boxes + one PCP answer**, refused by `record_weekly_insurance_check()` and by table CHECKs (columns `box_active_coverage`, `box_payer_anthem`, `box_name_dob_match`, `box_transaction_line`, `box_coverage_dates_match`, `pcp_answer` ∈ matches / does_not_match / not_verified, `pcp_note` required unless matches). `checklist_version` NULL = a row saved before PR 3b (D.A., 2026-10-19); those carry no answers and stay valid. The checklist is refused on any other outcome. No member ID box. Client list `REQUIRED_BOXES` / `PCP_ANSWERS` in `src/lib/weeklyInsuranceCheck.js`; `weeklyInsuranceCheck.test.js` fails if they drift from the SQL.
>   - The function's signature changed (5 → 12 args) and `get_weekly_insurance_worklist` gained columns (`date_of_birth`, `medi_cal_cin` (NULL when blank), `crm_pcp_status`, `crm_pcp_name`, `crm_has_pcp`, `anthem_start_date`, `anthem_end_date`), so the migration DROPs and recreates both. Nothing in the database depends on either; the only callers are `src/lib/weeklyInsuranceCheckApi.js`.
>   - **PCP in the CRM** lives only on `resident`: `pcp_status` 'existing' + `current_pcp_name`, or 'cheema' (Cheema clinic). `public.resident_has_crm_pcp()`. 'override' (bypass), 'unknown' and NULL = no PCP. **'medicare_no_pcp' (added 2026-10-26, PR #963)** = "Medicare - No PCP required": a status, not a PCP. It may carry an optional chosen doctor in `current_pcp_name` / `current_pcp_phone` / `pcp_address` and has no appointment date. Choosing it in the activation wizard or the Edit PCP dialog raises no alert or task (the wizard never calls `fire_pcp_alert` for it, and `sync_motivecare_prep_alerts` reads dates only for cheema/existing), and closes an open `pcp_override_<id>` alert. **It does not stop the weekly insurance check's PCP tasks:** those come from the checker's answer, and `resident_has_crm_pcp()` returns false for this status, so a "not verified" answer on a Medicare-status resident creates a `pcp_followup` that Mark done cannot close (only "Home did not provide PCP" after the due date, which also raises a compliance chase) until the owner decides how `resident_has_crm_pcp()` should treat it. **18 residents are already recorded as Medicare the old way** (status `existing` + typed name "MEDICARE ELIGIBLE- NO PCP REQUIRED" ×17 or "NO PCP ASSIGNED" ×1, counted 2026-10-26); `resident_has_crm_pcp()` is true for them, and switching one to the new status turns it false. Values and labels: `src/lib/pcpStatus.js`; wizard/dialog save, Next-button check and alert code: `src/lib/pcpSave.js`.
>   - **Tasks** (task + task_event + `task_assigned` alert; reviewer = assignee so Mark done closes): `does_not_match` → `pcp_crm_correction`, due +3 business days; `not_verified` → `pcp_followup`, due +14 days (the check still counts). One open task of each kind per resident (partial unique indexes); a repeat answer logs a `verification_recorded` event on the open one. **Assignee = `weekly_insurance_rsc_assignee()`: the oldest ACTIVE login whose PRIMARY role is `resident_services_coordinator` (not `exclude_from_task_assignment`). It never reads `app_config 'task_department_default_resident_services'`** (that seat still names inactive Alyssa Kerswell; left unchanged). No active RSC → platform owner + `routing_warning` event.
>   - A `pcp_followup` closes only once `resident_has_crm_pcp()` is true (trigger `trg_task_pcp_followup_guard`), or, on/after its due date with still no PCP, via `close_pcp_followup_home_gap(task, note)` from the page's "PCP follow-ups" panel: closed as approved, one row in `pcp_home_gap` (the home's gap, not an RSC miss; `list_pcp_home_gaps()`). **No follow-up for Medicare / Bypass (added 2026-10-29, migration `20261028235638_pcp_followup_not_needed.sql`, owner decisions 2026-10-27):** a resident whose `pcp_status` is `medicare_no_pcp` or `override` (any Bypass, expired or not) never gets a `pcp_followup`, a `pcp_home_gap` row or a `pcp_chase_home` task. `public.pcp_followup_not_needed()` (internal, no grants) decides it; `record_weekly_insurance_check()` records a "not verified" answer for them with no task, `pcp_raise_chase()` / `pcp_followup_chase_sweep()` skip them, `close_pcp_followup_home_gap()` refuses them, and `task_pcp_followup_guard` lets Mark done close a follow-up raised before their status changed. A "does not match" answer still raises `pcp_crm_correction` for them. `resident_has_crm_pcp()` is unchanged, so the worklist still shows the real CRM PCP status. Client list: `PCP_FOLLOWUP_NOT_NEEDED_STATUSES` in `src/lib/weeklyInsuranceCheck.js` (drift test in `weeklyInsuranceCheck.test.js`). Proof: `supabase/tests/weekly_insurance_check/03_pcp_followup_skip_rollback_test.sql`.
>   - **Chase:** `pcp_raise_chase(followup, today, dry_run, reason)` raises `pcp_chase_home`: one copy per active primary `compliance_manager` whose `functional_assignment.care_home_id` = the resident's home (Assignment chain); none there → every active compliance manager. By role only. At most one chase per follow-up ever (check under an advisory lock + unique index); one Mark done closes the other copies (`trg_task_close_pcp_chase_siblings`). The description says how many days ago the follow-up was raised (computed, Pacific). **It is raised at once by `close_pcp_followup_home_gap()`** (no cron involved). `pcp_followup_chase_sweep(p_dry_run default true, p_today)` is only a backstop for follow-ups still open at/after their due date with no PCP; it calls the same function. Cron **`pcp-followup-chase-daily` (15:25 UTC) is registered INACTIVE**; enable only on the owner's OK: `select cron.alter_job((select jobid from cron.job where jobname = 'pcp-followup-chase-daily'), active := true);`
>   - Rows link the resident name to `/residents/:id?tab=insurance` and a "PCP tab" button to `?tab=transportation`, both `target="_blank"`.
>   - Proof: `supabase/tests/weekly_insurance_check/02_pr3b_checklist_pcp_rollback_test.sql` (live, BEGIN … ROLLBACK). Via the Supabase MCP, a statement containing DROP waits for a confirmation prompt; see the file header for the unattended RENAME substitution.

### Returning residents: converting their lead reactivates the record (TKT-01067)

> **Added 2026-11-22 (pending owner approval; not live until merged).** Migration `20261122054617_returning_resident_conversion.sql`, proof `bash scripts/verify-returning-resident-sql.sh` (27 PASS on a throwaway cluster, against the REAL `reactivate_resident`, the REAL `find_possible_duplicate_people` and the REAL `guard_duplicate_person` - none of them stubbed).
>
> **The defect.** Raising the lead worked (the guard asks for a reason). CONVERTING it met `guard_duplicate_person` a second time, and an override there **inserted a SECOND resident row**: `ConvertToResidentDialog` calls `Resident.create` with `source_lead_id`, which exempts only the lead, so the discharged resident was still a strong match. Nothing downstream caught it - `resident` RLS is open, `resident_match_key` has no unique index, `trg_flag_duplicate_resident` only flags. The correct route lived behind a different gate and `reactivate_resident()` takes no lead argument, so taking it left the lead unconverted.
>
> **Why the fix is small.** `lead.converted_resident_id` **already** existed and `ConvertToResidentDialog` already REUSES the resident it names - it only creates when that column is null. What was missing was a way to point a NEW lead at a PRE-EXISTING discharged resident, in one atomic step. That is `public.convert_lead_to_returning_resident(lead, resident, move_in, facility, bed, profiles, time, notes, dry_run default true)`.
>
> - **No INSERT into `resident` happens on this path**, so the guard is never reached and **no second override is asked for**. Reactivation is **delegated to `reactivate_resident`** - there is still exactly one implementation of stays, assignments, beds and billing profiles.
> - **Safety property:** the resident must be a **STRONG match** for the lead per `find_possible_duplicate_people` (the same matcher that raised the question), must be **`discharged`**, and the lead must be open and unconverted. Otherwise it refuses. Without the match test this would be a way to attach any lead to any resident.
> - **`do_not_readmit` is deliberately NOT overridable here.** `reactivate_resident` accepts an override, but the only thing keeping that from resident services is the CLIENT predicate `canOverrideDoNotReadmit` (admin only) - the RPC takes it from anyone passing its coarser gate. An override argument here would have been a **second, wider route to clearing a DNR flag**. A flagged person is sent to the Resident Reactivation wizard.
> - **Access is the narrower of the two gates**, `canConvertToResident` **AND** `canReactivateResident` (client `canConvertReturningResident`), with the database enforcing exactly the predicate `reactivate_resident` already enforces. **Nobody is widened**; whether a seat that may convert but not reactivate should take this route stays an owner decision, and the conservative answer is implemented.
> - **It adds no unique index on `resident_match_key`** (0 duplicates on live, 2026-11-22). The guard deliberately allows an *explained* override for two genuinely different people sharing a name and DOB; a hard constraint would make that documented escape hatch impossible. The protection is that this path never inserts a resident.
> - `lead.reactivated_existing_resident_at` (nullable, additive) marks which route a conversion took. One `lead_event` row records it. **`public.record_audit_event()` is a TRIGGER function taking no arguments** - it is not callable, so it is not called.
> - Client: `src/lib/returningResident.js` (pure rules), `src/lib/returningResidentApi.js` (the only call site; dry-run-first), and a panel in `ConvertToResidentDialog` offering "Reactivate <name>" or "This is a different person". `returningResident.test.js` pins the rules and the migration's safety properties.
> - **The repo/live drift this found is FIXED by `20261123011500` (2026-11-23).** It was: the committed `reactivate_resident` (`20260723182227`) accepted `p_bed_id` and **never created an assignment or touched `bed`**, and had **no do-not-readmit check at all**, while live's 10-argument version does both. A replay from empty produced only that weaker 8-argument function; re-applying the committed file to live would have **added** it beside the live one, making an 8-argument call ambiguous - which is exactly what `convert_lead_to_returning_resident` does. See the section below for the correction, including a crash in live that the same work uncovered. The proof's placement assertions are no longer capability-gated.

### `reactivate_resident`: the repository now matches production (and the no-bed crash)

> **Added 2026-11-23 (migration `20261123011500_reactivate_resident_reconcile_with_live.sql`, pending owner approval).** Proof `bash scripts/verify-returning-resident-sql.sh` (50+ PASS on a throwaway cluster, in replay order).
>
> **The drift.** Live ran ONE function with 10 arguments; the repository committed ONE with 8 (`20260723182227`). The committed one was not older formatting - it was materially worse: it accepted `p_bed_id` and **ignored it** (no bed validation, no `assignment` row, no `bed.status`, no `assigned_bed_id` / `assigned_room_id`), so a reactivation through it produced a resident who was active and billed but **UNPLACED**; and it had **no do-not-readmit check whatsoever**. `create or replace` cannot replace a function with a different argument list, so re-applying that file to live would have **added** the 8-argument version beside the 10-argument one and made an eight-positional-argument call raise "function is not unique" - which is what `convert_lead_to_returning_resident` does. The fix drops the 8-argument overload (a no-op on live) and commits the 10-argument body read from live.
>
> **The crash it uncovered, which is a live defect.** `v_bed` is a RECORD filled in only when a bed is passed, and the resident UPDATE then read `coalesce(v_bed.room_id, assigned_room_id)` **unconditionally**. PL/pgSQL passes variables to that statement as parameters, so with no bed it raised `record "v_bed" is not assigned yet`. The function's own "No bed selected / resident will show as UNPLACED" branch was therefore **unreachable**, and because `convert_lead_to_returning_resident` defaults `p_bed_id` to NULL, a returning-resident conversion with no bed chosen failed with that internal error. Fixed with a scalar `v_room_id` set inside the bed branch. **With a bed every write is identical to today's**; the proof substitutes the fix back out and asserts md5(prosrc) = `7f6dd152ec91a9d4ea7571e688a1ebd3` (7878 bytes), the body measured on live, so "live plus exactly one stated change" is checked, not asserted.
>
> **Security, found while doing it.** Three functions from that same 2026-07-23 migration still carried PostgreSQL's default `GRANT EXECUTE TO PUBLIC`, which `anon` inherits. `reactivate_resident` (SECURITY DEFINER) refuses an anonymous caller at its first statement, so nothing leaked; **`suggest_billing_rate` is SECURITY DEFINER with no authorization check at all**, so an unauthenticated caller with a resident id and a payer alias id got that resident's monthly rate and an invoice number, bypassing RLS; `find_possible_duplicate_residents` is SECURITY INVOKER and `resident`'s only policy is scoped to `authenticated`, so it read nothing. PUBLIC and anon are revoked on all three; `authenticated` and `service_role` keep EXECUTE. **Open follow-up:** `suggest_billing_rate` still has no role gate for signed-in users - adding one changes what real users can do, so it is the owner's call (`has_finance_access()` would be the natural predicate).
>
> `convert_lead_to_returning_resident` is otherwise **unchanged**: same signature, gate, strong-match and discharged tests, refusal messages, `lead_event` row and dry-run payload. Only its `reactivate_resident` call changed, to **named** arguments with `p_override_do_not_readmit => false` - named arguments cannot bind to an 8-argument overload, so a re-introduced one would resolve rather than fail, and the explicit `false` states in code that this route never clears a do-not-readmit flag.

### `suggest_billing_rate` is gated server-side

> **Added 2026-11-23 (migration `20261123014500_suggest_billing_rate_finance_gate.sql`, pending owner approval).** Proof `bash scripts/verify-returning-resident-sql.sh` (80+ PASS; `supabase/tests/returning_resident/03_suggest_billing_rate_gate.sql` covers anonymous, unauthorized authenticated and every authorized seat).
>
> `suggest_billing_rate(resident, payer_alias)` returns a resident's last full-month invoice total and its invoice number, to PREFILL the rate in the Resident Reactivation wizard (its **only** caller - a test walks `src/` to keep that true). It is SECURITY DEFINER and had **no authorization check at all**; until `20261123011500` it also carried PostgreSQL's default PUBLIC grant, so `anon` could call it.
>
> - **The gate:** `public.can_suggest_billing_rate()` = `has_finance_access()` **OR** the same seat test `reactivate_resident` enforces (active, and `is_admin` / role `admin`|`app_manager` / department `admin`|`resident_services`). It reads `auth.uid()`; neither function takes a role or user id, so a client cannot assert its own authority. `anon` is blocked twice over (no EXECUTE grant, and no `auth.uid()`).
> - **Why not `has_finance_access()` alone.** All six active logins that may reactivate happen to pass it today (measured on live 2026-11-23), but that is who currently holds the `accounting` department, not a property of the workflow: a new resident-services coordinator without it would pass `reactivate_resident`'s gate, open the wizard and get "Rate lookup failed" on every row. The second arm grants nothing new - those seats already type that rate in and `reactivate_resident` writes it to `billing_profile` for them.
> - **What it does NOT close, and the migration says so.** `billing_profile`, `accounting_invoice` and `payer_alias` each carry RLS with one policy `authenticated_all` whose predicate is literally `true`, so any signed-in login can still read the same figures straight from the tables. The gate is correctness and defence in depth - a SECURITY DEFINER function should not be the widest door in the building - and the open-RLS architecture stays an owner-level decision in [`docs/agent/SECURITY_REVIEW_BACKLOG.md`](docs/agent/SECURITY_REVIEW_BACKLOG.md).
> - The body is live's, with the gate as the only addition: the proof substitutes those four lines back out and asserts md5(prosrc) = `0ec60d3266f625682f537dbd32c6e337` (1477 bytes).

### Billing tables: writes are gated, reads are not (yet)

> **Added 2026-11-23 (migration `20261123033000_billing_tables_write_gate.sql`, pending owner approval).** Proof `bash scripts/verify-billing-rls-sql.sh` (45+ PASS on a throwaway cluster, one case per seat).
>
> `billing_profile`, `accounting_invoice` and `payer_alias` each carried exactly ONE policy - `authenticated_all`, `FOR ALL TO authenticated`, predicate literally `true` - so any signed-in login could read **and write** every resident's rate, every invoice and every payer rule.
>
> - **WRITES** now go through `public.can_write_billing_data()`: `has_finance_access()`, or an active login that is a platform admin or whose **primary** functional role is `executive_director`, `office_manager`, `compliance_manager`, `app_manager`, `accounting_manager`, `resident_services_coordinator` or `placement_agent`. That list is a mirror of the app's own `ROLE_NAV_ACCESS`: exactly the seats that can reach a page which writes these tables. **Excluded:** caregiver, care_home_staff, care_home_admin, home_admin, home_director, care_home_director, it_department - measured, none of them reaches any such page, so nothing they can do today breaks. `placement_agent` is **included on purpose**: its route list reaches `/residents/:id`, whose Billing tab has no role gate, so it can edit a profile today; whether it should is an open question, not something a migration answers.
> - **READS are deliberately unchanged.** 31 pages read these three tables, and `Dashboard.jsx` and `Pipeline.jsx` call `BillingProfile.list()` **unconditionally for every seat** (including a caregiver whose only route is `/`), using `resident_id` / `status` / `billing_type` / the recuperative dates and **never `rate_amount`**. A column-level revoke would be the narrow answer except that PostgREST issues `select *` for `.list()`, so revoking a column breaks the whole read. Restricting reads needs a client change on those pages - a product decision about what a caregiver's dashboard may compute. Recorded in [`docs/agent/SECURITY_REVIEW_BACKLOG.md`](docs/agent/SECURITY_REVIEW_BACKLOG.md) with that exact blocker.
> - The single `FOR ALL` policy is replaced per table by one SELECT policy (`using (true)`, identical for reading) and three write policies, so read and write are separately legible. `service_role` keeps `BYPASSRLS` (read from the catalogue) and every SECURITY DEFINER function runs as its owner, so the billing engine, the schedulers and the edge functions are unaffected; the client paths are the writers RLS governs. **Correction 2026-11-28: this note originally said no SECURITY INVOKER function in `public` writes any of the three. That was wrong:** `activate_resident`, `discharge_resident`, `end_recuperative_on_long_term_overlap`, `generate_*_invoice` / `generate_loa_invoice`, `mark_invoice_delivered`, `run_late_fees` and `run_recuperative_autostop` are INVOKER and write `billing_profile` and/or `accounting_invoice` as the caller (`transfer_resident` reaches them through `generate_transfer_final_invoice`); the client-run ones (activation, discharge, transfer) run as the signed-in user; which of the others are scheduled by pg_cron, and as whom, was not checked.

### Billing reads: a limited-data interface for the pages every seat opens

> **Added 2026-11-23 (migration `20261123034500_billing_profile_limited_read.sql`, pending owner approval).** Proof `bash scripts/verify-billing-rls-sql.sh` (60+ PASS on a throwaway cluster: write gate, then read gate, one case per seat) and `src/lib/__tests__/billingProfileLimitedRead.test.js` (14 cases).
>
> After `20261123033000` the three billing tables still had **one SELECT policy whose predicate is literally `true`**, so any signed-in login read every column. For `billing_profile` that is **70 columns per resident**: `rate_amount`, `pay_terms`, `late_fee_amount`, `payer_email`, `billing_contact_name / _email / _phone`, `rate_exception_reason / _notes / _approved_by_user_id / _standard_rate`, `loa_document_url`, `loa_history`, `purchase_order_number`, `notes`. **A caregiver whose only route is `/` read all of it**, because `Dashboard.jsx` calls `BillingProfile.list()` in a `useQuery` ABOVE its `if (RoleDashboard) return <RoleDashboard/>` (line 232) and a React hook cannot be conditional.
>
> - **Why a view and not a column revoke.** PostgREST issues `select *` for `.list()`, so revoking a column breaks the whole read instead of trimming it. The answer is a second, narrower door: **`public.billing_profile_operational`**, a NINE-column projection (`id`, `resident_id`, `status`, `billing_active`, `billing_type`, `start_date`, `recoup_start_date`, `recoup_override`, `is_soft_deleted`) with no amount, contact, exception, LOA or note column. It is deliberately **not** `security_invoker`, because it is the interface a gated seat is allowed, and it is a **pure projection with no row filter** - filtering soft-deleted rows would raise "missing billing profile" alerts that do not exist today.
> - **Reads are gated on `public.can_read_billing_data()`** for `billing_profile` and `payer_alias`. It is a SEPARATE function that today returns exactly `can_write_billing_data()`, so reads can later widen without moving who may write (the same reason `is_exec_projects_access()` is separate from `is_legal_exec()`). The write policies from `20261123033000` are untouched.
> - **Behaviour-neutral, measured not assumed.** The only reads a non-writing seat performed were `Dashboard.jsx`'s unconditional list (every seat) and `SystemHealth.jsx`'s; both now read the view and keep every field they use. Verified by walking the import closure of **all 20 routes** caregiver / home_director / it_department / care_home_* / home_admin can reach **plus their three role dashboards** (`CaregiverPortal`, `HomeDirectorDashboard`, `HomeAdminDashboard`): zero billing reads. `payer_alias` has no non-writing reader at all. Every finance seat keeps the base table; `service_role` still bypasses RLS, so the billing engine, the schedulers and the edge functions are unaffected.
> - **The client key is NESTED** under the shared one, `["all-billing-profiles", "operational"]`, the same convention `vacancyTrackerData.js` uses and for the same two reasons: other pages fill the bare key with full rows, and React Query invalidates by prefix so every existing billing save still refreshes it. Rules in `src/lib/billingProfileOperational.js`, the single call in `src/lib/billingProfileOperationalApi.js` (split so a test can import the contract without the browser-only client).
> - **`accounting_invoice` reads are deliberately LEFT OPEN.** `/system-health` is reachable by `it_department` and `QueuedInvoiceFlush.jsx` displays `inv.total` there today; gating it would remove a figure an IT seat sees now, which is a product decision. **Open owner question**, with the placement-agent billing surface, in [`docs/agent/SECURITY_REVIEW_BACKLOG.md`](docs/agent/SECURITY_REVIEW_BACKLOG.md) item 8.

### A placement agent may read billing status, not change money

> **Changed 2026-12-28 (owner decision, migration `20261229004000_placement_agent_convert_and_activate.sql`):** placement agents now convert placed leads and run the activation wizard, so `placement_agent` is back in `can_write_billing_data()` and `BILLING_WRITE_ROLES`, in `can_add_resident_documents()`, and the `resident` INSERT policy uses `can_update_resident_row()`. The Billing tab stays hidden and Transfer / Discharge stay blocked for them. The section below is the history of the 2026-11-28 rule.

> **Added 2026-11-23, re-scoped 2026-11-28 (migration `20261128024500_placement_agent_no_financial_writes.sql`, pending owner approval; draft).** Proof `bash scripts/verify-placement-agent-writes-sql.sh` (throwaway cluster: this migration alone, then - when #1240's migration is present or `MONEY_MIGRATION` is set - both orders against it) and `src/lib/__tests__/placementAgentWrites.test.js`. Live proof: `supabase/tests/placement_agent_writes/04_live_dry_run.sql` (one transaction, always ends in RAISE EXCEPTION).
>
> **Owner decision 2026-11-23:** placement agents should not modify invoices, payments, credit memos, payment allocations, deposit applications, intercompany transfers or other financial transactions merely because they can open a resident.
>
> - **What the migration does: it changes who is in two gate functions and touches no table, policy or grant.** `can_write_billing_data()` loses `placement_agent`; `can_read_billing_data()` (created by `20261123034500` so reads could move on their own) stops delegating to it and carries its **own list, which still includes `placement_agent`**, so every read is unchanged (Pipeline reads `billing_setup_complete` / `status` through it). Live policies that call the write gate (re-read 2026-11-28, after #1240 was applied): `accounting_invoice`, `billing_profile`, `payer_alias` and `invoice_line_item` (insert / update / delete each) and the `billing_audit_log` insert; the read gate is called only by the `billing_profile` and `payer_alias` SELECT policies (`accounting_invoice`'s select policy is `true`, so it is not gated by either function). So a placement agent can no longer insert, change or delete an invoice header, a billing profile, a payer alias or an invoice line, or insert a billing-log row, and keeps every read. `has_finance_access()` is still the first arm, so **a placement agent who also holds the `accounting` department keeps write access by that route.**
> - **Why it no longer covers the money tables.** The first version also rewrote `accounting_payment`, `invoice_line_item`, `collection_case`, `collection_effort` and `intercompany_transfer`. Owner decision 2026-11-28: **draft PR #1240 (`20261128010000_rls_close_money_billing_tables.sql`) owns the tables it covers.** The two files created policies with the same names (`invoice_line_item_{select_authenticated,insert,update,delete}_billing_writer`, `accounting_payment_select_authenticated`), so whichever applied second failed with 42710, and on `collection_case` / `collection_effort` they would have left two competing policy sets that #1240's own self-check rejects. `intercompany_transfer` was removed for a different reason: Batch A (`20261124142100`) had **already closed it on live** with four `*_finance_seat` policies, so the old section would have *widened* it (open SELECT, and writes for `compliance_manager`). This file now creates and drops no policy.
> - **Placement agents do not transfer or discharge residents (owner decision 2026-11-28; live dry run `05_live_dry_run_states_and_rpcs.sql`).** `transfer_resident()` and `discharge_resident()` are SECURITY INVOKER with no gate of their own and write invoices and billing profiles as the caller. With `placement_agent` out of the write gate, as a placement agent: a cross-home transfer of a MasterCare resident **succeeds with no final invoice** (the refusal is swallowed by the function's own EXCEPTION block and returned as `final_invoice.success=false`); a MasterCare discharge **fails with 42501**; a private-pay discharge reports success but **leaves the billing profile `active`** (zero rows updated under row security, no error). An executive director is unchanged. So the controls are hidden for that role only: `canTransferOrDischargeResident()` / `TRANSFER_DISCHARGE_BLOCKED_ROLES` in `permissions.js` (reads the real role, true for every other value including none) gates the Transfer button and sticky-header Transfer, the Discharge button and dialog, the Edit dialog's Discharged / Deceased statuses, and the call inside `TransferDialog`, `ResidentDetail`'s discharge mutation and the Edit dialog's save. `placementAgentTransferDischarge.test.js` runs the matrix over every role and fails if a new client call site of either RPC appears without the gate. **This is a UI control, not a database one:** both RPCs stay executable by any signed-in login, so a direct API call by a placement agent still gets the partial results above; closing that is a gate at the top of each function, its own reviewed PR (`docs/agent/SECURITY_REVIEW_BACKLOG.md` item 10). Still open for placement agents: the Assignments page edits an assignment directly (no RPC), and the Edit dialog still offers Voluntary Left / Evicted / Archived, which write `resident.status` without ending billing.
> - **Order with #1240: moot.** #1240 is merged and applied on live; this file creates no policy, and both apply orders were proved identical on a throwaway cluster. **Ledger:** this file's version, `20261128024500`, is later than the live ledger max (`20261128010000`, read 2026-11-28) and sorts **between** #1235's `20261128023000` and #1242's `20261128131037`. Merge order matters (section 0A rule 3: a pending file older than the newest applied version is refused): **#1236 (`20261128020000`) and #1235 (`20261128023000`) must be applied before this one, or re-stamped**; #1242 and every later stamp sort after it.
> - **Known limit: `has_finance_access()` is still the first arm of `can_write_billing_data()`.** A placement agent who is later given the `accounting` department, an active `finance_access_grant`, or platform role `admin` keeps write access by that route, and the Billing tab (a screen rule keyed on the primary role) would still be hidden from them. **None exists on live today** (read 2026-11-28: both placement agents have only the `placement` department, platform role `user`, no additional roles, no tab grants, and `finance_access_grant` is empty). Removing the seat from the gate does not remove it from finance access; granting a placement agent the accounting department or a finance grant is an access decision, not a bug.
> - **#1240 is applied, so nothing here depends on it any more.** `accounting_payment`, `collection_case`, `collection_effort` and `intercompany_transfer` are gated by `can_use_billing_money_tables()`, not by the two functions in this migration, and a placement agent is already refused writes on them (live dry run 2026-11-28, before and after this change). The invoice-line and billing-log policies are #1240's and call `can_write_billing_data()`, so they follow this change. Reads are not restricted: `accounting_invoice`, `accounting_payment`, `invoice_line_item` and `billing_audit_log` have a select policy of `true`. The Billing tab gate below hides the screen; it is not the database control.
> - **The answer to "does any narrow billing-setup action need placement-agent write access?" is NO.** Measured: `placement_agent` does not reach `/activation/:residentId` or `/pending-activations` at all - only `resident_services_coordinator` runs the activation wizard and `accounting_manager` sees the pending list. Their billing need is a **read**.
> - **Client:** `BILLING_WRITE_ROLES` / `canWriteBillingData()` in `permissions.js` are the SQL twin of the write gate (the drift test fails if the two lists disagree) and **do not decide who sees the Billing tab**. The Billing tab on `/residents/:id` is hidden by `canSeeResidentBillingTab()` / `BILLING_TAB_HIDDEN_ROLES`, a deny-list of exactly `placement_agent` keyed on the **primary** role (`actualFunctionalRole`; it takes one argument, so additional roles and tab grants cannot change the answer): trigger, content, the `?tab=billing` deep link in both the initializer and the sync effect, and the hold-history banner's jump. Every other seat sees what it saw before, including a platform admin with no functional role and anyone who reaches the page through an additional role or a tab grant (`placementAgentWrites.test.js` covers every known role plus those shapes). An earlier version keyed the tab on the write list and said placement agent was the only seat outside it; that was wrong, because those shapes reach the page and are outside the list. The server agrees on identity: its gate reads the real `auth.uid()`.
> - **Not closed here: ungated money RPCs.** `edit_payment_amount`, `claim_invoice_number` (both overloads), `get_billing_rate_history`, `payment_plan_period_status` and `sync_resident_billing_flags` are SECURITY DEFINER, executable by `authenticated` and reference no gate helper (live 2026-11-28; the actor is only stamped: `edit_payment_amount` reads the JWT email claim, `stop_bed_lease_payouts` reads `auth.uid()`; the latter is also the Bed Lease owner decision above). **`anon` can no longer execute any of them** (an earlier version of this note said it could; it was true on 2026-11-23 and was closed since), but any signed-in login, a placement agent included, can still call `edit_payment_amount` and change a payment's amount. Item 9 in [`docs/agent/SECURITY_REVIEW_BACKLOG.md`](docs/agent/SECURITY_REVIEW_BACKLOG.md).

### Guard: a new SECURITY DEFINER function must not be anon-executable

> **Added 2026-11-23 (`scripts/lint-definer-grants.mjs`, one more step in the existing `lint (migration guards)` job).** PostgreSQL grants `EXECUTE` to PUBLIC on every new function and Supabase's `anon` inherits PUBLIC; a SECURITY DEFINER function runs as its owner and bypasses RLS. That default produced two real holes - eleven AI Developer functions (`20261122042112`) and three resident/billing functions (`20261123011500`), one of which (`suggest_billing_rate`) had no authorization check at all and returned a resident's monthly rate and an invoice number to an unauthenticated caller.
>
> - For every `create [or replace] function` in a migration the pull request **adds or modifies**, if it is `security definer` the same file must revoke `public`/`anon` for it. A named revoke and the `execute format('revoke all on function %s from anon', …)` loop both count. Otherwise the job fails and names the function, with the two lines to add.
> - **Trigger functions are skipped** (`returns trigger`): PostgreSQL refuses to call one outside a trigger, so the grant is untidy rather than a hole, and flagging them would have made the guard noise instead of a signal (223 findings became the real number).
> - **Reviewed exceptions:** `.github/public-definer-functions.txt`, one `function_name: why an unauthenticated caller must be able to run it` per line. A reason under 15 characters and a malformed line both fail the guard, so the list cannot become a rubber stamp. It is **empty today** - there is no intentionally public definer function in this schema.
> - Functions already on `main` are **not** failed: that is the measured backlog (`--all` reports 223 definitions without failing), and failing them would block every unrelated pull request.
> - It reads **no database**, needs no credential, adds no workflow and no service - the `lint` job just gained `fetch-depth: 0` so it can see the base commit. Pinned by `src/lib/__tests__/definerGrantGuard.test.js` (10 cases, each running the real script over a throwaway git repo, including the exception file's own validation).

### Functions that decide access end their search_path with pg_temp (SEC-H)

> **Added 2026-12-13 (merged 2026-12-15 after a rolled-back live run of every billing, late-fee, catch-up, invoice-delivery and collections job before and after: identical).** Migration `20261215234000_definer_search_path_pg_temp.sql`, rollback `supabase/rollbacks/20261215234000_rollback_definer_search_path_pg_temp.sql`, doc [`docs/security/SEC_H_DEFINER_SEARCH_PATH.md`](docs/security/SEC_H_DEFINER_SEARCH_PATH.md), proof `bash scripts/verify-definer-search-path-sql.sh` + `bash scripts/mutate-definer-search-path-sql.sh` + the rolled-back live batch in `supabase/tests/definer_search_path/`.
>
> - **The hole (found by the independent reviewer of #1288):** `anon` and `authenticated` hold TEMP on the database (through PUBLIC) and PostgreSQL searches `pg_temp` **first** for a table name unless `pg_temp` is in `search_path`. A signed-in login that creates temp tables named `user_profile` / `functional_assignment` made `can_run_payout()` go false -> true (chain: `can_run_payout` `search_path = public` -> `_has_functional_role` with no path and unqualified tables), and with #1288's policies read all 33 lease payment rows.
> - **The fix:** every SECURITY DEFINER function in `public` (516 on 2026-12-13: 17 with no path, 478 `public`, 13 `public, extensions`, 4 `pg_catalog, public`, 4 empty) gets its old path with `pg_temp` appended **last**, plus 16 named SECURITY INVOKER role helpers. Found by rule when the migration runs. Only `proconfig` changes; bodies, grants, owners and return values are untouched (fingerprinted before/after).
> - **Rule for new code:** a new SECURITY DEFINER function sets `search_path = public, pg_temp` (pg_temp **last**) and schema-qualifies what it reads. A SECURITY INVOKER function used as a policy or role gate does the same. `pg_temp` first, or no `search_path`, reopens the hole. **Not yet enforced by a lint** (it would turn open PRs red); about 209 other INVOKER functions still lack it (follow-up).
> - **TEMP is NOT revoked** from the database: it is held through PUBLIC, so revoking it also takes it from the platform roles, and that cannot be proved safe from here. Decision and evidence in the doc.

### Signed-out callable owner-rights functions: 20 → 11 (batch 3, role helpers)

> **Added 2026-11-28 (migration `20261128023000_definer_revoke_batch3_role_helpers.sql`, pending owner approval; not live until merged).** Batches 1 and 2 left 20 SECURITY DEFINER functions in `public` executable by `anon`/PUBLIC. Batch 3 takes PUBLIC and anon off the **nine yes/no role helpers** (`_has_functional_role`, `_is_accounting_exceptions_leadership`, `can_override_unavailability`, `can_run_payout`, `can_see_task`, `has_finance_access`, `is_exec`, `is_exec_or_home_director`, `kb_category_visible`); `authenticated`, `service_role` and `postgres` keep EXECUTE. Every policy that calls them is `TO authenticated` except `finance_access_grant.fag_admin_only` (PUBLIC), and anon has no table privilege there. `can_override_unavailability()` answered **true** to a signed-out caller (`auth.uid() is null` branch).
>
> - **The other 11 stay signed-out callable on purpose:** `ai_dev_session_*` / `ai_dev_worker_*` check a secret token inside, and `scripts/agent/lib/crmQueue.mjs` / `scripts/agent/ticket-session.mjs` call them with the PUBLIC anon key plus that token. Revoking anon would stop the Claude Code worker/session scripts; whether to move them to another credential is an owner decision.
> - Proof: `supabase/tests/definer_revoke_batch3/` (rolled-back dry run, `PROOF_RESULT.txt`: the committed proof has 16 checks and gave 16 pass, 0 fail on live on 2026-11-29, live fingerprint identical before and after; the 17 in `PROOF_RESULT.txt` is an uncommitted scratch variant). Rollback: `supabase/rollbacks/20261128023000_rollback_definer_revoke_batch3_role_helpers.sql`.
> - After merge verify in live: signed-out-callable owner-rights functions in `public` = 11 (the list above).

### Views that run with their creator's rights (audited 2026-11-28)

> **Added 2026-11-28 (draft; pending owner approval; not live until merged).** Migration `20261128020000_security_definer_views_audit.sql`, rollback `supabase/rollbacks/20261128020000_rollback_security_definer_views_audit.sql`, proof `supabase/tests/security_definer_views/01_rollback_test.sql` (assembled by `assemble.sh`; one batch that ends in RAISE EXCEPTION), twin test `src/lib/__tests__/securityDefinerViewsAudit.test.js`.
>
> A view reads its tables as its OWNER (`postgres`, BYPASSRLS) unless it is `security_invoker`. Ten public views were that way and readable by every signed-in login. **Fixed (four):** `v_delivery_queue` and `legacy_import_drift_check` (no signed-in caller anywhere: now `security_invoker` and `authenticated` loses all privileges; `service_role` / `postgres` keep them; `notify_delivery_queues()` runs as the owner), `accounting_corrections_weekly` (now `security_invoker`, so `audit_log_read_restricted` / `_can_read_audit_log()` decides who sees it), `v_active_resident_holds` (now `security_invoker` plus a gate: `public.can_view_resident_holds()` = the roles that can open `/residents-on-hold` **plus `placement_agent`** (owner decision 2026-11-28: Jose and Mike keep seeing who is on hold; `ROLE_NAV_ACCESS.placement_agent` now lists `/residents-on-hold` too), or `current_user` in `postgres` / `service_role` / `ai_readonly_reader`, which is how `ai-help-assistant` (service client) and `ai-triage-ticket` (`ai_readonly_query`) keep reading it).
>
> **Left alone on purpose (the Supabase linter will keep flagging them):** `billing_profile_operational`, `staff_directory`, `staff_role_assignment_directory` are the deliberate every-seat narrow doors (9 / 31 / 10 non-money columns; pay, payment method and tax id are `has_*` booleans), and `staff_editor`, `staff_role_assignment_editor`, `staff_payroll_adjustment_floor` are already gated INSIDE the view (`can_edit_staff_nonpay()` with `security_barrier` + `check_option`; `can_adjust_staff_pay()`). Making any of them `security_invoker` would send the read to a table whose policy those seats do not pass, and break a screen.
>
> **Keep in sync:** the seven roles in `can_view_resident_holds()` and the roles `canAccess(…, "/residents-on-hold")` lets in (the twin test fails if they drift; `additional_roles` do not count in SQL, like every `batch_c_seat` gate). A NEW view is `security_invoker` unless the PR says why not (§0B rule 3).

### Administrator Overseer: no read and no write on time cards (`timecard`)

> **Added 2026-12-04 (draft; pending owner approval; not live until merged).** Migration `20261204016000_overseer_timecard_lock.sql`, rollback `supabase/rollbacks/20261204016000_rollback_overseer_timecard_lock.sql`, local proof `bash scripts/verify-overseer-timecard-lock-sql.sh` (`supabase/tests/overseer_timecard_lock/LOCAL_PROOF_RESULT.txt`), live rolled-back proof `supabase/tests/overseer_timecard_lock/assemble_proof.sh` (run once on live 2026-12-04 with the owner watching: 21 PASS, 0 FAIL, nothing kept; `PROOF_RESULT.txt`, which also lists the proof's limits), twin test `src/lib/__tests__/overseerTimecardLock.test.js`.
>
> **The finding (read on live 2026-12-04):** `public.timecard` has ONE policy, `authenticated_all` (FOR ALL, true / true), so any signed-in login, an overseer included, read AND wrote all 6,314 time cards (clock times, pay code, pay days, payment link, notes, dispute text, device and IP address). **Owner decision 2026-12-04:** anyone holding a `home_overseer` role row gets NO read and NO write. Every other role is unchanged. **Closing the table to the other roles is a later, separate project** (see `docs/agent/SECURITY_REVIEW_BACKLOG.md`); do not fold it into this.
>
> - **What it is:** ONE restrictive policy, `timecard_overseer_lock FOR ALL TO authenticated USING / WITH CHECK (not (select overseer_lock_applies()))`, the same shape as `accounting_invoice_overseer_lock` and the money-lock policies. No new function, view, table or grant, and the five triggers on `timecard` are untouched. An overseer reads 0 rows; an INSERT is refused (42501); an UPDATE or DELETE matches 0 rows. SECURITY DEFINER functions, triggers and the edge functions that use the service key (`timesheet-portal`, `send-period-recaps`, `send-timesheet-reminders`, `issue-timesheet-links`) run as the table owner or `service_role` and are unaffected.
> - **Fail closed, by the existing function:** `overseer_lock_applies()` is true for ANY login with a `home_overseer` functional_assignment row, active or not, first row or not. On live that is 5 logins (the four pilot overseers and the test login), none of which holds another role (read 2026-12-04). A login that holds a `home_overseer` row AND an executive role would be locked out of time cards too (the owner's 2026-12-03 trade-off, same as every other overseer lock); none exists today.
> - **No screen changes, and why that is safe (code read, not run as an overseer):** no page on her route list reads `timecard` (`overseerTimecardLock.test.js` pins that every timecard-reading page is off her list, and that the view-only scheduling board of #1395 skips its timecard read for her: `timecardsQ` is `enabled: !readOnly`). The two other readers in `schedulingData.js` (`assignmentHasTimecard`, `getShiftSubmissionEvidence`) run only when a shift is removed or swapped, which the board does not offer her, and they already treat an unreadable answer as "not submitted". #1408's Staff tab reads staff and role rows only. The ten functions that run as the CALLER (`get_timecard_overlaps`, `get_missing_pay_rates`, `get_payout_runs`, `get_period_payout_preview`, `pay_period_outstanding_shifts`, `payout_run_mark_paid`, `payout_unsettled_days`, `record_paper_timecards`, `recompute_staggered_breaks`, `generate_disbursement_batch`) are payroll / scheduling tools no overseer screen calls; the proof runs every one of them as every seat, before and after.
> - **Still open for everyone else (not this PR):** any other signed-in login can still read and write every time card, including a caregiver login or a placement agent. Stricter rules per role exist as a pattern on the sibling table `schedule_assignment` (Batch B2: `can_read_all_schedule_rows`, `my_scoped_home_ids`, `can_write_schedule_rows`); `my_scoped_home_ids()` does not include home directors, and a home director currently reads all homes' schedule rows, so the per-role design has an open owner question.

### Administrator Overseer: Tuesday / Wednesday priority-home ranking (Today tab)

> **Added 2026-12-07 (DRAFT; pending owner approval and an independent second review; not live until merged). The switch ships OFF.** Migration `20261207055500_overseer_tuesday_ranking.sql`, rollback `supabase/rollbacks/20261207055500_rollback_overseer_tuesday_ranking.sql`, live rolled-back proof `supabase/tests/overseer_tuesday_ranking/` (`assemble.sh`, `01_live_rolled_back_proof.sql`, `PROOF_RESULT.txt`: 33 PASS, 0 FAIL on 2026-12-07), tests `src/lib/__tests__/overseerTodayRhythm.test.js` and `overseerTodayRhythm.dom.test.jsx`.
>
> - **What it is.** `public.overseer_tuesday_ranking()` (read-only, STABLE, SECURITY DEFINER, 42501 unless `overseer__is_overseer()`, PUBLIC and anon revoked) ranks HER homes for the current Pacific Monday week. The CRM computes it; she cannot reorder it, and the screen has no sort or drag control.
> - **Rules (owner decisions).** An issue is an answer marked `needs_attention` or `not_met` (met and N/A ignored); every flagged answer counts, overlapping items count separately, nothing is merged. Each item's bucket is `health_safety`, `licensing_compliance` or other. Order: health and safety count, then licensing, then other, then LOWEST home number. The top two are Tuesday priority, the rest Wednesday; Tuesday also carries the MAR checks line. MAR results are never read or counted. A home with no SUBMITTED walkthrough this week (her own, non-practice; draft, cancelled and last week's do not count) is not ranked: it is listed first on Tuesday as "Walkthrough still needed - do this first", takes no priority slot, and ranks on the next load once submitted. The section shows all week.
> - **Reuse.** Her homes come from `overseer__my_homes()`; the week from `overseer__week_start()` / `overseer__today()`; the home list matches `overseer_today()` (active main homes with a numeric home number). No second copy of those rules. `walkthrough_submit` and every task function are untouched; no table, trigger, cron job or `app_config` row is created.
> - **Screen and the fallback rule.** `TodayRhythmSection` is an ADDITION above the plain list of her homes on the phone Today tab (`MobileOverseerToday`) and the desktop all-homes Today (`OverseerToday`, only when no single home and not practice). It draws only when `overseer_rule` `page_open.today_rhythm` is `"true"` AND the ranking answered with a well-formed shape (`normalizeRhythm`). The switch off, a missing switch, the rules call failing, a refused or thrown ranking call, a malformed answer and a ranking that has not answered all leave the plain list exactly as it was, and with the switch off the ranking is not even requested. A new walkthrough submission bumps a key so the ranking is read again. **Troy turns the switch on himself:** `update overseer_rule set value = '"true"' where key = 'page_open.today_rhythm'` (check the stored form of the existing `page_open.*` rows first).
> - **Merge order.** The stamp `20261207055500` must sort after every other pending migration: re-read the ledger max and the open PR stamps (#1427 `…043500`, #1431 `…051500` were lower when this was written) right before merging; a pending file older than the newest applied version is refused (section 0A rule 3). After the merge, verify the function exists in live and report it.

### Administrator Overseer: the three nightly time-card detectors are gated

> **Added 2026-12-04 (draft; pending owner approval; not live until merged).** Migration `20261204016500_overseer_timecard_function_gate.sql`, rollback `supabase/rollbacks/20261204016500_rollback_overseer_timecard_function_gate.sql` (generated from the migration by `supabase/tests/overseer_timecard_function_gate/make_rollback.py`, so it cannot drift), local proof `bash scripts/verify-overseer-timecard-function-gate-sql.sh` (26 PASS, 0 FAIL, plus three deliberately wrong migrations that each fail), live rolled-back proof `supabase/tests/overseer_timecard_function_gate/assemble_proof.sh` (run once on live 2026-12-05 with the owner watching: 26 PASS, 0 FAIL, nothing kept; `PROOF_RESULT.txt`, which also states the proof's limits, notably that today's nightly calls write nothing new on live so the write comparison is weak there and is proven in the local model), twin test `src/lib/__tests__/overseerTimecardFunctionGate.test.js`.
>
> **The finding (read on live 2026-12-04, after the `timecard` lock of `20261204016000` merged):** `check_mismatched_timesheet_links(boolean)`, `check_missing_timesheet_links()` and `check_pay_period_coverage()` are SECURITY DEFINER with no role test, so row security does not apply inside them and any signed-in login could call them. An overseer got 12 rows from the first call (time card ids, status, paid flag, worker names); all three read `timecard`; all three also WRITE (`system_alert`, and `timesheet_link_dispatch` for the second, i.e. queued caregiver sends). **Owner decision 2026-12-04:** an overseer gets nothing from them; everyone else is unchanged.
>
> - **What it is:** one guard block at the top of each body (`if (select public.overseer_lock_applies()) then ...`, the existing lock predicate, no new helper), and nothing else changes. The rest of each body is live's, byte for byte: the proof checks that body-minus-guard has the md5 read from live (`2cf3eeaf…` / `8646f3f0…` / `8ce0991b…`). `check_mismatched_timesheet_links`: a dry run returns no rows and `p_dry_run => false` is refused (42501), exactly like the already-gated `check_unbacked_paid_timecards`. The other two always write, so an overseer is refused (42501), like `record_contractor_payment`. Grants, owner, search_path and comments are untouched (CREATE OR REPLACE keeps them; the three `revoke ... from public, anon` lines are no-ops on live and exist for the definer-grants lint).
> - **Who calls these (read 2026-12-04):** no screen, no edge function and no other SQL function. Only three pg_cron jobs, as `postgres` with no login (`auth.uid()` is null, so the lock reads false and they pass straight through): `check-pay-period-coverage-daily` (15:20 UTC), `check-mismatched-timesheet-links` (15:32, `(false)`), `check-missing-timesheet-links` (15:40). **`check-pay-period-coverage-daily` (jobid 11) exists only on live**, not in any committed migration; `docs/agent/context/db-baseline.json` is its committed record.
> - **Found, NOT changed (report only):** `ensure_pay_periods(integer)` has no gate and any signed-in login, an overseer included, can call it; it inserts `pay_period` rows and returns counts only (an overseer's call added 0 on 2026-12-04). `timecard_board_block_message(staff, home, date)` and `timecard_board_match(...)` are definer, callable by any signed-in login, read `schedule_assignment` / `staff` and return text naming who is scheduled at any home on a date; no time card value. `can_read_pay_period_dates()`, `can_see_staff_email_bounce()` and `my_scoped_home_ids()` are yes/no or id helpers (all false / empty for an overseer). `payout_run_discard` IS gated (`assert_payout_run_access()` -> `can_run_payout()`; an overseer gets 42501). A SECURITY INVOKER function that reads `timecard` is already covered by the table lock.
> - **Order (owner decision 2026-12-04):** stamped `20261204016500`, so it merges right after the time card lock (`…016000`, #1413) and BEFORE the files stamped `…017000` and `…018000`. A pending file older than the newest applied version is refused (§0A rule 3), so re-read the ledger max right before merging (it was `20261204016000` when this was written).
> - **Keep in sync:** nothing to mirror; the guard text lives in the migration and the proof extracts it from there.

### Approval requests: the database alerts the executives (draft)

> **Added 2026-12-12 (draft; pending owner approval; not live until merged and the migration is applied).** Migration `20261212190000_approval_request_notify_executives.sql` (re-stamp at merge), rollback `supabase/rollbacks/20261212190000_rollback_approval_request_notify_executives.sql`, live rolled-back proof `supabase/tests/approval_notify_executives/` (`assemble.sh`, `counts.sql`), tests `src/lib/__tests__/approvalNotifyExecutives.test.js`.
>
> **The defect.** The Tasks page worked out "who are the executives" from `functional_assignment`, which an Administrator Overseer cannot read (`functional_assignment_overseer_home_lock`), so her screen found none, wrote no alert and showed the red toast "Approval request saved - nobody notified". Live, 2026-12-12: 19 approval requests ever, 2 with no `task_approval_requested` alert, both raised by the overseer login on Dec 9 (a $0.01 test and the $2,000 PET-scan loan, approved Dec 10 with no executive ever alerted).
>
> - **`public.task_approval_notify_executives(p_task_id)`** (SECURITY DEFINER, `search_path = public, pg_temp`, PUBLIC and anon revoked, `authenticated` only) writes the same `system_alert` rows the screen wrote (type, per-recipient `context_key`, title, description, link), idempotent on the open key. Recipients are the SAME rule as `approvalRecipients` / `execApprovers`: a valid named approver (active `executive_director` or `home_director`), otherwise every active `executive_director`, never the requester. **`app_manager` is still not in the routing tier and nobody's right to approve changed.**
> - **It answers only for the request's own requester**, a pending `approval_request` under 30 minutes old, never an extension-request approval (those have their own notifier). Every other case gets one 42501, so it cannot be used to probe tasks. It returns **ids and counts only**, never an email, name or role. It writes only `system_alert`, sends no email and creates no task. **Nothing was backfilled.**
> - **Screen:** `Tasks.jsx` calls it right after the request saves (`src/lib/approvalNotifyApi.js`), emails only the people it newly alerted (same email as before), and falls back to the screen's own list only if the call fails. The toast comes from `approvalNotifyOutcome()` in `taskApprovals.js` and says the alert did NOT go out when it did not. The old text blamed a missing `executive_director` OR `app_manager` role, which was wrong twice over.

### Administrator Overseer: dated cover for an out overseer

> **Added 2026-12-12 (draft; pending owner approval and a separate reviewer; not live until merged).** Migration `20261212191000_overseer_cover.sql`, rollback `supabase/rollbacks/20261212191000_rollback_overseer_cover.sql`, doc [`docs/OVERSEER_COVER.md`](docs/OVERSEER_COVER.md), proofs `bash scripts/verify-overseer-cover-sql.sh --mutants` (136 checks, 21 mutants) and the rolled-back live batch from `supabase/tests/overseer_cover/assemble_live.sh` (72 PASS, 0 FAIL on 2026-12-12), pin test `overseerCover.test.js`.
>
> - Table `overseer_cover` (RLS on, select only) written only by `overseer_cover_set` / `overseer_cover_end` (`is_exec()` only, dry run by default, window at most 30 days, end date required). A covering **overseer** works the out overseer's homes through `overseer__work_homes()` (= `overseer__my_homes()` + today's cover homes); five functions now ask it. A covering Team Lead / Home Director / executive gets the out overseer's **tasks only**, through the existing `user_coverage` row the setter writes in the same transaction. Expiry is a Pacific date test on every call; no cron, no `home_overseer` role row, no `user_facility_access` write.
> - **Not changed:** `overseer__is_overseer()`, `overseer__my_homes()`, `overseer_lock_applies()`, `medication_access_level()`, `can_see_task()`, and every task maker (the out overseer's reminders stay with her). Limits and the list of what was not tested: the doc.

### Administrator Overseer: task Delete is limited to tasks she made herself

> **Added 2026-12-07 (draft; pending owner approval; not live until merged).** Migration `20261207011500_overseer_task_delete_rule.sql`, rollback `supabase/rollbacks/20261207011500_rollback_overseer_task_delete_rule.sql`, proof `runuser -u postgres -- bash scripts/verify-overseer-task-delete-sql.sh` (throwaway PG16 cluster: baseline before the migration, migration applied twice, rollback re-compared, 85 + 24 checks; four deliberately broken migrations each fail it), client rule `src/lib/overseerTaskDelete.js`, test `src/lib/__tests__/overseerTaskDelete.test.js` (reads the migration text).
>
> **Rule (owner, 2026-12-07).** A login that `overseer_lock_applies()` flags may delete a task only if she created it (stamp = her id AND `assigned_by` = her) AND it is a plain hand-made task (`task_type` null/`task`, `source = 'manual'`, no source entity) AND either (1) it is assigned to her, at any time and status, or (2) it is assigned to someone else and still untouched: status `pending`; `submitted_at`, `first_submitted_at`, `reviewed_at`, `closed_at` all null; `rework_count` 0; no comment from anyone but her. Acknowledgement, reassignment and snooze do NOT count as touched. She never deletes system-made tasks (walkthrough_item, mar_check_item, past_due_timesheets, approval_request, make-up, recurring, ...) or tasks someone else assigned. Everyone else keeps today's `task_delete` behaviour exactly (the legal / permit / licensing branches are untouched; the `ELSE` branch gains one overseer arm).
> - **Why a stamp.** `assigned_by` and `source` cannot tell a person from a system writer (browsers insert approval_request / timecard_reject rows directly). New column `task.created_by_user_id` is set by BEFORE INSERT trigger `task_stamp_created_by()` from the database identity: the caller is `authenticated`, `auth.uid()` is set, `assigned_by = auth.uid()`, and the insert is a direct one (no enclosing function frame, so SECURITY INVOKER helpers such as `confirm_possible_correction`, SECURITY DEFINER functions, the service role and pg_cron are never stamped). The client value is overwritten. It is the creator's uid, not a flag, so re-pointing `assigned_by` does not transfer deletability. **Immutable:** `task_created_by_immutable()` refuses (42501) any change except by `postgres` / `service_role` / `supabase_admin`.
> - **Existing rows get no stamp** (1,139 live tasks on 2026-12-07, all unstamped), so an overseer cannot delete any task that exists today; only tasks she creates after the merge qualify.
> - **Insert policy not touched.** The live `task_insert` policy does not constrain `assigned_by`, so a login can still insert a task naming anyone as `assigned_by`; such a row is simply not stamped (stamp needs `assigned_by = auth.uid()`). Loosening or tightening it is a separate decision.
> - **The rule cannot be edited around.** `task_update` is open to every party of a task (`can_see_task`, `WITH CHECK true`), so the assigner could otherwise UPDATE a task she made into deletability (re-point `assigned_to` at herself, null `submitted_at` / `first_submitted_at` / `reviewed_at` / `closed_at`, lower `rework_count`, re-label `task_type` / `source` / `source_entity_*`) and then delete it. BEFORE UPDATE trigger `task_overseer_delete_state_guard()` refuses exactly those edits (42501) when the caller is overseer-locked, acts as `authenticated`, and is the stamped creator of that row; `task_comment_overseer_author_guard()` refuses an overseer changing a comment's `author_id` / `task_id`. Found by the independent review; the `task_update` policy itself is unchanged, ordinary edits (title, handing an untouched task to someone else, submitting her own task) still work. Found, NOT changed: `Tasks.jsx` resolves a task's alerts before calling `Task.delete`, so a delete the database refuses (0 rows, no error) leaves the alerts resolved; the button is hidden in those cases.
> - **`task_comment`:** a restrictive DELETE policy stops an overseer deleting comments under any task she may not delete. **`task_event` is deliberately left to PR #1422** (append-only table, still open when this was written); this migration neither duplicates nor conflicts with it. Until #1422 lands, an overseer can still delete `task_event` rows directly.
> - **Client:** Delete shows for her only where `canOverseerDeleteTask()` agrees (hidden while comments load); `canDeleteTask()` (executive_director / app_manager) is unchanged. The database decides; the button is a convenience. Money, payer and billing objects are not touched.

### Administrator Overseer portal: the lock fails closed

> **Added 2026-12-03 (pending owner approval; not live until merged).** Migration `20261203155500_overseer_lock_fail_closed.sql` (the 7th overseer file; rollback `supabase/rollbacks/20261203155500_rollback_overseer_lock_fail_closed.sql`). `public.overseer_lock_applies()`, which every restrictive overseer policy and `billing_profile_operational` call, is true when the login has **any** `functional_assignment` row whose role is `home_overseer`, active or not, in any order. Before it, an inactive overseer or one with an older second role row was not locked and could read every resident and invoice.
>
> - **Trade-off (owner decision, Troy, 2026-12-03):** anyone holding any `home_overseer` row is locked, even an executive or administrator.
> - **Option 2 (owner decision 2026-12-03):** `overseer__my_homes()` / `overseer__home_ok()` are unchanged, so a locked inactive or mixed-role overseer reads no resident and no invoice, but still reads HER OWN homes' rooms, beds, `facility`, `care_home` and `facility_document` rows, and nothing outside them. Deactivating a login does not remove its `user_facility_access` rows.
> - Proof: `supabase/tests/overseer_portal/assemble_lock_fail_closed_proof.sh` (one rolled-back batch; checks generated by `lock_fail_closed_checks.py` into `10a` / `10b`).

### Administrator Overseer: the staff directory shows her only her homes' people

> **Added 2026-12-04 (draft; pending owner approval; not live until merged).** Migration `20261204014000_overseer_staff_directory_scope.sql`, rollback `supabase/rollbacks/20261204014000_rollback_overseer_staff_directory_scope.sql`, live rolled-back proof `supabase/tests/overseer_staff_view/` (`PROOF_RESULT.txt`: 44 PASS / 0 FAIL), twin test `src/lib/__tests__/overseerStaffView.test.js`, screen test `overseerStaffTab.dom.test.jsx`.
>
> Owner rule (2026-12-03/04): on the overseer's Staff tab she sees name, phone and email (plus role and status) for the staff associated with HER homes, and nobody else's; pay and every other column stay hidden; view only. Before this, `staff_directory` returned all 178 staff rows and 31 columns, and `staff_role_assignment_directory` all 202 role rows, to any signed-in login (both are owner-rights views, so row security on `staff` never applied).
>
> - **What changed: two existing views (`CREATE OR REPLACE`, same columns, order, types, owner, grants, no `security_invoker`) and one wrapper function.** For a login that `overseer_lock_applies()` flags (any `home_overseer` row, fail closed) the views return only: staff **assigned to one of her homes**, OR holding an **active role row** at one, OR on a **shift at one of her homes in the current pay period** (owner chose the third rule 2026-12-04 so the view-only scheduling board in #1395 keeps every caregiver's name). Her columns: `id, first_name, last_name, role, status, aka_names, contact_email, contact_phone`, and `assigned_facility_id` only when it is one of her homes. All other columns are NULL for her (photo, notes, old ids, timestamps, PTO, e-sign date, tax-ID type, do-not-rehire, bounce fields, and the three yes/no pay flags). The role view gives her only ACTIVE rows at her own homes, without old id, timestamps or the pay flag. **Every other login is unchanged**: the `case` takes its old branch for every row and column (the proof compares a checksum of every value for ten seats, before and after).
> - **Her homes come from the one central function `overseer__my_homes()`**, reached through `public.overseer_schedule_homes()`. A view that is not `security_invoker` still calls its functions as the signed-in user, and `overseer__my_homes()` / `overseer__is_overseer()` are deliberately not executable by signed-in users (the first proof run failed with 42501). `overseer_schedule_homes()` is the wrapper PR #1395 adds; this migration carries the byte-identical definition (`create or replace`), so the two PRs merge in either order and only one function exists. `overseerStaffView.test.js` compares the two once both are on `main`. The rollback does not drop it.
> - **The 7-day grace for a home she was moved off is built (2026-12-15, migration `20261215070000_overseer_home_grace.sql`).** A deleted `user_facility_access` row is logged in `user_facility_access_removal` (trigger; RLS on, no client grant), and `overseer__my_homes()` = `overseer__current_homes()` (today's rule) plus homes removed from her in the last 7 days, so these views and every overseer policy inherit it. The five functions that hand out duties (`overseer__duty_homes`, `appointment_task_overseer`, `generate_past_due_timesheet_tasks`, `birthday_heads_up_homes`, `overseer_tuesday_ranking`) use `overseer__current_homes()`, so a grace home gives her no new reminders or tasks and does not make a home look like it has two overseers.
> - **The pay period is written inline**, not via `get_pay_period()`: that function is SECURITY INVOKER and reads `pay_cycle_setting`, which an overseer cannot read until #1395's policy lands, so it returned her an empty period and the third rule silently matched nobody (second proof run: 9 FAIL). The proof checks the inline formula equals `get_pay_period()` for 121 dates.
> - **Screen:** `StaffTab` is read-only for her (no Add Staff, no stat tiles, no photo, no flags, rows open nothing) and lists staff assigned to the home or holding an active role row there; the Staff tab is on her allow-list (`OVERSEER_EXISTING_TAB_IDS`). Floaters who are only on a shift appear on the scheduling board, not on a home's Staff tab. Other roles' `StaffTab` is byte-for-byte the old code path (note: it reads `email` / `phone`, which are not staff columns, so it shows no contact details; left as is on purpose).
> - **Cost:** the directory read takes about 8 ms longer for every seat (6 → 14 ms for 178 rows, measured on live in the proof) because each masked column asks the lock once.
> - **Not closed here (read as the overseer on live, 2026-12-04):** `timecard` (6,314 rows, `staff_id`, hours, `pay_code`, `pay_days`, `contractor_payment_id`) has one policy `authenticated_all` (true) for ALL commands, so any signed-in login reads AND writes every timecard; `user_profile` (25 logins: email, names, inbox address, e-mail signature, PIN hash / attempt columns, all null PIN hashes today) and `user_facility_access` (105 rows: who belongs to which home, by email) are readable by every signed-in login; `communication_contact` (11 rows) too. None of these is changed by this migration; each is its own owner decision.

### Duplicate person check (leads + residents)

> **Added 2026-10-29.** Migration `20261029132630_duplicate_person_check.sql`. `public.find_possible_duplicate_people(first, last, dob, exclude_kind, exclude_id)` searches residents (any status, not soft-deleted; home via Assignment → Bed → Room → Facility) and open leads (not `placed` / `closed_lost`, not converted). Names are normalized (trim, spaces, case, accents, punctuation); the FIRST first-name token and every last-name part (split on spaces/hyphens, particles like de/la/van dropped) are compared. **strong** = both DOBs present and (exact DOB and (first token or any last part matches exactly / by dmetaphone) or score ≥ 0.75); DOB blank on either side: name score ≥ 0.85. Non-strong rows ≥ 0.55 are warnings only. `find_possible_duplicate_residents` and `trg_flag_duplicate_resident` are unchanged.
>
> - **Enforced in the database:** BEFORE INSERT trigger `guard_duplicate_person()` on `lead` and `resident` refuses a strong match (`check_violation`, hint `duplicate_person`) unless `duplicate_override_reason` is set. With a reason it stamps `duplicate_override_matches` / `_by` / `_at` itself and writes one Administrative note (`resident_note` for residents; appended to `lead.notes` for leads, which have no note table). A reason with no strong match is cleared.
> - `resident.source_lead_id` = the lead a resident was converted from; the guard ignores that lead, so ConvertToResidentDialog is not stopped by its own lead. The unused live RPC `convert_to_resident()` does not set it, so it would be stopped by its own open lead.
> - **Import hatch:** `set app.suppress_duplicate_check = 'on'` (or 1/true/yes) skips the check, like `app.suppress_discharge_task`.
> - **Client:** `src/lib/duplicateCheck.js`, `src/hooks/useDuplicatePersonCheck.js`, `src/components/duplicates/DuplicatePersonStop.jsx`, used by all four create paths (LeadFormDialog new, ConvertToResidentDialog, ResidentEditDialog create, Residents quick-add). The check runs debounced once first/last/DOB are filled and again on Save; a failed lookup never blocks (the trigger still does). Proofs: `scripts/verify-duplicate-person-check-sql.sh`.
> - Only INSERT is checked. Renaming an existing record into a duplicate is not.

### Room type changes (Vacancy Tracker)

> **Added 2026-10-12.** The Vacancy Tracker shows each room's type in plain words (Male room / Female room / Private room; amber "Type not set" for NULL) and a red **Mismatch** flag when a current resident (active assignment → bed → room) contradicts it — a recorded female in `shared_male` or male in `shared_female`. Private, blank sex and `other` never mismatch. The flag is derived live, never stored.
>
> **Change type** writes only through `public.set_room_type(room_id, new_type, reason, acknowledge_mismatch)`, gated by `public.can_change_room_type()` (primary functional role `resident_services_coordinator`, `executive_director`, `app_manager` or `office_manager`; additional_roles do not count; refusal = 42501). It sets only `private` / `shared_male` / `shared_female`, requires a reason, requires `acknowledge_mismatch` when the new type contradicts a current resident, and writes one `audit_log` row. Client twin: `canChangeRoomType()` / `ROOM_TYPE_CHANGE_ROLES`; `roomTypeChange.test.js` checks the lists match. **Known gap:** `room`'s RLS policy `authenticated_all` still lets any signed-in login write `room` directly (FacilityDetail's room form uses it); not tightened pending the owner's decision.

### Staff document renewal dates (CPR/First Aid)

> **Added 2026-10-16 (PR 1 of 2).** `care_home_file.expiration_date` (nullable `date`) is the renewal date of one uploaded card. The staff profile's Documents card shows a **Renewal Date** box on the CPR/First Aid tab only (`RENEWAL_DATE_TABS` in `src/components/workforce/StaffDocumentsTab.jsx`): optional in the upload step, and editable on each file row (saves on blur; clearing it saves NULL). The box stays hidden until a probe select confirms the column exists. Existing cards were left NULL on purpose; dates are typed in by hand, never read from the PDFs.
>
> - **Known open item (owner-confirmed, 2026-10-16):** `care_home_file`'s only RLS policy is `authenticated_all` (true/true), so **any signed-in user can set or clear a renewal date** (and edit or delete any staff document row). Kept as-is by decision; tightening it needs an explicit owner call.
> - **Reminders (added 2026-10-16, PR 2).** `public.sync_cpr_renewal_alerts()` (helper `public.cpr_renewal_due(date)`, both EXECUTE-revoked from public/anon/authenticated) runs inside the existing 7am `refresh_compliance_alerts()` job — no new scheduled job. For each **active** staff member's **current** CPR/First Aid card (latest renewal date; an older card never fires, so a newer card stops the old one's reminders and it gets no expired alert) it raises the **current stage only**: `cpr_renewal_30` (16–30 days), `cpr_renewal_15` (8–15), `cpr_renewal_7` (0–7), `cpr_renewal_expired` (from the day after the date). A blank date never fires. Dates are Pacific.
>   - **One alert per active `compliance_manager` login** (primary role), each with `assigned_to_user_id` set and `assigned_role` NULL / `notify_roles` empty, so each person sees only their own copy in the Alert Center (`alertVisibility.js`). `context_key = 'cpr_renewal:<file>:<stage>:<user>'` is never raised twice, open or resolved. An open reminder that no longer applies (next stage fired, newer card, date changed/cleared, card removed, staff inactive, login no longer a compliance manager) is resolved, and its task is cancelled **in the same 7am step** by a CPR-only UPDATE (both the alert and the task must be one of the four stage types; it never touches another task type).
>   - `promote_alerts_to_tasks()` turns each into that login's task: **an alert with `assigned_to_user_id` becomes that login's task** when the login is active (otherwise the role path runs as before; the two original types never set it). Due date = the renewal date for 30/15/7, today for expired. `send-alert-task-emails` then mails each assignee their usual one-per-person digest (no change to it).
>   - `refresh_compliance_alerts()` was created in live outside any migration; PR 2 (`…_cpr_renewal_alerts.sql`) is its first committed copy (live text byte for byte + the one guarded call).
  - **Failure guard.** The CPR call is wrapped in its own exception block, so a CPR failure undoes only the CPR work: the other 8 calls keep their rows (their own failures still roll back the whole run, as before). The run's result line then ends `cpr_renewal: FAILED <error>`, and `public.cpr_renewal_job_failed_alert(text)` raises one open `system_alert` (`compliance` / `cpr_renewal_job_failed`, critical, `assigned_role` + `notify_roles` = `executive_director`). Fixed `context_key 'cpr_renewal_job_failed'` = at most one open failure alert: a repeat failure updates it; after someone resolves it, the next failure opens a new one. It is not promoted to a task and not emailed.

### Audit / stamp attribution (`effective_actor_uuid`)

> **Added 2026-11-10.** `public.effective_actor_uuid(p_uid default null)` maps Troy Johnson's user id to Nina Johnson's (Executive Director seat) and passes every other id, and NULL (system), through unchanged. Attribution code must call it instead of a raw `auth.uid()`: `record_audit_event`, `payout_run_discard`, `record_face_sheet_access`, `set_room_type`, `log_schedule_timecard_change`, `admin_reset_sensitive_doc_pin`, `vendor_1099_auto_flag`, `extend_timesheet_links`, `lead_tentative_hold_audit`, `sync_ach_enrollment_to_task`, `legal_stamp_actor`, `legal_case_set_strategy` (migration `20261110013500_audit_attribution_via_effective_actor.sql`). **Authorization checks keep the real `auth.uid()`** (`is_exec()`, `is_legal_exec()`, ...). New audit/stamp code: use the mapping for "who", the real id for "may they".
>
> - `audit_log` is append-only (`audit_log_block_mutation`): rows written before this stay as written. Only future rows change.
> - `start_impersonation` writes `actor_email` by design and is left alone: impersonation must record the real actor.
> - Not routable in the database: `pni_transaction_void_or_delete` (actor = its `p_actor_email` argument) and `log_unavailability_override` (actor = `NEW.unavailability_override_by`, written by the client). Both would need the caller to pass the mapped id/email.
> - `pay_period_lock_sweep` is a pure system actor; nothing to map.

### Administrator Overseer: add a resident SSN, see the last four only

> **Added 2026-12-31 (TKT-01083, owner answers 2026-12-16).** Migration `20270103060500_overseer_add_resident_ssn.sql`. `overseer_add_resident_ssn(policy, ssn)` lets an overseer save an SSN on an insurance policy that has none, for a resident in her homes (`overseer_can_access_resident()`), and returns the last four only. She sees "●●●-●●-1234" on her Insurance tab; there is no PIN, no reveal and no edit for her, and `_can_access_ssn()` / `reveal_ssn` are unchanged. Every save writes one `ssn_access_log` row (`overseer_add`). Never add `home_overseer` to `_can_access_ssn()` for this.

### Team Leads and Home Directors: SSNs, SS Card, Cheema and staff W-9 yes; bank / card documents no

> **Owner decision 2026-12-11 (draft PR; not live until merged and the migration is applied). Replaces the earlier "no PIN-locked documents at all" rule of #1454.** Team Leads (primary functional role `compliance_manager`) can reveal / edit SSNs, set their own 6-digit PIN, and now also open the documents that carry an SSN: **SS Card scans, Cheema packets and staff W-9**, with the one PIN. They **cannot** open documents that carry bank or card numbers: the resident **ACH / Credit Card form** and the staff **ACH Info** file. Migration `20261211130500_team_lead_ssn_documents.sql`, proof `supabase/tests/team_lead_ssn_documents/` (`assemble.sh` builds the rolled-back batches; `PROOF_RESULT.txt`), pinned by `teamLeadDocTypes.test.js`, `pinDocsOnlyFlag*.test.js`, `ssnTeamLeadAccess.test.js`.
>
> **Home Directors have exactly the same access (owner decision 2026-12-11, draft PR; not live until merged and the migration is applied):** the Home Director is the Team Leads' boss, **so she gets at least what they get**. Primary functional role `home_director` (legacy `care_home_director` is normalized to it at auth time): reveal / edit SSNs, set her own 6-digit PIN, and open **SS Card, Cheema packet and staff W-9** with it. **Still locked for her, exactly as for a Team Lead: the resident ACH / Credit Card form and the staff ACH Info file.** Migration `20261211133000_can_access_ssn_add_home_director.sql` — **one role string added to `_can_access_ssn()`, nothing else in the database** — proof `supabase/tests/home_director_ssn_documents/` (`assemble.sh`, `PROOF_RESULT.txt`: 15 seats x 6 probes measured before and after on live, all three batches rolled back, nothing persisted), pinned by `ssnTeamLeadAccess.test.js`.
>
> - **Notes were ALREADY hers and are not changed by that PR.** `home_director: ALL_NOTE_TYPES` has been in `NOTE_TYPE_MATRIX` (`src/lib/permissions.js`) all along, so she views and adds all five resident note types (care, billing_general, billing_collections, administrative, internal) today; `permissions.notes.test.js` pins it. **Note DELETE rights are unchanged by that PR** (and were tightened separately, see "Resident notes: who may delete / restore" below). A Home Director still cannot delete someone else's note.
> - **Nobody else moved:** placement agents, `home_admin`, Administrator Overseers (`home_overseer`), caregivers and every other role are refused exactly as before — measured per seat, before and after, in the proof above.
>
> - **UPDATE 2026-12-17 (owner decision): Team Leads and Home Directors MAY now open the resident ACH / Credit Card form and the staff ACH Info file, behind the one PIN** (supersedes every "stay locked" line in this section). Migration `20261217030000_team_lead_home_director_ach_forms.sql`: `can_open_pin_locked_doc()` adds `ach` and `ach_cc_form` to the SSN-seat list, and `verify_sensitive_doc_pin()` treats a resident upload (no document id yet) as `ach_cc_form`. `_can_access_sensitive_docs()` is STILL not widened and must not gain these roles; placement agents, overseers, home admins and caregivers are unchanged. JS twin `TEAM_LEAD_DOC_TYPES`; proof `supabase/tests/team_lead_ach_forms/`. Same day, owner decision: facility license PINs and portal logins showing to Team Leads and Home Directors through the SSN/PIN gate is intended; no change.
> - **Two gates, never merged.** `public._can_access_sensitive_docs()` stays "all PIN-locked documents" (admin, executive_director, office_manager, accounting_manager, resident_services_coordinator, app_manager, it_department) and **must never gain `compliance_manager` or `home_director`** — it is the one thing keeping the ACH / Credit Card forms and the staff ACH files shut for them. `public._can_access_ssn()` (those seats + `compliance_manager` + `home_director`) gates SSNs and setting the PIN. **To give another role this access, add one role string to `_can_access_ssn()` and the same string to `canAccessSSN()` in `permissions.js` — nothing else.** Every function behind these surfaces reads one of the two gates and carries no role list of its own (verified on live 2026-12-11), and the screens read the server's flags, not role names: `canOpenLockedDocs` / `canOpenLockedDocType` in `src/lib/pinPolicy.js`, `SensitiveDocLink`, `PinLockedDocActions` and `StaffDocumentsTab` (which uses the `doc_types` the server returns), while `SSNField`, `InsuranceTab`, `CaregiverDetailPanel` and `UserProfileModal` all call `canAccessSSN()`. `ssnTeamLeadAccess.test.js` reads the NEWEST migration that redefines `_can_access_ssn()` and fails if the JS and SQL lists drift.
> - **Type-aware rule: `public.can_open_pin_locked_doc(p_doc_type text)`** = `_can_access_sensitive_docs()` OR (`_can_access_ssn()` AND type in `social_security_card`, `cheema_packet`, `w9`). A NULL or unknown type fails closed. `verify_sensitive_doc_pin` (signature unchanged) looks the type up **from the document row id** (`staff_sensitive_document.doc_type`, else `resident_document.document_type`), so a caller cannot assert a type; a resident upload with no id resolves to no type, so Team Leads are refused for `ach_cc_form`. `staff_sensitive_docs_list` returns W-9 rows only to a Team Lead and adds `doc_types` (the tabs the caller may use). The list in SQL, `TEAM_LEAD_DOC_TYPES` in `src/lib/pinPolicy.js` and the edge function agree (test fails on drift). **Change all three together.**
> - **Screens:** `canOpenLockedDocType(status, docType)` (`pinPolicy.js`): a document-gate seat opens anything; a Team Lead only the three types. `SensitiveDocLink` (Cheema / SS Card), `PinLockedDocActions` (new `docType` prop; resident default `ach_cc_form`) and `StaffDocumentsTab` / `StaffLockedDocs` (ACH tab disabled for a Team Lead, no PIN box that then refuses). `sensitive_doc_pin_status()` is unchanged (`can_access`, `can_access_docs`).
> - **Edge function `sensitive-doc-access`** (declared in `config.toml`, `verify_jwt = true`, so a merge deploys it) asks `can_open_pin_locked_doc` per type for staff view / upload / delete; the resident branch is unchanged (ACH / Credit Card form stays docs-gate only). **Deploy-order safe:** if the RPC does not exist yet it falls back to the old docs-only flag (`can_access_docs`, else `can_access`), so a Team Lead is refused, never let through, in either order.
> - **Not changed on purpose:** `verify_ssn_pin` (gate `_can_access_ssn()`; it only checks the PIN and logs, hands out no file). The 6-digit rule, weak-PIN block, 5 wrong tries = 15 minute shared lock and logging. Note rules (Team Leads view and add all note types; delete only `executive_director` / `app_manager`).
> - **Cheema / SS Card files are locked in storage, in place (2026-12-15, migration `20261216003000_ssn_documents_storage_lock.sql`).** Before it the PIN was only a screen rule for those two types (any signed-in login could fetch the file from `resident-documents`). Owner rule: no document may ever be lost, so **nothing was moved, copied or deleted**: `public.resident_locked_object` lists the objects (backfilled from the 11 live rows, then kept by a trigger), a RESTRICTIVE storage policy `resident_documents_ssn_object_lock` refuses them to every signed-in login, and `sensitive-doc-access` opens them (view only) after the PIN with a 60-second signed link. `_guard_ssn_resident_document` refuses a direct retype / repoint of such a row. The earlier "copy to the locked bucket" plan (`docs/runbooks/sensitive-doc-move-stage1.md`, `scripts/ops/stage1-copy-sensitive-docs.mjs`) is superseded and must not be run. Proof: `supabase/tests/ssn_documents_storage_lock/PROOF_RESULT.txt`.

### Resident notes: who may delete / restore, and no direct DELETE

> **Owner decision 2026-12-11 (restating 2026-10-20); draft PR, not live until merged and the migration is applied.** Migration `20261211140500_notes_delete_gate_and_close_delete_policy.sql`, rule list `NOTE_DELETE_RESTORE_OVERRIDE_ROLES` in `src/lib/notesAccess.js` (pinned against the migration text by `notesAccess.test.js`), doc [`docs/RESIDENT_NOTES.md`](docs/RESIDENT_NOTES.md).
>
> - **Delete / restore of OTHER people's notes: `app_manager`, `executive_director` and platform `admin` only.** Accounting Manager is **removed** (it had been added by PR #296). The author may still delete their own note within **1 hour** and restore their own note at any time. `note_soft_delete` / `note_restore` and `canSoftDeleteNote` / `canRestoreNote` carry the same three-role list.
> - **Edit (owner decision 2026-12-12, migration `20261212052500_note_edit_remove_accounting_manager.sql`):** `note_edit` / `canEditNote` no longer allow `accounting_manager` either; the override list is the same three roles as delete / restore, and the author may still edit their own note for 24 hours. **Known gap:** `resident_note_update_authenticated` is `USING true / WITH CHECK true` with no triggers, so a direct API UPDATE can still change another person's note body with no edit trail (see `docs/RESIDENT_NOTES.md`).
> - **Nobody has a permanent delete.** `resident_note`, `care_note` and `note_follow_up` each had one `authenticated_all` FOR ALL policy (true / true), so any signed-in login could `DELETE` rows through the API and skip every rule above. Now each has separate SELECT / INSERT / UPDATE policies (same predicates, `true` for `authenticated`) and **no DELETE policy**: a direct delete matches zero rows. The two restrictive overseer policies on `resident_note` are untouched. Do not add a DELETE policy; soft delete (`deleted_at`) and `note_restore` are the whole lifecycle.
> - **The functions read `user_profile.role` (platform role), not the functional role.** On live (read 2026-12-11) the only platform `admin` logins are the four App Manager / Executive Director seats, so the lists agree today. `accounting_manager` can never match `user_profile.role` on live (platform roles there are only `admin`, `staff`, `user`), so the Accounting Manager's buttons were already refused by the database before this change; this makes the screen agree.
> - **The one legitimate hard delete** (`PurgeTestResident.jsx`, System > Purge Test Resident) no longer deletes notes itself: `resident_note`, `care_note` and `note_follow_up` are `ON DELETE CASCADE` to the resident, and the database runs that cascade as the table owner, outside these policies. Any new bulk or cleanup path that must remove notes needs its own SECURITY DEFINER function with a role check, never a reopened DELETE policy.
> - **Direct UPDATE is closed too (owner decision 2026-12-12, "Option A"; draft PR, not live until merged and the migration is applied).** Migration `20261212060500_notes_close_direct_update.sql`, proof `bash scripts/verify-notes-close-direct-update-sql.sh` (throwaway Postgres, run before and after the migration) plus the rolled-back live batch from `supabase/tests/notes_close_direct_update/assemble.sh`, pinned by `src/lib/__tests__/notesCloseDirectUpdate.test.js`. The three `*_update_authenticated` policies are dropped and UPDATE is revoked from `authenticated`, so a direct API write of a note or follow-up matches zero rows. Eight SECURITY DEFINER functions (`search_path = public`, EXECUTE for `authenticated` only) are the only writers: `note_edit`, `note_set_pinned` (new), `note_soft_delete`, `note_restore` (same author-window / override rules as before) and `note_complete_follow_up`, `note_snooze_follow_up`, `note_request_snooze_approval`, `note_reassign_follow_up` (rewritten: user OR role). The follow-up four require the caller's PRIMARY functional role to be allowed the note's type (`note_type_allowed()`, a SQL copy of `NOTE_TYPE_MATRIX`; the drift test fails if they differ). **Every function rebuilds the overseer rule inside** (`overseer_lock_applies()` / `overseer_can_access_resident()`), because a definer function ignores row security, and **returns `{error}`, never success, when its UPDATE changed 0 rows**; the screen reads that through `src/lib/noteRpcResult.js`. **The stricter "must be the assignee" rule (Option B) is NOT built** (owner decides later). Do not re-add an UPDATE policy; change a function.
> - **Direct INSERT is stamped (owner decision 2026-12-12; draft PR, not live until merged and the migration is applied).** Migration `20261212115000_notes_insert_stamp.sql`, proof `bash scripts/verify-notes-insert-stamp-sql.sh` + rolled-back live batches from `supabase/tests/notes_insert_stamp/assemble.py` (`PROOF_RESULT.txt`), pinned by `src/lib/__tests__/notesInsertStamp.test.js`. INSERT policies stay `with check (true)`, but BEFORE INSERT triggers on `resident_note` and `note_follow_up` (SECURITY INVOKER; only for a direct signed-in insert, the `task_stamp_created_by()` test: `current_user = 'authenticated'`, `auth.uid()` set, one call frame) overwrite the forgeable columns: `author_user_id` / `assigned_by_user_id` = the REAL login (not `effective_actor_uuid`), `author_role` = `note_actor_role()` via the bridge `note_insert_author_role(text)` (the only new browser-callable function; a type the role may not add, or a login with no functional role, is refused 42501), thread / edit history / `deleted_at` / `source_task_id` / timestamps and every follow-up status, snooze and approval column reset. A follow-up's note must exist, share its `resident_id`, and an assignee user must be active (23514); assignee need not be the caller, `llc_id` not enforced. The two SECURITY DEFINER writers (`resident_note_sync_approval_task`, `note_duplicate_override_resident`), the service role, cron and imports pass through unchanged. **`care_note` is untouched** (0 rows, dead composer). Do not add a second insert path that skips the one-frame test, and keep the bridge as the only grant.
> - **Snoozes past the fourth need a manager (added 2026-12-16).** Migration `20261216010000_note_snooze_manager_approval.sql`, proof `supabase/tests/note_snooze_approval/` (`PROOF_RESULT.txt`, 0 failures on live, rolled back). Each snooze from the 5th on needs its own approval (one approval = one snooze; no hard maximum). `note_request_snooze_approval` alerts the approvers in-app; `note_decide_snooze_approval` is the only way to grant or decline. Approvers = primary `executive_director` / `app_manager` plus the manager role of the assignee's role (`note_snooze_manager_role()`, SQL twin of `managerRoleFor` in `snoozeLadder.js`; change both together). The requester never decides their own request.

### Staff files lock, and document requirements

> **Added 2026-12-12 (draft; pending owner approval; not live until merged and the migrations are applied by the merge deploy).** Migrations `20261212190400_staff_files_lock.sql` and `20261212190500_document_requirements.sql`, rollbacks in `supabase/rollbacks/`, proofs `supabase/tests/staff_files_lock/` and `supabase/tests/document_requirements/` (rolled-back live batches built by each `assemble.py`; `PROOF_RESULT.txt`), pinned by `staffFilesLock.test.js`, `documentRequirements.test.js`, `missingDocumentsList.dom.test.jsx`.
>
> - **Finding (read on live 2026-12-12).** `care_home_file` holds 167 rows, all staff documents, and had one permissive policy `authenticated_all` (true / true); the bucket policy `app_buckets_all` gave any signed-in login list, download, upload, replace and delete on every `care-home-files` object. Any signed-in login, a caregiver or placement agent included, could read and change every staff file.
> - **What it adds: two RESTRICTIVE policies, no existing policy touched.** `care_home_file_staff_lock` (staff rows) and `care_home_files_staff_folder_lock` (objects whose first folder is a staff id, or a folder `care_home_file` records as staff) both ask `public.can_use_staff_files()`. The one role list is `public.staff_files_role_allowed()`: primary role `app_manager`, `executive_director`, `office_manager`, `compliance_manager`, `home_director`, `accounting_manager`, `resident_services_coordinator`, `it_department`, a platform admin, or a login holding the `Workforce` / `Workforce:staff-directory` tab grant. It is a superset of `_can_access_ssn()`, so nothing merged in #1454 / #1455 / #1457 is lost (`staffFilesLock.test.js` fails if a role of the SSN gate is missing). **Placement agents and every role without a staff-file screen lose access.** Other `care-home-files` folders (checklist / to-do uploads, Tasks error-correction copies) are not staff files and stay as open as before.
> - **The overseer lock is untouched.** `overseer_can_read_object`, `overseer_can_add_object`, `overseer_can_change_object` and `overseer_lock_applies` are not redefined (the proof compares md5 before and after).
> - **Update 2026-12-16: `care-home-files` is now private** (migration `20261216003500`, bucket flag only, no file moved; screens sign on read). Text below kept for history. **Was NOT done: `care-home-files` is still a PUBLIC bucket.** A staff-file link someone already holds still opens with no login. The lock stops signed-in logins from listing or reading the stored links; closing the link itself needs the files copied to a private bucket and signed links (a separate owner decision, like the Cheema / SS Card move). `communication-attachments` was made private too (migration `20261216013000`, 2026-12-16; the email composers sign attachment links before crm-send-messages), so no bucket is public any more. **Update 2026-12-15:** `discharge-paperwork` (migration `20261215234700`) and `resident-photos` (`20261215235547`) were made private by flipping the bucket flag only (no file moved; screens sign on read), so an old link to either no longer opens without a login.
> - **Document requirements.** `public.document_requirement` (kind, doc_type, label, required_when, active, ...) is seeded from document types and LIC forms that already exist; **every row is INACTIVE** and the switch `overseer_rule 'document_requirements_enabled'` is seeded `false` (`on conflict do nothing`). Read only through `missing_resident_documents(resident)` / `missing_staff_documents(staff)` (STABLE, nothing written; the staff one reuses `can_use_staff_files()`, the resident one refuses overseers). The table is readable and writable only by primary `executive_director` / `app_manager`; no delete. The seed is a PROPOSAL for the owner / compliance to review, not a legal statement; PIN-locked and money documents are left out on purpose. The "Missing documents" list (`MissingDocumentsList`) draws nothing while the switch is off. Keep the staff role list in `staff_files_role_allowed()` in step with `_can_access_ssn()` when a role is added.
> - **Protected paths touched by this change:** `CLAUDE.md` and the new files under `supabase/rollbacks/`; the red policy check is expected.

### Who can change roles and emails

> **Added 2026-10-09.** Only an **administrator** — active platform role `admin`, or primary functional role `app_manager` (`public.is_role_admin()` / client `canEditUserRoles()`) — may change `user_profile.role`, `email`, `is_admin`, or `functional_assignment.assigned_role`, `additional_roles`, `user_email`, or create/delete a `functional_assignment` row, or delete a `user_profile` row (a deleted profile re-provisions as role `staff` on next login, i.e. a demotion). Enforced by BEFORE triggers on both tables (`guard_user_profile_role_email`, `guard_functional_assignment_role_email`); they compare NEW to OLD, so re-saving an unchanged role is fine for anyone, and they skip service_role / SECURITY DEFINER writers (sign-up's `handle_new_auth_user`). A non-admin may insert only their own first-login profile row (own id, own login email, role `staff`). Before this, any signed-in user could self-promote. The account fields are guarded separately (below).
>
> **Account fields (added 2026-10-09).** Only an **account administrator** — `public.can_administer_user_accounts()` / client `canAdministerUserAccounts()`, today the same seats (active platform `admin`, or primary functional role `app_manager`) — may change `user_profile.is_active`, `approval_status`, `approved_by`, `approved_at`, `denial_reason`, `departments`, `department`, `tab_access`, `inbox_email`, `mfa_required`, `exclude_from_task_assignment`. Enforced by the BEFORE INSERT/UPDATE trigger `guard_user_profile_account_fields` (NEW vs OLD, so unchanged re-saves pass; skips service_role / SECURITY DEFINER writers). A non-admin INSERT (first-login self-provisioning) must leave every one of those columns at its default. **To widen** (e.g. let `office_manager` do onboarding), add the role in ONE place on each side: the `array[...]` in `can_administer_user_accounts()` (new migration) and `ACCOUNT_ADMIN_FUNCTIONAL_ROLES` in `src/lib/permissions.js`; `accountFieldsGuard.test.js` checks the two lists match. Sign-up defaults (`handle_new_auth_user`) were deliberately not changed.

> **Home access (`user_facility_access`) — writes gated (added 2026-11-27, pending owner approval; not live until merged).** Migration `20261127182000_user_facility_access_write_gate.sql`, rollback `supabase/rollbacks/20261127182000_rollback_user_facility_access_write_gate.sql` (outside `supabase/migrations` on purpose), proof `bash scripts/verify-user-facility-access-write-gate-sql.sh` (55 PASS on a throwaway cluster) and `supabase/tests/user_facility_access_write_gate/02_live_dry_run.sql` (one DO block that always ends in RAISE EXCEPTION, so nothing persists; not run on live yet). The table says which homes a login belongs to. Its single policy was `authenticated_all` (true / true), so a home-limited login could insert a row giving itself another home. Now: one SELECT policy (`true`, reading unchanged) and INSERT / UPDATE / DELETE gated on `public.can_administer_user_accounts()`, the same seats that already guard `user_profile` account fields. A refused INSERT raises 42501; a refused UPDATE / DELETE matches zero rows and raises nothing. **`src/pages/AdminUsers.jsx` `handleFacilityAccessSave` is the only writer** (no function, trigger, cron job, migration or edge function writes it; `userFacilityAccessWriteGate.test.js` fails if a second writer appears), and its in-page gate (`isAppManager`) is exactly that function. This is the precondition for the later resident-read lock; it does not narrow reads.

### Default pay rate per person, home overrides, payout-prep warnings

> **Added 2026-11-04** (migration `20261104162900_default_pay_rate.sql`, owner decisions). One pay rate per person on `staff.pay_rate` / `pay_rate_type` applies at **every** home. An active `staff_role_assignment` row's `pay_rate` is an optional "different rate at this home"; NULL = "uses default" (rows are never deleted for this: they record where the person works). Lookup order, still only in `public.payout_rate_at_home()`: home row rate, else default, else no rate. LLC-level rates are out of scope.
>
> - The migration set defaults for active caregivers whose home rows all agreed, and nulled caregiver home rows equal to the default (4 defaults set/filled, 53 rows; dry run in `supabase/tests/default_pay_rate/`). Non-caregiver rows and inactive staff were not touched. Four caregiver rows equal to the default were kept because another role row at that home carries a rate.
> - Profile form: "Default pay rate" card + per-role "Different rate at a specific home (optional)". An override equal to the default saves as NULL (`homeOverrideFor` in `src/lib/staffRoleRows.js`). StaffDetail shows the default and, per home, "Different rate here" / "Uses default rate" / "No pay rate". `/staff/:id?edit=pay` opens the form.
> - Payout-prep warnings (`PayoutPrepWarnings`, on Payout Runs, Payout Preview and Contractor Pay & Time; payroll tier): `get_missing_pay_rates()` and `get_timecard_overlaps()` over `payout_prep_window()` (earliest unpaid period through the next one). Report only.
> - Payout Preview yellow box: unapproved lines carry `timecard_id`, `group` (`not_on_board` via `timecard_board_match()`, the same check as the timesheets "Not on the board" chip / `rejected` / `waiting`), `reason`, `rejection_note`. Grouped in `DayConfirmationSummary`; each line links to `/timesheets?timecard=<id>&date=<d>`. No count or amount changed.
> - The scheduling board's "No pay rate" flag is per home now (`'<staff>'` default, `'<staff>@<facility>'` override, ids only).

### Extra Days payouts and the 1099 / rate-type readers

> **Added 2026-10-17.** `create_extra_days_payout` (the Extra Days Payout in PayrollAdjustmentDialog on `/timesheets` and `/timecard-approval`) is allowed for the payroll tier (`can_run_payout()`: app_manager / executive_director / office_manager) at any home, and for `home_director` / `compliance_manager` (Team Lead) **only** for a caregiver with a shift, an active role row or a timecard at one of their own `user_facility_access` homes in that LLC (owner decision). Anyone else gets 42501. `approved_by` is stamped from the signed-in user; the `p_created_by` argument is accepted and ignored. `get_staff_1099_totals` and `payout_rate_type_at_home` return no rows outside the payroll tier; `check_orphaned_timesheet_links` runs only for the payroll tier, the pg_cron job and service role. anon/PUBLIC have no EXECUTE on any of the four. Pinned by `src/lib/__tests__/lockFourFunctions.test.js`.

### 1099 Payout Statements

> **Added 2026-10-19.** `/payout-statements` (Payroll nav, in `PAYROLL_PATHS`, wrapped in `PayrollAccessGuard`, so the same access as `/form-1099-report`, no wider; rows come from `contractor_payment` / `vendor` under `has_finance_access()` RLS). Staff pick a person and a range; the page prints **one PDF per paying company** (`llc_id`), never two companies on one. Read-only: the duplicate guard's "Exclude this row" only leaves a row off the PDF.
>
> - **Templates.** Each company owns one template: `llc.statement_template_id` (UNIQUE, CHECKed against `public.payout_statement_template_ids()`, mirrored by `STATEMENT_TEMPLATE_IDS` in `src/lib/payoutStatementTemplates.js`; `payoutStatements.test.js` fails on drift). 24 templates; the migration backfilled all 20 companies (by `llc_id`), and the BEFORE INSERT trigger `llc_assign_statement_template` gives a new company the first unused one. None left → NULL → "Assign a statement template to this company first." To add templates, replace the SQL function in a new migration and extend the registry. Templates change look and wording only; the facts are fixed in `payoutStatementPdf.js`. **Every template fits one page** for up to 15 payout rows + a scheduled row + the full calendar (calendar in three date/period pairs per row); `payoutStatements.test.js` renders that case on all 24. The details-block heading names the statement (e.g. "Statement Info"), never contract terms.
> - **Rules** live in `src/lib/payoutStatementModel.js`: voided rows never show; amount = what was paid before loan / advance installments (`net_amount + loan_deduction`, changed 2026-12-22 from gross, which is days x rate and missed extra pay; the 1099 report uses the same sum, migration `20261222123700`), the deduction itself never shown; only `taxable_1099` counts toward the total; Payout Date = `pay_period.pay_date`, Payment Issued = `contractor_payment.pay_date`; the pay period wins over a row's own period (listed for review); weekend/bank-holiday pay dates are flagged, never moved. The scheduled row and the duplicate check price timecards through `payout_rate_at_home()` only.
> - **Owner decisions (2026-10-19).** A company with no EIN is **blocked** ("Add this company's EIN before printing statements."); never print "EIN: Not on file". A payer whose legal name is "Sacramento Senior Care LLC" (LLC-0013, the real payer for office staff) **prints**, with the on-screen warning kept. Weekend/holiday pay dates (e.g. Juneteenth, 2027-01-01) stay flagged only; no `pay_period` date is changed.

### `send-collections-reminders`: who may call it

> **Added 2026-12-16.** The function now refuses every caller except (1) a Bearer byte-equal to its own `SUPABASE_SERVICE_ROLE_KEY` and (2) an active, not-banned login with exactly one role row in `executive_director`, `app_manager`, `office_manager`, `accounting_manager`, `resident_services_coordinator` (rules: `supabase/functions/_shared/collectionsReminderAuth.ts`). Before it, the public anon key was enough (the gateway's `verify_jwt` accepts it). It is declared in `config.toml`, so the merge deploys it.
> - **Cron job 33 (`send-collections-reminders-daily`, inactive) now has a credential the gate accepts** (migration `20261216020000`): it sends `body.cron_token` from Vault `timesheet_cron_token`, which the function compares in constant time with its `CRON_TOKEN` secret (`via: "cron_token"`, logged `system_cron`). The vault service_role JWT it still sends in the header only gets it past the gateway; the gate never accepts that JWT. **The job is still off: turning it on is Troy's call.**
> - The Collections worklist batch row now shows "not allowed" for `compliance_manager` and for tab-grant seats outside the five roles.

### Check Deposits (`/check-deposits`)

> **Added 2026-12-15.** Migration `20261215163300_check_deposit_queue.sql`, rolled-back live proof `supabase/tests/check_deposit_queue/` (`assemble.sh`, `PROOF_RESULT.txt`), pinned by `src/lib/__tests__/checkDeposits.test.js`. Full description: `docs/CRM_MAP.md` §6.4.
>
> - Every posted CHECK payment opens one queue item per check and one task for the depositor (`office_manager`). She uploads the mobile deposit receipt and types last 4 / amount / confirmation; the CRM flags a wrong account or amount; an accountant audits. **How a payment posts is unchanged**: the trigger on `accounting_payment` only reads the row and, on any error, raises a WARNING and never blocks the payment.
> - Access: primary `accounting_manager`, `office_manager`, `executive_director`, `app_manager` (`can_use_check_deposits()` = `CHECK_DEPOSIT_ROLES`; change both together). Tables RLS-on, no client grant; every read and write is a SECURITY DEFINER function. Private bucket `check-deposit-receipts` (signed on read). The depositor cannot audit her own deposit, and her task closes only through `check_deposit_record` (`task_check_deposit_guard`).
> - The four seats' access baseline (`existing-roles-access.json`) was regenerated for the one new page and sidebar item; no other role moved.

### Side payout pages for one login (`payout_page_grant`)

> **Added 2026-12-30 (owner request: Desiree Morales gets Transportation, Placement and Maintenance Payouts, nothing else on Payroll).** Migration `20261231135500_payout_page_grants.sql`, rolled-back live proof `supabase/tests/payout_page_grants/01_live_rolled_back.sql`, pinned by `payoutPageGrants.test.js`. `payout_page_grant` (RLS on, no client grant, changed only by a migration) + `can_use_payout_page(page)` = `can_run_payout()` OR an active granted login; the 20 functions behind those three pages ask it. `placement_payout_backfill`, `placement_report_summary` and every other Payroll page keep `can_run_payout()`. Client: `my_payout_pages()` -> `payout-page:<page>` tokens in `tabAccess` (real login only), `PAYOUT_PAGE_PATHS` in `permissions.js` (drift-tested against the CHECK), `PayrollAccessGuard` and the sidebar honour them. A new grant is a new migration row; change the page list in both places together.

### Full Payroll for one login (`payroll_full_grant`), own pay blocked

> **Added 2026-12-30 (owner decision: Desiree Morales gets every Payroll page, rates shown, her own pay blocked; backup accountants not included; ACH Setups left out).** Migrations `20270103010000_payroll_page_grant_own_pay_block.sql` (+ `...010100` staff read, `...010200` timecard read, one busy table per file), rolled-back live proof `supabase/tests/payroll_page_grant/` (`PROOF_RESULT.txt`: 0 failures), pinned by `payrollFullGrant.test.js`. `payroll_full_grant` (RLS on, no client grant, changed only by a migration) makes `can_use_payout_page()` true for every page and `my_payout_pages()` return `payroll`; 30 payroll functions ask `can_use_payout_page('payroll')`. Table policies key on `payroll_full_grant_holder()` and are reads only, plus one adjustment UPDATE a trigger limits to "applied by a batch". ACH enrolment / bank edits, staff pay-rate edits, pay cycle, payroll-adjustment approval, advance writes, extra-days payouts and the unbacked-paid revert still need the payroll tier. `payroll_self_payee` (+ a name match on vendors) and BEFORE triggers on `contractor_payment`, `check_register` and `disbursement_entry` refuse a signed-in login recording, editing, voiding, restoring or deleting a payment or check to itself; plus a vendor trigger (no other vendor may get her name, DBA or tax ID); a vendor made under a different name is not caught. Payout Runs Mark paid / Close and a mark-paid batch refuse her (42501): they write time cards as the caller and would otherwise leave paid days unsettled. Client: token `payout-page:payroll` (`hasFullPayrollGrant`), read flag on for the real login only, writes stay on the role (`setPayRateVisibility(read, write)`). A second person gets this only by a new migration row in both tables. "View As" a granted login shows that login's Payroll pages too (`payout_pages_for(user)`, migration `20270103190500`, `_can_impersonate()` only; rates in View As still follow the role).

### Placement Payouts (Phase A: data + screens; Phase B payments follow below)

> **Added 2026-11-17.** `/placement-payouts` (Payroll nav, in `PAYROLL_PATHS`, wrapped in `PayrollAccessGuard`, so the same seats as `/transportation-payouts`: app_manager / executive_director / office_manager). Migration `20261118042615_placement_payouts_phase_a.sql`; proof `supabase/tests/placement_payouts/01_rollback_test.sql` (live, rolled back) and `scripts/verify-placement-payouts-sql.sh` (throwaway Postgres). **Phase A writes NO payment table** (`contractor_payment`, `check_register`, `vendor`, bank tables, `intercompany_transfer`); Mike Her and Jose Aranda have **vendor** rows (Jose `583909e8-968d-487e-8ab8-cb2643890163`, Mike `c09acdda-5d4b-41c9-b225-ec7bcd7575ed`) and no `staff` rows (read from live 2026-11-18; this line earlier said "no staff / vendor rows", which was wrong about vendors). Phase B (below) records the real payment.
>
> - **Who is owed (owner decisions 2026-11-17):** a placement with move-in on/after 2026-11-01 (October was paid). Mike Her + Jose Aranda get a 50/50 pair of lines for EVERY qualifying placement: **$500 total ($250 each)** with no outside company, **$300 ($150 each)** when an outside company is paid. No outside fee = `MasterCare`, `Self`, `walk_in`; outside company = `Pearl's Placements`, `All About Seniors`, `My Heart for Seniors (Judith)`, `APFM`, `Caring.com`, `Care First`, `other`. A blank source, an old value (`referral` / `agency` / `website` ...), or a no-fee source with `using_agent` true is **Needs review with NO amount** (never guessed). `public.placement_payout_rule()` is the one definition; `placementPayouts.test.js` fails if it drifts from `src/lib/leadCardFields.js`.
> - **Snapshot:** the rule inputs (source, outside company, amount rule, split) are copied onto `placement_payout` and later lead edits change nothing. A Needs review record takes new facts only through `placement_payout_recheck()` ("Recheck from lead card", logged).
> - **Held / Ready:** ready date = move-in + 8 days (Pacific), derived live, never stored. Leaving EARLIER than the ready date (discharged / deceased with a real `discharge_date`) moves the record to **Cancelled - needs your confirmation**; nothing is final until a payout user clicks Confirm cancelled or Restore (who / when / note stored). Leaving ON the ready date is fine. **A discharged / deceased resident with NO `discharge_date` is ALWAYS flagged** (`flag_reason 'left_date_missing'`, whatever today is; review fix 2026-11-17): the date must be entered on the resident, then confirm or restore. A restored record is not re-flagged by the same facts (the flag key includes the move-in date, plus the leave date when there is one).
> - **Outside companies:** `needs_terms > requested > invoice_received > ready_to_pay > paid`, amount nullable, aging shown. **Amount precedence:** a specific fixed lead amount (`agent_payment_type` 'other' + `agent_payment_amount`) prefills the item; saved company terms prefill only when the lead says "As per agreement" or has no amount. If both exist and differ the page shows "Lead says $X, saved terms say $Y" and neither is overwritten. "Paid" is a manual marker, "paid outside the CRM, no payment record".
> - **Placement fee** (home pays Sacramento Senior Placement LLC, `LLC-0014`): facility_type `main` = 50% of the resident's combined monthly rate (profiles with status `active`, `billing_active` true, not soft-deleted, `end_date` null or on/after move-in; any non-monthly profile, a $0 total, or two counted profiles sharing a `payer_type` = Needs review with no amount), **stamped once** with the profile breakdown. **Fee timing (review fix 2026-11-17):** it is not priced while any counted profile has `billing_setup_complete` not true (stays Waiting for rate, `state_reason 'profile_setup_incomplete'`). An Owed fee (never Paid) can be refreshed with `placement_fee_reprice(id, note)` (page button "Re-price from active profiles"): same counting rules, same refusals, old/new amount and breakdown in the audit log. **A note is required** (null / empty / whitespace-only is refused with 22023 after the payout gate, and the dialog keeps the button disabled until one is typed). `bed_lease` / `room_and_board` = Needs terms, no amount, no direction assumed.
> - **How records appear:** AFTER triggers on `resident` and `lead` (they only WARN on failure, so a conversion always saves) plus the page-open sync inside `placement_payout_overview()`. Both act ONLY on residents created on/after `placement_payout_go_live()` (2026-11-17 PT). Older placements need the owner-approved `placement_payout_backfill(lead_ids, false)`; its default is a dry run. No cron job.
> - **Access:** all five tables are RLS-on with no policy and no grant to any client role; every entry point is SECURITY DEFINER and refuses anyone failing `can_run_payout()` (42501).

### Facility lease installments (`facility_lease_payment`): payout seats only

> **Added 2026-12-01 (draft; pending owner approval; not live until merged).** Migration `20261212191600_facility_lease_payment_payout_seats_only.sql` (re-stamped 2026-12-12; earlier stamp `20261202064219` fell behind the ledger), rollback `supabase/rollbacks/20261212191600_rollback_facility_lease_payment_payout_seats_only.sql`, proof `bash scripts/verify-facility-lease-payment-gate-sql.sh` (throwaway PostgreSQL, real `can_run_payout()` / `_has_functional_role()` bodies md5-pinned to live; BEFORE / AFTER / rollback / re-apply, 11 simulated logins + anon) and `src/lib/__tests__/facilityLeasePaymentGate.test.js`.
>
> The table (33 rows: installment amounts, due days, autopay, bank memo, paying-bank label) carried one policy, `authenticated_all` (FOR ALL, true / true). Nothing in `src/`, no edge function, view, cron job or SQL function reads or writes it. Now one policy per command, each `TO authenticated` and gated on `public.can_use_facility_lease_payment()` (= `can_run_payout()` AND an ACTIVE `user_profile`, a SECURITY DEFINER gate with PUBLIC / anon revoked): **read and write = role `app_manager`, `executive_director` or `office_manager`, on an active login** (DELETE kept for the same seats). Everyone else reads zero rows, an INSERT is refused (42501), an UPDATE / DELETE matches nothing. service_role and postgres are unaffected.
> - **`can_run_payout()` is wider than "primary role only":** it goes through `_has_functional_role()`, which also counts `functional_assignment.additional_roles`, but it does **not** check `user_profile.is_active` by itself; **this table's gate adds that check** (an inactive or NULL-`is_active` login reads and writes nothing here, even inside the leaver-lock's access-token window). A caregiver with additional role `office_manager` still passes (the proof shows it); a platform admin with no functional role does not. Changing `can_run_payout()` itself would change who may run payouts everywhere, so it is not done here.
> - A screen for lease installments added later must widen this by its own migration; do not reuse an open policy.

### Edit how a payment was paid (Payments -> History -> Edit)

> **Added 2026-11-24 (pending owner approval; not live until merged and the migration is applied).** Migration `20261125001000_edit_contractor_payment.sql`, proof `supabase/tests/edit_contractor_payment/01_rollback_test.sql` (live, ends in RAISE EXCEPTION; 0 failed checks on 2026-11-24, nothing persisted).
>
> - **Why:** a payout recorded as ACH was really paid by live check (Tevita Wainiqolo, 10/31-11/13). Void is the wrong tool: it puts the settled days back to "payable again". Edit changes only the METHOD, check/reference number, pay date and bank account, on the payment AND its `check_register` row, in one transaction.
> - **Never changes** amount, worker, vendor, company, home, period, settled timecards / adjustments / loan, `taxable_1099`, status. Those still need void + re-record.
> - `edit_contractor_payment(payment, method, reference, pay_date, bank_account, reason, dry_run default true)` and `get_contractor_payment_edit_context(payment)`: `can_run_payout()` seats only. A typed reason is required and is stamped on `contractor_payment.notes` with the date and actor (`effective_actor_uuid`). **There is no amount parameter.**
> - **Refused:** voided / cleared payments, a cleared or bank-matched check, placement payouts, transport payments, bank-backfill sources, rows with no register row, a duplicate check number on the same bank, a bank account of another company. Helper `contractor_payment_edit_block()` is the single definition (no client grant).
> - **ACH enrolment:** if the edited ACH payment is what `tg_contractor_payment_infer_ach_enrollment` used to mark the worker enrolled, a REVIEW note is appended to that enrolment (status is NOT changed). Written inside the dry-run rollback block, so a preview writes nothing.
> - **Check numbers are typed, never suggested.** Switching ACH <-> Check clears the reference box (`referenceAfterMethodChange`). `contractor_payment` has no audit trigger: the history is the notes stamp plus the `check_register` audit trigger.
> - Client: `EditContractorPaymentDialog`, rules in `src/lib/paymentEdit.js`, wrappers in `src/lib/paymentsData.js`; `paymentEdit.test.js` also pins the migration's safety properties.

### Correct the amount of a recorded payment, and the Record Payment pay-date default

> **Added 2026-12-14 (draft PR; pending owner approval; not live until merged and the migration is applied by the merge deploy).** Migration `20261214171500_correct_contractor_payment_amount.sql`, rollback `supabase/rollbacks/20261214171500_rollback_correct_contractor_payment_amount.sql`, rolled-back live proof `supabase/tests/correct_contractor_payment_amount/` (`bash assemble.sh` prints the one batch to paste; it always ends in RAISE EXCEPTION), tests `src/lib/__tests__/paymentCorrection.test.js`.
>
> - **Why.** Abounding Peace payments for 11/28-12/11 were recorded about 8:15 AM; the 12/11 time reports were approved at 8:19 AM, so each payment left that day out, and the bank ACH was then adjusted to include it. Edit cannot change an amount and void + re-record makes a second payment, so a payment can now be corrected in place.
> - **`correct_contractor_payment_amount(payment, timecard_ids, adjustment_ids, reason, dry_run default true)`** ADDS approved, unpaid days (same worker, paying company, pay period) and/or unapplied adjustments to the existing payment. One transaction updates the payment (days, rate, gross, adjustments, net, covered days, applied adjustments, notes), the days (approved -> paid, linked by the existing stamp trigger so the paid-requires-payment trigger passes), the adjustments, and the check (amount and its single coding line). **No amount parameter:** it is worked out from `payout_rate_at_home()`. It never lowers an amount, never changes worker, company, home, period, method, number, date or bank. `can_run_payout()` seats only; typed reason required and stamped on the notes with the date and the actor's NAME (`effective_actor_uuid`, display name, else first + last; never an email). Same refusals as Edit (`contractor_payment_edit_block`) plus: not from the Payments screen, not a regular payout, in a disbursement batch, or a check coded in more than one line.
> - **Other readers of a payment amount** (all read `net_amount` / `check_register.amount` directly, so they follow): `form_1099_report_rows`, `get_staff_1099_totals`, `get_staff_payment_history`, `get_contractor_payments`, `get_reserve_targets`. `v_unbacked_paid_timecard` needs the day stamped with the payment (done). `v_payout_summary` does not read `contractor_payment`.
> - **`payout_default_pay_date(period_start, period_end)`**: the payout day for a pay period is `pay_period.pay_date`; if it is a weekend or US federal banking holiday the day BEFORE is used, stepping back to a business day. Record Payment defaults its pay date to it until the operator types one; no pay period = today (Pacific), as before. The Edit dialog is untouched.
> - **Screens:** "Correct amount" next to Edit in Payments -> History (`CorrectContractorPaymentDialog`), dry run first (Review), then Save.

### Placement Payouts Phase B: real payments

> **Added 2026-11-18 (draft PR; not live until merged).** Migration `20261118054306_placement_payouts_phase_b.sql` (version re-checked against the live ledger before merge, rule 3 of §0A), proofs `supabase/tests/placement_payouts/02_phase_b_rollback_test.sql` (live, BEGIN … RAISE EXCEPTION) and `bash scripts/verify-placement-payouts-sql.sh` (throwaway Postgres; runs Phase A, Phase B, then Phase A again). Same seats and same page as Phase A (`can_run_payout()`; no new route). One placement at a time: each Ready row has a **Pay** button, a dry-run preview (payee, amount, paying LLC, bank, method, warnings) and a confirm. No batching.
>
> - **Single entry point:** `record_placement_payout(kind, id, llc, date, method, reference, bank, notes, dry_run default true)`, SECURITY DEFINER, 42501 without `can_run_payout()`, `{ok:false,error}` for refusals. **The amount is never a parameter**: it is the Phase A row's amount. The browser sends no amount (`recordPlacementPayout` has a test). A real run re-evaluates the placement first, takes row locks and an advisory lock on bank + check number, and requires the paying LLC to own the bank.
> - **Payable only when:** the payout is active (not flagged, not cancelled-for-review), today (Pacific) is on/after move-in + 8 days, no payment is linked, and the dry run's read-only mirror of `placement_payout_evaluate` (`placement_payout_pending_flag`) would not flag it.
> - **Jose Aranda = 1099 contractor, ACH only, paid from LLC-0014 / Chase 2327:** one `check_register` row (`check_type 'contractor'`) + one `contractor_payment` (`payment_type 'placement_commission'`, `taxable_1099` true, source `payments_ui`); the sacred quad is written as for any contractor payment and he appears in the 1099 report once (+ the amount, never twice).
> - **Mike Her = OWNER DRAW, not 1099 (owner decision 2026-11-18):** `check_register` only, `check_type 'payment'`, category 920 "Owner Draw / Owner Contribution", memo exactly `OWNER DRAW - placement commission - not for 1099-NEC`, **no `contractor_payment` row**. He stays out of the 1099 report because the report's unlinked-register branch counts only `check_type = 'contractor'`; the proof asserts his report row and year total do not move.
> - **Outside companies** follow the Pearl's precedent (`check_register` `contractor` + `contractor_payment`, category 430 (kept; Troy is asking his accountant), `placement_commission`). Method is a parameter. **The PAYING company is the company that owns the home the resident moved into (owner decision 2026-11-18)**, derived by `placement_resident_home(resident_id)` = Assignment -> Bed -> Room -> Facility -> `facility.llc_id` (never `Resident.llc_id`); "moved into" = the resident's FIRST assignment (earliest `start_date`), so a later transfer does not change who pays. The Pay dialog pre-selects that company and names the home; every company stays selectable and a different choice only WARNS (preview and dialog), never blocks. No assignment -> nothing pre-selected, a warning, `facility_id` NULL. The bank is pre-selected only when the chosen company has exactly one active account (`payout_default_bank_account`); otherwise it must be chosen, and it must belong to the paying company. The company payment's `contractor_payment.facility_id` is that home (so the cost lands on the home; frozen after recording by the placement guard); Mike / Jose payments keep `facility_id` NULL and are always LLC-0014 / Chase 2327. `check_register.allocations` is not set. `placement_company_terms.vendor_id` links a company to a vendor; the page lets staff pick an existing vendor or create one from a **name only** (`placement_company_vendor_create`): no tax ID / W-9 / address is entered there, so a new vendor starts with no W-9 and the usual warning shows. **CPA question for Troy:** whether placement-company fees are 1099-reportable. They are recorded the Pearl's way (reportable) until he decides.
> - **W-9 missing = warning only** (`vendor_1099_payment_warnings`), shown in the preview, never blocks.
> - **Locks (pay-twice protection):** `placement_payout_line` / `placement_company_item` gain nullable `check_register_id` / `contractor_payment_id`, writable only by the RPC (transaction-local flag `app.placement_payout_link`). History table `placement_payout_payment` (RLS on, no grants) keeps one **live** payment per target (partial unique indexes). While a payment is live: amount/payee/state of the row cannot change, the payment and check cannot be edited or deleted, a cleared/matched check cannot be voided, a voided one cannot be restored, and **Confirm cancelled / Restore / Recheck** refuse. **Voiding the check or the payment releases the link** (company row back to Ready to pay, pair voided, history stamped); only then can the placement be paid again.
> - **Phase A manual "Paid" markers on outside-company rows (rule defined here):** a row marked Paid by hand has **no link**, is not payable here (blocker "Already marked paid outside the CRM"), and cannot be reopened without a note. A row with a recorded payment is read-only and shows the payment with a Check Register link. 0 such manual rows existed on 2026-11-18.
> - **Out of scope:** the in-house `placement_fee_item` (home pays LLC-0014) keeps its manual Paid marker and mark/unmark; the RPC refuses a fee id. The Nelcha backfill (`placement_payout_backfill`) was not run.
> - `placement_payout_overview()` now returns the Phase A overview plus a `payments` key (per-line / per-company blocker and payment summary); the page renders without that key if the migration is not applied yet.

### Pay period lock hold

> **Added 2026-10-21.** The daily `close_lapsed_pay_periods()` cron no longer locks a period whose `lock_at` has passed while a shift in it is past due (not cancelled, ended, no timecard for that staff_id + work_date, the same as the /timesheets Past due tab). It calls `pay_period_lock_sweep(false)` instead, which moves `lock_at` up a ladder of `app_config 'pay_period_hold_grace_days'` (default 7) from the original lock ((period_end + 2) 06:59 PT), never past original + `'pay_period_hold_max_days'` (default 21). It also moves `valid_until` on the outstanding shifts' unused issued links, and raises one `pay_period_held_open` alert per extension to executive_director + accounting_manager. At the cap it locks the period and raises a critical `pay_period_locked_outstanding` alert naming who is still outstanding. Both alerts close themselves when nothing is outstanding. A period with nothing outstanding locks as before, and `locked_at` is now stamped. Only `status = 'open'` rows are read: nothing here reopens a locked or closed period. `enforce_timesheet_link_grace()` and the portal's two gates are unchanged. Dry run: `select * from pay_period_lock_sweep(true[, as_of])`. Pinned by `payPeriodLockHold.test.js`.

### AI Developer (`/ai-developer`)

> **Update 2026-11-10 - the Claude Code workflow is the engineering path.** `/ai-developer` now shows one queue (escalated Help & Support tickets and direct assignments, `ai_developer_engineering_overview()` / `ai_developer_create_assignment()`). Approved assignments go to GitHub as redacted issues (`ai-dev-github`, `github-engineering-webhook`), which start the owner's Claude Code scheduled task running the repository's `crm-engineer` agent (`.claude/agents`, `.claude/skills/crm-assignment`, guard hook `scripts/agent/hooks/guard.mjs`, active only when the task sets `CARE_HUB_AGENT=1`). No Anthropic API key is used. Setup and the status of each claim (implemented / verified locally / proven in the cloud): `docs/agent/OWNER_CHECKLIST.md`, `docs/agent/FIRST_CLOUD_RUN.md`. The Codespaces worker described below is legacy and must stay off. `.claude/**`, the guard and the workflow are protected paths the agent cannot edit.

> **Added 2026-11-05.** Platform-admin-only page (`canAccess` returns `platformRole === "admin"`, never widened by tab grants or functional roles; unavailable while impersonating). The page queues jobs in `ai_developer_job`. The worker `scripts/agent/crm-worker.mjs` runs them through the existing sandboxed harness. The owner starts the worker in a GitHub Codespace on `main`. Setup and operation: [`docs/agent/CRM_WORKER.md`](docs/agent/CRM_WORKER.md).
>
> - **Browsers write no queue column directly** (the `update(status)` grant from #1011 was revoked). The owner acts only through `ai_developer_approve_plan(job, task_sha256)`, `ai_developer_approve_publish(job, tree_sha)`, `_cancel`, `_retry`, `_register_worker`, `_revoke_worker`. Each requires an **active** platform admin who requested the job. Approvals are bound to the task hash / verified tree the owner was shown.
> - **Worker credential:** a browser-generated token whose SHA-256 alone is stored (`ai_developer_worker_credential`, RLS on, no grants). It can call only the `ai_dev_worker_*` functions, with fixed allowed transitions. **Never** give the worker a service_role key. Never add an approval path to the worker functions.
> - Areas (`dashboard_ui` … `reports_ui`) must match in three places: the SQL CHECK, `AREAS` in `src/lib/aiDeveloper.js`, and `AREA_SCOPES` in `scripts/agent/lib/crmTask.mjs`. `aiDeveloper.test.js` fails on drift. Protected paths (`infra/agent/lib/policy.mjs`) are never changeable through it.
> - Proof: `bash scripts/verify-ai-developer-worker-sql.sh` (in `verify-migrations`).

### AI Developer: autonomous ticket assessment (Stage B)

> **Added 2026-11-17 (migration `20261118030000_ai_developer_ticket_assessment.sql`; OFF by default, cron registered INACTIVE).** An eligible support ticket becomes an **assessment assignment** on GitHub with no administrator translating it, and the structured assessment that comes back - not `support_ticket.ai_diagnosis` - is the engineering evidence for that ticket. Full contract: [`docs/agent/TICKET_ASSESSMENT.md`](docs/agent/TICKET_ASSESSMENT.md).
>
> - **Why:** the legacy triage judged a ticket by its wording and had one bucket for anything that read like a question. TKT-01067 ("How to add new lead when they was once a resident") was filed as a how-to question; in fact `guard_duplicate_person` refuses the insert for a returning resident unless `duplicate_override_reason` is set, so the employee had no path to follow. A ticket is never dismissed because its author lacks technical vocabulary.
> - **An assessment is a READ.** `mode=assess` changes no file, creates no branch and opens no pull request. It classifies into eight kinds (bug / missing_feature / data_problem / configuration_problem / **training_request** / **workflow_conflict** / **incomplete_requirements** / needs_info), names the cross-module risks, and must carry acceptance criteria for a `code_change` and questions for `needs_info` - `ai_dev_assess_problem()` refuses anything else, with no silent mapping onto the old taxonomy.
> - **No approval click, but nothing unseen leaves the CRM:** the issue carries the ticket's own redacted words, scanned fail-closed before anything is reserved; a ticket that still looks personal is recorded with **counts only** (`ai_developer_thread.assess_blocked_at`) and never retried until an administrator clears it. One thread per ticket (unique index), one assessment per thread, single-flight per thread, a daily cap, and only tickets whose thread has no engineering evidence yet.
> - **Switches:** `ai_developer_github_config.assess_enabled` (OFF), `assess_max_per_day` (6), plus the cron job `ai-dev-assess-tickets` registered **inactive**. The dispatcher is the edge function `ai-dev-assess`, deployed by hand (`--no-verify-jwt`), comparing `cron_token` against its `CRON_TOKEN` secret. No Anthropic credential anywhere in it.
> - **`protected_area: true`** sets `protected_review` on the thread (sticky). Protected work is never implemented by Claude Code, and nothing in Stage B sends an implementation.
> - The legacy `ai_diagnosis` is **kept and labelled**, never rewritten or deleted; `/support` shows it as history once an assessment exists.

### AI Developer: eligible assessments are built, and the ticket hears back (Stage C)

> **Added 2026-11-17 (migration `20261118040000_ai_developer_auto_implement.sql`; every switch OFF by default, nothing deployed).** The step after Stage B: an assessment that asks for a code change and says what done means becomes an implementation assignment with nobody translating it. Full contract: [`docs/agent/AUTO_IMPLEMENT.md`](docs/agent/AUTO_IMPLEMENT.md).
>
> - **Eligibility lives in SQL** (`ai_dev_implement_candidates` / `_prepare`, both re-checked): `recommendation = 'code_change'`, confidence not low, at least one acceptance criterion AND one evidence path, no open questions, **not protected** (neither `assessment.protected_area` nor `thread.protected_review`), no existing `implement` link for the thread, daily cap not used. A bug in the dispatcher cannot widen that list. `ai_dev_assess_problem()` now also refuses a change recommendation with no evidence path.
> - **The assessment reaches the issue verbatim** - requirements, acceptance criteria, cross-module risks, regression tests, evidence - under a heading that says to implement that and not to re-scope it, plus the instruction to read the knowledge store rather than infer the schema. The same fail-closed scan as Stage B runs **before** anything is reserved; if the resident-name check cannot run, the whole run dispatches nothing.
> - **The release tick is a nomination, never a release:** set only when `release_enabled AND implement_release_auto AND` the work is unprotected. The gate still runs every check itself, and the pull request is opened as a **draft**, which cannot merge.
> - **Mirroring to the ticket** (`ai_dev_mirror_to_ticket()`, AFTER INSERT on `ai_developer_message`): every status line becomes an **internal note**, which `stamp_first_response` ignores, so mirroring never makes a ticket look answered. **Exactly one** public reply ever reaches the reporter, only on merge/deploy and only with `report_to_reporter` on (off by default). The legacy `ai_diagnosis` is still kept and labelled as history.
> - **Switches** (`ai_developer_implement_get_config` / `_set_config`, platform admin only, UI on `/support`): `implement_enabled` (off), `implement_max_per_day` (2), `implement_release_auto` (off), `report_to_reporter` (off). The dispatcher is the same hand-deployed `ai-dev-assess` function and the same **inactive** cron job as Stage B.
> - **A pull request that changes a file the knowledge store cites must re-pin that record** (`node scripts/agent/knowledge.mjs repin --id <id>`), or the `care-hub tests` job fails: `knowledge.mjs check --changed-since <base>`. A record staled by an earlier change is not the current author's problem and does not fail the build.

### AI Developer: Activity Log and Follow-up Management

> **Added 2026-11-18 (migration `20261122034532_ai_developer_activity_followups.sql`; follow-up dispatch OFF by default).** An extension of the existing AI Developer, not a parallel system. Full contract: [`docs/agent/ACTIVITY_AND_FOLLOWUPS.md`](docs/agent/ACTIVITY_AND_FOLLOWUPS.md).
>
> - **Post-deployment corrections (migration `20261122042112_ai_developer_activity_refs_and_grants.sql`, pending owner approval).** Acceptance against production found two defects. (a) Nine of the seventeen live entries carried no evidence link, because the backfill and the message trigger passed `'{}'::jsonb`; `ai_dev_activity_refs_resolve()` is now the one place that decides links and `ai_dev_activity_record()` calls it at the single INSERT choke point, with an idempotent UPDATE filling the nine existing rows (no `event_key`, timestamp or summary touched, entry count asserted unchanged). A comment URL is built ONLY when the thread has exactly one issue - an ambiguous thread gets no link rather than a wrong one - and a release entry's commit comes from the release event its `event_key` names. The append-only trigger was NARROWED: under the transaction-local flag `app.ai_dev_activity_refs_fill` an UPDATE may change `refs` and nothing else; every other column, every DELETE and any unflagged UPDATE are refused, and the table still has no policy and no grant. (b) **The eleven browser-callable functions had PostgreSQL's default `GRANT EXECUTE TO PUBLIC`, which `anon` inherits - the earlier claim here that there was no anon grant was WRONG.** Nothing leaked (each gates on `ai_developer_is_admin()` first, 42501), but PUBLIC and anon are now revoked while `authenticated` and `service_role` keep EXECUTE; the signatures are read from the catalogue, the count is asserted, and the effect is verified in the same transaction. Pinned by `aiDeveloperActivity.test.js` and `supabase/tests/ai_developer_github/07_refs_and_grants.sql`.
> - **`ai_developer_activity` is DERIVED, never written by hand.** Triggers on `ai_developer_github_link`, `ai_developer_message`, `ai_developer_assessment` and `ai_developer_release_event` record one entry per fact with a deterministic `event_key` (`link:<id>:status:<s>`, `message:<github_comment_id>`, `release:<link>:<phase>:<commit>`, ...); a unique index on it makes a webhook redelivery, the "Refresh from GitHub" replay and the migration's backfill collapse onto the same row. RLS on with **no policy and no grant**, `UPDATE`/`DELETE` refused by trigger: a browser cannot write, edit or delete an entry, so the feed cannot be dressed up afterwards.
> - **A deployment is only ever "verified" when the release gate recorded phase `deployed`** (which `ai_dev_gh_release_record` already refuses unless the merge was recorded first). A merge produces `pr_merged` only, and the daily summary has nothing but a `deployments_verified` count to print.
> - **The one labelled exception:** `ai_developer_activity_record_historical()` records a pre-existing fact as `source = 'manual_admin'`, `verified = false`, with a **mandatory https evidence URL** (a future timestamp is refused). The dashboard says "recorded by an administrator, not observed by the pipeline".
> - Read with `ai_developer_activity_feed(from, to, search, kinds, limit)` (grouped by **Pacific** day) and `ai_developer_activity_summary(day)` (counts only). Administrator-only, like the rest of `/ai-developer`.
> - **`ai_developer_followup`** records what a run uncovered but did not do: problem, expected outcome, priority, modules, dependencies, acceptance criteria, evidence, protection classification, status, next action. Written **only** through `ai_developer_followup_*`; **never deleted** (cancel it with a reason); `resolved` refused without a note saying what was verified and by whom; reopening clears the verification. **Nothing in the assessment or pull-request path closes one** - the proof closes the thread, merges the PR and verifies the deployment, then asserts it is still open.
> - **No duplicates:** `ai_dev_followup_fingerprint()` normalises case, punctuation and spacing (trimming after the substitution), a partial unique index allows one ACTIVE follow-up per problem per thread, and re-recording the same residue returns the existing id instead of erroring.
> - **Dispatch reuses the existing pipeline:** the three Stage C functions are replaced so one path serves an actionable assessment **or** an eligible follow-up, so the already-deployed `ai-dev-assess` function needs no change. An assessment waiting to be built always wins. Switches: `followup_dispatch_enabled` (off), `followup_max_per_day` (2); `implement_enabled` and both daily caps still apply.
> - **Protected follow-ups are escalated, never dispatched** (the guard refuses `dispatched` even on a direct write) and get a prepared handoff from `ai_developer_followup_handoff(id)`.
> - **The ticket** gets one internal note when a follow-up is recorded and one when it is settled, never a public reply and never the engineering detail; `stamp_first_response` is unaffected.
> - **TKT-01067 acceptance case** is seeded conditionally and idempotently. The pipeline produced its own assessment live on 2026-11-17 16:19 PT (issue #1061, `training_request` / `training_reply`, `protected_area` true), so the backfill records THAT as a verified fact; the administrator-recorded note about the committed artifact is written only when no agent assessment exists, so the log never holds two accounts of one event. The merged lead-creation change stays administrator-recorded (the pipeline never observed it). The remaining risk is a protected, high-priority, open follow-up: **converting such a lead inserts a SECOND resident row** - `Resident.create` with `source_lead_id` exempts only the lead, `resident` RLS is open, `resident_match_key` has no unique constraint, `trg_flag_duplicate_resident` only flags, `canReactivateResident` is narrower than `canConvertToResident`, and `reactivate_resident()` takes no lead argument.

### AI Developer: progress on an open follow-up

> **Added 2026-11-22 (migration `20261122232135_ai_developer_followup_progress.sql`, pending owner approval).** A follow-up could only be created, dispatched, blocked, escalated, resolved or cancelled - there was no way to record that engineering work had been **done** against one. Full contract: [`docs/agent/ACTIVITY_AND_FOLLOWUPS.md`](docs/agent/ACTIVITY_AND_FOLLOWUPS.md).
>
> - **`ai_developer_followup_progress`** is append-only (UPDATE and DELETE refused by trigger): one row per `action` / `finding` / `blocker` / `dependency` / `test_result` / `deployment` / `verification` / `note`, ordered by `seq`. **`ai_developer_followup_criterion`** holds one row per acceptance criterion as `open` / `met_unverified` / `verified_in_production`, each with its own https evidence URL, seeded idempotently from `acceptance_criteria`.
> - **Work completed is not work verified.** `work_state = 'verified_in_production'` is refused without evidence in `refs`, and **`ai_developer_followup_resolve` now refuses while any criterion is unverified**, naming how many remain (the verification note is still required too). A merged PR and a green suite do not resolve a follow-up; **DEPLOYED is not VERIFIED**.
> - **It is not a second log.** Each progress entry mirrors ONE row into `ai_developer_activity` with a deterministic `event_key` (`followup_progress:<id>`), so a replay collapses instead of duplicating. The `deploy_verified` kind still comes only from the release gate's `deployed` phase.
> - **`ai_developer_followup.thread_id` is now nullable**, so the agent can track work that has no support ticket (the #1081 workflow defect could not be recorded at all before). The fingerprint index is split so de-duplication holds per thread and, separately, for thread-less follow-ups.
> - `ai_developer_followup_open_work()` is what the next cycle picks up: open follow-ups with `criteria_remaining`, the unmet criteria, the last progress entry and the next action. Unfinished work survives a cycle instead of living in somebody's memory.
> - Administrator-only (`ai_developer_is_admin()`), PUBLIC and anon revoked on all five functions, both tables RLS-on with no policy and no grant, every follow-up update still through the `app.ai_dev_followup_rpc` guard. No switch is changed, and no resident / lead / billing / payroll object is touched.

### AI Developer: an open follow-up goes through the autonomous cycle

> **Added 2026-11-22 (migration `20261123002900_ai_developer_followup_autonomous_cycle.sql`, pending owner approval).** The step after the progress history: the developer can now continue work it started instead of waiting to be restarted. Full contract: [`docs/agent/ACTIVITY_AND_FOLLOWUPS.md`](docs/agent/ACTIVITY_AND_FOLLOWUPS.md). Proof `supabase/tests/ai_developer_github/09_followup_autonomous_cycle.sql`.
>
> - **Discovery.** A follow-up with no support ticket was invisible to dispatch (`ai_dev_followup_next` and all three Stage C functions join `ai_developer_thread`). `ai_dev_followup_write` now calls `ai_dev_followup_ensure_thread`, giving it an ordinary **direct assignment** thread (no ticket, owned by `ai_dev_assess_owner()`); `ai_developer_followup_adopt(id)` does the same for one recorded earlier. No active administrator → it stays thread-less rather than ownerless.
> - **Resume.** `ai_dev_implement_prepare` builds the follow-up assignment from `ai_dev_followup_resume_context()`: "ALREADY DONE in an earlier run - read it and do NOT repeat it", what stopped the last run, the step it stopped at, and **only the acceptance criteria not yet verified in production**. A second cycle continues instead of restarting.
> - **Automatic recording.** Progress is DERIVED by trigger from `ai_developer_github_link`, `ai_developer_release_event` and `ai_developer_message` - the same authoritative rows the activity log uses - through one internal writer (`ai_dev_followup_progress_write`, granted to `service_role` only). A merged PR is work **completed**; only the release gate's `deployed` phase is written as **verified_in_production**. Each fact carries a deterministic `event_key` under a partial unique index, so a redelivery or a "Refresh from GitHub" replay records nothing new. A message is attributed only when the thread has exactly one follow-up in flight; a closed follow-up is skipped silently so a late event never breaks the webhook.
> - **A failed run no longer strands the work.** `ai_dev_followup_next` asks whether a dispatch is LIVE (`status not in ('failed','superseded')`) instead of `dispatch_link_id is null`. A failure is recorded as a blocker and leaves the follow-up **blocked** for a person; reopened, it is offered again, and the history stops the retry repeating the work.
> - **Protected work is escalated, never built:** a run reporting protected code sets `protected_area` **and** `blocked` in one statement (the guard refuses "dispatched + protected"), records it in the history, and `ai_developer_followup_handoff` prepares the handoff.
> - **No switch is changed and no cron job is touched** - `implement_enabled`, `followup_dispatch_enabled`, `implement_release_auto`, `report_to_reporter` and `assess_enabled` keep their values (all off on live). There is no new dispatcher, queue or agent, and the deployed `ai-dev-assess` function needs no change. Resolution still requires every criterion verified in production, so a merge and a deployment leave the follow-up open.

### AI Developer: a follow-up's thread belongs to the administrator who recorded it

> **Added 2026-11-23 (migration `20261123020000_followup_thread_owner_is_recorder.sql`, pending owner approval).** Proof `supabase/tests/ai_developer_github/10_followup_thread_owner.sql`.
>
> `ai_dev_followup_ensure_thread` gave a ticket-less follow-up a thread owned by `ai_dev_assess_owner()`, which is `order by up.id limit 1` over the active platform admins. There are **four** active platform admins on live (read 2026-11-23), and `ai_developer_engineering_overview()` is scoped by `created_by`, so **a follow-up recorded by one administrator appeared in a different administrator's queue** and the person who recorded the work could not see it.
>
> - `public.ai_dev_followup_thread_owner(followup)` prefers the follow-up's own `created_by`, but **only when that person is an active platform admin** by exactly the predicate `ai_developer_is_admin()` applies (`user_profile.role = 'admin' and is_active`) - because that is who can open `/ai-developer`. Anyone else, or a NULL (a system-recorded follow-up), falls through to `ai_dev_assess_owner()` as before; with no active admin it still returns NULL and the follow-up stays thread-less rather than ownerless.
> - **Nobody is widened:** the owner is an active platform admin either way, and the only change is which one. A test asserts no follow-up thread is ever owned by a non-admin or an inactive one.
> - **`ai_dev_assess_owner()` is untouched**, so Stage B's autonomous assessment keeps its own rule - there the thread has no recorder at all, and "the first active admin" is as good a rule as any.
> - **Not retrospective.** A follow-up that already has a thread is left exactly as it is; reassigning an existing thread is a separate decision with its own audit question.
>
> **File status in the patch policy (verified 2026-11-23, no change needed).** The policy judges "added a new test" and "edited an existing test" by different rules, so a change list that loses each file's status makes a legitimate patch unjudgeable. The production harness is correct: `parseRawZ` in `infra/agent/lib/changeSet.mjs` reads `git diff --raw -z`, carries `added` / `modified` / `removed` per file, and **throws on a malformed record rather than guessing**. During the first pilot an ad-hoc verdict script built its list from `git diff --numstat` alone; the new test file then looked like an edit and the patch was refused with `test-modification` + `no-new-test` - i.e. it **failed closed**. Pinned by four cases in `src/lib/__tests__/agentV1/policy.test.js`.

### AI Developer knowledge system (`docs/agent/context/*`)

> **Added 2026-11-17.** The engineering agent no longer reasons about the database from the client code. Three machine-readable layers, all checked by `node scripts/agent/arch-index.mjs --check` in the `care-hub tests` job: the architecture index (`infra/agent/lib/archIndex.mjs`, rebuilt per run), the schema model folded from the committed migrations (`infra/agent/lib/dbIndex.mjs`) joined with a live-read baseline (`docs/agent/context/db-baseline.json`), and the knowledge store (`docs/agent/context/knowledge.json`). Full description, the read-only refresh queries and the contribution workflow: [`docs/agent/KNOWLEDGE_SYSTEM.md`](docs/agent/KNOWLEDGE_SYSTEM.md).
>
> - **Why the baseline is committed:** measured 2026-11-17, **83 of the 245 live tables have no `CREATE TABLE` in any committed migration** and 41 more appear only through later `ALTER`s (`task` reached its name by `rename` from `compliance_task`); live has 43 cron jobs where the folded migrations can see 14; 414 statements inside `DO` blocks are dynamic and unreadable statically. The agent has no database access by design, so without the baseline it would invent columns. `--db-drift` prints where repo and live still disagree.
> - **Schema only.** The baseline holds no rows, **no function bodies and no cron command text** (both have carried secrets - §11), and `scripts/agent/db-baseline.mjs` refuses to write a file that trips the repository's secret scanner. A policy predicate is reduced to a shape: `OPEN` means literally `true`. **112 of 246 live policies are `OPEN` to any authenticated caller** (including `resident`, `accounting_invoice`, `accounting_payment`, `lead`, `staff`, `timecard`, `user_profile`), so no plan may be justified with "RLS will stop it".
> - **Provenance is enforced:** `verified_code` / `verified_live` / `documented` / `assumption` / `open_question`. The last two are never served as fact; the first three pin their evidence (git blob sha, or the date it was read from live) and move to `unverified` when it changes. CI fails on an invalid store or vanished evidence, **not** on a changed sha - otherwise every CLAUDE.md edit would be a red build; re-pin with `node scripts/agent/knowledge.mjs repin --id <id>`.
> - **Each finished assignment contributes:** the `crm-assignment` skill tells the agent to `knowledge.mjs add` what it verified (and `repin` what it re-read) before opening the draft PR.
> - Nothing here authorises anything: the protected-path policy, the release gate and human review are unchanged.
> - **Findings recorded, not acted on:** building the baseline measured that **112 of 245 live tables carry a permissive `FOR ALL` policy whose predicate is literally `true`** (20 money-adjacent, 27 holding person data) and that **376 of 618 functions are SECURITY DEFINER**. That is the architecture - authorization lives in definer functions, not in RLS - and four of those tables are already owner-confirmed in this document. The scale, the ambiguous 59 tables with no captured policy, and the `reveal_facility_credential` gate inconsistency are written up for a separate review in [`docs/agent/SECURITY_REVIEW_BACKLOG.md`](docs/agent/SECURITY_REVIEW_BACKLOG.md). **Nothing was changed, and the AI Developer cannot act on any of it** (migrations and `permissions.js` are protected paths). What is proven, simulated or waiting on live activation: [`docs/agent/acceptance/README.md`](docs/agent/acceptance/README.md).

**Error Found task routing** follows the `operations` token in `functional_assignment.additional_roles`, not a functional role — see [`docs/TASK_ERROR_FOUND_ROUTING.md`](docs/TASK_ERROR_FOUND_ROUTING.md). When the Operations position changes hands, move the token on Admin Users; no code changes.

### is_active Flag
- All new users default to `is_active = false` (Under Construction screen)
- Troy Johnson is always `is_active = true` and cannot be changed
- Only admins can toggle `is_active` via `/user-management`

> **Leaver-lock (added 2026-11-24, pending owner approval; not live until merged).** Deactivating a person in `/user-management` now also locks their **Supabase Auth login**: `is_active` false + `ban_duration` `876000h` + sessions and refresh tokens ended. Before this, `is_active` only gated the React shell and the SECURITY DEFINER role checks, so a deactivated login could still sign in and call PostgREST (118 tables carry an open `authenticated_all` policy). The owner accepted the up-to-1-hour access-token window: **no shorter JWT lifetime and no RLS `is_active` check**. Migration `20261123232500_auth_lock_request.sql`, edge function `supabase/functions/set-user-lock` (`verify_jwt = true`, declared in `config.toml`, so a merge deploys it), pure logic and its failure orders in `supabase/functions/_shared/userLock.ts`, client `src/lib/userLockClient.js`.
>
> - **The function is the only caller of the Auth admin API** and does everything: it flips `is_active` FIRST (so a database refusal never touches `banned_until`), then bans, ends sessions, reads `banned_until` back, re-reads `is_active`, and only then reports success. On a failure it undoes what it did, and every path ends with the `auth_lock_request` queue honest (a failure is never left without an OPEN failed row).
> - **Both `UserManagement.jsx` write paths** (the row toggle and the edit-form Save) go through it; no `User.update` carries `is_active`. A failed lock leaves the switch where it was and shows "Could not lock this login. No change was made."; an unknown outcome (timeout) says so and the page re-reads.
> - **Refused server-side, `banned_until` untouched:** the owner (user id `41e48971-5109-4b7f-b81c-02177f6cf06a` or email `troy@reputationguardians.net`) and the **last active administrator** (`role = 'admin'` OR functional `app_manager`, same as `can_administer_user_accounts()`; an administrator whose `banned_until` is in the future is NOT counted). The `AFTER UPDATE OF is_active` trigger enforces both for **every** writer, service_role and SQL included.
> - **Retry is on admin page load only. No cron job, no second system-caller branch.** The page-load sweep retries **lock** requests only. **An unlock is never run automatically**: a SQL-made reactivation leaves a *pending* unlock row that nothing runs; only a FAILED unlock an administrator attempted from the UI can be re-run, and only when the administrator clicks Retry (`confirm_unlock`, `planRetry` in `userLock.ts`).
> - **A person deactivated by direct SQL / service role is NOT locked by anything automatic.** The offboarding step is: **ask Claude to ban the login** (or lock them from User Management).
> - Existing accounts are untouched by the migration. `supabase/tests/auth_lock/02_existing_accounts_readonly.sql` lists deactivated accounts that are not fully locked (read-only); applying anything to them needs the owner's explicit go.
> - **Known limit (rare), accepted:** two administrators acting on the SAME user in opposite directions at the same moment, or an administrator opening User Management while another's lock is mid-flight, can interleave Auth calls. The queue rules above leave an open row so the state converges (a lock is re-run automatically; an active-but-banned person fails closed and shows a Retry), but there is no per-request claim step (`in_progress`), so a duplicate run is possible. Adding one needs a migration (new status).
> - **Not proven until:** a test login deactivated in the CRM shows `banned_until` set and 0 `auth.sessions` / unrevoked `auth.refresh_tokens` in a read-only query. Dry runs and unit tests are not that proof.

**Hold override:** Available to Home Admin, Home Director, Executive Director, Accounting Manager, Compliance Manager ONLY. Never Caregivers.

`runHoldEvaluation()` is admin-only. `dry_run` must default to `true`.

---

## 11. DEPLOYMENT (Netlify)

The repo is connected to **Netlify** (site `sacramentocrm`). **Merging to `main` makes the change live** — Netlify builds and publishes automatically. There is no separate publish step. _(Corrected 2026-10-01 by the owner: this section previously said the site went live only on a Lovable "Publish". That was wrong.)_

1. Open a PR against `main` in `acts2man/facility-flow-desk` and get it merged (manual review — see Section 1).
2. Every PR gets a Netlify **deploy preview** at `https://deploy-preview-<PR#>--sacramentocrm.netlify.app` (posted as a PR comment and the `Redirect rules / Header rules / Pages changed - sacramentocrm` checks). Use it to look at a UI change running **before** merge.
3. On merge, Netlify builds `main` and publishes it to the live site (**https://sacseniorcarecrm.com**). Merge = live.
4. Database migrations are separate: the Supabase GitHub integration applies them on the same merge (see §0A). Edge functions deploy on merge only when declared in `supabase/config.toml` (see below). The frontend can be live before or after the migration lands, so a UI change that needs new schema must tolerate the schema not being there yet, or ship its migration first.

### What a merge to `main` deploys (checked 2026-10-17)

There is **no deploy workflow in this repo**. `.github/workflows/` holds only pre-merge lint/verify jobs (they run on `pull_request`, never on a push to `main`). Everything below runs through services configured outside the repo.

| What | How it reaches production on merge | Evidence / unknowns |
|---|---|---|
| Frontend | Netlify builds and publishes `main` (site `sacramentocrm`). | Netlify settings are not in the repo (no `netlify.toml`). |
| Migrations | Supabase GitHub integration, "Deploy to production" (§0A): applies pending `supabase/migrations/*` files. | Ledger rows with `created_by = null` match merges. The integration's settings are not visible from the repo. |
| Edge functions | Supabase GitHub integration deploys **only the functions declared in `supabase/config.toml`** (`[functions.<slug>]`). Undeclared functions are **never** deployed by a merge. Changing their code on `main` does not change live; someone has to deploy them by hand (`supabase functions deploy <slug>`, the MCP, or the dashboard). | Supabase docs say this. Live data agrees: before #937, `config.toml` declared no functions, and no merge changed a live function. #937 added `[functions.hold-notification-check]`, and live version 66 (the 410 code) appeared at 16:03:04 UTC, 35 s after the merge. Not known: whether a declared function redeploys on every merge or only when its files change, and whether removing a declaration deletes the live function. |

**Today only `hold-notification-check`, `set-user-lock`, `ai-dev-github`, `sensitive-doc-access`, `ai-dev-assess` (`verify_jwt = false`, cron token; declared 2026-12-14) `render-payment-receipt` (declared 2026-12-14) and `crm-send-messages` (`verify_jwt = false`, declared 2026-12-15; records sent attachments) and `stripe-ping` (`verify_jwt = true`, declared 2026-12-16; answers only an active platform admin or the service role) and `issue-timesheet-links` (`verify_jwt = false`, cron token; declared 2026-12-16; a signed-in caller must pass `can_manage_timesheet_links()`) are declared, among others listed in `config.toml`** (`set-user-lock`, the leaver-lock, `verify_jwt = true`; added with migration `20261123232500_auth_lock_request.sql`, so merging that change deploys it). Every other function in `supabase/functions/` deploys by hand, so `main` and live can drift apart. Read live with `get_edge_function` before you assume they match.

**Failed deploys.** The integration runs **after** the merge, so it cannot block that merge. Whether a required "Supabase" status check exists for later PRs is **not known** (branch protection is not visible from the repo). §0A records two months of production migration failures nobody noticed. Treat a failed deploy as silent unless you check the ledger or live functions.

> **⚠️ Do not revert #937, in whole or in part, without reading this.**
> - Reverting **only the 410 commit** (`1bed294`), or restoring `docs/archive/hold-notification-check.v65.ts.txt` into `supabase/functions/hold-notification-check/index.ts` while the `config.toml` declaration stays, **redeploys the version 65 emailing code on merge.** `email_sandbox` is off. v65 has no go-live cutoff: on its next authenticated call it emails `billing@mastercareplan.com` for every unsent hold (~47 on 2026-10-17) and stamps ~101 `resident_hold_event` rows.
> - Reverting the **whole merge** removes both the function folder and the declaration. By the documented behaviour nothing is then declared and nothing deploys, so live should stay on the 410 version. That is not tested, and whether the integration then deletes the live function is not known.
> - The safe way to change it: **move forward, never revert.** Open a new PR that edits `supabase/functions/hold-notification-check/index.ts` to the code you want and keeps `verify_jwt = true`. Merging it deploys that code.

> Lovable traces remain in the code (`lovable-tagger` in `vite.config.js`, Lovable preview-host detection in `index.html`). Lovable is not part of the publish path.

> **Retired:** the old Lovable "Publish/Update" step and the old Base44 flow ("go to Base44 and click Publish"; Base44 app ID `69c4c32065e536b51efb03db`) no longer apply — Base44 is decommissioned.

### Authentication Notes
- Secrets (Supabase keys, external service API keys) are stored as environment secrets / Supabase config — **never hardcode in committed files**.
- **Scheduler token (added 2026-10-30, revised 2026-11-04).** pg_cron jobs that call edge functions send `cron_token` in the request body, read at run time from the Vault secret `timesheet_cron_token`. The receiving functions are expected to compare it with their `CRON_TOKEN` function secret (`Deno.env.get("CRON_TOKEN")`) and to refuse if it is unset (401, or 500 `server_misconfigured_no_cron_token`); the two secrets must hold the same value. `deactivate-paid-payment-links` has no source in this repo and `task-reminder-sweep` is deployed by hand, so do not assume those two behave that way: after any rotation confirm each rejects the old value. Never write the token into a function, a cron command, a migration, a doc or a test: `src/lib/__tests__/noCronTokenInSource.test.js` fails when an opaque literal sits beside a cron-token name in the forms listed in that test. The token that was hard-coded in `issue-timesheet-links`, `send-timesheet-reminders` and `send-period-recaps` was exposed in git history (first committed 2026-07-25) and is RETIRED: never reuse it. **Deploy before you rotate.** Those three functions are not in `config.toml`, so a merge never deploys them, and until they are deployed from the fix the live copies still compare against the old literal. Rotate only after all three are deployed, `verify_jwt:false` is confirmed (`list_edge_functions`), and one cron run of each has returned 200. Deploy with JWT verification OFF (`--no-verify-jwt`; the cron jobs send no `Authorization` header for them, so a default deploy locks them out). Before deploying, diff live against `main` without printing the old literal (two of the three are older live than `main`, and the `_shared` files they import may have drifted). **To rotate:** set the new value in BOTH places (function secret and Vault `timesheet_cron_token`) in one sitting, and delete or rotate the `TIMESHEET_CRON_TOKEN` function secret if it exists (`send-payout-check-list` and `send-accounting-exceptions-digest` fall back to it when `CRON_TOKEN` is unset). Do it in a minute when no job fires (jobs fire on even minutes, on multiples of 5 and 10, and on the hour, so an odd minute not ending in 5 is clear) and outside 14:50–16:00 UTC (the 15:00 and 15:50 daily jobs). The value must have no spaces and no `<` or `>`. Step-by-step rollout, checks and recovery: [`docs/runbooks/cron-token-rollout.md`](docs/runbooks/cron-token-rollout.md). Migration proof: `bash scripts/verify-cron-token-from-vault-sql.sh`.
- _(Historical, Base44 era:) External webhook functions used direct API key auth, and `asServiceRole` did not work for them. This described Base44's Deno functions and is retained only as historical context._

---

## 12. PIPELINE STAGES & SLA TIMERS

> **Corrected 2026-11-18.** This table used to list the retired 7-step codes
> (`new`, `pre_assess_scheduled`, `pre_assess_complete`, `in_person_scheduled`,
> `in_person_complete`, `decision_pending`). The live `lead_status_check` has
> **refused** those values since the pipeline revamp; they survive only as the
> keys of `LEGACY_STATUS_MAP` in `src/lib/assessmentPipeline.js`, which maps an
> old row onto a current column. Zero live leads carry one (checked 2026-11-18).

**`lead.status` — the 8 values `lead_status_check` allows.** Definitions,
labels, colours and SLA hours all live in ONE place:
[`src/lib/assessmentPipeline.js`](src/lib/assessmentPipeline.js) (`MAIN_STAGES`,
`SIDE_LANES`). Change them there and the board, the "Move to…" menu, the
lead-detail stepper, the mobile views and `nextBestAction` all follow.

| `lead.status` | Label | SLA | Notes |
|---|---|---|---|
| `lead` | Lead | 24 h | |
| `pre_assessment` | Pre-Assessment | 48 h | |
| `full_assessment` | Full Assessment | 72 h | |
| `facility_tour` | Facility Tour | 48 h | `optional: true` — may be skipped |
| `decision` | Decision | 48 h | |
| `placed` | Placed | — | `terminal: true`, no SLA chip |
| `on_hold_recheck` | On Hold – Recheck | — | **side lane**, no SLA chip; a move here needs a reason from `HOLD_REASONS` and defaults `recheck_due_date` to +90 days |
| `closed_lost` | Closed – Lost | — | **side lane**, no SLA chip; a move here needs a reason from `CLOSED_LOST_REASONS` |

- **The SLA is "touch to extend", not time-in-stage.** `calcSlaStatus()` measures
  from `lead.last_activity_at`, falling back to `stage_entered_at` then
  `created_at` — so a lead someone is actively working never goes red. Amber at
  66% of the stage's hours, red at 100%. A `lead.snooze_until` date of today or
  later replaces the countdown with a calm "Follow-up <Mon D>" badge.
- SLA hours are **constants in that JS file**. There is no SLA table, and
  `/SLAManagement` reads `SlaRule` / `SlaBreach`, which are not registered
  entities and do not exist as tables — that page renders permanently empty.
- The only shared writer of a stage move is
  [`src/hooks/useLeadStageMove.js`](src/hooks/useLeadStageMove.js): it sets
  `status`, resets `stage_entered_at` + `last_activity_at`, clears
  `snooze_until`, and writes one `lead_event` row.

- **Lead-card fields (added 2026-10-12, pipeline revamp build 1).** `lead` gained `target_facility_id`, `is_transition` / `transition_from` / `transition_to`, `secondary_payer_alias_id`, `payer_notes`, `source_other`, `using_agent`, `agent_payment_type`, `agent_payment_amount`, and `lead_source_check` now also allows the four new Source names. They are display/record only. The allowed transition pairs and Source list live in `src/lib/leadCardFields.js`, mirrored by the migration's CHECKs, and a test fails if the two drift. **The `agent_payment_*` / `using_agent` fields are intentional groundwork:** Troy plans to connect them to agent payouts in a later build, once agent contracts are collected. Until that build, nothing may calculate or pay from them.
- **Tentative hold (added 2026-10-12, pipeline revamp build 2).** `lead.target_room_id` / `target_bed_id` (NULL = room-only hold) / `expected_move_in_date`. It is a **note on the lead only**: it never creates an Assignment, never writes `bed.status`, and never feeds occupancy counts, billing, bookable openings or the room Mismatch flag (do NOT reuse the ReserveBedSheet pattern, which creates a `reserved` Assignment). The Vacancy Tracker shows each hold as **its own Tentative card** in the room's bed grid (sky blue `#e0f2fe`, dashed `#0284c7`, TENTATIVE pill, initials, name, status pill, "Move-in: <date>" or "Move-in date: not set"); bed tiles keep their real colors and the header shows "Tentative move-ins N" (cards on the board) separately from Occupied/Vacant. Shown while the lead is open, and hides it when `lead.status` is `placed` / `closed_lost` (derived, no cleanup job). CHECKs: bed requires room, room requires target home; trigger `lead_tentative_hold_validate` keeps the bed in the room and the room in the target home; trigger `lead_tentative_hold_audit` writes one `audit_log` row per set / changed / cleared. Pure helpers: `src/lib/tentativeHold.js`; the only write: `saveTentativeHold()` / the lead form (`Lead.update`). **Status (added 2026-10-13):** `lead.tentative_status` (8 values, CHECK `lead_tentative_status_check`, labels in `public.lead_tentative_status_label()`) and `tentative_status_other` (required non-blank only for `other`, NULL otherwise); a status needs a target room. The values and labels live in `TENTATIVE_STATUSES` in `src/lib/tentativeHold.js`; `tentativeHold.test.js` fails if the JS list, the CHECK and the label function drift. A status change lands in the same single audit row as the other hold fields.

### MasterCare Long-Term lead track (added 2026-11-18; PR 1 data + rules, PR 2 the card, PR 3 the pipeline)

> Migration `20261118145747_mc_lt_track_foundation.sql` (merged as #1065; live
> objects verified 2026-11-18, ledger row `created_by = null`). Proof
> `supabase/tests/mc_lt_track/01_pr1_rollback_test.sql` (run on live inside a
> transaction that ends in RAISE EXCEPTION: 80 PASS, 0 FAIL, nothing persisted).
> **Still no email, no cron job and no task** — those are PR 4.

A lead whose **Primary Payer is MasterCare Long-Term** goes through four extra
stages before placement. MasterCare **Recuperative and every other payer are
untouched** and keep today's flow and the activation wizard.

- **It does NOT touch `lead.status`.** The four stages are not lead statuses, and
  `lead_status_check` is unchanged — an MC-LT lead still moves through the
  ordinary pipeline columns above. The track is a **separate parallel table keyed
  to `lead_id`** (`mc_lt_track`, one row per lead). No existing trigger on `lead`
  was created, dropped or altered (`trg_placement_payout_lead`,
  `lead_intake_audit`, `guard_duplicate_person` and the rest are as they were).
- **Stages, in order:** `verify_eligibility` (Verify Eligibility) →
  `referral_packet` (Submit Referral Packet) → `wrap_packet` (Submit Wrap
  Packet) → `approved` (Approved). The list lives in **exactly two places** —
  `public.mc_lt_stages()` / `public.mc_lt_stage_label()` and `STAGES` in
  [`src/lib/mcLongTermStages.js`](src/lib/mcLongTermStages.js);
  `mcLongTermTrack.test.js` fails if they drift. To change it, replace that one
  SQL function in a new migration and edit the constant in the same PR.
- **The gate is the payer CANONICAL, never a name or substring:**
  `public.is_mc_lt_lead(lead_id)` checks `payer_alias.canonical =
  'mastercare_long_term'`; the JS twin `isMCLongTermLead()` in
  [`src/lib/mcLongTermTrack.js`](src/lib/mcLongTermTrack.js) imports
  `isMCLongTerm` from `payerCanonical.js` (which is **not** edited by this PR).
- **Access:** `public.can_use_mc_lt_track()` / `canUseMcLtTrack()` — PRIMARY
  functional role `placement_agent`, `resident_services_coordinator`,
  `executive_director`, `app_manager` or `office_manager`. `additional_roles`, a
  `tab_access` token and platform role `admin` do **not** widen it. The role
  list is in `mcLongTermTrack.js` (not `permissions.js`) because PR 1 adds no
  route; if a dedicated route is ever added, move the list to `permissions.js`
  then so there is still only one.
- **Everything is written through SECURITY DEFINER RPCs** — `mc_lt_track_start`,
  `_get`, `_advance`, `mc_lt_record_navigator`, `mc_lt_log_attempt`,
  `mc_lt_record_decision`. All three tables are RLS-on with **no policy and no
  grant to anon or authenticated**, so a direct read or write from the browser is
  refused (42501). Every mutator takes `p_dry_run` (default false). "Who" is
  stamped with `effective_actor_uuid()`; "may they" always reads the real
  `auth.uid()`. Calendar dates come from `public.mc_lt_today()` (Pacific).
- **Stage moves are forward only, one at a time.** Leaving `verify_eligibility`
  stamps `eligibility_checked_at/_by`; leaving `referral_packet` stamps
  `referral_sent_at/_by`. Reaching `approved` **requires `wrap_approved_at`
  already set**, so the Approved stage never means "waiting to hear back".
- **Either Resident Services or placement may record a decision** (who and when
  are always stored): `referral_accepted` (needs `referral_sent_at`),
  `wrap_submitted` (only at the `wrap_packet` stage), `wrap_approved` (**only
  after `wrap_submitted_at`** — also held by a CHECK). **`wrap_submitted` is a
  deviation from the build request**, which named only the other two: without a
  writer for `wrap_submitted_at` the "approved only after submitted" rule makes
  approval unreachable. **Pending Troy's confirmation.**
- **Navigator** (name required, phone and email optional) is captured at the
  `wrap_packet` stage; `navigator_known_at` is stamped the first time and never
  moved, which is the signal PR 4's cadence switches on.
- **Every action writes one `mc_lt_track_event`** (`stage_change`,
  `navigator_captured`, `followup_attempt`, the three decisions, `note`) — this
  is what makes "every follow-up attempt tracked" and submission-to-approval time
  answerable.
- **Follow-up routing is STORED but not acted on** (PR 4 builds it): the work copy
  goes to every login whose primary role is `placement_agent` (today Mike Her and
  Jose Aranda, resolved from the role at run time, never a stored name list),
  plus a separate copy for the `resident_services_coordinator` whose job is to
  **chase**. Overdue by 2 business days escalates to the tier-2 person, by 5 to
  the tier-5 people. The people live in `public.mc_lt_escalation_rule`, seeded
  with **Nina Johnson (2 days)** and **Javier Castro + Mark Labella (5 days)**;
  Troy is deliberately in no tier. That table **changes only by a migration**
  (RLS on, no policy, no grant — like `weekly_insurance_spot_checkers`) and must
  **never** move to `app_config`, which any signed-in user can write. Read it
  through `public.mc_lt_escalation_targets()`.

**The card (PR 2, front-end only — no database change).**
[`src/components/leads/MasterCareLongTermCard.jsx`](src/components/leads/MasterCareLongTermCard.jsx)
sits on `/leads/:id` under the Next Best Action banner.

- **One flag decides everything.** `LeadDetail.jsx` computes
  `mcLtEnabled = isMCLongTermLead(lead, payerAliases) && canUseMcLtTrack(authFunctionalRole)`
  and passes it to the card, the cockpit chip and the banner, so the three can
  never disagree. False — every other payer, every other role — renders nothing
  new and makes **no** `mc_lt_*` request. The RPCs enforce the same two rules
  themselves; the client gate only decides what is shown. It reads the
  **effective** (impersonation-aware) role, so "view as" a caregiver hides the
  card even though the real seat would be allowed.
- **Every call goes through [`src/lib/mcLongTermTrackApi.js`](src/lib/mcLongTermTrackApi.js)**,
  which names only the six RPCs and touches no table (the tables have no client
  policy, so there is no other way in). Each mutator **runs the RPC's dry run
  first**, so a refusal is raised before anything is written and the person sees
  the database's own sentence, never a code (`explainTrackError`).
- The rules the buttons disable on live in
  [`src/lib/mcLongTermTrackView.js`](src/lib/mcLongTermTrackView.js) (pure), each
  pinned against the migration's own text by `mcLongTermTrackCard.test.js`. The
  stage list is NOT redefined there — it still comes from `mcLongTermStages.js`.
- Also added: the cockpit chip "MasterCare Long-Term: `<stage>`", and an
  **optional second argument** to `nextBestAction(lead, mcLt)` so an MC-LT lead's
  next step comes from the TRACK's stage. Called with one argument — which is
  every other call site — the output is byte-identical (tested across all eight
  lead statuses). **The pipeline board and Work list were NOT wired by PR 2**:
  PR 1 shipped only `mc_lt_track_get(lead_id)`, so a board row would have cost
  one request per row. **PR 3 (below) adds the bulk reader and wires them.**
  `MobileLeadDetail` / `MobilePipeline` are still not covered.
- The card never writes `lead.status`, and `LeadDetail`'s old `StageActions`
  switch (which still branches on the retired `pre_assess_scheduled` codes) was
  left exactly as it was — a test pins both.

**The pipeline board and the Work list (PR 3).** Migration
`20261201040612_mc_lt_track_list.sql` adds **one SECURITY DEFINER READ** and
nothing else — no table, no trigger, no policy, no cron job, no `DROP`. Proof
`supabase/tests/mc_lt_track/02_pr3_track_list_rollback_test.sql` (run on live
inside a transaction that ends in RAISE EXCEPTION: **31 PASS, 0 FAIL**, nothing
persisted — the function, the four test leads and the forced track rows were all
rolled back). Ledger max at the time: `20261118145747`.

- **`public.mc_lt_track_list(p_lead_ids uuid[])`** answers a whole screen in ONE
  call. It returns a row only for a lead that is MasterCare Long-Term
  (`is_mc_lt_lead`, by CANONICAL — the check is never restated in this function)
  **and** already has a track row, so a Recuperative, private-pay or no-payer id
  in the array is simply **absent** rather than an error. That is what lets the
  caller hand over every lead on screen.
  - Columns: `lead_id`, `stage`, `stage_label`, `navigator_known_at`,
    `wrap_submitted_at`, `wrap_approved_at`, `referral_sent_at`,
    `last_attempt_at` (newest `followup_attempt` in `mc_lt_track_event`),
    `stage_entered_at`. **No notes text and no navigator name, phone or email** —
    a board chip needs the stage, not the payer's staff contact. A test pins the
    signature, and the proof asserts those four names are absent from it.
  - It is `stable`, takes **no `p_dry_run`** (there is nothing to dry-run), and
    never mentions `public.lead`. **`lead.status` is not read or written**, and
    `lead_status_check` and every `lead` trigger are untouched.
  - **Access is the role half of `mc_lt_assert_access()`, word for word** — same
    sentence, same `42501`, on the REAL `auth.uid()` (never
    `effective_actor_uuid()`, which is for "who did it"). The per-lead half of
    that helper cannot be used here because it RAISES for a non-MC-LT lead.
    `revoke … from public, anon`; **execute for `authenticated` only**.
  - Refuses a **null array** and **more than 500 ids** (both `22023`) — loudly,
    never silently truncated. An empty array is allowed and returns nothing.
  - PR 1's three tables keep their RLS, their (absent) policies and their
    (absent) client grants exactly as they were; the proof re-checks all three.

- **Front end.** `mcLtTrackList()` joins `src/lib/mcLongTermTrackApi.js` as the
  **seventh** named RPC — `mcLongTermTrackCard.test.js`'s allow-list was edited
  deliberately, so a new door cannot appear by accident. The hook is
  [`src/hooks/useMcLtTrackList.js`](src/hooks/useMcLtTrackList.js); the chip is
  [`src/components/pipeline/McLtStageChip.jsx`](src/components/pipeline/McLtStageChip.jsx),
  painting the pure rule `pipelineChip()` in `mcLongTermTrackView.js`. The stage
  list is **not** redefined anywhere here — it still comes from
  `mcLongTermStages.js` (and `mc_lt_stage_label()` on the SQL side).
- **One gate, the same one `LeadDetail` computes:** `canUseMcLtTrack()` on the
  effective (impersonation-aware) PRIMARY functional role from `useAuth()`, plus
  `isMCLongTermLead(lead, payerAliases)` per lead. Outside the five roles the
  pipeline makes **no `mc_lt` request and not even the payer-alias read** (that
  query is gated too), so such a login's page is exactly as it was. The RPC
  enforces the same rules itself; the client gate only decides what is shown.
- **ONE request per screen, however many leads.** `Pipeline.jsx` calls the hook
  **once**, over its FULL lead set, and hands the result to the Board, the Work
  list and Focus. The hook keys on the normalised id list (falsy dropped,
  de-duplicated, **sorted**), so the Work list's name filter, stage filter and
  sort — which only narrow or re-order rows already fetched — cannot cause a
  second fetch. No MC-LT lead on the page means **no request at all**. The
  per-lead reader `mc_lt_track_get` is never used on a list screen.
- **The chip:** teal "MasterCare Long-Term: `<stage>`" when the track is
  running; a quieter grey **"MC-LT: not started"** when the lead is on MasterCare
  Long-Term but nobody has started its track (that is itself the thing to do);
  **nothing at all** for any other payer. On a Work-list row it sits NEXT TO the
  pipeline stage pill and never replaces it. Hover text adds how long the Wrap
  packet has been with MasterCare and when it was last chased — never a
  navigator or a note.
- **"Not started" is suppressed on a FINISHED lead** (review fix, 2026-11-19).
  `lead.status` `placed` or `closed_lost` **with no track** shows **no chip** —
  there is nothing left to start, so the prompt would be noise. Still open (any
  other status, **`on_hold_recheck` included** — a lead on hold is live work)
  keeps the grey chip, and a lead that **has** a track keeps its stage chip
  whatever its status, so a placed or closed lead that ran the track keeps its
  history on screen. The rule is `pipelineChip({ isMcLt, entry, leadStatus })`
  in `mcLongTermTrackView.js`; the suppressed set
  (`CHIP_SUPPRESSED_LEAD_STATUSES`) is **derived** from `assessmentPipeline`'s
  own `MAIN_STAGES` terminal flag plus the one `closed_lost` key (both side lanes
  share `sideLane: true`, so that one cannot be derived), and the status is
  normalised with `normalizeStatus`, so a retired legacy code is never read as
  finished. `lead.status` is READ here and nowhere written. **Where it shows:**
  a placed lead never reaches `PipelineCard` (the Board's Placed column renders
  `PlacedCard`) and is excluded from Focus by `isFocusable`, so this matters on
  the Board's Closed – Lost lane and in the Work list when someone picks Placed
  or Closed – Lost in the stage dropdown.
- **A non-MC-LT card is byte-identical to before this PR** (review fix,
  2026-11-19). `PipelineCard` adds its flex wrapper **only** when `isMcLt` is
  true; the care-level `Badge` is defined once (`careLevelBadge`) and rendered
  bare otherwise. `PipelineWorkRow` adds no wrapper at all (the chip returns
  null, so a suppressed chip leaves no empty element). Pinned by
  `src/components/pipeline/__tests__/mcLtPipelineCardMarkup.test.jsx`, which
  compares the SHA-256 of the whole rendered card against the **pre-PR
  component's** render (baselines taken from merge-base `ba73691`; the file's
  header has the command to regenerate them after an intentional change).
- **Not changed:** `lead.status`, the board's columns, side lanes, drag-drop,
  `MoveToMenu`, the SLA chip and the urgency sort, `StageActions`, the conversion
  dialog, billing, payouts, any edge function. No cron job, task or email (those
  are PR 4). **No new dependency.**
- **Still out of scope:** `MobilePipeline` (a standalone flat list sharing no
  component with the desktop board) and `MobileLeadDetail`. A test pins that
  neither names the track.
- Proofs: `src/lib/__tests__/mcLongTermTrackPipeline.test.js` (59 checks, each
  rule pinned against the migration's own text),
  `src/components/pipeline/__tests__/mcLtPipelineCardMarkup.test.jsx` (23
  checks: the byte-identical baseline hashes, and all four chip cases on both
  the card and the row) and
  `src/components/__tests__/mcLtPipelineGate.client.test.jsx` (23 checks) — the
  latter mounts the **real `/pipeline` page** in jsdom and counts requests,
  because a server render proves nothing about fetching (React Query never
  subscribes under `renderToString`, measured in PR 2). Breaking the gate fails
  8 of those checks.

**Sending the referral email from the card (added 2026-12-01; pending owner approval; not live until merged, the migration applied and the edge function deployed BY HAND).**
Migration `20261201012000_mc_lt_referral_send.sql`, edge function `supabase/functions/mc-referral-send` (**not** in `config.toml`, so a merge does not deploy it; deploy with the default JWT check ON), shared rules `supabase/functions/_shared/mcReferralSend.ts` and `_shared/emailBatching.ts`, proof `supabase/tests/mc_lt_referral_send/01_rollback_test.sql` (BEGIN ... always RAISE; the migration text goes first in the same call).

- **Document:** lead document type `mc_referral`, uploaded on the card (replacing keeps the older rows; the newest is current; the generic "Other Documents" list hides this type so a history row cannot be deleted there). The ADL note ("Resident must require assistance with at least two ADLs ...") shows at Submit Referral Packet.
- **Who:** the same five primary roles and the same MasterCare Long-Term lead gate as the card. The function runs the shared caller check (`authorizeWrapPacketCaller`, now with an optional `roles` list) BEFORE reading the body, then re-checks the lead's payer canonical; the database re-checks both (`mc_lt_actor_can_use`, `is_mc_lt_lead`). `compliance_manager`, `home_director`, `accounting_manager` and caregivers are refused.
- **Protected only since 2027-01-01 (migration `20270104101700`; replaces every mention of Resend, `@inbox` CC / Reply-To addresses and the Resend Idempotency-Key below).** `mc-referral-send`, `mc-navigator-update` and `submit-wrap-packet` send through Paubox (`_shared/pauboxSend.ts`) or not at all: never fall back to Resend. CC and Reply-To are `senioradvisors@` / `residentservices@secure.sacseniorcarecrm.com`. Paubox has no idempotency key, so the same derived key is now the primary key of `protected_email_send`; a try with no answer is "not confirmed" and is not sent again under that key. `submit-wrap-packet` is declared in `config.toml` (`verify_jwt = true`), so a merge deploys it. Invoices are NOT protected (owner decision 2026-12-31: not until it is required).
- **Recipient is never a request parameter.** To = `payer_alias.wrap_packet_submission_email` of the MasterCare Long-Term alias (there is no separate referral column; changing that address changes both the wrap packet and the referral). CC always `senioradvisors@` and `residentservices@inbox.sacseniorcarecrm.com`; Reply-To `senioradvisors@inbox...`. Verified on live (`resend_inbound_webhook_log`, 2026-12-01): a CC'd inbox address gets its OWN inbound event with `to` = that address and lands in its department inbox (placement / resident_services), so neither CC is dropped and MasterCare's reply to the Reply-To lands in the placement inbox.
- **Preview first:** the dialog shows the SERVER's answer (action `preview`): To, CC, Reply-To, subject (`MC REFERRAL PACKET - FIRST LAST`), body, attachments and a size meter. The send button waits for it.
- **Size (owner decision 2026-12-01):** 18 MB of RAW attachment per email (about 24 MB once base64'd). Over that in total: split across N emails (same To/CC/Reply-To, subject suffix " (k of N)"; the preview says "This will send as N emails."). A SINGLE file over 18 MB, or one whose size cannot be read, BLOCKS ("This file is too big to email. Compress it and upload it again, or send it outside the CRM."). **No download-link fallback.** Today the referral is one document, so a split cannot occur for it; the helper is written for the Wrap packet (PR 2).
- **Log and stamp:** every email is one `mc_lt_send_log` row (`send_group`, `part_no`, `part_count`; RLS on, no policy, no client grant; written only by `mc_lt_record_referral_send`, **service_role only**, so a browser cannot write "sent to MasterCare"; read through `mc_lt_send_log_list`). `referral_sent_at/by` is stamped ONLY by the record of the LAST email; first stamp wins. If email k fails, 1..k-1 stay logged, the track is not stamped, the message names email k, and pressing send again continues from k in the same group. An unfinished send is not "already sent". A second complete real send needs the explicit Resend tick and is logged as a new row (`is_resend`). A send does not advance the stage (it must already be at Submit Referral Packet or later).
- **Owner test mode and the live switch:** test mode is for the owner's login only (`OWNER_USER_ID`, enforced in the function); it sends ONLY to the owner's own login email, with no CC and a `[TEST]` banner, and is logged with `test_mode`. **It still stamps `referral_sent_at/by` (the owner's stated proof), so use a test lead; the first REAL send then replaces a stamp that only a test made.** A REAL send is refused until the function secret `MC_REFERRAL_LIVE_SEND` is `on` (set by the owner in Supabase; never `app_config`, which any signed-in user can write).
- **Known limits:** if Resend accepts a middle email and the record then fails, that email is out but unlogged; the message says so, and a retry with the same send id is deduplicated by the Idempotency-Key below (a NEW send id would resend it). Lead documents are not carried onto the resident at conversion (a later PR).

**Hardening from the independent review of #1285 (follow-up PR, draft; migration `20261212060600_mc_lt_referral_hardening.sql`, pending owner approval; the function must be redeployed BY HAND after merge).** Proofs: `supabase/tests/mc_lt_referral_send/02_hardening_rollback_test.sql` (48 PASS on live, rolled back, and on a throwaway cluster), `mcReferralSend.handler.test.ts`, `mcReferralHardening.test.ts`, `src/lib/__tests__/mcReferralSend.test.js`.
- **The attachment must be THIS lead's own file.** Lead documents are stored by `uploadFileToSupabase()` as bucket `resident-documents`, object `<lead_id>/<Date.now()>-<name with everything outside [A-Za-z0-9._-] replaced by _>`, and `lead_document.file_url` is the public URL of that object. `mc-referral-send` refuses (before signing anything) any object that is not exactly that shape for THIS lead: the bucket, two path segments, the first is this lead's id (any letter case), the second a plain name (`isOwnLeadObject`). The refusal says "The referral document is not stored under this lead ..." and names nothing about the file. The database holds the same rule as CHECK `lead_document_mc_referral_own_folder_check`, for `document_type = 'mc_referral'` ONLY (every other type is untouched); it does not look at the host and is case-insensitive on the lead id. Live check before enforcing (2026-12-01): zero `mc_referral` rows, and the one other `lead_document` row already sits in its own lead's folder. A newer bad `mc_referral` row cannot exist now; an older one would shadow the good row until the document is uploaded again.
- **One send at a time per lead.** `mc_lt_send_lock` (one row per lead; RLS on, no policy, no client grant) is taken and released only by `mc_lt_send_lock_acquire` / `_release` (SECURITY DEFINER, service_role only; the acquire repeats the caller's role and MasterCare Long-Term checks). The take is one `INSERT ... ON CONFLICT DO UPDATE ... WHERE expires_at <= now()`, so two simultaneous requests cannot both get it. Time to live 10 minutes (bounded 30 seconds to 30 minutes): a run that crashes blocks that lead for at most that long. The function takes it AFTER the live-send gate and BEFORE it reads the send log, and releases it in a `finally`.
- **A retry cannot email twice.** The dialog makes a new `send_id` each time it is opened **and each time the owner's test checkbox changes**; the function requires it for a send and uses it as `send_group`. Every Resend call carries `Idempotency-Key = mcref-<sha256 of [lead id, document id(s), send_id, part number, test mode, To, CC]>` - a test email and a live email never share a key (review of #1289: a test that Resend accepted but the CRM failed to record, then a live send from the same dialog, got a 409 from the shared key and was logged as sent although nothing reached MasterCare; `mcReferralSend.handler.test.ts` reproduces that sequence). A retry of the same send (timeout, second tab, second press) reuses the key and the same log rows, so it continues from the first email not yet logged; a 409 `invalid_idempotent_request` (the signed attachment URL differs on every attempt, so Resend sees a changed body) is treated as "already accepted by Resend": the handler goes on and records the email like any other send, with no message id - a plain success. The `already_recorded` answer is a different case (the send log already holds that send complete, so nothing is sent or recorded). Not verified against the real Resend service (sending is off): this follows Resend's documented behaviour. A deliberate second send needs the dialog opened again plus the Resend tick.
- **Preview warns, never blocks:** when `track.referral_sent_at` is already set but the send log has no complete send (a stamp made only by an owner TEST send does not warn), the preview returns `referral_marked_sent` and the dialog shows a notice ("This lead is already marked as sent ..."); the real checks are unchanged.
- No change to who may call it, who receives it, or the live-send gate (`MC_REFERRAL_LIVE_SEND` stays unset until the owner sets it).

---

## 13. BACKEND FUNCTIONS — KEY ONES

> **Stale (checked 2026-12-14):** the names below are Base44-era names. They survive only as route keys in `FUNCTION_ROUTES` (`src/api/base44Client.js`) or not at all. The live equivalents (`run_recurring_billing()` / `generate_invoices_for_profile()` in Postgres, the `send-invoices`, `resend-inbound` and `crm-send-messages` edge functions, ...) are mapped in `docs/CRM_MAP.md` §6.

```javascript
// Billing Engine
recurringBillingRun()           // Monthly auto-invoicing — NEEDS SEGMENT REWRITE
manualRecurringBillingRun()     // Admin-triggered version
generateTransferFinalInvoice()  // Pro-rated invoice when resident transfers
claimInvoiceNumber()            // ALWAYS use this — never generate invoice numbers manually
scheduleInvoiceDelivery()       // Queues invoice for delivery
processInvoiceDelivery()        // Sends queued invoices (runs every 15 min)

// Documents
generateInvoiceDocument()       // Invoice PDF (jsPDF, letter size)
generateStatementDocument()     // Statement PDF
emailStatement()                // Sends statement via email

// Hold System
holdNotificationCheck()         // Scheduled — fires MasterCare hold emails
dischargeOverrideReminder()     // Scheduled — 24/48/72h reminders for missing discharge doc
runHoldEvaluation()             // Admin-only test tool — dry_run defaults true

// Collections
collectionsAutomation()         // Creates CollectionCases for overdue invoices
collectionsFollowUpReminder()   // Sends follow-up on open cases
brokenPTPAlert()                // Alerts on broken payment promises

// Communications
resendInboundWebhook()          // Receives inbound emails from Resend
processInboundEmail()           // Routes inbound emails to correct inbox
crmSendMessage()                // Sends outbound email or SMS
telnyxVoiceWebhook()            // Handles ALL Telnyx voice events — DO NOT BREAK
processCallRecording()          // Saves call recordings to CallRecording entity

// Data Maintenance (use with caution)
fixResidentFacilityLinks()      // Re-syncs assigned_facility_id from Assignment chain
fixBedStatuses()                // Re-syncs Bed.status from active Assignments
syncAllResidentLLCIds()         // Re-syncs all Resident.llc_id
reconcileInvoiceStatuses()      // Fixes invoice status inconsistencies
consistencyAudit()              // 18-point data integrity check
```

---

## 14. KEY PAGES REFERENCE

```
/pipeline                   Kanban board — active leads by stage
/leads/:id                  Lead detail with assessment timeline
/residents                  Resident directory
/residents/:id              Resident detail (profile, billing, care, compliance, docs)
/roster                     Active placement roster
/occupancy                  Facility occupancy dashboard
/transfers                  Transfer management
/transactions               Bank transaction list
/expense-coding             Transaction coding queue
/collections                Collections queue
/billing-activity           AR billing activity
/communications             CRM inbox (SMS + email + internal chat)
/call-recordings            IVR call recordings dashboard
/user-management            Admin user management with is_active toggle
/daily-operations           Daily care home operations
/system-health              System integrity dashboard
/data-audit                 18-point consistency audit
/audit-log                  Universal audit trail (audit_log): who, when, old → new
/AccountingAuditLog         Retired — redirects to /audit-log
/WorkflowBuilder            Workflow automation rules
```

---

## 15. PATTERNS & CONVENTIONS

### Data fetching pattern
```javascript
const data = await base44.entities.EntityName?.filter(query, "-created_date", 50) || [];
```

### Entity update pattern
```javascript
await base44.entities.EntityName.update(id, { field: value });
```

Supabase returns at most 1,000 rows per request, silently. Any fetch that can exceed that must use the paginated helper (`listAll`/`filterAll`/`paginate` in `src/lib/paginatedFetch.js`), never a raw `.list()`/`.filter()` call with a limit >= 1000 or a bespoke offset-loop — see that file's header comment and `scripts/lint-fetch-limits.mjs`.

### Printing: no company name
Every printout goes without the browser's header / footer and without the company name (owner rule 2026-12-29). `src/lib/printChrome.js` (installed in `main.jsx`) does it for in-app printouts; a document printed in its own window must include `NO_BROWSER_HEADER_CSS` in its `<style>`. Give a printout a plain title with `data-print-title`. The app frame (sidebar, top bars, phone tabs, banners) carries `data-print-hide`; a new frame element that shows on every page must carry it too, and no printed page or print title may contain the company name (`hasCompanyName`, `printChrome.test.js`).

### Timestamp normalization
```javascript
const normalized = ts.endsWith('Z') ? ts : ts + 'Z';
new Date(normalized).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' });
```

### Circular import prevention
- Never create `.js` shim files that re-export `.jsx` files
- Import explicitly with `.jsx` extension when needed
- If Vite shows "Detected cycle while resolving name 'default'", look for shim files and delete them

### Facility display name
```javascript
// UI: show with prefix
`#${facility.home_number} ${facility.name}`
// PDFs/external docs: strip prefix
facility.name.replace(/^#\d+\s*/, '').trim()
```

---

## 16. STATEMENT ARCHITECTURE

**Facility filter for payments:** Must derive from `invoiceMap[payment.invoice_id]?.facility_id`

**Running balance formula:** Start from `openingBalance`. Each row: `balance += row.amount` (invoices = positive, payments/credits/write-offs = negative).

**PDF:** Generated by `generateStatementDocument()`. Must receive clean facility name (no `#NN` prefix).

---

## 17. WHAT NOT TO BREAK

1. **Invoice balance** — must accurately reflect `total - payments_applied - credits_applied - write_offs_applied`
2. **Statements facility filter** — Payment rows must derive facility from `invoiceMap` lookup
3. **Hold record integrity** — One hold record per hold event; transitions append to `hold_reason_history`
4. **MasterCare email routing** — Hold notifications use `hold_notification_email`, NOT `invoice_email`
5. **TEST_MODE** — Email redirects must still work when `TEST_MODE=true`
6. **LLC chain** — All invoice/payment creation must pass `llc_id` derived from `Assignment → Facility → llc_id`
7. **Invoice number uniqueness** — Always use `claimInvoiceNumber()`, never generate manually
8. **IVR call routing** — Do not change `telnyxVoiceWebhook` auth or client initialization
9. **Department access control** — Placement agents must never see billing threads and vice versa
10. **is_active gate** — Troy Johnson must always have access regardless of any flags

---

## 18. WHAT NOT TO DO

- Do NOT push directly to main
- Do NOT reuse already-merged branches
- Do NOT declare a fix complete without reading back the changed code
- Do NOT apply fixes to only one layout branch — always check supervisor AND regular user views
- Do NOT send invite emails to users without explicit permission
- Do NOT run any seed function without explicit permission
- Do NOT modify `recurringBillingRun` without explicit approval — this is the live billing engine
- Do NOT use `asServiceRole` for external webhook functions
- Do NOT generate invoice numbers manually — always use `claimInvoiceNumber()`
- Do NOT use `Resident.llc_id` as source of truth — always derive from Assignment chain
- Do NOT clone BillingProfiles on transfer
- Do NOT change `telnyxVoiceWebhook` auth/client initialization without explicit permission

---

## 19. TESTING CHECKLIST (for billing changes)

Before any billing-related PR is merged, verify:

- [ ] Full payment: Invoice $200 → Pay $200 → balance = 0, status = paid
- [ ] Partial payment: Invoice $200 → Pay $50 → balance = $150, status = open
- [ ] Multiple payments: Pay $50 + $150 → balance = 0, both visible in history
- [ ] Payment reversal: Pay $200 → Delete → balance returns to $200
- [ ] Transfer billing: Resident transfers mid-month → both facilities billed correctly, no gap, no overlap
- [ ] MasterCare hold (Recup): Day 0–1 billed → Day 2+ = $0 → notification at 48h
- [ ] MasterCare hold (Long-Term): Day 1–15 = 100% → Day 16–31 = 50% → Day 32+ = $0
- [ ] Billing run idempotency: Run billing twice → no duplicate invoices
- [ ] Facility name in PDF: No `#NN` prefix appears in any PDF output

---

*Last updated: May 2026*
