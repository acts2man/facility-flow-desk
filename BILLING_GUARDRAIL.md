# Billing Logic Guardrail

This document defines the LOCKED billing logic for the Sacramento Senior Care CRM and the protection rules around it.

## Owner clarification — November 24, 2026

The billing guardrail protects the **automatic billing flow**, not every feature that relates to billing.

- Protected: changes to scheduled or automatic invoice generation, recurring calculations, billing cadence, eligibility, automatic start/stop behavior, and shared logic that changes those behaviors without a deliberate user action.
- Billing-adjacent and eligible for engineering: reports, dropdowns, buttons, manual workflows and authorized user-initiated actions using existing interfaces, even when an operator's deliberate action can affect billing.
- A module name, directory, filename, table reference or financial keyword is not by itself evidence that the automatic billing flow changes. Assess the actual call path and effect. Identify the specific automatic behavior at risk, or state that none was found.
- Manual workflows must still preserve authorization, financial integrity, auditability, validation and existing automatic behavior. Test with synthetic data; do not modify live resident or financial records during development.
- Keep independent security, privacy, access-control, infrastructure and release safeguards intact. Uncertain or sensitive implementations may be proposed for reviewed release without being described as prohibited solely for billing adjacency.
- This clarification defines the intended classification policy. It does not itself override existing executable path guards, grant credentials, authorize a protected engine modification or enable automatic production release.

## Protected paths

The following code paths are LOCKED. Modifying them requires explicit operator approval.

- `supabase/functions/triggerCatchUpOnProfileCreate` (ported from `base44/functions/` to a Supabase Edge Function on 2026-06-15 — Option B; invoked from the ActivationWizard sentinel via `FUNCTION_ROUTES`)
- `base44/functions/recurringBillingRun`
- `base44/functions/sweepMissedAdmissionInvoices`
- `base44/functions/autoStopRecuperativeBilling`
- `base44/functions/claimInvoiceNumber`
- `base44/_shared/computeAdmissionCatchUp.ts` (canonical helper; logic is inlined by Deno into trigger, recurring, and sweep — all four must move together)
- `public.generate_invoices_for_profile` (Postgres) — the LIVE recurring engine on Supabase; the successor to `recurringBillingRun`. Snapshot: `supabase/functions-snapshot/generate_invoices_for_profile.sql`
- `public.generate_admission_catchup_for_profile` / `public.compute_admission_catchup` (Postgres) — the admission-stub path. Snapshots in `supabase/functions-snapshot/`
- `public.activate_resident` (Postgres) — the activation path that creates billing profiles

## Locked alias rules

### MasterCare Recuperative
- `billing_type`: `usage_based`
- `invoice_schedule`: `15th_and_last` (semi-monthly)
- `billing_period_direction`: `reverse` (arrears)
- `billing_calculation_method`: `daily_rate_by_days`
- 90-day cap per resident (`autoStopRecuperativeBilling` fires at Day 90)
- Daily rate: `$202.70/day` (per resident facility config)
- Payment terms: `Net 45`
- Delivery: emailed

### MasterCare Long-Term
- `billing_type`: `usage_based`
- `invoice_schedule`: `last_of_month`
- `billing_period_direction`: `reverse`
- `billing_calculation_method`: `split_15_50_rule`
  - 100% rate days 1–15, 50% rate days 16–31, `$0` after day 31
- Payment terms: `Net 45`
- Delivery: emailed

### Private Pay (Full)
- `billing_type`: `calendar_based`
- `invoice_schedule`: `20th_of_month`
- `billing_period_direction`: `forward` (prepaid)
- `billing_calculation_method`: `full_month_flat`
- `move_in_proration_allowed`: `true`
- `move_out_proration_allowed`: `false`
- Payment terms: `Net 15`
- Delivery: emailed

