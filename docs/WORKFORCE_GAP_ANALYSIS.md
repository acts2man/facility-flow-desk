# Workforce Module — Read-Only Code Recon & Gap Analysis

**Repo:** `acts2man/facility-flow-desk` · **Branch:** `claude/workforce-code-recon-qpsa8x`
**Scope:** Frontend (Lovable/React) + edge functions vs. live Supabase schema (project `ntkmjjfjlipdqxkykrtw`).
**Method:** Static read of every route in the `Workforce` nav group + supporting libs/components. No code changed. No branch/PR.

---

## 0. The one thing to understand first — entity resolution

Every workforce page calls `base44.entities.<Name>`. That name is resolved to a Postgres table by
`src/api/supabaseEntities.js` (`ENTITY_ALIASES` + `snakeCase()` + `KNOWN_TABLES`). **If the resolved
table is not in `KNOWN_TABLES`, reads silently return `[]` and writes throw `"not yet migrated"`.**
The Workforce frontend was written against a *Base44-era imagined schema* (hourly clock-in/out payroll),
and most of its entity names resolve to **phantom tables that do not exist**:

| Entity name in code | Resolves to table | In live schema? | Effect |
|---|---|---|---|
| `Staff`, `Contractor`(alias) | `staff` | ✅ | Works |
| `StaffRoleAssignment` | `staff_role_assignment` | ✅ | Works |
| `PayrollBatch`(alias) | `disbursement_batch` | ✅ | Works (wrong columns, see §2) |
| `PayrollEntry`(alias) | `disbursement_entry` | ✅ | Works (column drift, see §2) |
| `Vendor` | `vendor` | ✅ | Works |
| `Timecard` | `timecard` | ✅ but **EMPTY + wrong shape** | Reads day-based table with hourly column names → all `undefined` |
| `TimeLog` | `time_log` | ❌ phantom | `[]` / write throws — **all clock-in/out UI dead** |
| `Shift` | `shift` | ❌ phantom | `[]` / write throws |
| `Schedule` | `schedule` | ❌ phantom (real is `schedule_assignment`) | `[]` always |
| `TimeOffRequest` | `time_off_request` | ❌ phantom (real is `time_off`) | `[]` / create throws |
| `ContractorPTOBalance` | `contractor_ptobalance` | ❌ phantom | `[]` always |
| `PTOPolicy` | `ptopolicy` | ❌ phantom | `[]` always |
| `OvertimeRequest` | `overtime_request` | ❌ phantom | `[]` always |
| `ContractorTrainingRecord` | `contractor_training_record` | ❌ phantom | `[]` always |
| `TrainingCourse` | `training_course` | ❌ phantom | `[]` always |
| `AccountingAuditLog` | `accounting_audit_log` | ❌ phantom | `[]` always |

**Net:** only **three** rails are genuinely wired to the live schema — the **Scheduler**, the **Staff
Directory** (incl. the disbursement-backed Payout History), and **Vendor curation**. Everything in the
"hourly clock" stack (Time Clock, Timecard Approval, Attendance Exceptions, PTO, PTO Balances, Payroll
Dashboard, Disbursement Export, Contractor Portal, Training) reads phantom/empty data and renders zeros.

---

## 1. Tab-by-tab table

