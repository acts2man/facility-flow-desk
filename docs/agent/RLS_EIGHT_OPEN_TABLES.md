# Closing eight open tables (row security OFF, no policies)

**Status: DRAFT. Nothing applied, merged or deployed. The dry run has been run on live only inside rolled-back transactions.** Drafted 2026-11-24 from `origin/main` **`4af477c`** (PR #1112 merge); branch `claude/hopeful-bardeen-oyx2lj` started at that same commit.

| File | What it is | Run? |
|---|---|---|
| `supabase/migrations/20261124033500_rls_close_eight_open_tables.sql` | the migration | **No** |
| `supabase/tests/rls_eight_open_tables/01_rollback_test.sql` | rolled-back dry run, 16 logins, view cases, rollback proof | run on live twice (see section 6) |
| `supabase/rollbacks/20261124033500_rollback_rls_close_eight_open_tables.sql` | one-step undo; **outside** `supabase/migrations/` so a merge cannot apply it | **No** |

Tags: **[VERIFIED]** = read from live Supabase (project `ntkmjjfjlipdqxkykrtw`, SELECT only) or from the repo file named, this session. **[REPORTED]** = stated by you or by a repo document, not re-checked. **[INFERRED]** = my reading of code or data, not observed.

## 0. What was checked

- **[VERIFIED]** Live ledger max version `20261123193813` (`ride_advance_link`, `created_by = null`). The migration is stamped `20261124033500`, later than that. Re-check the ledger right before merge (CLAUDE.md 0A rule 3).
- **[VERIFIED]** All eight tables: `relrowsecurity = false`, 0 policies. `authenticated` holds SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER; `service_role` the same; **`anon` holds nothing**. Row counts: cardholder_contact 26, lead_condition 0, resident_contact 5, resident_status_history 0, resident_transportation 33, resident_transportation_profile 81, staff_llc_ach_enrollment 259, staff_payroll_adjustment 73.
- **[VERIFIED]** `postgres`, `service_role` and `supabase_admin` have `BYPASSRLS`; `authenticated` and `anon` do not. So definer functions (owner `postgres`), triggers, pg_cron and edge functions using the service role are unaffected by enabling RLS.
- **[VERIFIED]** **No edge function and no script** under `supabase/functions` or `scripts` mentions any of the eight tables or their entity names. Every client access is the logged-in user's browser session (`src/api/supabaseEntities.js` adapter or `supabase.from(...)`), never the service role.
- **[VERIFIED]** Helper behaviour on live: `is_exec()` = **active platform admin only** (not the Executive Director role). `can_run_payout()` = primary or additional role `app_manager` / `executive_director` / `office_manager`, **with no is_active check**. `has_finance_access()` = platform admin, or `accounting` department, or a current `finance_access_grant`. `can_write_billing_data()` also admits `placement_agent`, `resident_services_coordinator` and `compliance_manager`. `is_exec_or_home_director()` admits home_director.

## 1. Who reads / writes each table today

Role access comes from `src/lib/permissions.js` (`ROLE_NAV_ACCESS`, `canAccess`, tab grants in `TAB_ACCESS_PATHS`). "Full four" = `executive_director`, `app_manager`, `office_manager`, `compliance_manager` (blanket grant in `canAccess`, `permissions.js:1949-1952`; `FULL_ACCESS_ROLES`, `:2059`). All client calls below use **the logged-in user**.

### cardholder_contact
| Where | Op | Screen | Roles who reach it |
|---|---|---|---|
| `src/pages/CardholdersManagement.jsx:44` | read | Card Holders (`/cardholders`) | full four, accounting_manager; tab `Finance`, `Setup`, `Setup:cardholders` |
| `CardholdersManagement.jsx:154 / 156 / 192` | update / create / delete | same | same |
| `src/pages/ExpenseCoding.jsx:2456` | read | Expense Coding (`/expense-coding`) | full four, accounting_manager, resident_services_coordinator; tabs `Finance`, `Bank Activity[:expense-coding]` |
| `src/lib/cardReceiptMatch.js:159` (called from `BankImport.jsx:40`, `ManualBankTransactionDialog.jsx:33`, `admin/BackfillCardReceiptsButton.jsx:6`) | read | Bank Import / manual transaction / receipt backfill | `BANK_IMPORT_ROLES` = app_manager, executive_director, office_manager, accounting_manager, resident_services_coordinator (`permissions.js:475-481`) |

### lead_condition (0 rows)
`components/assessment/PreScreen.jsx:53` read, `:130` read, `:132` delete, `:135` create (replaces a lead's checked conditions); `components/assessment/AssessmentSummary.jsx:27` read. Screen: lead detail `/leads/:id`. Roles: full four, resident_services_coordinator, placement_agent (primary or additional), tab `Placement`. All of that is exactly `public.can_access_pipeline()`, **already live** (migration `20261007004324`).

### resident_contact (5 rows)
| Where | Op | Screen |
|---|---|---|
| `components/residents/ResidentContactsSection.jsx:34, 53-54, 63` (+ `:43` a `supabase.from("resident_contact").select("notes")` probe) | read, create/update, delete | Resident detail → contacts |
| `components/residents/MasterCareNavigatorCard.jsx:65, 72, 73` | read, update, create | Resident detail → MasterCare navigator |
| `pages/ResidentFaceSheet.jsx:146` | read | Face sheet |
| `components/communications/RecipientAutocomplete.jsx:85`, `GHLInboxPanel.jsx:178`, `GHLContactPanel.jsx:267`, `GHLThreadPanel.jsx:660` | read (`list("-created_date", 500)`) | **Communications**: recipient suggestions + sender/recipient name resolution |
| `pages/PurgeTestResident.jsx:80, 114` | read, delete | Purge Test Resident |

DB: trigger `trg_audit_resident_contact` → `record_audit_event()` is SECURITY DEFINER **[VERIFIED]**. Roles that open a resident (`/residents/:id`): full four, accounting_manager, resident_services_coordinator, placement_agent, tab `Residents`. Roles that reach `/communications`: those, plus `it_department`, tab `Communications`.

### resident_status_history (0 rows)
`components/residents/ResidentEditDialog.jsx:321` create (a non-discharge status change); `pages/PurgeTestResident.jsx:79` read, `:113` delete. **[VERIFIED live]** the live `discharge_resident(uuid,date,text,date,text)` is SECURITY INVOKER and **does not write this table** (its source never names it), and the table has 0 rows. The UI comment at `ResidentEditDialog.jsx:317` and migration `20260731120000` both say discharge writes it. That is a repo/live drift, not changed here.

### resident_transportation (33) and resident_transportation_profile (81)
`components/residents/TransportationTab.jsx:183` read, `:325-326` / `:410-411` update-or-create, `:453` delete (profile: `:189` read, `:261-262` update/create); `components/residents/TransportPayerDialog.jsx:45` update; `components/finance/TransportationReport.jsx:122` and `:130` read (Finance Reports); `pages/TransportationPayouts.jsx:73` read (`filterAll`, payroll path). The tab has **no role gate of its own**, so it is open to whoever opens `/residents/:id`. Payout *recording* goes through SECURITY DEFINER `record_transport_payout` etc. **[VERIFIED]**. Of the five triggers on `resident_transportation`, `transport_ride_before_write` and `transport_ride_pni_sync` are definer; the three `tg_transport_ride_*` guards are invoker but only compare OLD/NEW **[VERIFIED]**.

### staff_llc_ach_enrollment (259)
`lib/achEnrollmentData.js:102` (read all), `:178`, `:230` (upsert), `:274` (update), `:298` (read one staff); `lib/paymentsData.js:366-369` (`getAchEnrollment`); used by `components/payments/RecordPaymentDialog.jsx:307, 1183`, `components/transportation/RecordTransportPayoutDialog.jsx:66`, `components/payments/StaffAchPayeeCard.jsx:41` (shown only when `showPayroll`, `StaffDetail.jsx:78`), `pages/AchSetupNeeded.jsx:88`. Screens: Payments, Payout Runs, Payout Preview, Transportation Payouts, Staff detail payroll section (all `PAYROLL_PATHS` = payroll tier), and **ACH Setups, which is platform-admin only** (`canAccessAchSetup`, `permissions.js:725`). DB writers are definer (`sync_ach_enrollment_to_task`, `tg_sync_ach_rollup`, `tg_contractor_payment_infer_ach_enrollment`, `check_ach_enrollment_gaps`, `get_outstanding_payouts`) **[VERIFIED]**.

### staff_payroll_adjustment (73)
`lib/payrollAdjustments.js:458` read, `:541` create (via `PayrollAdjustmentDialog`, opened from `pages/Timesheets.jsx:1944` and `pages/TimecardApproval.jsx:565`); `lib/paymentsData.js:177` read (payment dialog); `lib/rideAdvanceMatchApi.js:43` read all deductions, `:85` update `ride_bank_transaction_id` (Expense Coding). Who: payroll tier (app_manager, executive_director, office_manager) for everything; **home_director and compliance_manager ("Team Lead")** can record and see adjustments for caregivers at their own homes (`canCreatePayrollAdjustment`, `permissions.js:1219`; client scoping `canAdjustRowForHomes`). **No client call deletes an adjustment** (grep). DB: `generate_disbursement_batch`, `get_period_payout_preview`, `payout_adjustment_lines*`, `payout_run_close` are SECURITY **INVOKER** and read/update this table as the caller; their only client callers are payroll-path pages (`schedulingData.js:188` via `PayoutPreviewPanel` / `PayoutRunDetail`, `payoutRunsData.js:127`) **[INFERRED payroll-tier-only]**. `create_extra_days_payout` (definer) already encodes the floor-scope rule the migration reuses **[VERIFIED]**.

### Things RLS could silently break (checked)
- **Cron:** the only invoker function that reads these tables from a job is `sync_motivecare_prep_alerts()` (reads `resident_transportation`), called by `refresh_compliance_alerts()` from pg_cron as `postgres` (BYPASSRLS) **[VERIFIED]**. No client calls either.
- **Tab grants:** 7 of the 14 active logins hold `tab_access` and/or `additional_roles` **[VERIFIED]** (counts by role only; no names were read). The single active **home_director holds `Residents`, `Placement`, `Communications`, `Compliance`, `Documents`, `Workforce`, `Facilities:*`** tokens, so today that person can open residents and leads. A role-only policy would lock them out, so the resident and lead gates honour the `Residents` / `Placement` tokens, as `can_access_pipeline()` already does. No active login holds `Finance`, `Bank Activity` or `Setup` tokens **[VERIFIED]**.
- **Read-silently-empty:** RLS returns zero rows rather than an error. A seat that loses a table gets an empty list, not a message. That is why the dry run counts rows.

## 2. Proposal

| Table | Who reads | Who writes | Screens that depend on it |
|---|---|---|---|
| resident_contact | `can_open_resident_records()` | same (insert / update / delete) | Resident detail contacts, MasterCare navigator, Face sheet, Communications name resolution, Purge |
| resident_status_history | `can_open_resident_records()` | insert: same. **No UPDATE.** DELETE: full four only | Resident edit (status change), Purge Test Resident |
| resident_transportation | `can_open_resident_records()` | same | PCP & Transportation tab, Transport payer dialog, Finance Reports → Transportation, Transportation Payouts |
| resident_transportation_profile | `can_open_resident_records()` | same | PCP & Transportation tab, Finance Reports → Transportation |
| lead_condition | `can_access_pipeline()` (existing) | same | Lead detail Pre-Screen + Assessment summary |
| cardholder_contact | `can_use_cardholder_contacts(false)`: has_finance_access, full four, accounting_manager, resident_services_coordinator, `Finance`/`Setup`/`Bank Activity` tokens | `can_use_cardholder_contacts(true)`: same, **except** a resident_services_coordinator who is NOT in the accounting department, and the Bank Activity tokens, are read only. `has_finance_access()` is checked first, so anyone in the accounting department, a current finance_access_grant holder or a platform admin WRITES (owner decision 2026-11-24; the RSC doubles as an accounting backup) | Card Holders, Expense Coding, Bank Import |
| staff_llc_ach_enrollment | `can_manage_ach_enrollment()` = payroll tier **or** active platform admin | same, incl. delete | Payments, Payout Runs, Transportation Payouts, Staff detail payroll, **ACH Setups** |
| staff_payroll_adjustment | payroll tier: all rows. home_director / compliance_manager: **dollar rows** (`days_count is null`) of caregivers at their own homes in that LLC | payroll tier: insert + update. Floor: **insert only**, same scope, may not arrive applied / batch-linked / ride-linked. **Nobody: DELETE** (no policy) | Payments dialog, Payout runs/preview (invoker functions), Timesheets + Timecard Approval adjustment dialog, Expense Coding ride link |

New gates (all SECURITY DEFINER, `search_path = public`, read `auth.uid()` only, PUBLIC and anon revoked): `can_open_resident_records()`, `can_use_cardholder_contacts(boolean)`, `can_manage_ach_enrollment()`, `can_manage_payroll_adjustments()`, `can_adjust_staff_pay(uuid, text)`. Also all eight: RLS enabled, `anon` and PUBLIC revoked, **TRUNCATE / REFERENCES / TRIGGER revoked from `authenticated`** (service_role keeps them). Not `FORCE`d.

**Helpers you listed, and why each was or wasn't used**
- `can_run_payout()`, `is_exec()`, `has_finance_access()`: reused (inside the new gates).
- `can_access_pipeline()` (not on your list, already live): reused for `lead_condition` instead of inventing a second pipeline rule.
- `can_write_billing_data()` / `can_read_billing_data()`: **not reused**. They admit `placement_agent` and `resident_services_coordinator` for billing; that would hand card contacts and bank payee data to placement.
- `is_exec_or_home_director()`: not reused. It admits home directors broadly; the only home-director need here is the home-scoped adjustment rule.
- `can_administer_user_accounts()`: not relevant to any of the eight.
- **A different check was needed** for resident tables (no helper means "can open a resident"), cardholder contacts, and home-scoped adjustments, so five small gates were added. `can_run_payout()` has no is_active test; the new gates add one.

### Needs Troy's decision
1. **IT and Communications.** `it_department` reaches `/communications` but not residents. Under this draft IT stops seeing family-contact names (resident_contact) in the inbox and in the recipient picker. Keep IT blind (default) or add an IT arm for `resident_contact` read? Same question for any login that has only a `Communications` tab token.
2. **Ride-advance linking in Expense Coding.** `linkRideAdvance()` writes `staff_payroll_adjustment.ride_bank_transaction_id` from the browser; the draft makes that payroll-tier only. **[INFERRED]** this costs accounting nothing today, because the adapter strips `amount` from adjustment reads for any seat without the adjustment flag (`supabaseEntities.js:700/708`, `payRateVisibility.js`), so the amount-based suggestion cannot match for accounting_manager or resident_services_coordinator. If you want accounting to link, the clean fix is a small definer RPC plus a client change, in a separate PR.
3. **Extra Days rows for floor roles.** The draft hides Extra Days (days-based) adjustment rows from home directors and Team Leads, because a days row's amount divides back to a caregiver's daily rate and RLS cannot hide a single column. Consequence: the dialog's "outstanding adjustments" list no longer shows Extra Days rows to those two seats. Alternative: show the rows and accept that a home director could read the amount through the API for their own homes.
4. **Who may delete.** No one deletes a staff_payroll_adjustment from the app (draft: no DELETE policy; payout-run discard stays definer). `resident_status_history` DELETE is limited to the full four, because that is who can reach Purge Test Resident. Should Purge Test Resident be narrower still (platform admin only)?
5. **resident_status_history is never written on discharge** in live (see section 1). Out of scope here, but the audit trail you think exists does not; it needs its own fix.
6. **placement_agent and the Transportation tab / resident contacts.** Placement agents can open `/residents/:id` (owner decision 2026-11-12), so the draft lets them read and edit contacts and rides, matching today. Confirm.
7. **Platform admin who holds a restrictive functional role** (e.g. a platform admin who is also a home_director): passes `has_finance_access()`, so reads and writes card contacts; passes ACH (`is_exec()`); does **not** open resident tables. That mirrors how the app already treats them; confirm.
8. **Role vs tab grants.** Resident/lead gates honour `Residents` / `Placement` tokens; cardholder honours `Finance`/`Setup`/`Bank Activity`; **ACH and payroll never honour a token** (the app's own payroll guard doesn't either). The `Communications` token does not open resident_contact (item 1).
9. **Primary vs additional roles.** `can_open_resident_records()` and cardholders count `additional_roles` for the explicit-list roles (the app's nav does); the payroll adjustment floor rule counts them too (as `create_extra_days_payout` does), while the UI's `canCreatePayrollAdjustment` is primary-only. Confirm the DB should match the RPC.
10. **Invoker payroll functions.** They keep working for the payroll tier. If any is ever called by a floor role it will silently total only that seat's visible rows. I found no such caller; the dry run has one informational probe only.

## 3. Migration

`supabase/migrations/20261124033500_rls_close_eight_open_tables.sql`, **drafted, not run.**
- Passed the repo's two static guards: `node scripts/lint-migrations.mjs` (no duplicate version, no privileged-catalog write) and `node scripts/lint-definer-grants.mjs` (every new definer function revokes PUBLIC/anon). **[VERIFIED]** Neither executes SQL.
- **Not checked:** that the SQL parses and behaves on Postgres. I did not run it anywhere, including a scratch database, because you said not to run it. That is the job of the dry run.
- It ends with a self-check block that raises (and so aborts the deploy) unless RLS is on, every table has a policy, `anon` holds nothing and `authenticated` holds no TRUNCATE / REFERENCES / TRIGGER.
- Per CLAUDE.md 0A: it reaches production **only by merging to `main`**; never `apply_migration`; after merge, read the objects back (`pg_class.relrowsecurity`, `pg_policy`) and report.

## 4. Dry-run plan

`supabase/tests/rls_eight_open_tables/01_rollback_test.sql`, **written, not run. Do not run it until you say go.**
- **How:** paste the migration, then this file, into one `execute_sql` call. It builds 16 synthetic logins in-transaction (no real account touched), runs every table × login × {select, insert, update, delete} as that login with triggers live, and ends in `RAISE EXCEPTION` so everything rolls back; the report returns as the error text. After it, three queries in the file header must show nothing persisted.
- **Logins:** Executive Director, App Manager, Office Manager, Team Lead, Home Director (no tab grants), Home Director + Residents tab, Accounting Manager, Resident Services Coordinator, Placement Agent, Caregiver, IT, platform admin (no role), platform admin + home_director, a deactivated Executive Director, signed-in-with-no-profile, and no login (anon).
- **Staff payroll adjustments** get a 10-case matrix per login: in-scope / out-of-scope dollar row, in-scope days row, insert in scope / out of scope / other LLC / days row / pre-applied, update, delete.
- **Also:** `anon` holds nothing, `authenticated` holds no TRUNCATE / REFERENCES / TRIGGER, a real TRUNCATE as the Executive Director is refused on all eight, `service_role` still reads every table, plus informational probes of `get_period_payout_preview()` and `sync_motivecare_prep_alerts()`.
- **Expected outcomes** are written in section 3 of the script from the proposal above, not derived from the new functions, so a bug in a gate shows as a mismatch.
- **Known unverified assumptions in the script** (a failed setup aborts with nothing persisted): the owner role may `set session_replication_role` (used to insert synthetic logins without firing sign-up triggers; setup only); `title22_condition.code`, `card_holder`, `staff_role_assignment` have rows to hang test rows on; the unique index `staff_llc_ach_enrollment(staff_id, llc_id)` is respected by choosing two companies the test worker lacks.
- **What it cannot show:** browser behaviour. After merge, someone should open one screen per table with a non-exec login (suggested: Card Holders as accounting, a resident's PCP & Transportation tab as the Home Director, Timesheets → Adjustment as the Team Lead, ACH Setups as platform admin).

## 5. Not done / not claimed
- **Nothing is "done" or "safe".** The migration has not been parsed or executed by Postgres, and the dry run has not run.
- Column-level exposure is unchanged (RLS is row-level).
- Other open tables in the schema (CLAUDE.md **[REPORTED]** 112 live policies are literally `true`; I did not re-count them) are out of scope.


## 6. Update 2026-11-24 (after the first dry runs)

### Extra Days view (owner decision: Home Directors and Team Leads keep seeing their own homes' Extra Days rows, no figures)
- `public.staff_payroll_adjustment_floor` (in the migration): rows where `can_adjust_staff_pay(staff_id, llc_id)`; **`amount` and `description` are NULL on a days row** (`days_count` is kept, so "2 days" still shows); read only (`SELECT` granted to `authenticated`, nothing else). The table policy for those two roles is unchanged (dollar rows only).
- Client: `getOutstandingAdjustments(staffId, { floorView })` reads the view for any seat without `canViewPayRates`, with a deploy-window fallback to the old table read if the view does not exist yet; the dialog prints "Extra Days payout" when `description` is NULL. `src/lib/__tests__/adjustmentFloorView.test.js` pins the view, the grants, the rollback location and the client read (8 tests; 138 passed across the four related suites).

### Dry run results to date (rolled back; live compared to snapshot after each)
- **Run on the earlier draft (7 tables + payroll table, 608 cells): 608/608 PASS.** Accepted by the owner.
- **Run with the view + rollback proof (768 cells): 752 PASS, 16 ERROR, 2 FAIL. NOT a pass.** Every one of the 18 was a defect in the test script, none in the migration: (a) the view-insert probe named the computed `amount` column, which Postgres refuses before checking privileges (`0A000`) - the probe now names plain columns only; (b) a variable called `k` collided with a column called `k` in the Extra Days RPC probe, so that probe never ran - renamed. All other cells matched, including the view cases for Home Director and Team Lead (see the matrix in the session) and the **rollback proof (RLS off, 0 policies, original per-table ACL md5 `4f886665...`, view and five functions gone)**. A re-run with both fixes was started and **timed out on the Supabase confirmation prompt before it ran**; it has to be re-run before this counts as passed.

### Real logins: what each loses (evaluated by running the real gate functions as each active login, rolled back; 3 inactive logins lose everything, as designed)
| Login (role) | Loses ALL access to | Limited | staff_payroll_adjustment |
|---|---|---|---|
| the Home Director, Una (home_director) | cardholder_contact, staff_llc_ach_enrollment | resident_status_history: no delete, no update | dollar rows + Extra Days via the view, own homes only (29 home-access rows). Keeps resident_contact, resident_transportation(+profile), lead_condition **only through her `Residents` and `Placement` tab grants** |
| the two Team Leads (compliance_manager) | staff_llc_ach_enrollment | none | dollar rows + Extra Days via the view, own homes only (29 home-access rows each) |
| the Accounting Manager (accounting_manager, + RSC, placement_agent) | staff_llc_ach_enrollment | rsh no delete/update | **none** (no access to the table) |
| the Resident Services Coordinator | staff_llc_ach_enrollment | rsh no delete/update | none |
| the two Placement Agents | cardholder_contact, staff_llc_ach_enrollment | rsh no delete/update | none |
| the one active caregiver login | all seven: resident_contact, resident_status_history, resident_transportation, resident_transportation_profile, lead_condition, cardholder_contact, staff_llc_ach_enrollment | none | none |
| the App Manager, the three Executive Directors, the Office Manager | nothing | none | full |

Facts worth knowing: the Team Leads and the accounting login lose the ACH table, which they cannot open any screen for today (ACH Setups is platform-admin only; the staff payroll section is the pay tier). The accounting login's loss of `staff_payroll_adjustment` matters only for the Expense Coding ride-advance link (see decision 2).

### Final migration version
`20261124033500`: later than the live ledger max (`20261123193813`) and later than every open migration found on other branches on 2026-11-24 (`20261124032000_security_policies`, `20261124013238_mfa_required_default_true`, `20261123235000_ai_developer_project_intake`, `20261123232500_auth_lock_request`); none of those four touches any of the eight tables. **Re-check the ledger and the open branches immediately before merging**, and move the stamp (and the rollback file's name) if anything later has landed.

### After-merge screen test (one screen per table; a real non-executive login each; ~15 minutes)
1. **resident_contact** - Placement Agent (either one): open any resident -> Contacts; add, edit and delete a test contact. Expect it to work. Then as the Home Director (Una, via her Residents grant): open the same list; expect it to show.
2. **resident_status_history** - Resident Services Coordinator : change a resident's status on the resident edit dialog. Expect it saves with no error (the history insert is silent). Expect a Placement Agent or RSC not to be offered a purge.
3. **resident_transportation + _profile** - Home Director (Una): open a resident -> PCP & Transportation; add a ride, set a payer, save the MotiveCare ZIP. Expect all to work. Then Accounting: Finance Reports -> Transportation. Expect rows to show.
4. **lead_condition** - Placement Agent: open a lead -> Pre-Screen, tick two conditions, Save, reopen. Expect the ticks to persist.
5. **cardholder_contact** - Accounting: Card Holders -> Add Contact -> Save -> Delete. Expect it to work. Then as the RSC: Expense Coding opens a card transaction and shows the card contact. An RSC in the accounting department can also add and edit; an RSC outside it is read only.
6. **staff_llc_ach_enrollment** - Team Lead: open a caregiver's staff page; expect **no** ACH Payees card (pay tier only). Then as an executive (Nina): the same page shows it, and ACH Setups lists enrollments.
7. **staff_payroll_adjustment** - Home Director (Una): Timecard Approval -> Adjustment on a caregiver at one of her homes. Expect: the "outstanding" list shows any Extra Days row as "N days" with **no dollar figure and no note text**; add a Lyft deduction and see it appear. Repeat for a Team Lead. Then an Executive: sees dollars and the full note.
Anything that shows an empty list or "permission denied" where a row is expected is a regression. Roll back with the file in `supabase/rollbacks/` (copy it to `supabase/migrations/` under a later version, per CLAUDE.md 0A).
