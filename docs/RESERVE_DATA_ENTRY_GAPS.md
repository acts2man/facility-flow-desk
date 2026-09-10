# Reserve Planning — Structured Fixed-Cost Data-Entry Gaps

**Generated 2026-09-10 against Supabase project `ntkmjjfjlipdqxkykrtw` (live). Report only — no records changed.**

The reserve engine (`get_reserve_targets`) pulls each home's **rent, insurance, and utilities**
from structured tables (`facility_lease`, `facility_insurance_policy`, `facility_utility_account`)
rather than from coded bank transactions, because they are flat, known recurring amounts. Those
tables are almost entirely empty, so **28 of 29 operating homes** currently show a payroll-only
**floor** ("reserve ≥ $X"), never a complete target. This is the list to fill in.

"Operating home" = a facility with payroll activity (`contractor_payment`). Bed-lease **partner**
facilities are excluded — they are not our homes and carry no per-home reserve.

## What each home is missing

Legend: **lease** = no `facility_lease` row · **insurance** = no `facility_insurance_policy` row ·
**utilities** = no `facility_utility_account` row (or an account with a blank `typical_amount`).

| Home # | Facility | LLC | Missing |
|--:|---|---|---|
| 2 | Love and Serenity II | LLC-0008 | lease, insurance, utilities |
| 4 | Golden Legacy Elderly Care III | LLC-0004 | lease, insurance, utilities |
| 5 | Abounding Peace III Elderly Care | LLC-0001 | lease, insurance, utilities |
| 6 | Legacy Senior Care III | LLC-0007 | lease, insurance, utilities |
| 7 | Sacramento Senior Living III | LLC-0010 | lease, insurance, utilities |
| 8 | Golden Residence Senior Care | LLC-0005 | **utilities only** — has lease + insurance; but 2 of its 3 utility accounts (SMUD electric, City of Sacramento water/sewer) have a blank `typical_amount` |
| 9 | Golden Heritage Senior Care IV | LLC-0003 | lease, insurance, utilities |
| 10 | Golden Residence Senior Care II | LLC-0005 | lease, insurance, utilities |
| 11 | Loving Legacy Senior Care II | LLC-0009 | lease, insurance, utilities |
| 12 | Golden Heritage Senior Care III | LLC-0003 | lease, insurance, utilities |
| 13 | Golden Heritage Senior Care | LLC-0003 | lease, insurance, utilities |
| 14 | Vita Bella Elderly Care | LLC-0012 | lease, insurance, utilities |
| 15 | Abounding Peace Elderly Care | LLC-0001 | lease, insurance, utilities |
| 16 | Legacy Lane Senior Living III | LLC-0006 | lease, insurance, utilities |
| 17 | Golden Heritage Senior Care II | LLC-0003 | lease, insurance, utilities |
| 18 | Vita Bella Elderly Care II | LLC-0012 | lease, insurance, utilities |
| 19 | Villa Natomas Elderly Care | LLC-0011 | lease, insurance, utilities |
| 20 | Abounding Peace Elderly Care II | LLC-0001 | lease, insurance, utilities |
| 21 | Golden Legacy Elderly Care | LLC-0004 | lease, insurance, utilities |
| 22 | Golden Legacy Elderly Care II | LLC-0004 | lease, insurance, utilities |
| 23 | Vita Bella Elderly Care III | LLC-0012 | lease, insurance, utilities |
| 24 | Sacramento Senior Living II | LLC-0010 | lease, insurance, utilities |
| 25 | Sacramento Senior Living | LLC-0010 | lease, insurance, utilities |
| 26 | Legacy Senior Care | LLC-0007 | lease, insurance, utilities |
| 27 | Legacy Senior Care II | LLC-0007 | lease, insurance, utilities |
| 28 | Legacy Lane Senior Living | LLC-0006 | lease, insurance, utilities |
| 29 | Legacy Lane Senior Living II | LLC-0006 | lease, insurance, utilities |
| 30 | Loving Legacy Senior Care | LLC-0009 | lease, insurance, utilities |
| 31 | Abundant Peace | LLC-0002 | lease, insurance, utilities |

## Summary

- **28 homes** missing all three (lease + insurance + utilities): every operating home except home 8.
- **1 home** (home 8, Golden Residence) has all three rows, but its utilities figure is incomplete
  until the two blank `typical_amount`s are filled.
- Once a home has a `facility_lease` row, a `facility_insurance_policy` row, and a `typical_amount`
  on every active `facility_utility_account`, it flips from "reserve ≥ $X (incomplete)" to a
  complete 3-month target automatically — no code change.

## How to fill each one

- **Rent** → one `facility_lease` row per home with `total_monthly_rent` (or `monthly_rent`).
- **Insurance** → one active `facility_insurance_policy` per home with `premium_total` (annual);
  the engine amortizes it as `premium_total / 12`.
- **Utilities** → a `facility_utility_account` per utility, each with a `typical_amount`. A missing
  amount keeps the home's utilities incomplete (correct — it is not $0).
