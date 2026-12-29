# Special-diet billing: plan only (nothing here charges anyone)

Status: DRAFT for the owner. Troy (2026-12-29): a diet that is not doctor ordered is an optional fee and service; religious reasons usually are not charged; there must also be a "do not back-bill" choice that needs an executive approval task to waive the monthly fee; more billing detail is coming. No migration or code in the diet-options PR creates a charge.

## What exists now (built)
- `resident.diet_type` now includes vegetarian, vegan, halal, kosher (low sodium already existed).
- `resident.diet_reason`: doctor_ordered / religious / personal_choice. A special diet or texture needs a reason; the doctor's order date is asked only for doctor_ordered.
- Health flag `Self Neglect - Diet` (catalog + color), for a resident who does not follow their own diet.

- Extras that combine with the main diet: organic foods, "other" (with text), plus a store the resident will not eat from (`diet_store_avoid`, for the shopping list step).
- Placement answers "Is the special diet included in their rate?" (`diet_in_rate` yes/no) on the full assessment; it is copied to the resident. Yes = no separate diet fee. No = the fee rules below apply once set. Recording only.

## Proposed rule (to confirm with Troy)
| Reason | Charge? |
|---|---|
| doctor_ordered | Never charged (part of care). |
| religious | Not charged by default. |
| personal_choice | Chargeable optional service: monthly amount per diet. |
A resident also has a billing decision for a chargeable diet: `charge` (default) or `waive`. Choosing `waive` creates an approval task for the executives (same pattern as the existing approval_request tasks and `task_approval_notify_executives`); the waiver only takes effect when an executive approves. Billing tables are never written by the diet screen.

## Proposed shape (not built)
1. New table `resident_diet_charge` (resident, diet, monthly_amount, start_date, status charge / waived / pending_waiver, approval_task_id, decided_by/at). RLS on, no anon; written only by SECURITY DEFINER functions; billing-object rules (CLAUDE.md 0A) mean this migration is held for a person to merge.
2. On a personal_choice diet save, a function proposes a charge row (status pending, no invoice).
3. An optional-service line reaches PNI the same way other recurring add-ons do: via the existing billing profile / recurring engine, never a hand-made invoice. Needs a read of how PNI add-ons are modelled before design. Rule 6: a second review and a rolled-back dry run showing every row and total before any charge exists.

## Questions only Troy can answer
1. Monthly amount per diet (one price, or by diet: vegan, vegetarian, low sodium, halal, kosher)?
2. Is low sodium charged when it is not doctor ordered?
3. Start date of the charge: the month the diet was set, or the first of the next month?
4. Back-bill: if a diet was already being served, are past months billed, and how far back?
5. Who approves a waiver: any executive, or the executive director only? Is a reason required?
6. Charge goes on which invoice line / PNI item name, and to which payer (private pay only)?
7. If the diet reason changes (e.g. personal choice becomes doctor ordered), does the charge stop that month?
