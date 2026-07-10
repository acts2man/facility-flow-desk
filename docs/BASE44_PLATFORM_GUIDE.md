# Base44 Platform Reference Guide

> **⚠️ RETIRED — HISTORICAL CONTEXT ONLY.** Base44 is decommissioned. This app now runs on **Supabase (Postgres)** with build/deploy via **Lovable**. Nothing in this document is current operational guidance — it is retained only for historical/archaeological reference (old incidents, migration provenance). For the current stack and deployment flow, see `CLAUDE.md` §0 and §11.

**Source:** Base44 AI direct response, May 14, 2026
**Status:** RETIRED (historical). Was: authoritative reference for the Base44 backend, now decommissioned.
**Purpose (historical):** Prevented data loss and environment confusion during the Base44 era. Read before any bulk operation — _on Base44, which no longer applies._

---

## QUICK REFERENCE CARD

| Item | Rule |
|------|------|
| Production verification | Read any record → confirm `environment: null` ✅ |
| AI write safety rule | "This session is read-only. Confirm before any write." |
| Before bulk ops | CSV export → dry_run review → explicit confirm |
| Recovery window | 30 days via Dashboard → Data → Recently Deleted |
| Scheduled automations | 14 active, ZERO perform deletions |
| Dev shard | Ephemeral only — never use for data you intend to keep |

**Destructive functions (manual trigger only, admin required):**
- `wipeMockDataForGoLive` — requires `confirm: "WIPE_FOR_GOLIVE"`
- `deleteAllTestTransactions` — requires `confirmed: true`

---

## SECTION 1: ENVIRONMENT IDENTIFICATION

### Three environments exist

| Environment | Location | Data Persists? | Published App Uses It? |
|---|---|---|---|
| **Production** | Base44 cloud | ✅ Yes, permanently (30-day soft delete) | ✅ Always |
| **Test** | Base44 cloud (separate DB) | ✅ Yes | ❌ Never |
| **Dev** | Local machine only | ❌ In-memory, clears on restart | ❌ Never |

### How to identify each

**Production:**
- `environment: null` on all records
- URL has no special parameter OR shows `?base44_data_env=prod`
- Who writes: User (app UI), scheduled automations, entity automations, backend functions, Base44 AI builder tools
- Persists: Yes — permanently, with 30-day soft-delete recovery

**Test:**
- Enabled via Dashboard → Settings → App Settings → "Test Data" toggle
- Preview shows a visual indicator when test mode is on
- Who writes: User (via preview with test mode on), AI builder tools when `data_env="dev"` is passed
- Persists: Yes, until manually cleared

**Dev:**
- `environment: "dev"` on records
- Only exists during local CLI `base44 dev` sessions
- Who writes: Local CLI only
- Persists: **NO — in-memory, destroyed when CLI stops**
- This is where the 103 BankTransactions were lost on May 14, 2026

### How to verify you're in Production right now

**Definitive check:** Ask Base44 AI to read 1 record from any entity and confirm `environment: null`. Takes 2 seconds. Do this before any bulk operation.

---

## SECTION 2: WRITE PATHS — WHERE DATA LANDS

| Action | Lands In |
|--------|----------|
| Click "Add Account" in /bank-accounts | ✅ Production |
| CSV import wizard at /bank-import | ✅ Production |
| Code a transaction in /expense-coding | ✅ Production |
| Create a CardHolder via /cardholders | ✅ Production |
| Edit any existing record in any page | ✅ Production |
| Scheduled/entity automations | ✅ Production |
| Base44 AI calls `create_entity_records` via builder tools | ⚠️ Production **by default**; goes to dev shard only if `data_env="dev"` explicitly passed |
| Base44 AI calls `seedTestData` function | ✅ Production (backend function targets Production unless scoped otherwise) |
| GitHub push to main branch | 📐 Schema/code only — zero data changes |

**Critical rule:** Every user action in the app preview and every running automation always writes to Production. The dev shard is only accessible via Base44 CLI or explicit `data_env="dev"` in builder tool calls.

