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

The daily digest email goes to **ninaj1984@gmail.com only**, nobody else,
subject to the same sandbox-redirect guard every other outbound sender in
this codebase respects (`app_config.email_sandbox`).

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
| `staff_paid_via_general_check` | `check_register.vendor_id` → `vendor.staff_id` is set, but the check has no `disbursement_entry_id` and isn't `check_type = 'payroll'` |
| `payout_owed_no_check` | `disbursement_entry.net_disbursement > 0`, no `check_register_id`, `payment_status` not sent/cleared/voided, and `paid_date` is 3+ days past |
| `duplicate_check_number` | Same `check_number` on the same `bank_account_id`, more than once, neither voided |
| `check_number_cross_account_reuse` | Same number + amount + vendor appears on **two different** bank accounts |
| `check_outstanding_over_30_days` | `status = 'outstanding'` and `check_date` is 30+ days old |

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