| Nav tab (route) | Component / file | Real? | Reads / Writes | Feeds into | Disconnects |
|---|---|---|---|---|---|
| **Staff Directory** (`/staff`) | `src/pages/Staff.jsx` | ✅ Real, works | R: `staff`, `staff_role_assignment`, `facility`; W: `staff.update/delete`, bulk `assigned_facility_ids` | Staff detail; scheduler links by `staff_id` | — (solid) |
| ↳ Staff detail (`/staff/:id`) | `src/pages/StaffDetail.jsx` | ✅ Mostly real | R: `staff`, `staff_role_assignment`, `disbursement_entry`(PayrollEntry) + `disbursement_batch`; W: `staff.payment_method` | **Payout History reads disbursement ledger (only working downstream read)** | `Shift`/`TimeLog` panels + `ClockInOutButton` + `+Shift` all hit phantom tables → empty/throw; `uploadStaffPhoto` edge fn **unrouted → throws** (L188) |
| **Scheduling** (`/scheduling`) | `src/pages/SchedulerV7.jsx` → `schedulerV7Core.js` + `src/lib/schedulerV7Data.js` | ✅ **Real, fully wired, schema-correct** | R/W: `schedule_assignment`, `schedule_name_map`, `time_off`, `staff`, `facility` | Nothing downstream consumes it | **Schedule is display-only** — 13,494 `schedule_assignment` rows never convert to `timecard`/pay |
| **Time Clock** (`/timelogs`) | `src/pages/TimeLogs.jsx` | ❌ Dead | R: `TimeLog`→`time_log` (phantom) → always `[]` | — | Reads a table that doesn't exist; `ClockInOutButton` write also throws |
| **Timecard Approval** (`/timecard-approval`) | `src/pages/TimecardApproval.jsx` | ⚠️ Broken shape | R: `timecard` filter `status='submitted'` sort `-shift_date`; W: `timecard.update` status/approved_by | Would feed `generate_disbursement_batch` PASS 1 | Sorts on nonexistent `shift_date` (real col `work_date`) → query error; reads `clock_in/clock_out/total_hours/regular_hours/overtime_hours` — none exist; table is empty anyway |
| **PTO** (`/time-off`) | `src/pages/TimeOff.jsx` | ❌ Dead + wrong model | R/W: `TimeOffRequest`→`time_off_request` (phantom) | — | Real `time_off` is a scheduling *block*, not a pay request; create() throws; uses `employee_*`, leave type `sick` |
| **PTO Balances** (`/pto-balances`) | `src/pages/PTOBalances.jsx` | ❌ Dead | R: `Contractor`(staff), `ContractorPTOBalance`(phantom), `PTOPolicy`(phantom), `LLC` | — | Balance tables don't exist; whole grid empty; measures PTO in *hours* |
| **Contractors** (`/contractor-portal`) | `src/pages/ContractorPortal.jsx` | ❌ Dead + mislabeled | R: `Contractor`(staff by `user_id`), `Timecard`, `Schedule`(phantom), `ContractorPTOBalance`(phantom) | — | "Contractors" nav item is actually a single-user self-service portal, not a directory; every metric (Hours This Week/Month) sums phantom `total_hours` |
| **Training** (`/training-dashboard`) | `src/pages/TrainingDashboard.jsx` | ❌ Dead | R: `Contractor`(staff), `ContractorTrainingRecord`(phantom), `TrainingCourse`(phantom) | — | No training tables exist → all charts empty |
| **Attendance Exceptions** (`/attendance-exceptions`) | `src/pages/AttendanceExceptions.jsx` | ❌ Dead (see §F) | R: `AccountingAuditLog`(phantom), `Timecard`(wrong shape), `OvertimeRequest`(phantom), `Schedule`(phantom) | — | All 4 sources empty; expects clock_in/out, `clock_in_blocked_early` audit action, overtime requests — none produced anywhere |
| **Payroll Dashboard** (`/payroll-dashboard`) | `src/pages/PayrollDashboard.jsx` | ⚠️ Partial | R: `PayrollBatch`→`disbursement_batch` (`total_gross_pay`,`contractor_count`,`exported_to_accounting`), `Schedule`(phantom, `missed_shift`) | Read-only dashboard | Missed-shift cards read phantom `Schedule`→always 0; batch column names unverified (see §2); "Export Disbursements"/"Exceptions" buttons are no-ops |
| **Disbursement Export** (`/contractor-disbursement-export`) | `src/pages/ContractorDisbursementExport.jsx` | ⚠️ Partial | R: `PayrollBatch`(disbursement_batch), `PayrollEntry`(disbursement_entry), `Contractor`(staff); W: batch `exported_to_accounting` | CSV for 1099/accounting | Reads hourly columns `regular_hours/overtime_hours/base_rate/overtime_rate/gross_pay` + `contractor.name`/`pay_basis||'hourly'` — column drift vs StaffDetail (§2) |
| *(Setup) Vendors* (`/vendors`) | `src/pages/Vendors.jsx` | ✅ Real | R/W: `vendor`, `vendor_audit_log`, `staff`, `llc`; edge: `encryptSSN` | 1099 identity twin (`vendor.staff_id`), feeds payee matching | `runPayeeAutoMatch` is only referenced in comments here; the actual engine is unrouted (§C) |
| *(Bank Activity) Payee Matching* (`/payee-matching`) | `src/pages/PayeeMatching.jsx` | ❌ Throws on use | invoke `runPayeeAutoMatch` (dry-run + apply) | Would link `bank_transaction`→`vendor` via check#/ACH tail/alias | **Edge fn `runPayeeAutoMatch` intentionally NOT routed → every scan/apply throws** (§C) |
| *(System) Staff Import* (`/staff-import`) | `src/pages/StaffImport.jsx` | ❌ Throws on use | invoke `validateStaffImport`, `importStaff` | Would create `staff` rows | Both edge fns unrouted → throw; maps `rate_type = "Per Day → daily"`, freq `"Bi-Weekly → biweekly"` (daily model, no hourly) |

