# Domain index — where the project's knowledge already lives

This is an **index, not a replacement**. It points at the documents that already define the rules. Read the row for the area you are changing *before* you plan. If a row and the document disagree, the document wins; fix the row.

Every relative link here is checked by `src/lib/__tests__/agent/domainIndex.test.js`, so a moved or deleted document fails CI.

**Evidence rule for every claim you write down** (from [CLAUDE_OPERATING_RULES.md](../../CLAUDE_OPERATING_RULES.md)): tag it **[VERIFIED]** (you read or ran it this session), **[REPORTED]** (someone or a document said it) or **[INFERRED]** (you concluded it). State "This is proven when ___" before the work. Do not use *fixed / working / verified / done / complete* until that test has run.

## 1. Always read first

| Document | Why |
|---|---|
| [CLAUDE.md](../../CLAUDE.md) | Project instructions: Git workflow (section 1), verify-before-done (2), absolute architecture rules (3), source-of-truth map (4), **database migrations (0A)**, deployment (11). Platform is Supabase + Netlify; `@/api/base44Client` is a legacy alias for the Supabase client. |
| [CLAUDE_OPERATING_RULES.md](../../CLAUDE_OPERATING_RULES.md) | Eight rules born from five real failures: tag claims, define the test first, banned words, weaker claim, second agent on money, read the field, never disable a guard, edit the canonical copy. |
| [BILLING_GUARDRAIL.md](../../BILLING_GUARDRAIL.md) | Locked billing paths, locked payer-alias rules, the exact-form authorization an AI must obtain, and the Modification log. |
| [protected-paths.json](protected-paths.json) | Machine-readable protected paths and tiers (CI, hooks, CODEOWNERS all read it). |
| [AUTONOMOUS_WORKFLOW.md](AUTONOMOUS_WORKFLOW.md) | The agent lifecycle, risk tiers, repair cap, PR template, manual GitHub setup. |

## 2. By area

### Billing, invoices, statements
- [BILLING_GUARDRAIL.md](../../BILLING_GUARDRAIL.md) — locked engine and rules (tier 3).
- [src/BILLING_ARCHITECTURE.md](../../src/BILLING_ARCHITECTURE.md), [src/PRIVATE_PAY_BILLING_RULES.md](../../src/PRIVATE_PAY_BILLING_RULES.md), [src/BILLING_CONTACT_ARCHITECTURE.md](../../src/BILLING_CONTACT_ARCHITECTURE.md), [src/BILLING_CONTACT_INTEGRATION_VERIFICATION.md](../../src/BILLING_CONTACT_INTEGRATION_VERIFICATION.md).
- [src/DUPLICATE_PREVENTION_IMPLEMENTATION.md](../../src/DUPLICATE_PREVENTION_IMPLEMENTATION.md) — invoice idempotency.
- [docs/DISCHARGE_OPEN_INVOICE_BACKFILL_REVIEW.md](../DISCHARGE_OPEN_INVOICE_BACKFILL_REVIEW.md), [docs/pr2-llc-id-backfill-plan.md](../pr2-llc-id-backfill-plan.md).
- Live function text: `supabase/functions-snapshot/` ([README](../../supabase/functions-snapshot/README.md)).

### Payments, vendors, Check Register, payouts, 1099
- [docs/PAYMENT_1099_ARCHITECTURE.md](../PAYMENT_1099_ARCHITECTURE.md) — **single source of truth (the sacred quad); section 12 is the contract every PR honors. No stored derived totals.**
- [docs/payee-vendor-checkregister-plan.md](../payee-vendor-checkregister-plan.md), [docs/VENDOR_RULE_SCHEMA_SYNC.md](../VENDOR_RULE_SCHEMA_SYNC.md).
- [docs/PAYMENTS_TDZ_CRASH.md](../PAYMENTS_TDZ_CRASH.md) — why `src/components/payments` has stricter lint.
- [docs/ACCOUNTING_EXCEPTIONS_ARCHITECTURE.md](../ACCOUNTING_EXCEPTIONS_ARCHITECTURE.md), [docs/reconciliation-audit.md](../reconciliation-audit.md), [docs/reconciliation-roadmap.md](../reconciliation-roadmap.md), [docs/QUICKBOOKS_LEGACY_ROWS_IN_REPORTS_AUDIT.md](../QUICKBOOKS_LEGACY_ROWS_IN_REPORTS_AUDIT.md), [docs/RESERVE_DATA_ENTRY_GAPS.md](../RESERVE_DATA_ENTRY_GAPS.md).