### Private Pay (Resident's Portion)
- Same configuration as Private Pay (Full).
- MUST be paired with a primary insurance profile. `triggerCatchUpOnProfileCreate` raises a `SystemAlert` if a Resident's-Portion profile is created without a primary.

## Operational properties

### Batch-safe rate-limit defense (recurringBillingRun)
Since 2026-05-15, `recurringBillingRun` enforces a per-invocation elapsed-time budget (`BUDGET_MS = 25_000`, ~5s under the observed Base44 platform rate-limit cutoff). When the budget is exhausted mid-run, the function exits gracefully, emits a `SystemAlert` (`alert_domain: 'automation'`, `alert_type: 'recurring_billing_partial_completion'`, `severity: 'warning'`), and returns `partial_completion: true` in its response. Remaining residents are picked up by subsequent scheduled runs (8 AM, 9 AM) via the existing `next_invoice_date` advancement-on-success idempotency model — no profile is re-processed; no invoice is duplicated.

Fatal exceptions now also emit a `SystemAlert` (`alert_type: 'recurring_billing_failure'`, `severity: 'critical'`).

### Idempotency
The per-profile `next_invoice_date` is advanced ONLY after successful invoice creation. As of PR for `fix/engine-next-invoice-date-atomicity`, the advance is performed **inline** — the instant a profile's FINAL invoice for the run commits, in the same `await` sequence as the invoice write — rather than in a deferred post-loop pass. The former deferred pass opened a stranding window: a Base44 rate-limit process kill landing between the invoice commit and the deferred advance left the invoice on the books with `next_invoice_date` frozen, so the next run re-billed the same period (confirmed: Vickie/Carlos LLC0010 stuck at 2026-04-30, Thelma LLC0007). A profile's invoice that is skipped or fails never decrements the per-profile remaining-invoice counter, so the date is held and the period is retried next run — `next_invoice_date` never advances until ALL of a profile's invoices commit (multi-segment atomicity preserved). Profiles whose invoices failed (or whose residents were never reached due to budget exhaustion) keep their original `next_invoice_date` and remain eligible candidates on the next scheduled run. Period-based idempotency guards in both decision-time (exact-match for usage_based, overlap for calendar_based) and materialization-time (overlap recheck for both) prevent any duplicate period from being written.

## Rules for AI assistants

If you are an AI assistant (Claude Code, Base44 AI, or other) and you are asked to modify any protected path:

1. **STOP.** Do not modify.
2. Identify which protected logic path would be affected and which alias's billing might be impacted.
3. Respond to the operator with:

   > "I cannot modify `[function name]` without explicit approval. This file powers the locked billing logic for `[affected alias(es)]`. Modifying it could break `[specific risk]`. Please confirm: 'Yes, I authorize modification to `[function]` for `[reason]`.'"

4. Only proceed if the operator gives that exact-form authorization.
5. After modification, update this document's **Last validated** line and note the PR number in the modification log.

## Test scenarios that must continue to pass

These scenarios must produce the expected output. If a change to any protected file would alter these results, the change is rejected.

### MC Recup with backdated billing_start
Resident onboarded with `billing_start` = N months before today.
- **Expected**: One invoice per completed period (15th of month, last of month) from billing_start to today.
- **Expected**: Each invoice has correct prefix (full 7-char LLC code).
- **Expected**: Net 45 days from invoice date to due date.
- **Expected**: Each invoice tagged `invoice_type: 'prorated_admission'`.
- **Expected**: NO duplicate periods.

### MC Long-Term with backdated billing_start
- **Expected**: One invoice per completed calendar month from billing_start.
- **Expected**: Math via `split_15_50` (full first 15 days, half days 16–31).
- **Expected**: Net 45 days.

### Private Pay (Full or Resident's Portion) with backdated billing_start
- **Expected**: Prorated first month + one invoice per full subsequent month up to today.
- **Expected**: Net 15 days.