---

## SECTION 3: DESTRUCTIVE OPERATIONS

### Highest-risk functions

**`wipeMockDataForGoLive`** ⚠️ HIGHEST RISK
- Deletes ~35 entity types — Residents, Leads, BillingProfiles, AccountingInvoices, AccountingPayments, InvoiceLineItems, BankTransactions, CollectionCases, JournalEntries, CareNotes, Assessments, LIC602Records, InsuranceWorkflows, ResidentDocuments, Shifts, TimeLogs, more
- Preserves: Facility, Room, Bed, LLC, BankAccount, PayerAlias, ChartOfAccounts, ExpenseCategory, VendorRule, Staff, User
- Trigger: Manual HTTP POST only — never scheduled
- Environment: Production (uses `base44.asServiceRole`)
- Confirmation: Requires `{ mode: "execute", confirm: "WIPE_FOR_GOLIVE" }` — dry_run returns preview without deleting. Admin role required.
- Backup: Creates pre-golive JSON backup in Supabase before deleting (unless `skip_backup: true`)

**`deleteAllTestTransactions`** ⚠️ HIGH RISK
- Deletes ALL BankTransaction records — no filter, every row
- Trigger: Manual HTTP POST only — never scheduled
- Environment: Production (uses `base44.asServiceRole`)
- Confirmation: Requires `{ confirmed: true }`. Without it, returns count only. Admin role required.

### Other functions with partial delete/mutate behavior

