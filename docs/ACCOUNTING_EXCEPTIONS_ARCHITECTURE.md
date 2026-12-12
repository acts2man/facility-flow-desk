# Accounting Exceptions — Architecture

## Project Briefing Addendum

---

## 0. What this is

A Leadership-only detection layer that scans checks/payouts, expense coding,
deposits/billing, bank reconciliation, corrections, and billing setup for
patterns worth a human's attention, and persists findings so they can be
triaged (Resolved / Not an error) without re-deriving every day. It is
**detection only** — nothing in this feature writes to `accounting_invoice`,
`billing_profile`, `assignment`, `check_register`, or any other billing table.
The only tables it writes are `accounting_exception` itself (via
`accounting_exceptions_scan_and_persist()` / `resolve_accounting_exception()`)
and, indirectly, `audit_log` (via the trigger this feature attached — see
§4).

## 1. Access

"Leadership" for this feature is the same role set
`_can_read_audit_log()` already uses: `executive_director`, `app_manager`,
`it_department`, `compliance_manager`. Enforced at three layers:

- **RLS** on `accounting_exception` (`_is_accounting_exceptions_leadership()`),
- **inside** `accounting_exceptions_scan()`, `accounting_exceptions_scan_and_persist()`,
  and `resolve_accounting_exception()` (all `RAISE EXCEPTION` for anyone else),
- the `/accounting-exceptions` page's client-side gate (`src/pages/AccountingExceptions.jsx`) —
  belt-and-suspenders only; the RLS/RPC gates are the real enforcement.

The daily digest email goes to **one configured recipient only** (function secret
`ACCOUNTING_EXCEPTIONS_DIGEST_TO`), nobody else. While `app_config.email_sandbox` is armed it goes ONLY to
`SANDBOX_REDIRECT_EMAIL` instead, and with either address missing the function refuses to scan or send. No request field can
override that (see `docs/security/SEC_F_ACCOUNTING_DIGEST.md`).

## 2. Table

```
accounting_exception
  exception_key    -- stable natural key: "<rule>:<entity_type>:<entity_id>", UNIQUE
  exception_type   -- the rule name, e.g. 'check_amount_mismatch'
  severity          -- low | medium | high
  entity_type / entity_id / link
  amount, entered_by, entered_at, detail
  status            -- open | resolved | not_an_error
  resolved_by, resolved_at, resolution_note
  first_seen_at, last_seen_at
```

`accounting_exceptions_scan_and_persist()` upserts on `exception_key`: a
re-run refreshes `severity`/`detail`/`amount`/`last_seen_at` on a still-open
row, but **never** resurrects a `resolved` or `not_an_error` row's `status` —
that only changes through `resolve_accounting_exception()`. This is what lets
the digest email query (`status = 'open'`) stay quiet on a rule a human has
already triaged, even though the underlying condition is still technically
true.

## 3. Rules — checks & payouts

| Rule | What it checks |
|---|---|
| `check_amount_mismatch` | `check_register.amount` ≠ the linked `disbursement_entry.net_disbursement` |
| `staff_paid_via_general_check` | `check_register.vendor_id` → `vendor.staff_id` is set, but the check has no `disbursement_entry_id` and isn't `check_type = 'payroll'`. **TUNED 2026-09-11 (migration `20260911153313_accounting_exceptions_tuning_rules_1_2_3`):** only fires for `check_register` rows with `created_at` after the rule's go-live timestamp, **2026-09-11T15:33:13Z**. Historical/imported general checks that predate go-live are never retroactively flagged. Hit count before tuning: 304 (100% historical/imported). Hit count after: 0 (watches only new activity from go-live forward). |
| `payout_owed_no_check` | `disbursement_entry.net_disbursement > 0`, no `check_register_id`, `payment_status` not sent/cleared/voided, and `paid_date` is 3+ days past |
| `duplicate_check_number` | Same `check_number` on the same `bank_account_id`, more than once, neither voided. **TUNED 2026-09-11:** restricted to numeric check numbers (`check_number ~ '^[0-9]+$'`) — ACH/transfer references like `WF-...` / `ACH-...` are shared by design across payments and are not duplicate paper checks. Hit count before tuning: 54. Hit count after: 8. |
| `check_number_cross_account_reuse` | Same number + amount + vendor appears on **two different** bank accounts |
| `check_outstanding_over_30_days` | `status = 'outstanding'` and `check_date` is 30+ days old. **TUNED 2026-09-11:** only fires when the paying `bank_account` has at least one imported `bank_transaction` row dated within `check_date .. check_date + 30` — without bank data for that window there's no way to know whether the check cleared, so it's excluded rather than flagged as a false positive. Hit count before tuning: 402. Hit count after: 35. |
| `billing_start_date_issue` | *(rules table entry in §6 below)* — logic **left unchanged** in the 2026-09-11 tuning pass. 10 sample hits were pulled instead so the rule's calibration can be reviewed before any tuning — see the addendum at the end of this section. |