### recurringBillingRun under load (batch-safe)
- **Expected**: A run where wall-clock exceeds `BUDGET_MS` exits with `status: 'partial'`, `partial_completion: true`, and a populated `remaining_resident_ids` list.
- **Expected**: A `SystemAlert` with `alert_type: 'recurring_billing_partial_completion'` is written.
- **Expected**: The next scheduled run picks up exactly the residents in `remaining_resident_ids` and produces no duplicate invoices.

## Modification log

| Date       | PR    | Modifier      | Approval        | Summary                                     |
|------------|-------|---------------|-----------------|---------------------------------------------|
| 2026-05-15 | #110  | Claude Code   | Troy Johnson    | Initial guardrail (PROTECTED headers + CODEOWNERS + this doc) |
| 2026-05-15 | #111  | Claude Code   | Troy Johnson    | Authorized modification to recurringBillingRun: batch-safe per-resident budget + SystemAlert on partial completion / fatal failure. Billing math, idempotency model, invoice fields, and external contract preserved. |
| 2026-06-02 | fix/engine-next-invoice-date-atomicity | Claude Code | Troy Johnson | Authorized fix for engine-side duplicate-invoice bug. `recurringBillingRun`: `next_invoice_date` now advanced inline the instant a profile's FINAL invoice commits (gated on a per-profile remaining-invoice counter reaching 0), removing the deferred post-loop advance passes that allowed a rate-limit process kill to strand the date and re-bill the same period. Semantic: advance only when ALL of a profile's invoices commit. NO billing math, periods, prefixes, invoice fields, or external contract changed — only *when* `next_invoice_date` is written. `claimInvoiceNumber` and all other protected files untouched. |
| 2026-05-15 | (audit rollup) | Claude Code | Troy Johnson | Authorized audit-attribution rollup. UI: strict `displayActor` (never falls back to email; falls through to "Unknown User (id)"). PROTECTED files (trigger, sweep, recurringBillingRun) replace `performed_by: 'system:<fn>'` with `backendActorLabel(currentUser, '<fn>')` so cron runs label "Automation: <fn>" and manual admin invocations record the operator's display name. NO billing math, periods, prefixes, or invoice fields changed. |
| 2026-06-15 | feat/port-trigger-catch-up | Claude Code | PENDING (Nina sign-off + supervised test) | Ported `triggerCatchUpOnProfileCreate` from the deleted Base44 entity-hook (`base44/functions/.../entry.ts` @ git `9877260^`) to a Supabase Edge Function (`supabase/functions/triggerCatchUpOnProfileCreate/index.ts`), Option B. Entity-hook envelope `{event.entity_id}` → direct `{profile_id}`; `base44.asServiceRole.entities.*` → Supabase service-role shim; LOA delegation → `supabase.functions.invoke`. Wired via new `FUNCTION_ROUTES.triggerCatchUpOnProfileCreate` and an ActivationWizard invoke after the billing-setup-complete sentinel. Handler body diff-verified byte-identical to source (595 lines); NO billing math, periods, prefixes, invoice fields, or `go_live_date`/FIX1 semantics changed. DRAFT — DO NOT MERGE until Nina sign-off and a supervised test run. |
| 2026-06-22 | feat/claim-invoice-number-rpc | Claude Code | Troy Johnson | Billing-adjacent (no PROTECTED file touched). Restored the deleted Base44 `claimInvoiceNumber` as a SECURITY DEFINER Postgres RPC `claim_invoice_number` (`src/database/migration-claim-invoice-number.sql`) — the manual-invoice dialog's strangler call had no route and threw "not available off-platform". Reproduces the canonical behavior EXACTLY: LLC from facility (never resident), prefix = left(strip-non-alnum(upper(llc_id)),7), `{CODE}-INV-{YYYY}-{NNNN}` 4-digit zero-pad, max-seq scan over `accounting_invoice`, creates a `status='draft'` row, returns jsonb `{id, invoice_number, ...}`. Hardened vs the JS original: partial UNIQUE INDEX on `accounting_invoice(llc_id, number) WHERE status <> 'void'` + advisory xact lock on (llc_id, year) + retry-on-unique_violation = hard DB guarantee against duplicate live numbers. Reproduces the `billing_profile` active + date-range validation/messages. `llc_id` handled as TEXT throughout (the `LLC-NNNN` code, matched against the `llc` table's text `llc_id` column, never its uuid `id` PK); only the row-id FKs are uuid. Also adds `sweep_abandoned_invoice_drafts(p_older_than_minutes)` — a backstop that deletes provably-empty ($0, no line items, no payments) abandoned draft reservations the dialog's existing on-cancel cleanup can't catch (crash/tab-close). Frontend call site UNCHANGED; only `FUNCTION_ROUTES.claimInvoiceNumber` added. NO billing math, periods, prefixes, or invoice fields changed. || 2026-08-29 | claude/usage-based-billing-gaps-lhqlfw | Claude Code | **PENDING — Troy Johnson sign-off required before applying** | usage_based billing-gap closure (`supabase/migrations/20260829120000_usage_based_billing_gap_closure.sql`). Touches THREE protected Postgres paths. (1) `generate_invoices_for_profile`: the usage_based segment window is clipped at the profile's own `start_date` (`v_win_ps := greatest(v_ps, coalesce(prof.start_date, v_ps))`) so a period straddling the billing start bills from the start date instead of from the bed assignment — the calendar_based branch already refused such a period; usage_based had no start_date guard at all, so the first period of every payer conversion over-billed. `v_daily` stays on the full period length, so the clipped days prorate at the payer's own daily rate. Verified to reproduce, to the cent, the three invoices remediated by hand (Durutamata 3,200.00 / Farris 4,822.58 / Tweedie 1,857.35). No other line of the function changed. (2) `generate_admission_catchup_for_profile`: the usage_based bail-out now anchors `next_invoice_date` at the first unbilled period before returning; still writes NO invoice on that path. (3) `activate_resident`: the usage_based catch-up path routes to that anchor instead of `'none (first period via recurring run)'`. NO period math, daily rate, hold adjustment, invoice numbering, delivery routing, held-cash application or `next_invoice_date` advance semantics changed; calendar_based, LOA and imported profiles are untouched throughout. Dry-run against production inside an aborted transaction on 2026-08-29 — no live writes. |