- `cleanupDuplicateResidents` — merges/deletes duplicate Resident records
- `cleanupOrphanedTransactions` — deletes BankTransactions with no linked data
- `cleanupExpenseCategories` — removes/archives unused categories
- `cleanupCorruptedAttachments` — removes attachment records with bad URLs
- `wipeInsuranceTestData` — deletes InsuranceWorkflow/Policy test records
- `fixBedStatuses`, `fixBillingHierarchy`, `fixResidentFacilityLinks` — bulk updates (mutate, don't delete)

### Scheduled jobs that could delete records

**None of the 14 active automations perform deletions.** All are read/write or audit-only:

| Automation | Schedule | What It Does |
|---|---|---|
| Daily Billing Audit | Daily 6am PT | Reads invoices, sends email summary |
| Sync Delivery Queue Alerts | Every 30 min | Syncs SystemAlert records |
| Daily LOA/Authorization Expiration Check | Daily | Creates alerts for expiring auths |
| Retry Failed Invoice Emails | Every 30 min | Retries email delivery |
| Cancel Reminder Tasks on Payment | Daily | Cancels payment reminder tasks |
| Daily Undeposited Funds Check | Daily | Creates alerts for unmatched funds |
| Daily Recurring Billing Run | Daily 9am PT | Generates invoices |
| Trigger Overdue Invoices on Profile Create | On BillingProfile create | Generates catch-up invoices |
| Catch-Up Invoice on Billing Setup Complete | On BillingProfile update | Generates invoices |
| + ~5 more entity automations | Various | Alert/audit creation only |

**Verdict:** No scheduled automation can delete Production data.

### AI guardrails (partial only)

There is **no platform-level guardrail** preventing Base44 AI from calling destructive functions. The AI is constrained by:
- Confirmation strings on the functions themselves (`WIPE_FOR_GOLIVE`, `confirmed: true`)
- Admin role gate (Troy is admin, so this gate doesn't block AI)
- Its own instructions and judgment

**Your mitigation:** Always ask the AI to describe what a function does before invoking it. Never say "run wipeMockData" — always require a dry_run result first.

---

## SECTION 4: AI TOOL SAFETY

### Where AI write tools land

`create_entity_records` without `data_env` parameter → Production
`create_entity_records` with `data_env="dev"` → dev shard (ephemeral, destroyed at session end)

This is what destroyed the 103 BankTransactions on May 14, 2026.

### Read tools

`read_entities` always reads from Production. There is no way to read from the dev shard after a session ends. Once a dev shard session is over, data is unrecoverable.

### Conversational rule (recommended for every Base44 AI session)

Start every session with:
> "This session is read-only for Production. Any write you want to make must be explicitly confirmed by me first."

The AI will honor this. There is no platform toggle for this — it's a conversational rule.

### All builder tools that can mutate Production

| Tool | What It Can Do |
|------|----------------|
| `create_entity_records` | Insert new records into Production (or dev if `data_env="dev"`) |
| `update_entities` | Bulk-update records matching a query filter |
| `delete_entities` | Bulk-delete records matching a query filter |
| `import_data` | Append records from uploaded CSV/Excel/JSON file |
| `test_backend_function` | Execute any backend function — including destructive ones |
| `write_file` / `find_replace` | Modify source code (schema changes, page logic) |
| `create_automation` / `manage_automation` | Create or modify scheduled jobs |

### Read-only tools (cannot mutate)

`read_entities`, `read_file`, `get_runtime_logs`, `search_base44_docs`, `list_automations`, `capture_app_preview_screenshot`

---

## SECTION 5: BACKUP AND RECOVERY

### What Base44 provides

**Soft-delete only — no point-in-time snapshots.**

Every deletion is soft:
- Record marked `is_deleted: true`
- `deleted_date` stamped
- Records recoverable for **30 days** from Dashboard → Data → Recently Deleted view
- After 30 days: **permanently gone, no recovery**

### Restore process (within 30 days)

1. Go to Dashboard → Data
2. Select the entity table
3. Click ⋯ (More Actions) → Recently Deleted
4. Find and restore the record

### What's NOT available

- ❌ Time-travel queries ("show me records that existed yesterday at noon")
- ❌ Audit log
- ❌ Change Data Capture (CDC) stream
- ❌ Point-in-time database backups

### Limited audit options

- BillingAuditLog entity (limited to billing actions the app explicitly logs)
- Supabase JSON dumps created by `wipeMockDataForGoLive`
- Manual CSV exports from Dashboard → Data → Export

### Delete semantics

Soft deletes — `is_deleted: true` + `deleted_date` set. Records remain in the database and are retrievable via Recently Deleted UI for 30 days. The Base44 SDK filters them out of normal queries automatically.

---

## SECTION 6: VERIFICATION HABITS

### Before any bulk operation (import, mass-create, wipe)

1. **Verify environment:** "Read 1 record from [entity] and confirm `environment: null`"
2. **Dry-run destructive functions:** Ask for `mode: "dry_run"` first and review row counts
3. **Export backup:** CSV export from Dashboard → Data → Export for affected entities
4. **State explicitly:** "This operation targets Production — confirmed"

### Cannot require platform-level Production write confirmation

The app UI has no built-in "you're about to write to Production" prompt. Could be built as a custom feature in the CRM, but Base44 has no system toggle for this.

### Recommended workflow

**For feature development:**
- Use Base44 preview with Test Data mode enabled (Dashboard → Settings → Test Data)
- Ask AI to seed test records with `data_env="dev"` explicitly stated
- Never run schema changes and expect data to survive — schema changes can affect data

**For real operations:**
- Use the live published app URL, not the editor preview, for data entry
- Before any bulk operation: CSV export first, then proceed
- Keep this document open and verify environment before anything destructive

---

## SECTION 7: PLATFORM GOTCHAS

### The editor preview writes to Production by default

No "safe preview mode" for data. The preview iframe at `app.base44.com/preview/...` is live Production data unless Test Data mode is explicitly toggled in Dashboard settings.

### Scheduled automations fire in Production always

Daily Recurring Billing Run is generating real invoices daily. No staging environment for automations.

### `asServiceRole` bypasses all RLS

Any backend function using `base44.asServiceRole` can read and write any record regardless of user permissions. All destructive functions use this.

### The dev shard is a trap

When AI calls `create_entity_records` with `data_env="dev"`, records are only accessible during that specific builder session. The moment the conversation context resets or the session ends, they're gone. **Never use the dev shard for data you intend to keep.**

### Entity schema changes do not migrate data

Adding a new field to an entity schema does not populate the field on existing records. They'll return null for it. No automatic migration.

### No row-level locking

If two automations or two users write to the same record simultaneously, last write wins. No optimistic locking, no conflict detection.

### Rate limits are real

`wipeMockDataForGoLive` was built with 75ms delays and retry logic because Base44's API rate-limits bulk operations. Aggressive parallel deletes hit 429 errors.

### Schema storage and deployment model (corrected May 2026)

**Authoritative source:** Base44's internal database. Schema definitions are records in Base44's metadata store, not files in this repo.

**Two ways to modify a schema:**

1. **Base44 AI's `write_file` tool** — proven path. When the AI invokes `write_file` with a path like `entities/EntityName.json`, the call updates the internal schema record directly and the change is live immediately (the path is Base44's addressing convention for the metadata store, not a GitHub-mirrored file path).

2. **GitHub commit to `entities/EntityName.json` at repo root** — per Base44, a two-way sync between GitHub and the internal schema store is active. Committing a new or updated `entities/*.json` file should propagate to the platform. **This direction has never been exercised for this app.** No `entities/` directory has ever existed in the repo's git history; the May 14 VendorRule fix used path (1).

**Verification status:** Phase 1a (Vendor + CheckRegister entities) will be the first real test of the GitHub→Base44 sync. Until that ships and verifies, treat path (2) as **unverified**. If schemas committed via GitHub PR don't appear in Base44 after merge, fall back to path (1) — ask Base44 AI to `write_file` the same JSON content to deploy.

**The `base44/entities/*.jsonc` files are dead documentation.** That path is neither read by Base44 nor part of any sync. Every JSONC schema edit committed there since project inception has been ignored by the platform. Fate tracked as FU-24; sync verification tracked as FU-28.

---

## SECTION 8: OFFICIAL BASE44 DOCS

The official docs at docs.base44.com cover:
- Testing your app with test data — how to enable Test Data mode
- Managing your app data — deletion, restore, export
- Local development overview — CLI dev environment

**Core Base44 recommendation for businesses running real data:** Enable Test Data mode in Dashboard settings and develop features against the test database, only promoting to Production when ready.

---

## CONFIRMED FACTS ABOUT THIS APP (Sacramento Senior Care CRM)

- **App ID:** `69c4c32065e536b51efb03db`
- **Owner email:** troy@reputationguardians.net
- **Role:** App Manager (admin)
- **Production state:** Live, used for real billing operations
- **Real residents:** Currently ~20 in Production (May 14, 2026)
- **Real LLCs:** 15 (LLC-0001 through LLC-0015)
- **Real Facilities:** 20 active
- **Real billing data:** ~40 open invoices, 1 processed payment
- **Test Data mode:** Currently NOT enabled — preview writes to Production

---

## INCIDENT LOG

### May 14, 2026 — 103 BankTransactions and 7 BankAccounts lost

**What happened:** During verification work for the llc_id format bug fixes (PR #43, #53, #59), Base44 AI used `create_entity_records` with implicit `data_env="dev"` to seed test BankAccounts and import a CSV. These records went to the ephemeral dev shard, not Production. When the builder session ended, all data was destroyed.

**What was lost:**
- 7 BankAccount records (manually recreated via app UI in Production after discovery)
- 103 BankTransaction records (re-imported via /bank-import in Production)
- 1 SMUD coding (the original verification milestone — needs to be re-tested)

**What was NOT lost:**
- 20 real Residents (in Production)
- 40 real AccountingInvoices (in Production)
- 15 LLCs, 20 Facilities, all real configuration (in Production)
- VendorRule schema fix (applied to Production via Base44 AI editing `entities/VendorRule.json` directly)

**Root cause:** Base44 AI builder tools default to `data_env="dev"` for some operations. The dev shard is ephemeral and destroys data at session end. Until May 14, this behavior was undocumented in our project knowledge.

**Prevention going forward:** Verify environment before any bulk operation. Use the conversational rule "This session is read-only for Production — confirm before any write." Manual UI actions in the published app are always Production-safe.