## 4. Rules — expense coding

| Rule | What it checks |
|---|---|
| `uncategorized_expense_category` | `category_id` = the live "999 Uncategorized / Unknown" category (`3c326431-c3c3-438c-9ab0-56217aa8921a`, confirmed live, not guessed) |
| `vendor_category_drift` | A vendor with 4+ coded checks, where this check's category isn't that vendor's majority category |

Not implemented in Phase 1 (documented gap, not silently dropped): "recurring
charge with no prior approval marker" and "first-ever charge from a brand-new
vendor" — there is no approval-marker column on `check_register` today, and a
robust "recurring cadence" detector needs more tuning time than this pass
had. "Amount far outside a vendor's historical range" is likewise deferred —
`vendor_category_drift` is the one coding-pattern rule shipped this round.

## 5. Rules — bank rec & corrections

| Rule | What it checks |
|---|---|
| `bank_statement_opening_mismatch` | `bank_statement_balance.opening_balance` ≠ the immediately prior period's `closing_balance`, same bank account |
| `late_edit_or_void` | A check voided more than 45 days after its own `check_date` |

**"Closed month" proxy, explicitly documented per the build spec:** this
schema has no month-close flag anywhere (`bank_statement_balance`,
`check_register`, `accounting_invoice` — none of them carry one). `late_edit_or_void`
therefore uses "voided 45+ days after `check_date`" as a stand-in. This is a
proxy, not a real close-boundary check, and will both under- and over-flag
relative to whatever Troy's actual close cadence is. **`check_register` was not
previously wired to `audit_log`** — confirmed live via `pg_trigger` before this
migration (only FK/void-cascade triggers existed). This migration attaches
`record_audit_event()` to `check_register`, so edits/voids on checks going
forward are captured; **rows voided/edited before this migration are invisible
to `late_edit_or_void`** because there's no historical audit trail to read.

### Corrections-count query — explicit deliverable

`audit_log` (as it exists live) captures, per row: `action` (`insert` /
`update` / `delete`, lowercase), `entity_type` (= `TG_TABLE_NAME`, e.g.
`check_register`), `entity_id`, `actor_id` / `actor_name` / `actor_email`,
`occurred_at`, `source` (`user` or `automation`), and `field_changes` (a jsonb
`{old, new}` per changed column, `updated_at` excluded). It does **not** have
a `table_name` column (that was assumed by the build spec and is wrong —
`entity_type` is the real column) or a `changed_by`/`changed_at` pair (those
are `actor_id`/`occurred_at`).

`public.accounting_corrections_weekly` is the requested view: one row per
(week, entity_type, action, actor), with a count. It reads only
`check_register` and `accounting_payment`, `action IN ('update','delete')`
(edits and voids/deletions — inserts are not "corrections"). Because
`check_register` had no audit trigger before this migration, its half of this
view is empty for anything before today; `accounting_payment` has been
audited since #the earlier phase-2 migration and has full history.

## 6. Rules — billing setup (addendum) — NEW vs REUSED

Per the addendum: before adding a rule, existing jobs/alerts were checked
(`system_alert.alert_type`, `supabase/functions`, `supabase/migrations`) so
nothing already covered gets re-derived.

