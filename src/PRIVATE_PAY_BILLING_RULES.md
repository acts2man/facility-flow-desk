# Private Pay Billing Rules — LOCKED. DO NOT CHANGE WITHOUT EXPLICIT INSTRUCTION.

## Overview
Private Pay residents are billed on a **monthly flat rate**. Invoices go out on the **20th of the month** for the **following full month**.

---

## Rule 1: Catch-Up Invoice (ALWAYS generated on activation)

**Purpose:** Bill the resident for the days they were in the home in the current month that have not yet been invoiced.

**Period:** move-in date → last day of the current month (inclusive)

**Rate:** `monthly_rate / days_in_current_month` × number of days in the catch-up period

**Example (today = April 30, move-in = April 30):**
- Period: April 30 → April 30
- Days: 1
- Rate: $3,000 / 30 = $100/day
- Amount: 1 × $100 = **$100**

**Example (today = April 15, move-in = April 10):**
- Period: April 10 → April 30
- Days: 21
- Rate: $3,000 / 30 = $100/day
- Amount: 21 × $100 = **$2,100**

---

## Rule 2: Advance Invoice (ONLY generated when today > 20th of the month)

**Purpose:** Because the normal recurring invoice would have gone out on the 20th for the next full month, and we are past the 20th, we immediately generate that invoice now.

**Period:** Always the 1st → last day of the NEXT calendar month. Full month. No exceptions.

**Rate:** The flat monthly rate. ALWAYS. No per-day math. No multiplication by days in month.
- If `rate_type = 'monthly'` → amount = `rate_amount` (e.g. $3,000 flat)
- If `rate_type = 'daily'` → amount = `rate_amount × days_in_next_month`

**Example (today = April 30, monthly rate = $3,000):**
- Period: May 1 → May 31
- Amount: **$3,000** flat
- NOT $100 × 31 = $3,100. NEVER. The monthly rate does not change based on days in the month.

**Example (today = April 22, monthly rate = $2,500):**
- Period: May 1 → May 31
- Amount: **$2,500** flat

---

## Rule 3: What the advance invoice is NOT

- It does NOT start the day after the catch-up ends.
- It does NOT depend on the catch-up period at all.
- It is completely independent — it is simply the next full month's invoice.
- It does NOT prorate or divide by days.

---

## Summary Table

| Scenario | Catch-Up | Advance |
|---|---|---|
| Move-in April 30, today April 30, past 20th | Apr 30–Apr 30 (1d prorated) | May 1–May 31 (flat monthly rate) |
| Move-in April 15, today April 22, past 20th | Apr 15–Apr 30 (16d prorated) | May 1–May 31 (flat monthly rate) |
| Move-in April 5, today April 10, before 20th | Apr 5–Apr 30 (26d prorated) | No advance invoice |

---

## CRITICAL RULES — NEVER VIOLATE

1. **The catch-up and advance invoices are independent.** The advance always covers the next full calendar month regardless of when the catch-up ends.
2. **The advance invoice amount is always the flat monthly rate.** Never divide or multiply by days in the month for a monthly-rate profile.
3. **The advance invoice only fires when today's date > 20th of the current month.**
4. **The catch-up invoice always ends on the last day of the current month.** Never the 19th, never mid-month.
5. **Do not change this logic unless the user explicitly instructs you to.**