---

## 2. Code-vs-schema (and code-vs-code) conflicts

1. **Hourly model bolted onto a flat-daily backend.** `TimecardApproval`, `TimeLogs`, `AttendanceExceptions`,
   `ContractorPortal`, `ContractorDisbursementExport` all assume `clock_in`/`clock_out`/`total_hours`/
   `regular_hours`/`overtime_hours`/`doubletime_hours`/`scheduled_start`/`scheduled_end`. The live `timecard`
   is **day-based** (`work_date`, `hours`, `status`, `is_time_off`, `pay_code`, `approved_by`, `approved_at`,
   `disbursement_batch_id`) — none of those hourly columns exist.
2. **`timecard` sort/filter will error.** `TimecardApproval.jsx:18` sorts `-shift_date`; real column is
   `work_date` → PostgREST rejects the query.
3. **`Schedule` vs `schedule_assignment`.** Five pages read a phantom `Schedule` (with `missed_shift`,
   `scheduled_start/end`, `contractor_id`). The real table is `schedule_assignment` (used *only* by the
   Scheduler) and has none of those columns.
4. **`time_off` is misused.** `TimeOff.jsx` treats time off as a PTO *pay request* (`TimeOffRequest`,
   `employee_email`, `manager_notes`, leave `type`). Live `time_off` is a scheduling *block*
   (`scope`, `reason`, `starts_on`, `ends_on`) and is what the Scheduler correctly reads.
5. **`pay_basis` label drift.** UI/DB function write `pay_basis='daily'`; disbursement *history* uses
   `'per_day'` (+ `'per_trip'`). No frontend produces or reads `'per_trip'` at all.
6. **disbursement column-name drift between call sites (at most one is correct):**
   - `StaffDetail.jsx:114-115` reads `entry.gross_disbursement`, `entry.pay_basis`.
   - `ContractorDisbursementExport.jsx:75-80` reads `entry.regular_hours/overtime_hours/base_rate/overtime_rate/gross_pay`.
   - `PayrollDashboard.jsx:51-52` + Export read `batch.total_gross_pay`, `batch.contractor_count`, `batch.exported_to_accounting`.
   These are unreconciled guesses at the real `disbursement_entry`/`disbursement_batch` columns — whichever
   set doesn't match reads `undefined` silently. **Schema recon should pin the true column list.**