| Requested check | Status | How it's surfaced |
|---|---|---|
| Active resident, no active billing profile | **NEW** | `resident_no_active_billing_profile` |
| Never-primary / multiple-primary profile | **NEW** | `billing_profile_primary_count` |
| Recurring billing off on the primary profile | **NEW** | `recurring_billing_disabled` |
| MasterCare profile without hold_services required | **NEW** | `mastercare_hold_services_not_required` |
| Rate missing/$0, or payer_alias missing | **NEW** | `billing_profile_rate_or_payer_missing` |
| Billing start date missing/after move-in | **NEW** | `billing_start_date_issue` |
| Program authorization missing/expired while billing continues | **REUSED** | Existing `system_alert.alert_type IN ('ils_auth_expiry','medi_cal_renewal_due')`, surfaced (not re-derived) as `authorization_expired_while_billing` |
| Share-of-cost/private-pay with no matching program profile (or reverse) | **NOT SHIPPED** | No reliable column pairing was found to distinguish these cases cheaply; flagged as an open question below rather than guessed at |
| Duplicate invoices, same resident+payer+month | **NEW** | `duplicate_invoice_same_period` |
| Invoice ≠ full-month profile rate | **NEW** | `invoice_amount_not_full_rate` (restricted to invoices whose period is a full calendar month, so prorated periods are excluded, and to `rate_type = 'flat'` profiles) |
| Resident in a bed but not billed this month / billed but not in a bed | **REUSED** | Existing `system_alert.alert_type = 'billing_gap_detected'`, surfaced as `billing_gap` |
| Payment recorded, no matching bank deposit | **REUSED** | Existing `system_alert.alert_type = 'paid_without_payment_record'`, surfaced as `payment_no_bank_deposit` |

`accountant_verify_new_resident_billing` and `billing_date_reconcile_verify` /
`_observe` also already exist as `system_alert` types covering adjacent
ground (new-resident billing review, `next_invoice_date` drift); they were
left alone rather than pulled into this table, since neither maps to a
specific rule in the build spec — worth a follow-up decision on whether to
surface them here too.

## 7. Entry-time soft warning (separate from the daily engine)

`src/pages/CheckRegister.jsx` — `checkNumberOutOfRange()` — a **non-blocking**
warning shown under the Check # field on Add when the typed number falls
outside ±(range) of the account's last 25 check numbers (range floor 25, so a
tight recent range doesn't over-trigger). Message: *"This number doesn't
match recent checks from this account. Confirm it's the right checkbook."*
Never prevents saving — multiple checkbooks per company are normal, per the
build spec.

## 8. Live hit counts (2026-09-11, Supabase project `ntkmjjfjlipdqxkykrtw` / "Sacramento Sc2")

Run via the same SELECT logic `accounting_exceptions_scan()` executes (see
PR description for the exact counts and caveats — several rules, especially
`staff_paid_via_general_check` (304), `check_outstanding_over_30_days` (402),
and `billing_start_date_issue` (176), are almost certainly noisy against
historical/imported data and need threshold tuning with Troy before the
cron job is turned on).

## 9. What's intentionally NOT in Phase 1

- Vendor-amount-outlier detection (mean±3σ / 2×max) — deferred, needs tuning data.
- Recurring-charge-no-approval / brand-new-vendor-first-charge — no approval-marker column exists yet.
- Share-of-cost vs program profile pairing — no reliable column found; needs a product decision on what "matching" means here.
- Full per-rule test coverage in the repo's `supabase/tests/<feature>/NN_fixture.sql` + `NN_behaviour.sql` convention (see `supabase/tests/loans`, `supabase/tests/ach_inference` for the pattern — a throwaway-cluster harness that snapshots the live function text and asserts against fixture data). `supabase/tests/accounting_exceptions/01_behaviour.sql` in this PR covers 3 representative rules (`duplicate_check_number`, `billing_profile_rate_or_payer_missing`, `payout_check_memo` admin/caregiver wording) with `RAISE EXCEPTION`-on-failure assertions against inserted fixture rows; it does not yet cover all 21 rules — extending it to the rest is the next step, flagged rather than silently skipped.

## 10. Tuning pass (2026-09-11, migration `20260911153313_accounting_exceptions_tuning_rules_1_2_3`)

Applied via a new ordinary migration (`supabase/migrations/20260911153313_accounting_exceptions_tuning_rules_1_2_3.sql`),
deployed by "Deploy to production" on merge — **not** applied directly via
the Supabase MCP, per the CLAUDE.md §0A rule introduced in PR #817.

