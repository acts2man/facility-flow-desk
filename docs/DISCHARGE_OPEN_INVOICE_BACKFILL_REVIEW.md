# Discharged / Deceased Residents — Open Invoices for a Post-Departure Period

**Report only. No records were changed. No catch-up tasks were created.**
Generated 2026-09-10 against Supabase project `ntkmjjfjlipdqxkykrtw` (live).

## Scope & method
- Cohort: all `resident.status IN ('discharged','deceased')` (58 discharged + 11 deceased).
- An invoice is listed when it is `open`/`overdue`, has `balance > 0`, and its **period starts after the resident's departure date**.
- Departure date = **`resident.discharge_date`** when present (trustworthy), else `max(billing_profile.end_date)` (unreliable — see caveat). A resident with neither is treated as **unresolvable** and is not listed.

## Why some rows are trustworthy and some are not
`billing_profile.end_date` is **not** a reliable departure signal. Example: **Frankie Mickelson** — her Kaiser profile `end_date` reads `2025-03-09` (a stale lapsed coverage) while she was correctly billed through `2026-08-15`; her `resident.discharge_date` (2026-08-15) is the correct value. So: **trust `resident.discharge_date`; do not trust `billing_profile.end_date` alone.** Rows below are marked accordingly.

## Totals
| Direction | Invoices | Residents | Open balance |
|---|---|---|---|
| Forward (prepaid) — **stands** under no-refund policy | 3 | 3 | **$9,138.96** |
| Reverse (arrears) — **potentially over-billed** | 3 | 2 | **$8,310.70** |

## The list (6 invoices, 5 residents)

| Resident | Facility | LLC | Departure date | Date source | Invoice | Period | Amount | Payer alias | Dir. | What to check |
|---|---|---|---|---|---|---|---|---|---|---|
| Linda Gerken | #17 Golden Heritage Senior Care II | LLC-0003 | 2026-08-26 | **resident.discharge_date (trustworthy)** | LLC0003-INV-2026-0086 | 2026-09-01 → 09-30 | $2,899.80 | private_pay | **Forward** | Stands (advance/prepaid). Confirm no refund was requested; then leave as-is. This is the original case. |
| Tony Rose | #27 Legacy Senior Care II | LLC-0007 | 2026-01-12 | **resident.discharge_date (trustworthy)** | 101186-TR | 2026-04-01 → 04-30 | $1,439.16 | private_pay | **Forward** | Stands by policy, **but** the period is ~3 months after discharge — verify this invoice should exist at all (possible stray/erroneous generation), not just that it "stands." |
| Paramjit Singh | #16 Legacy Lane Senior Living III | LLC-0006 | 2026-04-18 | **resident.discharge_date (trustworthy)** | 296 | 2026-05-31 → 06-29 | $4,800.00 | asc | **Forward** | ASC is prepaid/advance → stands. Period begins after discharge; confirm it was intended (authorized coverage) rather than a stray. |
| Miguel Ballesteros | Senior Guest Home | LLC-0013 | 2026-01-31 | ⚠ billing_profile.end_date ONLY (unreliable) | 1054-MB | 2026-02-01 → 02-15 | $3,040.50 | mastercare_recuperative | **Reverse** | Would be over-billed **if** he truly left 01-31 — but `resident.discharge_date` is NULL, so the departure date is unverified. **Confirm the real departure date before treating this as wrong.** |
| Miguel Ballesteros | Senior Guest Home | LLC-0013 | 2026-01-31 | ⚠ billing_profile.end_date ONLY (unreliable) | 1068-MB | 2026-02-16 → 02-28 | $2,635.10 | mastercare_recuperative | **Reverse** | Same caveat as the row above — same resident, second half of February. |
| Dennis Scollard | #28 Legacy Lane Senior Living | LLC-0006 | 2026-07-03 | resident.discharge_date, **but conflicts** | LLC0006-INV-2026-0129 | 2026-08-01 → 08-13 | $2,635.10 | mastercare_recuperative | **Reverse** | `resident.discharge_date` says 07-03, but his billing profile ran to 08-13 and the invoice is 08-01→08-13. **If he actually stayed until 08-13, this invoice is CORRECT.** Resolve the 07-03 vs 08-13 conflict first. |

## Recommendation
Have a person confirm each **departure date** (especially Miguel and Dennis) before any correction. Under the owner's policy the three **forward** invoices stand unless a refund is requested; the three **reverse** invoices are candidates for proration **only** once the true departure date is confirmed — the dates as stored are not reliable enough to distinguish a wrong invoice from a correct one. No invoice should be voided or adjusted from this report alone.