7. **`staff` field vocabulary mismatch.** `ContractorPortal`/`PTOBalances` filter `Contractor`(staff) on
   `user_id`, `pto_eligible`, `status:"active"`, `department`, `llc_id`, and read `.name`. The scheduler's
   own bootstrap shows staff uses `first_name`/`last_name`/`contact_phone`/`contact_email`/`status`
   (`schedulerV7Data.js:47`) — there is no `.name`; `.department`/`.llc_id` are unverified.
8. **`generate_disbursement_batch` is never invoked by the app.** It is not in `FUNCTION_ROUTES`
   (`base44Client.js`) and not called anywhere in `src`. Batches can currently be produced *only* by a
   direct DB call. The whole "Payroll Dashboard / Disbursement Export" surface is read-only over rows some
   out-of-band process must have created.
9. **RLS is UI-gated only.** `PayrollAccessGuard` (app_manager + executive_director only) and
   `canAccessPayroll` are client-side. With blanket `authenticated/ALL/true` RLS on the workforce tables,
   `pay_rate` (staff / staff_role_assignment) and disbursement amounts are readable by any logged-in user's
   browser regardless of the guard. (Note: the guard is also *stricter* than CLAUDE.md's payroll role list —
   it excludes Accounting Manager, etc.)

---

## 3. Answers to A–G (with evidence)

### A. PAY MODEL — flat per-day, definitively. No hourly computation anywhere.
- **No frontend or edge function computes `hours × hourly_rate`.** The only pay computation in the entire
  system is the DB function `generate_disbursement_batch` (flat: approved `timecard` days ×
  `coalesce(staff_role_assignment.pay_rate, staff.pay_rate)`), per schema recon.
- Frontend never computes pay — it only *displays* pre-computed ledger values:
  `ContractorDisbursementExport.jsx:80` prints `entry.gross_pay`; `StaffDetail.jsx:114` sums
  `entry.gross_disbursement`.
- **The data-entry form offers no hourly option.** `StaffFormDialog.jsx:472-475` Rate Type = **`Daily`** or
  **`Monthly`** only. `StaffImport.jsx:43` maps `rate_type` as "Per Day → daily". There is no `hourly` value,
  no hours input, no rate-type of "hour" produced anywhere.
- The hourly scaffolding (`regular_hours`/`overtime_hours`/`overtime_rate`, `Hours This Week`, clock math in
  `TimeLogs.calcHours`) is **vestigial Base44-era UI over phantom tables** and feeds nothing.
- The lone `contractor?.pay_basis || 'hourly'` (`ContractorDisbursementExport.jsx:77`) is a cosmetic CSV
  fallback label, not a calculation.
- **Per-trip:** no UI reads or creates `per_trip` entries (history has 165; frontend is blind to them).

  **Verdict: caregivers are FLAT PER-DAY (`daily_rate × approved days`), not hourly. Monthly exists for
  salaried; per-trip exists in history but has no UI.**

### B. PAY FREQUENCY — captured as data, never computed as a window.
- **Captured:** `StaffFormDialog.jsx:487-489` per-role `pay_frequency` = `biweekly` ("every 2 weeks",
  with a First Pay Cycle Start Date, L493-506), `semimonthly` ("5th & 20th of each month", L508-511),
  `one_time`. Stored on `staff_role_assignment.pay_frequency` + `pay_cycle_start_date`. This matches the
  business facts (caregivers biweekly / salaried semimonthly).
- **Never acted on:** no runtime code derives a pay-period window from these values. `generate_disbursement_batch`
  takes explicit `period_start`/`period_end` params; its PASS 2 pays only `'monthly'`-type assignments a
  frequency fraction (matches 0 staff today). The dashboards window by plain calendar math
  (`PayrollDashboard.jsx:24-27` `startOfWeek/startOfMonth`), unrelated to biweekly-Friday or 5th/20th anchors.
  **There is no "next payday" / pay-period engine.**

