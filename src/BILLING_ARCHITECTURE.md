# Billing Architecture — Phase 3 (Locked)

> Last validated: 2026-04-15  
> Validation function: `validatePhase3BillingPaths` + `validateUsageBasedSplit`  
> Status: **LOCKED — do not modify core logic without explicit re-validation**

---

## Core Principle

**Facility and LLC attribution are always derived from the Assignment chain.**  
`Assignment → Bed → Room → Facility → Facility.llc_id`

`resident.llc_id` and `resident.assigned_facility_id` are **denormalized convenience fields only** — updated by `syncResidentFromAssignment` after each transfer. They are **never** used as the source of truth for billing calculations.

---

## 1. `usage_based` Payers (e.g. MasterCare, MediCal)

| Rule | Behavior |
|---|---|
| Billing unit | One invoice **per assignment segment** within the billing window |
| Proration | By actual days in each segment (`segment.days / period.total_days`) |
| Facility | Derived per segment: `assignment → bed → room → facility` |
| LLC | `facility.llc_id` for each segment — may differ across segments |
| Hold logic | Applied per segment using `PayerAlias.hold_adjustment_type` — no hardcoded canonical checks |
| Idempotency | Keyed on `billing_profile_id + period_start + period_end` per segment |

### Hold Adjustment Types (driven by `PayerAlias.hold_adjustment_type`)
- `none` — full charge regardless of hold
- `recuperative_rules` — first 24h billed, remainder $0
- `long_term_rules` — 100% days 0–15, 50% days 15–31, $0 after day 31
- `hospitalization_only` — ER, hospital or SNF only: the day out and the day back are billed, full days between are $0 (one rule: `hospital_unpaid_days()`; used by A Voice for Seniors)
- `manual_override` — flag for manual review, no automatic deduction

### Segment Derivation Rules
- Segments are contiguous — no gaps, no overlaps across the full billing period
- Gap fills use `unknown` facility if no assignment covers those days
- Segment `period_end` is inclusive; next segment starts the following day

---

## 2. `calendar_based` Payers (e.g. Private Pay)

| Rule | Behavior |
|---|---|
| Billing unit | One invoice for the **full calendar period** — no splitting |
| Proration | **Never** — full period charged regardless of move-in, transfer, or move-out date |
| Facility | Assignment active on `period_start` (first day of the billing period) |
| LLC | `facility.llc_id` of the resolved facility |
| Hold logic | **Always ignored** — `hold_adjustment_type` has no effect on calendar_based invoices |
| Idempotency | Keyed on `billing_profile_id + period_start + period_end` |

### Facility Resolution (calendar_based)
Find the assignment where `start_date <= period_start AND (end_date IS NULL OR end_date >= period_start)`.  
Most recent start wins if multiple overlap.  
No fallback to `resident.assigned_facility_id`.

---

## 3. Transfers

| Rule | Behavior |
|---|---|
| Profile lifecycle | Billing profiles persist across facility transfers — **no cloning, no recreation** |
| Facility attribution | Driven entirely by the assignment chain at time of invoice generation |
| Prior periods | **Not retroactively adjusted** — billed periods are immutable once invoiced |
| Assignment close | `end_date` set on old assignment; new assignment created with `start_date = transfer_date` |
| Sync | `syncResidentFromAssignment` updates `resident.assigned_facility_id` and `resident.llc_id` after every transfer |

---

## 4. Prohibited Patterns

The following patterns are **explicitly prohibited** and must not be reintroduced:

- ❌ Using `resident.llc_id` as source of truth for billing or invoice LLC assignment
- ❌ Hardcoded payer canonical name checks (e.g. `if canonical === 'mastercare_recuperative'`)
- ❌ Cloning or recreating billing profiles on facility transfer
- ❌ Applying hold logic to `calendar_based` payers
- ❌ Prorating `calendar_based` invoices for any reason
- ❌ Retroactively modifying already-invoiced periods when a transfer occurs

---

## 5. Key Functions

| Function | Role |
|---|---|
| `recurringBillingRun` | Production billing engine — implements both paths |
| `syncResidentFromAssignment` | Keeps `resident.assigned_facility_id` and `resident.llc_id` in sync after transfers |
| `validatePhase3BillingPaths` | Dry-run validation of both billing paths against real data |
| `validateUsageBasedSplit` | Targeted validation: finds a transfer-inside-period and verifies full segment math |
| `generateTransferFinalInvoice` | Generates pro-rated final invoice for old facility before assignment close |

---

## 6. Validated Scenario (2026-04-15)

**Resident:** Nina Johnson  
**Payer:** MasterCare Recuperative (`usage_based`, `recuperative_rules`, $202.70/day)  
**Period:** 2026-04-01 → 2026-04-15 (15 days, semi-monthly arrears)

| Segment | Facility | LLC | Days | Amount |
|---|---|---|---|---|
| 1 | #23 Vita Bella Elderly Care III | LLC-0012 | 11 | $2,229.70 |
| 2 | #24 Sacramento Senior Living II | LLC-0010 | 1 | $202.70 |
| 3 | #22 Golden Legacy Elderly Care II | LLC-0004 | 3 | $608.10 |
| **Total** | | | **15 ✅** | **$3,040.50 ✅** |

- Days sum = 15 = period total ✅  
- Amounts sum = $3,040.50 = 15 × $202.70 ✅  
- No gaps, no overlaps ✅  
- LLC derived per segment from `facility.llc_id` ✅  
- `resident.llc_id` not used ✅