### Transportation (MotiveCare + private rides, PNI backbilling, driver payouts, 1099)
No dedicated architecture document exists; the design record is the migration headers. Read, in order:
1. `supabase/migrations/20261013171758_transportation_rides_phase1.sql` — ride columns, `transport_driver`, pricing/LLC trigger.
2. `supabase/migrations/20261013194221_transportation_rides_phase3_pni_sync.sql` — PNI charge sync, paid-ride lock.
3. `supabase/migrations/20261021035123_transport_paid_ride_price_lock.sql` — price-input lock on paid rides.
4. `supabase/migrations/20261021035125_transportation_payouts_phase4.sql` — `record_transport_payout`, pay periods, category 240 vs 960.
5. `supabase/migrations/20261021035127_transportation_phase5_1099_tracking.sql` — W-9 / 1099 YTD and auto-flag.
6. `supabase/migrations/20261002204029_transportation_private_company_type.sql`, `supabase/migrations/20260930152034_transportation_payment_reminder_tasks.sql`.
- Client mirrors (each pinned by a test): `src/lib/transportRides.js`, `src/lib/transportRidePricing.js`, `src/lib/transportPayouts.js`, `src/lib/transportationType.js`. UI: `src/components/residents/TransportationTab.jsx`, `src/pages/TransportationPayouts.jsx`.
- Proofs: `supabase/tests/transportation_rides/` via `scripts/verify-transportation-rides-sql.sh`. Rollback: [docs/runbooks/transportation_phase1_rollback.sql](../runbooks/transportation_phase1_rollback.sql).
- Payments side: [PAYMENT_1099_ARCHITECTURE.md](../PAYMENT_1099_ARCHITECTURE.md). Touching payout or PNI code is protected (tier 2 or 3).

### Tasks, alerts, routing
- [docs/TASK_ROUTING_AND_VERIFICATION.md](../TASK_ROUTING_AND_VERIFICATION.md), [docs/TASK_ERROR_FOUND_ROUTING.md](../TASK_ERROR_FOUND_ROUTING.md) — **read before any task-module work.** Only `executive_director`, `app_manager` or the `operations` token change `task.assigned_to`.
- [docs/runbooks/scheduled-functions.md](../runbooks/scheduled-functions.md) — cron and scheduled functions.

### Database, migrations, deploys
- [CLAUDE.md](../../CLAUDE.md) **section 0A** — the standing migration rules (merge a file; never `apply_migration`; unique, later-than-ledger versions; verify after merge).
- [docs/MIGRATION_CUTOVER_PLAN.md](../MIGRATION_CUTOVER_PLAN.md) — verified record and the held-PR sequence. ([docs/MIGRATION_CI_GATE.md](../MIGRATION_CI_GATE.md) is historical only.)
- [src/SUPABASE_FULL_MIGRATION.md](../../src/SUPABASE_FULL_MIGRATION.md), [src/SUPABASE_BUCKET_ARCHITECTURE.md](../../src/SUPABASE_BUCKET_ARCHITECTURE.md), [src/SUPABASE_STORAGE_POLICY.md](../../src/SUPABASE_STORAGE_POLICY.md).
- Guards: `scripts/lint-migrations.mjs`, `.github/recovered-migrations.txt`, `scripts/verify-*-sql.sh`, `supabase/tests/`.

### Data fetching, performance
- [docs/PAGINATED_FETCH_AUDIT.md](../PAGINATED_FETCH_AUDIT.md) — the 1,000-row silent cap; use `src/lib/paginatedFetch.js`.

### Architecture guardrails (any new feature)
- [src/ARCHITECTURE.md](../../src/ARCHITECTURE.md) — source-of-truth table and the 10-question developer checklist.
- [docs/RESIDENT_NOTES.md](../RESIDENT_NOTES.md), [docs/CAREGIVER_LINK_TIMEOFF.md](../CAREGIVER_LINK_TIMEOFF.md), [docs/scheduling_split_shift_migration.md](../scheduling_split_shift_migration.md), [docs/scheduling_split_shift_payout_gap.md](../scheduling_split_shift_payout_gap.md).

### Open items and playbooks
- [docs/followups.md](../followups.md).
- [docs/RSC_30_DAY_CHECKLIST.md](../RSC_30_DAY_CHECKLIST.md), [docs/RSC_FIRST_30_DAYS_PLAYBOOK.md](../RSC_FIRST_30_DAYS_PLAYBOOK.md).

### Historical — do not follow as instructions
- [docs/BASE44_PLATFORM_GUIDE.md](../BASE44_PLATFORM_GUIDE.md) (Base44 is retired), [docs/MIGRATION_CI_GATE.md](../MIGRATION_CI_GATE.md), `docs/archive/`. Some other documents still contain Base44-era statements (for example `PAYMENT_1099_ARCHITECTURE.md` rule 8 and CLAUDE.md sections 7 and 19); the current platform is Supabase + Netlify. Report such stale lines to the owner instead of silently rewriting them.

## 3. Known stale or conflicting statements (reported, not fixed here)
- `supabase/config.toml` header comment mentions an `apply-prod` workflow and `SUPABASE_DB_URL`; CLAUDE.md section 0A says neither exists.
- `.github/CODEOWNERS` lists `base44/**` paths that no longer exist in the repo (kept: BILLING_GUARDRAIL.md still names them).
- CLAUDE.md footer says "Last updated: May 2026" though it contains later entries.