### C. `runPayeeAutoMatch` — called by UI, but the edge function does not exist / is not routed.
- Invoked by `PayeeMatching.jsx:74,91,129` (dry-run scan, apply-all-confident, apply-one-review) and
  referenced in `Vendors.jsx` comments + `src/lib/payeeMatch.js`, `src/lib/checkClearingMatch.js`.
- **Intentionally NOT routed:** `base44Client.js:165-167` explicitly lists `runPayeeAutoMatch` among functions
  that "fall through to the loud-throw." No `FUNCTION_ROUTES` entry and no `supabase/functions/runPayeeAutoMatch`
  directory. **Every "Run Scan"/"Apply" throws `"...not available off-platform (no RPC route)"`.**
- It *would* use `vendor.payment_aliases` + `vendor.ach_account_last4` (curated in `Vendors.jsx` `AchTailsEditor`
  L810-869 / `PaymentAliasesEditor` L878-938) — but that engine is not deployed.

  **All edge functions that DO exist (`supabase/functions/`):**
  - `_shared` — shared helpers (not a function).
  - `analyze-med-list` — AI parse of a medication list.
  - `analyze-receipt` — AI parse of a receipt image.
  - `createInvoicePaymentLink` — generate a hosted invoice payment link.
  - `fill-mc-ecm-referral` — fill a MasterCare ECM referral form/packet.
  - `generate-admission-document` — build an admission document.
  - `render-invoice-pdf` — render invoice PDF.
  - `render-payment-receipt` — render payment-receipt PDF.
  - `send-invoices` — email invoices (Resend).
  - `send-mastercare-report` — email the MasterCare report.
  - `submit-wrap-packet` — submit a WRAP packet.
  - `triggerCatchUpOnProfileCreate` — generate admission catch-up invoices after billing-profile creation.

  **None are workforce/payroll/payee-related.** No `runPayeeAutoMatch`, no `generate_disbursement_batch`
  wrapper, no `importStaff`, no `uploadStaffPhoto`, no `validateStaffImport` — all of these are called by the
  UI but are unrouted and throw.

### D. Clock-in/out, tablet, PIN/badge, early-block, missed-shift — none functional (as expected).
- `ClockInOutButton.jsx` exists and is rendered on `StaffDetail.jsx:261`, but it reads/writes `TimeLog`→
  phantom `time_log` (`create` L46, `update` L61) → **throws on click**.
- **No tablet/kiosk route, no PIN/badge auth, no geofence/GPS, no early-clock-in block.** `AttendanceExceptions`
  expects an audit action `clock_in_blocked_early` (L28) that nothing writes.
- **No missed-shift job.** `PayrollDashboard` reads phantom `Schedule.missed_shift`; no scheduler/edge job
  produces it. Confirmed: only vestigial scaffolding, nothing live.

### E. Staff profile 1099 panel reads `disbursement_entry` — CONFIRMED.
- `StaffDetail.jsx:81-94` "Payout History" queries `PayrollEntry`(→`disbursement_entry`)
  `filter({ staff_id: id }, "-created_at", 2000)`, collects `batch_id`s, joins `PayrollBatch`(→
  `disbursement_batch`) for period dates, reads `e.gross_disbursement` + `e.pay_basis`, and rolls up
  per-year YTD + grand total (L101-133). Payroll-gated (`showPayroll`). **This is the single working
  disbursement-ledger read in the module.** (Caveat: uses `gross_disbursement`/`pay_basis` — reconcile
  against the real columns per §2.6.)

### F. Attendance exceptions — a real component, but not a view and never has data.
- Exists as route `/attendance-exceptions` → `src/pages/AttendanceExceptions.jsx` (291 lines, 4 tabs:
  Early Clock-In, Late Clock-Outs, Overtime Requests, Missing Clock-Ins/Outs).
- **Not** a DB view. All four data sources are phantom/empty (`AccountingAuditLog`, `Timecard` wrong-shape,
  `OvertimeRequest`, `Schedule`) → the page always renders zeros. `PayrollDashboard` also has an "Exceptions"
  button (no-op) and a Missed-Shifts tab over phantom `Schedule`.

