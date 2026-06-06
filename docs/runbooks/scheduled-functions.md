# Scheduled Functions — Registration Runbook

Scheduling is configured **in the Base44 platform UI**, not in this repository.
There is no `scheduled.json` / cron manifest in code. After deploying any of
the functions below, register (or verify) its schedule in the platform.

| Function | Frequency | Purpose | Required entity access |
|---|---|---|---|
| `checkInsuranceExpiration` | Daily | 60/30/15/7/1-day expiration alerts; expired alerts; admin escalation | read: `InsurancePolicy`, `Resident`, `User`, `InsuranceWorkflow`; read+write: `InsuranceAlert`, `SystemAlert` |
| `checkInsuranceWorkflowAlerts` | Daily | Stalled-workflow / missing-case-number / new-resident-setup alerts | read: `InsuranceWorkflow`, `Resident`, `InsurancePolicy`, `User`, `FunctionalAssignment`; write: `InsuranceAlert`, `InsuranceWorkflow` (alert-fired timestamps), `SystemAlert` |
| `checkUnpositedFundsMatch` | Daily 07:30 PT (15:30 UTC) — registration name **"Daily Undeposited Funds Check"** | Matches open `cash_undeposited` GLTs against consulting-fee (GL 560/671) entries; resolves matched alerts; fires `undeposited_funds_no_match` SystemAlert at 5+ business days | read+write: `GeneralLedgerTransaction`, `SystemAlert` |
| `retryFailedInvoiceEmails` | Every 30 minutes — registration name **"Retry Failed Invoice Emails"** | Re-invokes `processInvoiceDelivery` for invoices in `delivery_status='failed'` with `delivery_attempts < 3`; exponential backoff (1h / 4h / 9h between attempts); after 3 failures, leaves invoice in failed state for the Manual Delivery Queue | read: `AccountingInvoice`; invokes `processInvoiceDelivery` |
| `cancelReminderTasksOnPayment` | Daily — registration name **"Cancel Reminder Tasks On Payment"** | Auto-completes `PaymentReminderTask` rows whose linked invoice is paid (status='paid' or balance ≤ 0). Past-due invoices are left open so the collections workflow picks them up | read: `PaymentReminderTask`, `AccountingInvoice`; write: `PaymentReminderTask` |
| `holdNotificationCheck` | (existing) | MasterCare 48h hold notifications | (see existing config) |
| `dischargeOverrideReminder` | (existing) | 24/48/72h discharge-doc reminders | (see existing config) |
| `collectionsAutomation` | (existing) | Auto-create collection cases on overdue invoices | (see existing config) |
| `collectionsFollowUpReminder` | (existing) | Follow-up reminders on open collection cases | (see existing config) |
| `applyLateFees` | (existing) | Apply late fees to overdue invoices | (see existing config) |
| `checkLIC602Expiration` | (existing) | Alert on expiring LIC 602 forms | (see existing config) |
| `checkAuthorizationExpiration` | Daily 07:20 PT (15:20 UTC) — registration name **"Daily LOA / Authorization Expiration Check"** | Scans `BillingProfile` rows where `authorization_required=true` and creates/updates `SystemAlert` rows (`alert_type='authorization_expiring'`) when LOA expiration is within 30 days. Severity escalates: `warning` at 8–30d, `critical` at ≤7d, `critical` once expired. Auto-resolves `authorization_expiring` alerts once the profile is renewed (>30d remaining) or no longer requires authorization. Also auto-resolves any open `loa_expired_invoice_blocked` alerts whose profile's `authorization_exp_date` is again ≥ today (LOA renewed). Inputs: none (cron). Outputs: JSON `{ success, alerts_created, alerts_resolved, profiles_checked }`. Dedup: one open alert per `context_key=auth_<profile.id>` and `loa_blocked_<profile.id>`. | read: `BillingProfile`, `Resident`, `PayerAlias`; read+write: `SystemAlert` |
| `brokenPTPAlert` | (existing) | Alerts on broken payment promises | (see existing config) |
| `syncDeliveryQueueAlerts` | Every 30 minutes — registration name **"Delivery Queue Summary Sweep"** | Upserts two singleton `SystemAlert` rows: `manual_delivery_queue_summary` (action_url `/manual-delivery-queue`) and `portal_upload_queue_summary` (action_url `/billing-portal-queue`). Severity ladder: `warning` if queue's oldest invoice is 3-6 days old, `critical` if ≥7 days, no alert if queue is empty or oldest <3 days. Auto-resolves each summary when its queue clears. Also resolves legacy per-invoice `manual_delivery_overdue` / `portal_upload_overdue` alerts the first time it runs (one-shot migration). Dedup: one open alert per `context_key=manual_delivery_queue_summary` and `portal_upload_queue_summary`. Replaces the per-invoice blocks `(b)` and `(c)` previously inside `syncSystemHealthAlerts`. | read: `AccountingInvoice`; read+write: `SystemAlert` |

## Registration steps (Base44 platform UI)

1. Open the Functions panel → select the function (e.g. `checkInsuranceWorkflowAlerts`).
2. Confirm latest code is deployed.
3. Open the **Schedule** tab for that function.
4. Set frequency to **Daily** (recommended early morning Pacific Time, e.g. 04:00).
5. Confirm the function's runtime role / permissions cover the entities listed in the table above. For functions that use `base44.asServiceRole.*`, the service-role grant on each entity must already be in place — no per-function block required.
6. Save and verify the next scheduled run shows up in the platform's schedule overview.

## Verification

After registration, verify that:
- The function appears in the platform's daily schedule list.
- A test invocation (manual run) returns `success: true`.
- The next scheduled run appears in the platform overview.

## Notes specific to `checkInsuranceWorkflowAlerts`

- Once-daily is correct because all three checks (7-day stall, 14-day MC 382 wait, 3-day post-admission) have day-level granularity.
- It updates `InsuranceWorkflow.stalled_alert_last_fired_at` and `InsuranceWorkflow.missing_case_number_alert_fired_at` to enforce re-fire cadence; verify the function's role can write these fields on `InsuranceWorkflow`.
- Stalled alerts re-fire every 7 days while still stalled; missing-case-number alerts fire only once per workflow (no re-fire).
- Recipients for `target_role: resident_services_coordinator` are resolved at runtime by reading `FunctionalAssignment` and emailing every user whose `assigned_role === "resident_services_coordinator"`.