| Rule | Change | Hits before | Hits after | How "after" was computed |
|---|---|---|---|---|
| `staff_paid_via_general_check` | Gated to `check_register.created_at > 2026-09-11T15:33:13Z` (this migration's authoring instant — the rule's go-live). Historical/imported checks are never retroactively flagged. | 304 | 0 | Live read-only `SELECT`/`COUNT` against production reproducing the tuned CTE's predicate (function itself was not applied live in this pass — see below). |
| `duplicate_check_number` | Restricted to `check_number ~ '^[0-9]+$'` — ACH/transfer refs (`WF-...`, `ACH-...`) share reference text by design and are not duplicate paper checks. | 54 | 8 | Same method. |
| `check_outstanding_over_30_days` | Only fires when `bank_transaction` has an imported row for that `bank_account_id` with `transaction_date` in `[check_date, check_date+30]` — no bank data for the window means no finding, not a flag. | 402 | 35 | Same method. |
| `billing_start_date_issue` | **Unchanged.** 10 real sample hits pulled instead (below) for Troy to evaluate whether the rule itself is correctly calibrated before any tuning. | 176 | 176 (no change) | N/A — logic untouched. |

**"Before" counts** were obtained by calling the live `accounting_exceptions_scan()`
function as a Leadership-role user (read-only, matches the PR #821 description's
own numbers). **"After" counts** were obtained differently, because this
tuning migration was written to be applied by "Deploy to production" on
merge rather than via direct MCP `apply_migration`: the new function body
was never `CREATE OR REPLACE`'d live. Instead, each tuned rule's CTE
predicate was run as a plain read-only `SELECT ... COUNT(*)` directly
against production data — i.e. the exact WHERE-clause logic that appears in
the new migration file, executed standalone rather than through the
function. This reproduces what the deployed function will return once the
migration lands, without mutating the live function ahead of a proper
deploy.

### `billing_start_date_issue` — 10 sample hits (rule left unchanged, for review)

| Resident | billing_profile.id | start_date | resident.move_in_date | Reason it fired |
|---|---|---|---|---|
| Alfred Nealy | `a353b37e-d05a-47fc-a2ef-1b259420b7ce` | 2026-07-01 | 2025-07-08 | start_date is after move_in_date |
| Ann Webb | `87ab1490-dc54-47a7-9dee-a1e949bca191` | 2026-09-09 | 2025-12-04 | start_date is after move_in_date |
| Anne Miller | `70db6ebe-75c8-40d5-8b09-2662b0f2437f` | 2026-08-05 | 2026-06-05 | start_date is after move_in_date |
| Annette Dorcus Chinn | `f55e9be2-07b7-4c7e-93b6-5171007dc3fc` | 2026-06-01 | 2025-07-31 | start_date is after move_in_date |
| Annie Mannix | `1a8c5073-8085-4a86-aed5-60db53c347c7` | 2026-07-01 | 2024-12-24 | start_date is after move_in_date |
| Anthony Josephs | `73e130a1-6b11-4d8e-b6e5-38aa83fbbf86` | 2026-06-01 | 2024-06-01 | start_date is after move_in_date |
| Anthony Smith | `05b2609a-3440-43ee-b541-ecd93cfc3e31` | 2026-07-01 | 2024-04-09 | start_date is after move_in_date |
| Avis Moore | `9b360e00-33bf-41b4-ac4d-6f1150c3676d` | 2026-06-01 | 2025-09-08 | start_date is after move_in_date |
| Bert Madison | `3c747681-d46e-4385-81c1-60a71c7190dd` | 2026-06-01 | 2025-06-06 | start_date is after move_in_date |
| Bhankuar Chand | `7234623c-fa92-4466-ad6c-fe28458143e3` | 2026-06-01 | 2026-02-19 | start_date is after move_in_date |

Note for Troy: every sample hit is the "start_date after move_in_date" branch,
none are the "start_date is NULL" branch, and every `start_date` clusters
around a recent month boundary (mostly 2026-06-01 / 2026-07-01) well after
the resident's real `move_in_date`. That pattern looks like `start_date` is
being used elsewhere as a "billing re-baseline" or "recurring cycle anchor"
rather than a true original billing start — worth confirming what writes
`billing_profile.start_date` before deciding whether this rule (or the
column's meaning) needs to change.

**Cron job confirmed inactive.** `accounting-exceptions-digest-daily` was
registered `active := false` in `20260911080532_accounting_exceptions_digest_cron.sql`
and this tuning pass does not touch the cron job at all — it remains
disabled.