### G. "employee / payroll / overtime / sick" wording to clean up (1099 rebrand).
- `src/pages/TimeOff.jsx` — `leaveTypes` includes **`'sick'`** (L18, color L21); **`employee_email`/
  `employee_name`** (L59, L82-83, L92); default `manager_email:"manager@company.com"` (L86).
- `src/pages/AttendanceExceptions.jsx` — **"Employee"** column headers (L137, L176, L216, L259);
  `employee_id`/`employee_name`; **"Overtime Requests"/"Overtime Minutes"** (L98, L128, L218, L227).
- `src/pages/TimecardApproval.jsx` — **"Overtime"** badges/labels (L72, L102, L134); `overtime_hours`,
  `doubletime_hours`.
- `src/pages/ContractorDisbursementExport.jsx` — field descs **"Overtime Hours"/"Overtime Rate"** (L224, L227);
  `pay_basis` desc "(hourly, fixed_per_shift, fixed_per_period)" (L225); default `'hourly'` (L77).
- `src/pages/Vendors.jsx` — payee-type option **"Employee (W-2)"** (`employee_w2`, L32).
- `src/lib/navConfig.js:68` — nav label **"Payroll Dashboard"** (the page's own title is already "Contractor
  Pay & Time"); `src/pages/RolesPermissions.jsx:30` — "Payroll access".
- `src/pages/schedulerV7Core.js` — off-reason **"Sick"** and "Approaching overtime / over 40h" flags
  (L300, L359). *Note:* this is the **functional** scheduler — here "Sick" is a scheduling off-reason and
  "overtime" is a >40h *scheduling* warning (not pay), so treat as lower priority / arguably acceptable.

---

## 4. What the schema recon did not surface (frontend-only findings)

1. **The disbursement generator is orphaned from the app.** `generate_disbursement_batch` is never invoked
   by any page or edge function (§2.8). No UI can create a batch; the Payroll/Export screens only read
   pre-existing rows. A go-live plan needs a UI/edge trigger for batch generation.
2. **`timecard` (the engine's PASS-1 input) is written by nothing.** No clock-in path, no schedule→timecard
   materialization, no admin entry writes `timecard` rows. It is an orphan table between a disconnected
   scheduler and a disbursement function that counts approved rows that never arrive.
3. **The full intended chain is severed at three joints:**
   `schedule_assignment` ──✂── (no writer) `timecard` ──✂── (no invoker) `disbursement_batch/entry` ──✅──
   `StaffDetail` Payout History ──✂── (payee engine unrouted) bank reconciliation.
   Only the last read (ledger → staff file) works; the scheduler (13,494 live rows) and the disbursement
   ledger ($5.11M) are two healthy islands with no bridge.
4. **Column-name drift across the three disbursement pages** (§2.6) means at least two of them are silently
   reading `undefined` today — invisible until the real columns are pinned.
5. **Multiple UI actions call unrouted edge functions and will throw the moment they're used:**
   `uploadStaffPhoto` (StaffDetail photo upload), `importStaff` + `validateStaffImport` (Staff Import),
   `runPayeeAutoMatch` (Payee Matching), `seedTestData`. These look live in the UI but are dead ends.
6. **`ShiftFormDialog` + `Shift` entity + all Shift panels are phantom** (`shift` table doesn't exist);
   the "+ Shift" button on StaffDetail throws.
7. **Pay data is exposed below the UI guard** — blanket-true RLS + client-only `PayrollAccessGuard`
   means `pay_rate`/disbursement amounts are reachable by any authenticated browser (§2.9).
8. **"Contractors" nav item is mislabeled** — `/contractor-portal` is a single-user self-service portal,
   not a contractor directory; the real 1099/contractor management lives at `/vendors` (Setup group) and
   `/staff` (Workforce).

---

*Read-only recon — no code changed, no branch, no PR.*