## Last validated

2026-08-29 — usage_based billing-gap closure dry-run against the live database (project `ntkmjjfjlipdqxkykrtw`) inside a transaction that was aborted, so nothing was committed. Every delta was applied to the LIVE `pg_get_functiondef` text with an assert on the match, then exercised: the observe sweep over all 269 active recurring profiles wrote nothing and moved no date; a synthetic backdated MC Long-Term activation anchored 2026-08-31 -> 2026-06-30; the roll-forward guard held a 2026-06-30 -> 2026-12-31 jump and alerted; a synthetic gap (Durutamata's July invoice voided) was back-billed to exactly 6,400.00 with `next_invoice_date` unchanged; a second apply pass created nothing. Function md5s confirmed back to their pre-run values afterwards. NOT YET APPLIED — awaiting authorization for the protected-path change above.

2026-06-02 — `recurringBillingRun` engine-side duplicate-invoice fix (`fix/engine-next-invoice-date-atomicity`): `next_invoice_date` advance moved inline to the instant a profile's final invoice commits, gated on a per-profile remaining-invoice counter (advance only when ALL invoices commit). File validated via esbuild bundle-parse (no syntax errors); `claimInvoiceNumber` and all other protected files confirmed untouched. See modification log.

2026-05-15 — All three alias paths smoke-tested end-to-end; batch-safe budget behavior verified via execution log analysis (29.1s rate-limit cutoff observed); audit attribution validated via grep across protected files (zero remaining `performed_by: 'system'` strings in audit-write paths).
