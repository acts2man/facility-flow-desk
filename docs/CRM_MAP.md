# How the Sacramento Senior Care CRM works (the map)

**Read this first.** It is the end-to-end map of the CRM: what the business does, how the code is laid out, where the data
lives, how each main flow runs from screen to database to background job, and the rules that make a change safe. Every
Claude session and the in-CRM AI developer reads it before deciding how to build or fix anything.

- **Last checked against the code and live Supabase:** 2026-12-14 (project `ntkmjjfjlipdqxkykrtw`, read-only queries).
- **What this file is not:** the full rule book. `CLAUDE.md` holds the binding rules and a dated log of every owner
  decision; the topic documents under `docs/` hold the detail. This map tells you where things are and how they connect,
  and points to the right detail document.
- **Keep it true.** A pull request that changes how the CRM behaves (a new screen or module, a new table or RPC that a flow
  depends on, a change to a flow, a role rule, a scheduled job, or a business rule) updates the affected section of this
  file **in the same pull request**. If something here turns out to be wrong, fix it here when you find it.

---

## 1. What the business is

A group of **Residential Care Facilities for the Elderly (RCFE)** in the Sacramento area, run through **20 LLCs**
(`llc`). Each care home ("facility") belongs to one LLC; money is always booked to an LLC.

Live counts (2026-12-14): 29 active `main` care homes plus 1 inactive, 17 `bed_lease` homes (partner homes where the
company leases beds), 1 `room_and_board`. Residents: 187 active, 81 discharged, 21 deceased, 1 pending. 290 resident rows,
571 billing profiles, about 4,400 invoices and 4,500 payments.

**Home #26 temporarily closed (2026-12-31, migration `20270104020000`).** Set `facility.status = 'inactive'` (leadership decision; it reopens later under a different LLC). Nothing deleted: invoices, rooms, beds, staff role rows and the LLC stay. Inactive drops it from work dropdowns (`pickableFacilities`) and from duty / task generators that read active main homes. To reopen, set `status = 'active'` (and the new `llc_id`) in a migration.
Migration `20270104030000` re-pointed the 9 open alerts of two residents who moved out on 2026-11-29 to their current homes. An alert keeps the `facility_id` / `llc_id` it was created with (the compliance sync updates text only), so alerts for a resident who later transfers stay on the old home until re-stamped.

The business lifecycle the CRM covers:

```
lead (prospect) -> assessments -> placement decision -> resident + assignment to a bed -> activation (billing profiles)
  -> daily care operations (notes, MAR, appointments, walkthroughs, documents, licensing)
  -> recurring invoices -> delivery -> payments -> collections
  -> transfers / holds / discharge / reactivation
Staff side: staff -> schedule -> timesheet links -> timecards -> payout runs -> contractor payments / check register -> 1099s
Office side: tasks, alerts, inbox (email), Help & Support tickets, AI developer, reports, bank activity and accounting
```

Main payers (`payer_alias.canonical`): `private_pay` (resident's portion), `private_pay_full_private_pay`,
`mastercare_recuperative`, `mastercare_long_term`, `kaiser`, `sutter`, `dignity_health`, `alta`, `ils`, `asc`, `calaim`,
`charity_subsidy`, and a county payer. Each alias says whether billing is `calendar_based` or `usage_based`.

---

## 2. Platform and how a change reaches production

| Layer | What it is | How it changes in production |
|---|---|---|
| Frontend | React + Vite + Tailwind + shadcn/ui + TanStack Query + React Router (`src/`) | Netlify builds and publishes `main` on every merge (site `sacramentocrm`, https://sacseniorcarecrm.com). Every PR gets a deploy preview. The build's Node.js version is set in `netlify.toml` (24 since 2026-12-16); a production build writes it to `/release-commit.json` (`node`). |
| Database | Supabase Postgres: 316 public tables, about 1,180 functions, 51 pg_cron jobs (40 active) | Only by a migration file in `supabase/migrations/` merged to `main`; the Supabase GitHub integration applies it. Never `apply_migration` or DDL over MCP. New version must be later than the live ledger max. See CLAUDE.md §0A. |
| Edge functions | Deno, `supabase/functions/<slug>` (42 in repo, 46 on live) | Only the slugs declared in `supabase/config.toml` deploy on merge (today: `hold-notification-check`, `set-user-lock`, `ai-dev-github`, `sensitive-doc-access`). Every other function is deployed by hand, so `main` and live can differ. Read live with `get_edge_function` before assuming. |
| Storage | Supabase buckets (resident documents, care-home files, private proof buckets) | Created by migration; new buckets private (CLAUDE.md §0B). Every bucket is private since 2026-12-16 (`communication-attachments` last, migration `20261216013000`; the email composers sign attachment links for Resend) and the screens sign links on read (`SIGN_ON_READ_BUCKETS` in `src/lib/storageUrls.js`). |
| Pull requests | GitHub `acts2man/facility-flow-desk` (public since 2026-06-05) | Every PR from this Claude project (a `claude/` branch whose body carries the project's thread link) is merged by `.github/workflows/pr-automation.yml` once every check is green, unless it is a draft or labelled `hold` (rules in `scripts/agent/lib/autoMergePolicy.mjs`; CLAUDE.md §1 "Auto-merge"). Workflow changes and AI Developer assignments (release gate) are excluded. The same workflow publishes the protected-code review check, because `pull_request_target` no longer runs in a public repository. |

**Base44 is retired.** The names `base44`, `base44.entities.*` and `base44.functions.invoke(...)` survive only as a
compatibility layer (see §3).

---

## 3. Code layout and the data access layer

```
src/
  main.jsx, App.jsx, PreAuthBoot.jsx      boot, auth gate
  AuthenticatedApp.jsx, AuthenticatedRoutes.jsx   every route (about 220)
  api/base44Client.js                     legacy-named adapter: entities, auth, functions
  api/supabaseEntities.js                 entity name -> Postgres table read/write (protected file)
  pages/            ~218 page components, one per route
  components/<area>/  UI by area (billing, residents, leads, pipeline, tasks, overseer, payroll, ...)
  lib/              ~460 pure helpers and *Api.js call wrappers; tests in lib/__tests__
  hooks/, contexts/ (AuthContext = user, functional role, impersonation "view as")
supabase/migrations/   ~635 files (the schema history; 83 older tables predate it, see §5)
supabase/functions/    edge functions; shared code in _shared/
scripts/               lints and proof scripts (lint-migrations, lint-secure-by-default, lint-definer-grants, ...)
infra/agent, scripts/agent, .claude/   the AI developer's harness (protected paths)
docs/                  topic documents; docs/agent/ = AI developer docs and the knowledge system
```

**How a screen talks to the database.** Almost all code imports `base44` from `@/api/base44Client`:

- `base44.entities.EntityName.list/filter/get/create/update/delete` goes through `src/api/supabaseEntities.js`. The entity
  name becomes a table by snake_case (`BillingProfile` -> `billing_profile`) or an alias (`User` -> `user_profile`).
  **An entity whose table is not in `KNOWN_TABLES` reads as empty and throws on write.** Supabase returns at most 1,000
  rows per request without saying so: anything that can exceed it must use `listAll` / `filterAll` / `paginate` from
  `src/lib/paginatedFetch.js`.
- `base44.functions.invoke("legacyName", payload)` is looked up in `FUNCTION_ROUTES` in `base44Client.js`, which sends it
  to a Postgres RPC, an edge function (`{ edge: "crm-send-messages" }`) or a browser-side port (`fn`). **A name with no
  route throws** ("no RPC route"); it never silently does nothing. So the old Base44 names in CLAUDE.md §13
  (`crmSendMessage`, `claimInvoiceNumber`, `resendInvoice`, ...) are route keys, not functions that exist anywhere.
- Newer code calls `supabase.rpc(...)` directly through a small `src/lib/<feature>Api.js` wrapper, with the rules in a
  sibling pure file `src/lib/<feature>.js` so tests can import them.

**Sign-in and the second step (MFA).** `PreAuthBoot.jsx` asks Supabase for the session's assurance level before the app
loads: aal2 = in; a verified factor but aal1 = code screen (`MfaVerify`); no factor = forced enrollment
(`ForceMfaEnroll`, for every login; `user_profile.mfa_required` no longer decides it); the check itself failing = a
"try again / sign out" screen, never the app. **The database enforces the same rule** (migration
`20261216061000_mfa_enforced_in_database.sql`): `public.mfa_request_gate()` is PostgREST's pre-request function
(`pgrst.db_pre_request` on role `authenticator`) and refuses every Data API request running as `authenticated` whose
token is not aal2 (42501), tables and RPCs alike; restrictive `mfa_aal2_required` policies do the same on
`storage.objects` and on the two realtime tables (`communication_message`, `ticket_message`). anon (sign-in page, AI
developer worker scripts) and service_role (edge functions, cron) are not gated. So a new table, view or function is
covered automatically; a NEW table added to the realtime publication needs its own `mfa_aal2_required` policy.
Removing the last authenticator on Account Security signs the device out. **Lost authenticator (new phone):** an account
administrator (`can_administer_user_accounts()`) opens the person on User Management and presses "Reset sign-in code"
(`ResetSignInCode.jsx`, owner decision 2026-12-29). It calls `set-user-lock` with `action: "reset_mfa"`, which deletes
every MFA factor of that login through the Auth admin API, ends its sessions (`auth_lock_revoke_sessions`), reads the
factors back and answers ok only when none are left, and writes one `audit_log` row (`event_category 'security'`,
`action 'mfa_reset'`). Refused for your own login (use Account Security) and for the owner's login by anyone but the
owner. Nothing else on the login changes; at the next sign-in `ForceMfaEnroll` asks for a new authenticator. Rules:
`supabase/functions/_shared/mfaReset.ts`.

**Where authorization lives.** Mostly in the database, in SECURITY DEFINER functions and RPC gates, not in row security:
about 112 tables still carry an open `authenticated_all` policy (any signed-in login can read and write). Never justify a
change with "RLS will stop it" without reading the table's policies. Screen gates live in `src/lib/permissions.js`
(`canAccess`, `ROLE_NAV_ACCESS`) and `src/lib/navConfig.js` (sidebar). A database gate and its JavaScript twin are kept in
sync by drift tests in `src/lib/__tests__`.

**Finding things fast.** `node scripts/agent/arch-index.mjs --search "<words>"` (files by topic),
`docs/agent/context/domains.json` (which files belong to which area, and the docs to read), and the knowledge system
(`docs/agent/KNOWLEDGE_SYSTEM.md`: `node scripts/agent/knowledge.mjs query --text "<words>"`, and
`node infra/agent/tools/arch.mjs db <table> | fn <name> | users <table>` for columns, policies, triggers and functions,
including the 83 tables no migration creates).

---

## 4. Modules (sidebar groups -> main routes)

| Group | Routes | What it does |
|---|---|---|
| Top level | `/` Dashboard (role dashboards: caregiver, home director, home admin, overseer), `/team-hub`, `/support`, `/tasks`, `/links`, `/licensing` | Home screen, knowledge base, help desk, tasks, licensing items |
| Alerts | `/alerts?category=...` | `system_alert` feed by category; many alerts are promoted to tasks |
| Placement | `/pipeline`, `/leads/:id`, `/pending-activations`, `/vacancy-tracker`, `/facility-matching`, `/backfill`, `/outside-placements` | Lead pipeline (Kanban + Work list), lead detail, vacancies and room types; one-time placement fees billed to outside facilities (6.1a) |

**MasterCare referral form from the lead card (added 2026-12-20).** The Referral packet block on a MasterCare Long-Term lead has "Fill out the referral form", which opens Documents > MasterCare ECM Referral for that lead (`/documents?generator=mc_ecm_referral&lead=<id>`), pre-filled from the lead's assessments. It opens in the same tab, and the form's Save and Back both return to the lead card (since 2026-12-28; a new tab on phones needed several taps). Generate & Save also stores the answers on the new `mc_referral` row (`lead_document.key_findings.mc_referral_form`; the PDF is flattened, so answers can't be read back from it). Once the current referral was made by the form, the button reads "Edit the referral form" and the form reopens with those answers ("Save changes" makes a new version, older ones are kept; "Start over from assessments" refills from the assessments). Staff fill the gaps; "Generate & Save" fills MasterCare's own fillable PDF (edge function `fill-mc-ecm-referral`, now declared in `config.toml`; it tries the blank form at its storage names, and since 2026-12-28 falls back to a copy of MasterCare's blank form (v02_19_2024) kept inside the function, `blankTemplate.ts`, because the stored copy's double-slash name was never found) and, for a lead that is not yet a resident, saves it on the lead as document type `mc_referral`, the file the "Preview and send" button emails. Real sends are still off until `MC_REFERRAL_LIVE_SEND` is turned on. The top section is filled with Sacramento Senior Care's office details (organization, phone, fax, email; `MC_STATIC` in `src/lib/mcReferralMapping.js`), the referring individual is the signed-in person (left blank for the owner login), the member address is left blank for the home to fill in, and member consent Yes plus the attestation box start ticked (staff can untick them); the No box is never sent. On the Documents page, the saved record's View and Download open the stored PDF (any record whose content is a file link), not the link as text.

**Lead tasks from the track and the assessment (added 2026-12-30; migrations `20261231080000`, `20261231081000`, `20261231082000`).** (1) Starting a MasterCare Long-Term track makes one "Verify Anthem eligibility" task per active Resident Services Coordinator (by role), due the next work day; moving the track from Verify Anthem Eligibility to Submit Referral Packet closes it and gives the lead's placement recipients (`lead_agent_task_recipients`: both agents until 2027-01-01, then the lead's assigned agent) an "Anthem is active: submit the referral packet" task. The manual move button is unchanged. (2) `mc_lt_score_reminder_sync()` (cron `mc-lt-score-reminder-daily`, 15:10 UTC weekdays) gives the same recipients a task when a real (not test) Wrap send is 72 hours old and the MasterCare Score is not checked off; it closes itself when the Score is checked off or the lead is Closed - Lost. (3) The two Full Assessment flags ("Under 60", "Stage 3/4 wound") each create one review task for the people who approve placements (`placement_approval_task_recipients`), closed when the lead is Placed or Closed - Lost. Tasks only: no billing object. **Update 2026-12-31 (migration `20270103231500`):** the follow-up, Anthem verify, Anthem cleared and Score reminder tasks now also write a `task_assigned` alert (trigger `trg_mc_lt_task_assigned_alert`), so the assignee gets them in the daily task email (about 8:50 AM PT, a digest, not instant); before, none of them were ever in that email. The Score reminder now goes to every active placement agent (department), not one person, and points to the lead's MasterCare card. The referral form's return email (`REFERRAL_RETURN_EMAIL`, `src/lib/mcReferralMapping.js`) is the senior advisors inbox, no longer a Gmail address; a code constant, not `app_config`. `lead_carry_over` copies the Wrap packet, approved SBA, eligibility proof and referral document types by a fixed list instead of 'other'.
**Eligibility task titles (migration `20261231213000`, owner request 2026-12-30):** the "Verify Anthem eligibility" task (both creators, `mc_lt_anthem_task_trigger()` and `mc_lt_followup_sync()`) now shows the lead's full name in the title ("Verify Anthem eligibility: First Last"); open copies are renamed. The monthly "Verify Anthem coverage - name" task already did; the MasterCare follow-up and placement tasks are covered next.

**Placement and lead-pipeline task titles (migration `20270101010500`, owner request 2026-12-30):** every task and reminder the database creates for a lead or placement shows the person's FULL first and last name (extra spaces collapsed), not initials: "Approve placement", "Placement approved / denied", "Convert placed lead to resident", "Lead follow-up", "Lead timer due: <stage>", "Review lead flag", "Anthem is active: submit the referral packet", "MasterCare follow-up" and "Chase placement" (and their overdue alert), "Check off the MasterCare Score", and "Recuperative Care". The creators are re-created from their live bodies with only the title expression changed (the migration aborts if a body drifted); open copies and the open due-today / overdue / escalated alerts that quote the old title are renamed. Payout-queue, wrap-packet and SBA tasks already carried full names. None of these tasks or alerts is emailed outside the company (reminders go to the assigned staff only), so nothing outside keeps initials. The one place that must keep initials is the public repo and PR text.

**Steps to Placed and the Wrap packet checklist (added 2026-12-19).** The lead page shows a "Steps to Placed" strip (`PlacementStepsGuide`, rules in `src/lib/placementSteps.js`): Pre-Assessment, Full Assessment, Submit for approval (Decision stage, Placement review card), approval by a Home Director or Executive Director, then Placed. On a MasterCare Long-Term lead the Wrap packet block shows "What is left" (`wrapApprovalChecklist`): packet submitted, Navigator entered, Wrap approved, moved to Approved, approved SBA uploaded. The SBA upload (lead document type `approved_sba`) turns on once the Wrap approval is recorded.

**Placement approval tasks (added 2026-12-28, migration `20261229000500`).** Submitting a lead for placement approval (`lead.approval_status` -> `pending`, from any screen) makes one high-priority task per active Home Director (primary role `home_director`; none -> every active `executive_director`), `task_type 'placement_approval'`, due the next day, opening the lead. The task closes by itself when the placement is approved or denied, or the lead is placed or closed (trigger `trg_lead_placement_approval_tasks`). The `placement_approval` alert is unchanged. The phone top bar's Alerts bell shows only for a seat that may open `/alerts` (a placement agent, Home Director or caregiver sees no bell).

**Placement approval, round 2 (added 2026-12-28, migration `20261229003000`).** The approval task now goes to every active Home Director AND every active Executive Director (by role), one copy each; the first Approve / Deny closes all. Opening the task shows the Pre-Assessment and Full Assessment read-only (`PreScreen` / `InPersonAssessmentForm` with `viewOnly`), the assessment summary, Approve / Deny (`PlacementApprovalControls`) and "Ask a question" (a task comment; the requester is the task's `assigned_by`, so they are told). Mark done is not offered on it. Once decided, the agent who asked gets a `placement_decision_notice` task ("Placement approved (XX)" / "denied" with the reason); it closes when the lead is placed or closed. When a lead is moved to Placed, every active primary `resident_services_coordinator` (plus a Team Lead who also holds that role) gets a `lead_convert_to_resident` task; it closes for everyone when `lead.converted_resident_id` is set, the lead gets an outside placement, or it leaves Placed. A MasterCare Long-Term lead cannot be moved to Placed until "Wrap approved" is recorded and the approved SBA is uploaded (`stageMoveBlock` `mcLt`). "Wrap approved" can be pressed at the top of the MasterCare card, in "What is left", or beside "Move to Approved"; all record the same decision. A lead that is approved and ready to place (MC-LT: Wrap approved too) shows green on the pipeline card and the lead page (`src/lib/readyToPlace.js`).

**Restricted and prohibited conditions (added 2026-12-30, migration `20261230224500`).** The Pre-Screen and Full Assessment mark a lead `restricted_flagged` (any restricted condition; Bedridden or oxygen found in the Full Assessment also sets it) or `prohibited_hold` (any prohibited condition). Neither puts the lead on hold any more: it goes on to the Full Assessment. For a prohibited lead the Full Assessment requires a proposed monthly rate (`lead.placement_rate_agreed`, on the lead only, no billing change) and the approver (Home Director / Executive Director) sees the condition and rate together, with a reminder that a state exception may be needed. Both kinds need approval before Placed; a new approval is needed if the Full Assessment is saved again after approval. Enforced on screen (`stageMoveBlock`, Skip to Placed, Place at outside facility via `placementApprovalMissing`) and in the database by trigger `lead_placed_needs_approval` (set `app.suppress_placement_approval_check = 'on'` for imports). Per-condition rules from the Home Director are still to come. **Meeting follow-ups (2026-12-31, no migration):** when oxygen is in use the Full Assessment also requires cognitive ability (the same `cognitive_status` field as the Psychiatric step); the "Approve placement" task shows the proposed rate for a prohibited lead and a warning (not an auto-decline) when it is under $10,000 (`prohibitedRateWarning`); Approve / Deny already work from the task itself. The "Dietary preferences" box on the assessment is labelled as the food or religious agreements made at admission and carries to the resident's diet note. **Approval emails (2026-12-31, migration `20270103231700`):** an AFTER INSERT trigger on `task` writes the usual `task_assigned` alert for `placement_approval` and `placement_decision_notice` tasks (to active assignees only), so `send-alert-task-emails` mails the approvers and the agent who asked; before it these database-made tasks sent no email.

**Placement agents convert and activate (owner decision 2026-12-28, migration `20261229004000`).** A placement agent can press Convert to Resident on a placed lead and finish the activation wizard: `/activation/:residentId` and `/pending-activations` are on their route list, `can_write_billing_data()` / `BILLING_WRITE_ROLES` list `placement_agent` again (billing profiles, billing log, the Kaiser LOA invoice), `can_add_resident_documents()` lists it, and the `resident` INSERT policy uses `can_update_resident_row()` (resident DELETE stays on `can_change_resident_records()`, so they still cannot delete a resident). Unchanged for them: the resident Billing tab stays hidden and Transfer / Discharge stay blocked on screen. The lead page has a name bar pinned to the top at all times (`LeadStickyHeader`).

**Bed counts: one rule everywhere (added 2026-12-18, owner rule).** Every screen that shows Total / Occupied / Vacant beds (main Dashboard, Executive, Placement, Home Admin, Home Director and Caregiver dashboards, mobile home via `useOccupancyData`, the Vacancy Tracker) uses `src/lib/occupancyCounts.js`: main care homes only (`facility_type 'main'`; bed-lease and room-and-board beds are left out), occupied = bed with an ACTIVE assignment, vacant = bookable opening (no active assignment, `bed.status 'vacant'`, active resident-type room), total = every bed in scope. Do not write a new `beds.length - occupied` anywhere. On the Vacancy Tracker card, On Hold (orange) now wins over Needs Billing Review (grey); the card lists the billing-review reason as a pill.

**Backfill plans tell Placement (2026-12-31, owner request, migration `20270103071500_backfill_plan_placement_task.sql`).** A backfill plan (`backfill_plan`, made by Mark Vacating on a resident, status planned / pending / completed / cancelled) used to be silent: a row on `/backfill` and a dashboard line inside 7 days. Now an AFTER INSERT trigger makes one `backfill_plan` task per active login whose primary role is `placement_agent` (since `20270103211700`, owner rule "placement only": backup holders get it only when no Placement agent is active; open copies held outside Placement were closed with a note, or handed to a Placement agent who had none; excluded logins skipped; reviewer = assignee; no department (the task table only allows resident_services, accounting, office); due next work day, never after the vacancy date): resident, home, room, bed, date and the plan's note. The task closes by itself when the plan is set to completed or cancelled (status-change trigger). Tasks only: no alert, email or note; a fault only warns and never blocks the plan. Old open plans got nothing; the one plan re-pointed by `20270103070000` got its task from the same migration. The resident page shows a "Moving out <date>" tag linking to the plan while one is open (planned / pending). The plan page still cannot change the resident, bed, date or note, only status and the incoming lead.

**Bed lease program retired (2026-12-19, owner decision).** The program ended 11/30/2026. Migration `20261219172000` sets the 17 `facility_type 'bed_lease'` homes to `status 'inactive'` and every `bed_lease_facility` with `arrangement_type 'bed_lease'` to `outreach_status 'program_closed'` (nothing deleted). Invoices, payout obligations / payments / rates, vendors and 1099 data keep pointing at those homes, so A/R, collections, MasterCare reports, payout history and 1099-MISC still see them. Work dropdowns (transfer, convert lead, tasks, shifts, staff, receipts, scheduling, compliance / PCP / who-is-where filters, admin certificates, backfill) build their list with `pickableFacilities()` (`src/lib/facilityPicker.js`: active homes plus the record's current value); finance and report pickers are unchanged. `/bed-lease` is now "Room & Board": it lists live room and board homes (Dorothy Hisatake, `facility_type 'room_and_board'`, untouched) and shows the closed bed lease homes only under "Closed bed lease (history)"; `/facilities` has "Room & Board" and "Closed bed lease" tabs. The route, tab-grant key (`Facilities:bed-lease`) and tables keep their old names.
| Residents | `/residents`, `/residents/:id`, `/residents-on-hold`, `/assignments`, `/roster`, `/transfers`, `/activation/:residentId` | Resident record (tabs: profile, billing, care, MAR, insurance, transportation, documents, notes), placement, holds |
| Facilities | `/facilities`, `/facilities/:id`, `/care-home`, `/bed-lease`, `/partner-facilities` | Care homes (rooms, beds, leases, licensing, staff, reports tabs), bed-lease program Operations records (utility accounts, insurance, service contracts, maintenance log, associations) and Partner Facilities are limited to accounting_manager, executive tier, home_director, compliance_manager by `can_use_facility_ops_records()` (2026-12-17); resident_services_coordinator keeps database READ on utilities, insurance and partner facilities only so Reserve Planning stays correct. |
| Workforce | `/staff`, `/scheduling`, `/scheduling/board`, `/timelogs`, `/timesheets`, `/timecard-approval`, `/unavailability`, `/time-off`, `/training-dashboard`, attendance pages | Staff records, schedule board, time cards |
| Payroll | `/payout-preview`, `/payout-runs`, `/payments`, `/loans`, `/payroll-dashboard`, `/contractors`, `/form-1099-report`, `/form-1099-filing`, `/payout-statements`, `/transportation-payouts`, `/placement-payouts`, `/ach-setup` | Contractor payouts (`PayrollAccessGuard`: app_manager, executive_director, office_manager) |
| Billing | `/intake-queue/billing`, `/billing-portal-queue`, `/manual-delivery-queue`, `/invoice-automation`, `/finance-collections`, `/check-deposits`, `/billing-profiles`, `/payer-aliases`, `/rates-and-fees`, `/transactions` | Invoices, delivery queues, collections, billing setup |
| Bank Activity / Setup | `/bank-activity`, `/bank-import`, `/expense-coding`, `/deposit-matching`, `/checks-not-in-bank`, `/check-register`, `/intercompany-transfers`, `/vendors`, `/bank-accounts` | Bank transactions, coding, deposit-to-payment matching, check register, vendors |
| Compliance | `/intake-queue/compliance`, `/weekly-insurance-check` | Intake compliance queue, weekly Anthem insurance check |
| Documents / Reports | `/documents`, `/finance-reports`, `/care-home-reports`, `/agent-metrics` (Placement Reports), `/reports/birthdays`, `/mastercare-outstanding`, `/profitability`, ... | Document generators and reports |

**Care Home Reports, Residents missing an SBA (2026-12-31, migration `20261231130000`).** Read-only list of active residents with their SBA status (SBA = `resident_document` type `sba`), home, LLC and payer; MasterCare Long-Term residents with none first, private pay listed separately as "no SBA expected", mislabeled SBA files and LOA-only files called out, plus "worth checking" comparisons against the billing profile (the CRM stores no SBA rate or dates, only the PDF). Function `sba_missing_report()`, gate `can_view_sba_report()` = primary or backup role `resident_services_coordinator`, `accounting_manager`, `executive_director`, `app_manager`, `office_manager` (twin: `careHomeReports.js` entry `sba_missing`). Details: `docs/CARE_HOME_REPORTS.md`.

**SBA upload makes an accounting task (2026-12-30, migrations `20261231134300` + `20261231134400`).** Any new SBA on a resident (`resident_document`) or a lead (`lead_document`), signed or not (type `sba` / `approved_sba`, or a file name containing SBA, not "End of SBA" / "Notice"), gives the accounting seat (`app_config task_department_default_accounting`, else the first active app_manager) one `sba_upload_billing` task, "Update billing", due the next day; one open task per resident / lead (a later upload adds a "Newer SBA uploaded" line to it). It only reminds; it changes no billing. Skipped: lead-conversion copies ("From lead: ..."), legacy-imported rows, files uploaded more than 2 days ago, `app.suppress_sba_task`. A trigger failure only warns, so the upload always saves. The second migration made the task for three SBAs sent on Dec 29 by id.

**Care Home Reports, Walkthrough timing (2026-12-30, migration `20261230191500`).** Every guided visit's minutes, over-time, pauses, stops (reason, start, end, minutes, photos) and step times, per overseer per week, read live from `walkthrough_visit` / `walkthrough_visit_interruption` / `walkthrough_visit_step` by `walkthrough_timing_report(week, weeks)`. Seats: executives, Home Director, Team Lead (`can_view_walkthrough_timing()`; twin `WALKTHROUGH_TIMING_ROLES`). Details: `docs/CARE_HOME_REPORTS.md`.

> **Financial Reports > Resident Data > "Residents by PCP and Pharmacy"** (2026-12-29, read only, no migration): one row per resident with the PCP (Cheema, an existing doctor or clinic grouped by normalized name, Medicare - No PCP required, Bypass, Unknown, Not recorded) and the pharmacy from `resident.pharmacy_id` / `pharmacy_other_name`; counts per PCP and per pharmacy; CSV/Excel/PDF. Same roles as the rest of the Resident Data group. Pharmacy is only what is picked on the MAR tab; nothing is guessed from other records. Rules: `src/lib/residentsByPcpPharmacy.js`.
| Office Files | `/office-files` (sidebar Documents) | Office-wide documents that belong to no home and no one person (imported Trello office boards). Table `office_file`, private bucket `office-files`, read/insert/update only for primary or backup role `accounting_manager`, `office_manager`, `executive_director`, `app_manager` (`public.can_use_office_files()` / `canUseOfficeFiles()`, migration `20261222144500`); no delete grant; list is read-only, files open through a signed link made at click time. |
| Dropbox Import | `/dropbox-import` (sidebar Executive) | Landing page for files imported from Dropbox that have no clear home (resident, staff, home or company) yet, labelled "<what it is> - <name> (Dropbox import)". Table `dropbox_import_file`, private bucket `dropbox-import`; read, write and **delete** only for primary role `executive_director` / `app_manager` (`public.can_use_dropbox_import()` / `canUseDropboxImport()`, migration `20261224171500`); every row has a Delete button that removes the row and the stored file. **Upload folder / Upload files** (same seats, browser upload to the private bucket, 3 at a time, progress bar): each file keeps its folder path in `dropbox_folder` / `dropbox_path`; the storage key is deterministic (`src/lib/dropboxImportPaths.js`), so re-picking the same folder skips files already stored (resume after a dropped connection); the bucket limit is 50 MB per file. Files that clearly belong elsewhere go to that resident, staff or home record instead. |
| Executive | `/admin-personnel`, `/lawsuits`, `/permits-projects` | Executive-only sections, each with its own SQL gate |
| Security / System | `/security-policies`, `/access-reviews`, `/user-management`, `/AdminUsers`, `/system-health`, `/ai-developer`, `/audit-log`, `/admin/impersonation-audit` | Users, roles, audit, AI developer |
| Overseer portal | `/care-home?facility_id=...` with tabs (today, walkthrough, MAR check, scorecard, staff, reports) | Administrator Overseers (`home_overseer`) see only their own homes; see `docs/overseer-portal/` |
| Communications | `/communications`, `/call-recordings`, IVR setup pages | Email inbox by department and person |

Roles (`functional_assignment.assigned_role`, the **primary** role decides almost every gate): `app_manager` (Troy),
`executive_director`, `office_manager` (owner tier), `accounting_manager`, `resident_services_coordinator`,
`placement_agent`, `home_director`, `compliance_manager` (Team Lead), `home_overseer` (Administrator Overseer),
`home_admin`, `caregiver`, `it_department`. Platform role `user_profile.role = 'admin'` is separate. The full access
rules are CLAUDE.md §10.

### 4.1 Phone layout (below 768px)

**Email links open in a new tab (added 2026-12-21).** Links inside a rendered email body (`GHLThreadPanel`) go through `openEmailLinksInNewTab()` in `src/lib/emailLinks.js`: http(s) links get `target="_blank" rel="noopener noreferrer"`; mailto, tel, anchors and in-app links are untouched. **Installing the CRM as an app:** `public/manifest.webmanifest` (standalone, 512px icon) is linked from `index.html` on the live host, so Chrome/Edge show an Install icon on desktop and Safari offers Add to Dock / Home Screen; there is no offline cache (`/sw.js` is only the kill switch).

**Staying on the newest deploy (added 2026-12-15).** A home-screen copy on an iPhone is resumed from memory, not reloaded, so it can keep running an old build. `src/lib/appUpdate.js` (started from `src/main.jsx` on the live host only) fetches `/` with no cache and compares its hashed entry script with the running one: at launch a newer build reloads the page once (a sessionStorage guard stops loops); later, on a return to the app or every 15 minutes, the next in-app navigation becomes a full page load and `AppUpdateBar` offers "Refresh". Nothing typed is thrown away. `public/_headers` keeps `/`, `/index.html`, `/sw.js` and the manifest uncached and the hashed `/assets/*` files cacheable. `/sw.js` is still only the kill switch for the retired offline cache.

Below Tailwind's `md` (768px) `Layout.jsx` renders the phone shell instead of the sidebar: `MobileTopBar` (menu or Back,
page title, search, Ask AI, alerts bell), the page in a scrolling `<main>`, `MobileBottomTabBar`, and `MobileDrawer`
(the full menu, built from the same `navConfig.js` groups as the sidebar; the light/dark switch is in its footer).
History of the earlier build: `MOBILE_CHANGELOG.md`.

- **Tab bar by primary role** (`tabsForRole` / `visibleTabs` in `MobileBottomTabBar.jsx`): executives and office_manager
  Home, Tasks, Inbox, Residents; accounting_manager Home, Tasks, Collections, Inbox; placement_agent Home, Leads, Inbox,
  Tasks; resident_services_coordinator Home, Residents, Leads, Tasks; home_director, home_admin, compliance_manager and
  unknown roles Home, Residents, Tasks, Occupancy; caregiver and home_overseer have their own sets. Every set ends with
  More. A tab the person's `canAccess` refuses is swapped for one they can open (Tasks, Alerts, Residents, Occupancy,
  Timecards, Attendance, in that order), so a tab never leads to Access Denied.
  Tabs are navigation only; no access changes there.
- **Top bar title** is the page's `useMobileTitle("...")`, else its menu name or a detail-page name from
  `src/lib/mobileTitles.js`. Detail pages listed there (`/residents/:id`, `/leads/:id`, `/staff/:id`, `/support/:id`, ...)
  show a Back arrow instead of the menu button.
- **Shared components adapt by themselves** with `max-md:` classes, so desktop is untouched: `ui/dialog` opens as a
  bottom sheet (full width, at most 92% of the screen tall, scrolls inside, `DialogFooter` sticks to the bottom);
  `ui/alert-dialog` is a centred card with a margin; `ui/sheet` right-side panels go full width; `ui/tabs` rows of
  six or more tabs turn into a section picker on phones (`PhoneSectionPicker`: "Section N of M" plus a menu of every
  section), shorter rows wrap; inputs and selects are 44px tall with 16px text (no iOS zoom on focus); tables become stacked cards on phones
  (`PhoneTableStacker`, mounted once in `Layout.jsx`, labels each cell with its column heading and adds `.phone-stack`;
  the first column reads as the card's heading). A real data grid (a heatmap, a calendar) opts out with
  `data-phone-table="grid"` on a wrapper. A new screen built from these gets the phone behaviour for free. `src/styles/mobile.css`
  also wraps toolbar rows of two or more buttons and page-header button rows onto a second line on phones; chip and filter
  rows wrap. **No primary navigation swipes sideways on a phone** (owner decision 2026-12-15): the care-home page uses
  the section picker, the pipeline shows a stage picker grid, the Full Assessment form uses its own step list sheet (PR 1286), and Backfill Planning offers an "Assign a candidate" picker on each vacancy instead of drag and drop (it opens the same confirm step). Grid children get
  `min-width: 0` on phones so long text wraps instead of pushing a card past the screen edge, and no item in a
  wrapping (`flex-wrap`) row may be wider than the row. `PhoneFitText` (mounted beside `PhoneTableStacker`) shrinks a
  large figure (`text-xl` to `text-4xl`, e.g. "$582,538.00" in a stat tile) a pixel at a time until it fits its box,
  never below 14px; text that fits is untouched, `data-phone-fit="off"` opts out. A page root's own `p-4` / `p-6` /
  `p-8` side padding is dropped on phones because the shell's `<main>` already pads the page.
- **`PhoneCollapse`** (`src/components/mobile/PhoneCollapse.jsx`) folds long notices into one tappable line on phones and
  renders its children unchanged on wider screens (Tasks uses it for the routing warnings). Task cards on phones stack
  their action buttons under the text, full width.
- **The resident page is the same on every screen size.** `/residents/:id` renders `ResidentDetail` on phones (the old
  `MobileResidentDetail` had six tabs, a Billing tab that ignored the placement-agent rule, a care-note button that wrote
  the unused `care_note` table and "More" links that led back to itself; it is no longer routed). On phones the top bar
  shows the resident's name, the in-page Back link is hidden, the quick actions are a two-column button grid
  (`.phone-action-grid` in `mobile.css`, reusable for any action row), and the pinned identity bar keeps name, status and
  Edit. Incidents are still reported from the care home's Incidents tab and the caregiver home screen.
  **Incident reports on the resident's record (2026-12-31, migration `20270102220000`).** A report names its main resident (`incident_report.client_profile_id`) and may list other residents in `involved_resident_ids`; scanned or signed copies attach to the report in `scan_files` (uploaded to `resident-documents`, opened with `StorageLink`). The resident page has an **Incidents** tab (`ResidentIncidentsTab`, rules `src/lib/incidentReports.js`) listing every report where the resident is the main or an involved resident. Who sees it is unchanged: the seats that can already read `incident_report` (`canViewIncidentReports` / `can_use_incident_reports()`), not everyone who opens the resident. Nothing is generated or filed into Documents automatically. The care-home Incidents tab shows resident names and has an "Also involved" picker. 0 reports existed on live when built, so nothing needed linking.
  **Trello paper incident reports (migration `20270102223000`).** `facility_document.linked_resident_id` (nullable) points a home's imported paper incident report at one resident. The migration sets it only when the title names a full name that matches exactly ONE resident who lives or lived at that home (assignment chain, home field, or an invoice at that home for a person whose full name is unique in the CRM); anything else stays unlinked for the overseer to review. Documents already copied to a resident's own Documents are skipped so nothing shows twice. The resident's Incidents tab shows linked ones under "Paper reports from Trello" (opened by signed link). Nothing is deleted or moved.
  **Overseer's resident page (2026-12-31).** The Administrator Overseer's resident page (`OverseerResidentView`) now has the same Incidents tab (13th tab, `OVERSEER_RESIDENT_TABS`) plus a "Report an incident" button (`OverseerReportIncident`): type, what happened, other residents involved; home = the resident's active assignment chain; `billing_signal` always `none`. She still opens only active residents at her own homes (`overseer_can_access_resident`). On the overseer's care-home Residents tab, a card (`PastIncidentReportsCard`) lists the incident reports filed under that home (`incident_report.care_home_id`) and its paper incident reports (home documents), including residents who have left or passed (owner yes, 2026-12-31); it reads no resident record. New reports store the care_home row id, as the care-home Incidents tab does.
  **Incident reports are locked to her homes (2027-01-01, migration `20270105221500`).** `incident_report` had no overseer rule, so an overseer login could read, change or delete any home's reports through the API (the screens only ever asked for one home). One restrictive policy `incident_report_overseer_home_lock` (FOR ALL, read and write) now lets an overseer (`overseer_lock_applies()`) touch a report only when its `care_home_id` names a `care_home` row whose facility passes `overseer__home_ok()` (own and covered homes, 7-day grace), via `overseer_incident_home_ok(text)`. A report with no home, or an id that names no care home, is hidden from every overseer and cannot be filed by one (live 2027-01-01: 1 report, 0 without a home). The rule looks at the home only, so reports about residents who have left still show. Every other role is unchanged. Proof: `bash scripts/verify-incident-overseer-home-lock-sql.sh`.
- **Phone home screen** (`MobileHome.jsx` `pickVariant`, by primary role): caregiver, placement (placement_agent,
  resident_services_coordinator), accounting (accounting_manager, office_manager), executive (app_manager,
  executive_director, it_department), administrator (home_admin, home_director, compliance_manager, unknown roles), and
  the overseer's Today. A home card links only when the person's role may open that page, and the + button lists only
  pages they may open (no "coming soon" items or placeholder cards); both ask `useCanOpen()` (`src/hooks/useCanOpen.js`, the router's
  `canAccess`). Display only.
- **Full-height desktop pages on phones.** A page that sizes itself to the window and scrolls inside its own boxes
  (Collections: `h-[calc(100vh-4rem)]` + `overflow-auto` panes) drops that on phones (`max-md:h-auto`,
  `max-md:overflow-visible`) so the shell's `<main>` scrolls it like every other page. A two-pane list + detail shows one
  pane at a time on phones with a back link to the list (Collections "View all cases").
- **Pipeline and lead pages are the same on every screen size.** `/pipeline` and `/leads/:id` render `Pipeline` and
  `LeadDetail` on phones too (the old `MobilePipeline` / `MobileLeadDetail` were read-only summaries and are no longer
  routed). So a placement agent on a phone has the stage menu, SLA chips, Work list / Focus / Board, Call / Text / Email,
  Next best action, pre-assessment, updates and the MasterCare Long-Term card. Work list rows give the name its own line
  on phones through `mobile.css` (the row's markup is pinned by a hash test, so do not restyle it in the JSX).
  Checkboxes, switches and radios keep their own size (the 44px tap rule skips them).
- **Conventions for new screens:** nothing may make `<main>` scroll sideways; header button rows use `flex-wrap`; long
  lists on phones are cards, not wide tables; a page whose phone layout is truly different uses
  `<ResponsiveContainer mobileView desktopView>` (as `/` and `/residents` do). The help assistant has no
  floating button on phones (the top bar's Ask AI opens it full screen).
- **Scheduling board (`schedulerV7`) on phones:** the side rail drops under the board, the controls take the full width and
  keyboard hints are hidden (CSS block at the end of `schedulerV7.css`). The week grid still scrolls inside its own box,
  because it is a data grid.
- **Checking a screen at phone width:** open the Netlify deploy preview of the PR in a phone-sized window (390 px
  wide) and make sure no page scrolls sideways.

---

## 5. Data model (the tables that matter)

**Placement truth (never break this chain):** `resident` -> `assignment` (start_date, end_date, bed_id) -> `bed` -> `room`
-> `facility` (`llc_id`, `home_number`, `facility_type`) -> `llc` (`llc_id` like `LLC-0013`).
A resident's current home is the active assignment's facility. `resident.assigned_facility_id`, `resident.llc_id` and
`bed.status` are convenience copies only. `resident_stay` records each stay; `resident_hold_event` records ER / hospital /
SNF holds (one row per hold, history appended).

**People:** `lead` (pipeline; `status` is one of 8 values, CLAUDE.md §12), `lead_event`, `resident`, `resident_note`,
`staff`, `staff_role_assignment` (per-home role and optional pay rate), `user_profile` (logins), `functional_assignment`
(role, `additional_roles`), `user_facility_access` (which homes a login belongs to).

**Billing:** `payer_alias` (rules per payer), `billing_profile` (one per resident per payer: rate, `next_invoice_date`,
`recurring_enabled`, `status`, `billing_active`), `accounting_invoice` (number, LLC, facility, period, `total`, `balance`,
`status`, `delivery_status`), `invoice_line_item`, `accounting_payment` (**one row per invoice**; a multi-invoice payment
is several rows sharing `reference_number`), `payment_allocation`, `collection_case` / `collection_effort` /
`promise_to_pay` / `collections_worklist_item`, `billing_audit_log`, `invoice_delivery_log`, `invoice_pay_link` (Stripe), `check_deposit` / `check_deposit_payment` /
`check_deposit_event` (mobile deposit + audit queue for posted checks, §6.4).
- **Turning a billing profile off (2026-12-23).** `billing_profile.status` is `active`, `inactive`, `paused` or `ended`
  (`billing_profile_status_check`); the billing engine bills only `active`, so the other three stop billing alike and
  differ only in meaning (paused = expected back, ended = over, e.g. the payer dropped the resident). The edit dialog's
  Status list offers all four (`src/lib/billingProfileStatus.js`); saving any of the three non-active statuses turns
  `recurring_enabled` off, and saving Ended or Paused also turns `billing_active` off (as `run_recuperative_autostop` and
  `ensure_mc_lt_billing_on_wrap` do), because some readers (`get_collections_worklist_groups`'s recipient pick, the payer
  roster) exclude by `billing_active` or by status `inactive` only. To bring a paused profile back, set Active and tick
  Billing Active. A non-active profile sits under "Show N inactive profiles" on the resident's Billing tab; the
  Billing Profiles page filters by each status. **Delete is for mistakes only:** the dialog first counts invoices and hold
  records on the profile and refuses (telling the person to set Ended / Inactive with an end date) if any exist or the
  count cannot be read; the database refuses the same delete anyway (`accounting_invoice` FK RESTRICT, hold events and
  the two autopay tables NO ACTION; the autopay tables are not readable by signed-in logins, so their refusal is shown
  as a plain message). There is no one-click "End profile" button yet.

**Money out and bank:** `bank_account`, `bank_transaction` (imported / Plaid), `transaction_allocation` (coding),
`check_register`, `vendor`, `contractor_payment` (payouts, 1099 source of truth with the sacred quad; read
`docs/PAYMENT_1099_ARCHITECTURE.md`), `intercompany_transfer`, `staff_loan`.
The 1099 report (`form_1099_report_rows`) and the payout statements count each payout as `net_amount + loan_deduction` (paid before loan installments; 2026-12-22), so the two always agree.

**1099-MISC rent from the bank (2026-12-24, migration `20261226201500`).** Rent is paid straight from the company bank accounts (WF Direct Pay, checks), not through payouts, so the report also reads coded bank lines: the part of each debit coded to `510 Rent / Lease` in Expense Coding counts as 1099-MISC rent for the line's payee when that vendor's `form_1099_type` is `misc_rent`, under the paying account's company. A line with no payee, or one transfer that pays two landlords, is listed in `form_1099_bank_line_payee` (RLS on, no policy, no client grant; changes only by migration), and then counts by those rows only. A line a contractor check in the register already stands for is left out. It shows in the report's "Register / bank" column and flows to `/form-1099-filing`. So rent reaches the 1099 only once it is coded 510 with the landlord as payee; a rent line left uncoded is not on it.
On `/payout-statements`, "Single pay period" lists only pay periods that have started (newest first) and opens on the newest one whose pay date has come; future periods have no payouts and are left out (2026-12-24, `pickablePayPeriods` / `defaultPayPeriodId` in `src/lib/payoutStatementModel.js`). The model still gets every pay period, so "Add the next scheduled (unpaid) payout" is unchanged.

**1099 Filing (`/form-1099-filing`, added 2026-12-24, draft, migration `20261224210000`).** Payroll nav, same screen gates as `/form-1099-report` (`PAYROLL_PATHS` + `PayrollAccessGuard`; `has_finance_access()` on the filing rows in the database). Read-only: one tab per paying company (`llc_id`). `form_1099_filing_rows(year)` (SECURITY DEFINER) splits the same 1099 sum (`form_1099_report_rows`, its `by_llc`) by paying company and applies the reporting floor to what THAT company paid (each company files its own 1099s; the 1099 Report applies the floor to the payee's total across companies, so the two pages can differ for a payee paid by several companies). It returns last four of the TIN only. Each recipient shows amount, form, TIN on file (masked), W-9, address and a "Ready" / "Missing: ..." chip; the company's own gaps (EIN, legal name, address) are listed above. Copy B PDFs are built in the browser (`src/lib/form1099CopyBPdf.js`, masked TIN, "Copy B - For Recipient", says it is not the official Copy A), only for a ready recipient of a ready company (the button is disabled with the reason otherwise; "Print all" prints the ready ones). A recipient is ready with a TIN, a TIN type, a W-9 and a complete address whose ZIP is 5 digits or ZIP+4 and whose state is two letters. The IRIS data file needs full TINs: `form_1099_iris_export(pin, year, llc)` (SECURITY DEFINER; `has_finance_access()` AND `_can_access_ssn()` AND `can_run_payout()` (the page's payroll seats, so an accounting or resident-services seat with finance and SSN access is refused) AND the 6-digit PIN through `_check_sensitive_doc_pin`; one company and year; refuses before the PIN a company with no `llc` row such as `UNASSIGNED` (`company_unknown`) and any year from 2027 (`threshold_not_set`); one `ssn_access_log` row `iris_1099_export` per number returned; recipients missing a TIN, a TIN type or a well-formed address are skipped and listed). The data-file button is disabled for an unknown or not-ready company. Files download one at a time. A file without TINs can be downloaded and is named "not uploadable". **The column order is NOT the official IRIS template** (that template is only downloadable inside the IRIS portal); copy the columns into the official template before upload. Rules: `src/lib/form1099Filing.js`; format notes and sources: `docs/IRIS_1099_FORMAT.md`. The shared SQL floor (`form_1099_threshold`) is $2,000 for every year from 2026; the IRS adjusts it for inflation from 2027, so this page treats 2027 on as having no floor and blocks those years (screen message, `threshold` NULL in the filing rows, export refused) until the published amount is added.
- **In-transit transfer task (2026-12-16, migration `20261216231500`).** When an `intercompany_transfer` becomes
  `in_transit`, trigger `trg_intercompany_transfer_transit_task` opens one task (`intercompany_in_transit`, department
  accounting) for the oldest active primary `accounting_manager`, due the transfer's `expected_by` (today when blank). A new
  expected date moves it; `confirmed` closes it as approved; `canceled` or back to `pending` cancels it. One open task per
  transfer; a fault only warns and never blocks the save. Transfers already in transit then were not backfilled.
- **Confirm when the invoice is already paid (2026-12-31).** Confirm still refuses when the transfer is more than the invoice's
  balance (no second payment). When the balance is $0, the refusal dialog also offers "Record arrival only"
  (`confirmIntercompanyTransfer({ cashOnlyAlreadyPaid: true })`): the transfer is confirmed with no payment row and no invoice
  write, for cash whose payment was already posted (e.g. a check posted to the invoice but deposited into another company's
  bank). Refused while the invoice still owes anything.
- **Sort, company filter, split, waiting for payee (2026-12-31, migrations `20270103022500` + `20270103023500`).** Every tab's
  column headers sort (click again to reverse), and From company / To company pickers above the tabs narrow every tab at once
  (with the filtered pending and in-transit totals), so one company's transfers can be worked together
  (`src/lib/intercompanyTransferList.js`). The Transfer dialog has **Sent in more than one deposit** (Wells Fargo allows $5,000 a
  day): the parts must add up to the transfer to the cent; the first part keeps the row, each other part becomes its own row
  (same companies, accounts, resident, invoice and reason; reference ends "(deposit i of n)"), and every part goes in transit
  with its own expected date, so each gets its own Confirm-arrived task. **Waiting for payee** (hourglass on a pending row)
  is for a transfer that cannot be sent until the receiving account is added at the bank: `intercompany_transfer_set_payee_wait()`
  (billing money seats, pending only) stamps `waiting_for_payee_at / _by`, cancels any open send task and gives accounting
  (`intercompany_transit_assignee()`) the transfer's one `intercompany_send` task, due 3 business days later. It closes by itself
  when the transfer goes in transit, like every send task; the mark clears on any status change, and clicking again takes it off
  (the task stays).
- **Back to pending (2026-12-31, migration `20270103021500`).** An In Transit row has **Back to pending** (for a
  transfer marked in transit before the money was really sent): `moveIntercompanyTransferBackToPending` sets it `pending`,
  clears `transfer_started_date`, keeps `expected_by`, writes a billing-audit row. The triggers cancel the "Confirm arrived"
  task and reopen the `intercompany_send` task that going in transit auto-closed (only that one). No money record changes.
- **Transfer with no invoice (2026-12-18).** Confirm on Intercompany Transfers works for a transfer with no
  `invoice_id` (cash transfer only, e.g. a check deposited into the wrong company's account): it writes the audit row and
  flips the transfer to `confirmed`, with no payment and no invoice change (`confirmIntercompanyTransfer`).
- **Card Checkout labels (2026-12-16).** Each card reads "nickname ••last4 · company name" (`cardDisplayLabel` in
  `src/lib/cardCheckout.js`, company from `card_holder.llc_id` -> `llc.name`).

**Staff time:** `pay_period`, `schedule_assignment` (shifts), `timesheet_link` / `timesheet_link_dispatch` (texted or
emailed links), `timecard`, `time_off`, `payout_run`.

**Operations:** `task` (one table for every task type; policies branch on `task_type`), `task_event`, `task_comment`,
`system_alert`, `communication_thread` / `communication_message` / `communication_attachment`, `audit_log` (universal,
append-only; lead stage moves are written here by trigger `lead_status_audit`, migration `20261230221500`, as well as to `lead_event`; its read policy asks `(select _can_read_audit_log())` so the role check runs once per query, not once per row, migration `20270104000500`, after `/audit-log` stopped loading), `walkthrough*`, `mar*`, `resident_transportation` (appointments / rides), `resident_document`,
`care_home_file` (staff files), `insurance_policy`, `weekly_insurance_check`.

**Help desk and AI developer:** `support_ticket`, `ticket_message`, `ai_developer_thread`, `ai_developer_assessment`,
`ai_developer_github_link` (one row per GitHub run: issue, PR, `release_state`), `ai_developer_message`,
`ai_developer_activity`, `ai_developer_followup`, `ai_developer_github_config` (switches).

**Config:** `app_config` (key/value; **any signed-in user can write it**, so never put a security switch there),
`overseer_rule` (feature switches for the overseer portal, `page_open.*`), `holidays`.

**Schema reality check.** 83 of the live tables have no `CREATE TABLE` in any committed migration (they predate the
ledger). Their real columns are in `docs/agent/context/db-baseline.json`; use `arch.mjs db <table>` or a read-only
`information_schema` query. Never infer columns from client code.

---

## 6. Key flows, end to end

### 6.1 Lead to resident
1. A lead is created on `/pipeline` or `/leads/:id` (`LeadFormDialog`). BEFORE INSERT trigger `guard_duplicate_person`
**Search bar (added 2026-12-21).** `useGlobalSearch` has a Leads group (`/leads/:id`, stage in the sub-line) for every login that can open `/pipeline`. Converted leads are left out (they show as Residents); leads are not home-scoped.

**Phone numbers are stored as xxx-xxx-xxxx (2026-12-27, migration `20261227010000`).** `public.normalize_us_phone()` turns 10 digits (or 1 + 10) into `916-555-1234`; anything with an extension, words, two numbers or a foreign/short number is left as typed. A BEFORE INSERT/UPDATE trigger `trg_normalize_phone` on each table with phone columns (resident, resident_contact, billing_contact, staff, facility, llc, vendor, contact tables, assessments, care-home Operations records, ...) applies it on every save. The one-time rewrite saved each old value in `phone_format_backup` (no client access) and the rollback file restores them. `billing_profile.billing_contact_phone` is included;  no trigger is paused for the rewrite (every guard stays on); resident_transportation and mc_lt_track are left out. The search bar compares digits only and now starts at 3 digits (an area code).

**Resident names include the middle name in search (2026-12-29).** The global search bar, the finance report filters, care-home Residents tab, roster, collections list, mobile resident and payment lists all match first, middle, last, first+middle and middle+last (`src/lib/residentName.js`: `residentSearchText`, `residentNameCandidates`), and result rows show the full name. The Radix dropdowns in Deposit Matching, Intercompany Transfer and Post Payment Split show the full name but are not typeable searches.

**Search bar database lookups (added 2026-12-24).** Besides the lists it loads in the browser, `useGlobalSearch` asks the database (debounced 250 ms, 2+ characters, 3+ for a bare number; `src/lib/globalSearchLookup.js` rules, `globalSearchLookupApi.js` read-only calls) for: invoice numbers (also the QuickBooks number) beyond the 300 newest invoices; payment check / reference / transaction numbers beyond the 300 newest; Check Register check numbers (group "Checks", needs `/check-register`); responsible-party name / phone / email and the resident's text phone, plus the resident's other contacts (group "Responsible Parties & Contacts", needs `/residents`, home-scoped like Residents); Billing Contacts (needs `/billing-contacts`); open leads' family / referral contacts, read from the lead's pre-assessment (group "Lead Contacts", needs `/pipeline`; leads have no phone column of their own); and staff phone / email (client-side, same staff gating). A phone typed in any format ("916-555-1234", "9165551") finds the stored number. Every group follows the page access of the role (`canAccess`) and row security; resident-linked hits are narrowed to the seat's homes. No SSN, bank, PIN-locked or document column is ever selected (`globalSearchLookup.test.js`). The resident list now loads in full pages (`listAll`), not the silent 1,000-row cap.

**Search bar pages (changed 2026-12-21).** The Pages group is `SEARCHABLE_PAGES` (`src/lib/searchablePages.js`) = a hand-written `CURATED_PAGES` list (extra keywords, optional) PLUS every item of the sidebar config (`ALL_NAV_ITEMS`, `SECURITY_NAV_ITEMS`, `IT_COMMUNICATIONS_NAV_ITEMS` in `navConfig.js`) the curated list does not cover, added automatically by path. A page added to the sidebar is therefore searchable with no second edit (Check Deposits had been missing because the list was hand-kept and nobody added it; Outside Placements, `/vacancy-tracker`, `/contractors` and the Task/Finance alert links were missing too). Access = `canAccess()` AND `navHardGate()` (exported from `navConfig.js`, the per-page rules the sidebar uses for Check Deposits, Outside Placements, Lawsuits, Licensing, Permits, Administrator Certificates, Care Home Reports, Weekly Insurance Check, ACH Setups, Administrative Personnel, AI Developer, Birthday Report), so search never offers a page the sidebar refuses a seat. `globalSearchPages.test.js` fails if a sidebar page is not searchable.

   refuses a strong duplicate of a resident or open lead unless a reason is given; `trg_lead_intake_required` enforces
   intake fields: a Source from the offered list (`LEAD_SOURCE_OPTIONS` in `src/lib/leadCardFields.js`) and a Primary
   Payer or "Not known yet". The Source decides the placement payout rule (`placement_payout_rule()`): MasterCare,
   Self-generated and Call / Walk-in pay the internal agents $500; an outside company (Pearl's Placements, All About
   Seniors, My Heart for Seniors, A Senior Connection (ASC), A Voice for Seniors, APFM, Caring.com, Care First, Other)
   pays them $300 plus a line for that company's fee. The two lists live in the newest migration that redefines
   `lead_source_check` / `lead_intake_required()` / `placement_payout_rule()` (today `20261216064500`) and in
   `leadCardFields.js`; the drift tests fail if they differ.
2. Stage moves go through `src/hooks/useLeadStageMove.js` (sets `status`, resets SLA clock, writes `lead_event`). SLA hours
   **Forward moves are checked first** (`src/lib/stageMoveRules.js` / `stageMoveGate.js`, used by the board and the hook): past Pre-Assessment needs a completed Pre-Assessment (`isPreAssessmentDone`: the lead's PreScreen stamp `lead.pre_assessment_completed_at`, or an older complete `pre_assessment` row; until 2026-12-26 only the table was read, and the PreScreen never writes it, so every lead was blocked past Full Assessment), Decision needs a completed Full Assessment, Placed needs `approval_status = approved`; backward moves and side lanes are never blocked. A move to Placed from the board opens `/leads/:id?convert=1`, which opens the conversion and activation wizard. This is a screen rule; a direct API write can still change `lead.status`. The Referral packet block keeps its Upload/Resend buttons after the stage has passed, once a send exists.
   and stage list live only in `src/lib/assessmentPipeline.js`. MasterCare Long-Term leads also run a separate four-stage
   track (`mc_lt_track`, CLAUDE.md §12). Its first stage reads "Verify Anthem Eligibility" and cannot be left until
   the lead's pre-assessment is finished (`lead.pre_assessment_completed_at`; refused in `mc_lt_track_advance`, button
   greyed with the reason on the card; migration `20261216065000`).
   **Timer tasks (added 2026-12-28, migration `20261229011000`).** When a lead's SLA timer runs out (same rule as the chip: from `last_activity_at`, else `stage_entered_at`, else `created_at`, for the stage's hours; none while `snooze_until` is today or later, and none in Placed / On Hold / Closed - Lost), `lead_sla_sync()` opens a `lead_sla` task due that day, one per person: until 2027-01-01 every active login whose PRIMARY role is `placement_agent`, from 2027-01-01 the login named in `lead.assigned_agent` (else the primary placement agents), via `lead_agent_task_recipients()`. It runs on every lead save that moves the timer (trigger `trg_lead_sla_sync`) and weekdays 07:10 PST (cron `lead-sla-tasks-daily`). A moved timer moves the due date; a lead with no timer due closes the task as approved. Mark done counts as working the lead: it stamps `last_activity_at` and logs a `lead_event`, which closes the other copy. SQL hours are pinned to `MAIN_STAGES` by `leadSlaTasks.test.js`.
   **Lead follow-ups (migration `20261215213000`):** a Working Update with a "Check back on" date (`WorkingUpdateSheet`)
   sets `lead.snooze_until` AND, through `lead_followup_set()`, makes a `lead_followup` task for the chosen department (the default, placement, uses `lead_agent_task_recipients()` since 2026-12-28: Mike and Jose until 2027-01-01, then the lead's agent),
   role or person (picker `FollowUpRoutePicker`; default = placement department). Recipients are resolved by PRIMARY
   functional role at run time (`lead_followup_recipients()`; department map placement -> placement_agent,
   resident_services -> resident_services_coordinator, accounting -> accounting_manager, admin -> executive_director),
   one copy each, reviewer = assignee; one copy done closes the rest. A new update replaces the open ones, no date
   cancels them, and a lead that becomes placed / closed_lost cancels them. The choice is saved on the lead
   (`followup_route_kind` / `_value`, NULL = placement). Pipeline seats only (`can_access_pipeline()`). No alert or email
   from here; the usual task reminders apply. MasterCare Long-Term follow-ups stay on their own engine (below).
   **Auto-start (2026-12-18):** opening a MasterCare Long-Term lead whose pre-assessment is complete and that has no track starts the track by itself (card effect calls the idempotent `mc_lt_track_start`, once per page load).
   **Follow-up tasks (migration `20261215193500`):** `mc_lt_followup_sync()` (weekday cron `mc-lt-followup-daily`
   15:05 UTC, and a trigger after any `mc_lt_track` / `mc_lt_track_event` write) gives each open track one follow-up:
   referral sent but not accepted is due 2 work days after the step or the newest logged attempt; Wrap submitted with
   no Navigator is due 10 work days after (migration `20261216080000`, Troy 2026-12-15); Navigator known but Wrap not
   approved is due 5 work days after. When due, the lead's placement agent gets a `mc_lt_followup` task
   (`lead_agent_task_recipients()`: Mike and Jose until 2027-01-01, then the login named in `lead.assigned_agent`,
   falling back to both; changed 2026-12-28, migration `20261229013000`, backup placement agents no longer get a copy
   and an open copy of someone no longer a recipient closes) and every active primary `resident_services_coordinator` a "Chase placement"
   copy (reviewer = assignee, Mark done closes). Logging a follow-up or recording the step closes them at once.
   Marking a placement agent's copy done (not the chase copy) while its follow-up is still current logs a
   `followup_attempt` with the review note (`trg_mc_lt_followup_task_done`), so the next follow-up is scheduled from
   that day. The Wrap approval (`mc_lt_record_decision 'wrap_approved'`) is refused until the Navigator is entered.
   2 and 5 work days past due, an in-app `system_alert` (`mc_lt_followup_overdue`, no email) goes to the people in
   `mc_lt_escalation_rule`. Closed-lost and on-hold leads get none.
   **Verify Anthem eligibility task (migration `20261228214500`, owner decision 2026-12-28):** a track at Verify Anthem
   eligibility whose lead has `pre_assessment_completed_at` gets a follow-up of kind `verify_eligibility` the moment both
   are true (track start, or the pre-assessment save via trigger `trg_lead_mc_lt_followup_sync`), due the next work day.
   It goes to the RSC only (primary role or backup role `resident_services_coordinator`, department `resident_services`),
   has no placement or chase copy and no 2 / 5 day escalation, Mark done logs no attempt, and it closes by itself when
   the card moves on to Submit Referral Packet.
   **Ask Navigator for update (migration `20261229013000`, owner ask 2026-12-28):** once the Wrap is submitted and
   before it is approved, the MasterCare Long-Term card shows "Ask Navigator for update" when a Navigator email is saved
   (`NavigatorUpdateButton`). It emails the saved Navigator as a protected email (CC senioradvisors@ and residentservices@ at `secure.`, Reply-To
   senioradvisors@) asking where the case stands and whether any other documents are needed, via edge function
   `mc-navigator-update` (declared in `config.toml`, `verify_jwt` on; same five roles and the same caller check as
   `mc-referral-send`). The recipient is never a request parameter. Preview first; "Test: send it only to me" sends only
   to the sender's login email with a [TEST] banner. A real send is refused until the function secret
   `MC_REFERRAL_LIVE_SEND` is `on`. The record is written only by `mc_lt_record_navigator_update()` (service_role only):
   a real send is a `followup_attempt` (it closes the open follow-up task and restarts its clock; escalation unchanged),
   a test is a `note`. Retries reuse the send id (send key `mcnav-...`), so one press never emails twice.
   **Anthem eligibility proof (migration `20261228224100`, owner decision 2026-12-28):** at Verify Anthem eligibility
   the card's "Anthem eligibility proof" block lists what the Availity screenshot must show (active, Anthem, name and
   DOB, the Transaction ID line) and takes the upload (or a pasted screenshot, Ctrl+V in its paste box) as lead document type `anthem_eligibility_proof` (own-folder CHECK,
   like `mc_referral`; hidden from the deletable Other Documents list). `mc_lt_track_advance` refuses to leave the step
   until one exists ("Upload the Availity screenshot showing Anthem is active first."); the card's Move button says the
   same. It carries to the resident at conversion like every lead document.
   **Anthem result (migration `20261231203700`, owner request 2026-12-30):** the proof block also has **Active** / **Not active**
   buttons (`mc_lt_record_anthem_result`; columns `anthem_result`, `_at`, `_by` on `mc_lt_track`; one `anthem_result` event each time).
   Active needs the screenshot and stamps `eligibility_checked_at/by`; `mc_lt_track_advance` now also refuses to leave the step
   unless the result is Active. Not active keeps the lead where it is (no close, no hold) and can be changed after a new check.
   Screenshots can be deleted (trash icon) while the track is at this step; once it moves on the proof is read-only.
   **Referral and Wrap packet emails (edge function `mc-referral-send`, declared in `config.toml` so a merge deploys it):**
   the card's Referral block sends the `mc_referral` upload at Submit Referral Packet; the Wrap packet block (migration
   `20261215210000`) takes the lead's Wrap uploads at Submit Wrap Packet (LIC 602A, Rate Justification and proof of
   income required; discharge paperwork, medications list and "Other" optional; several proof-of-income and Other files
   allowed) and sends them with `packet: "wrap"`, recorded by `mc_lt_record_wrap_send` (kind `wrap` in `mc_lt_send_log`,
   stamps `wrap_submitted_at/by`, event `wrap_sent`). Same To / CC / Reply-To, 18 MB split, per-lead lock, owner test
   mode and live switch (`MC_REFERRAL_LIVE_SEND`) as the referral. The MasterCare Score is a check-off with a Pacific
   date and time (`mc_lt_record_mc_score`, columns `mc_score_completed_at/_by/_recorded_at`), not an upload. A MasterCare
   Long-Term lead no longer shows the generic Wrap Packet checklist on the lead page.
   **Lead card IDs (2026-12-28).** The lead page's Personal Information card shows the Medi-Cal CIN (the Anthem "XDJ" number, `lead.medi_cal_cin`) and the Insurance ID (`lead.insurance_id`) when the pre-assessment saved them, so staff don't open the pre-assessment to read them.
   **Lead card training fixes (2026-12-31).** Transition From / To offer every active payer (Charity included) plus any value already saved; the database only requires two different, non-blank names (`lead_transition_check`, migration `20270103233500`). A MasterCare Long-Term lead can be marked "Already a MasterCare Long-Term resident" (`lead.mc_lt_existing_resident`): it then skips the MasterCare Long-Term track (no card, no pipeline chip, no track gate on Placed; `needsMcLtTrack()` in `src/lib/mcLongTermTrack.js`, while `isMCLongTermLead()` stays the pure payer twin of SQL `is_mc_lt_lead`). The lead form also takes an optional Medi-Cal CIN. On a MasterCare Long-Term lead with no track, Next Best Action says "Complete pre-assessment" until the pre-assessment is saved (the track then starts by itself) and the card shows no Start button before that. The Work list opens newest first. The search bar reads leads fresh each time (no cache), so a lead just added is found.
3. **Convert** (`ConvertToResidentDialog`): creates the `resident` (with `source_lead_id`) and the first `assignment`. The form starts from the lead card (2026-12-26): home = `target_facility_id`, room / bed = the tentative hold when that bed is still free, move-in = `expected_move_in_date`; every choice stays editable. The new resident also gets the lead's `medi_cal_cin`. A
   returning (discharged) resident is reactivated instead through `convert_lead_to_returning_resident`, which calls
   `reactivate_resident`; it never inserts a second resident row.
   **Carry-over:** the moment either route first sets `lead.converted_resident_id`, trigger
   `trg_lead_carry_over_on_convert` runs `lead_carry_over()` (migration `20261215181000`), which copies onto the resident:
   one Administrative note (lead notes, working updates, pre-assessment summary and agent notes), every lead document
   (a `resident_document` pointing at the same stored file, named "From lead: ..."), the MasterCare Long-Term Navigator
   (a `mastercare_navigator` contact) and the pre-assessment flags / present lead conditions as health flags (missing
   catalog flags are added; mapping in `lead_carry_over_flag_name()`). Each item is logged once in
   `lead_carry_over_item` (RLS on, no client grant), so nothing is copied twice; it acts only when the resident's
   `source_lead_id` is that lead (or the lead took the returning-resident route), and a failure only warns.
   When the lead's track says the Wrap packet was submitted, trigger `trg_lead_wrap_submitted_on_convert` also sets the
   resident's `wrap_packet_submitted` / `_at` / `_by` (only if not already set); the carried-over Wrap documents keep
   their types, so they fill the resident's Wrap packet section.
   Leads converted earlier are carried over only by an owner-run `lead_carry_over(lead, false, true)`.
   **Generated forms are not Documents records (2026-12-30, owner rule).** `generate-admission-document` (resident and lead mode) saves each filled form to `public.generated_form` (one current copy per person and form; RLS on, no client grant; written and listed only by the edge function, `action: "list"`), not to `resident_document` / `lead_document`, and a new run silently replaces the earlier copy (no replace prompt; the old stored file is left in the bucket). The Document Generator and the lead card show an "Already generated" list (`GeneratedFormsOnFile`) with Word / PDF / Send for signature. `pandadoc-send` takes `generated: true` and reads the form from `generated_form` (`esign_request.from_generated`); only the SIGNED copy is filed in Documents ("Signed - ..."). So nothing generated unsigned carries over to the resident at lead conversion. Migration `20261231170500` copied the 210 unsigned generator-made Documents records to `generated_form_removed_record`, seeded `generated_form` with the newest per form, and removed them from Documents (skipping any signed, e-sign-linked or edited); stored files were not touched.
   **Admission packet from the lead** (added 2026-12-15): the lead page's "Admission packet (LIC 604 + forms)" card
   (`LeadAdmissionPacketCard`, shown while the lead is open and not converted) calls edge function
   `generate-admission-document` with `{ lead_id }` (lead mode; the resident path from Documents > Admission Packet is
   unchanged). The same card also opens from Document Generators > Admission Packet > "For a lead" (`LeadPacketPicker`,
   open unconverted leads by name). The caller must pass `can_generate_lead_packet()` (= `can_access_pipeline()` plus
   primary role `accounting_manager` / `home_director`, and `home_overseer` since migration `20261216082000`; migration `20261216073000`, which also lets those seats read the
   five packet `lead_document` types only; asked of the database with the caller's token. The Home Director's sidebar
   and route list include `/documents` since 2026-12-16. An Administrator Overseer reaches
   `/documents` through `OVERSEER_ROUTE_ALLOW_LIST` and sees the full Documents page (owner decision 2026-12-17; before that only the lead packet picker, `src/lib/overseerDocuments.js`, now unused);
   `overseer_can_read_object` lets her open those five packet files under the lead's folder and nothing else of the lead's). It fills
   the current `document_template` files from the lead card: home = `lead.target_facility_id` (required), date of
   birth, admission/effective date = `expected_move_in_date` (optional since 2026-12-17: with none, those dates print blank and the packet is still generated), Private Pay vs Program-Funded from the lead's Primary +
   Secondary Payer (rules in `supabase/functions/_shared/leadAdmissionPacket.ts`). Each form is saved as a
   `lead_document` (types `lic_604a`, `admission_agreement_addendum`, `optional_fees_and_services`,
   `rate_change_addendum`, `house_rules`) under `<lead_id>/` in `resident-documents`, so the carry-over above copies
   them to the resident with the same types. The function is declared in `config.toml` (a merge deploys it).
   **Rate form dialog** (added 2026-12-15): picking the Rate Disclosure & Change Addendum, on the lead card or in
   Documents > Admission Packet, first opens `RateFormDialog` (type of addendum, correction details, responsible party,
   original admission date, reasons for that version of the form, effective date, previous and new rate with per day /
   month, program portion and funding source on Program-Funded, basis for the new rate). Its answers go to the
   function as `rate_form`; `supabase/functions/_shared/rateForm.ts` checks them (the dialog runs the same checks
   first) and ticks the boxes / fills the blanks of the rendered document by matching each line's label text, before
   the signature-name patch. If any answer cannot be placed (a template was changed), the form is refused, never
   saved half-filled. "Generate it blank instead" sends no `rate_form` (the old behaviour). Answers are not stored
   anywhere: leads and residents have no rate columns for them.
   **Initial admission reason (2026-12-18):** the reason list starts with "Initial admission / move-in rate" (default when type is Initial Rate Disclosure). It is a screen-only choice: `toRateFormPayload` sends it as the form's "Other" with the text "Initial admission rate" (plus any other typed reason after a semicolon), so the Word template and server checks are unchanged.
   **Fee wording (2026-12-17, owner decision, new agreements only).** `_shared/admissionFeeWording.ts` rewrites "Credit/Debit Card 3%" to "Credit card up to 3% (no fee on debit or prepaid cards)" and "ACH 1%" to "ACH up to 1%" in the rendered `word/document.xml` (same line or label and percentage in two cells of one row); idempotent, no template row changes, agreements already on file are untouched. Matches the pay portal rules in `_shared/paymentFees.ts`.
   **Packet details step (2026-12-28).** When the LIC 604, Addendum, Fee Schedule or House Rules is picked, `PacketDetailsDialog` opens first (before the rate form dialog) in both the resident generator and the lead card. It shows the responsible party (prefilled from the resident's `responsible_party_*` fields; leads have none; the CRM stores no address for them, so it is typed) and the choices staff may already know: capacity, room type (preselected from the resident's room or the lead's target room), item 9 daily living, other meals, bedside care, inventory accept/decline, where notices go. "Fill in and continue" sends all of it as `packet_details`; "Leave the choices blank" sends only the responsible party, so the overseer ticks the rest by hand. Answers are not stored. Rules shared by screen and function: `_shared/admissionPacketDetails.ts`.
   **Send for signature (2026-12-29).** Next to the Word downloads, "Send for signature: <form>" (resident generator and lead card; the five wrap-packet roles, `canSendWrapPacket`) opens `SendForSignatureDialog`. Edge function `pandadoc-send` (`verify_jwt = true`, caller check `authorizeWrapPacketCaller` before the body is read) reads the saved `.docx` from `resident-documents`, puts PandaDoc field tags at the signer spots (`_shared/pandadocFieldTags.ts`, reusing the spot rules of `admissionSignerSpots.ts`; only people given an email get tags, the rest stay blank lines), uploads it to PandaDoc, waits for `document.draft`, sends it, and records one `esign_request` row. Signing order: resident, responsible party, administrator. A document with an open request (sent / viewed) is not sent twice unless the dialog's "Send again" is ticked. Secret `PANDADOC_API_KEY` (Supabase function secret). Webhook `pandadoc-webhook` (`verify_jwt = false`, reviewed exception: PandaDoc cannot send a login; every call must carry `?signature=` = HMAC-SHA256 of the raw body with secret `PANDADOC_WEBHOOK_KEY`, else 403) updates the request status and, on completion, downloads the signed PDF, stores it in `resident-documents`, files a "Signed - ..." `resident_document` / `lead_document` row of the same type and sets `signed_document_id`. Table `esign_request`: RLS on, no client grant; read through `esign_request_list(resident, lead)` (`can_use_esign()`, same five roles). Setup: create the webhook in the PandaDoc Developer Dashboard pointing at `https://<project>.supabase.co/functions/v1/pandadoc-webhook` for `document_state_changed` and `document_completed_pdf_ready`, and store its shared key as `PANDADOC_WEBHOOK_KEY`. A sandbox API key sends only to emails on the key owner's domain and watermarks the PDF; use it to test, then switch the secret to a production key. **No webhook needed (2026-12-30):** webhooks need PandaDoc's Business plan, so the button "Check for signed copy" (action `sync` of `pandadoc-send`) asks PandaDoc for the status of that person's open requests and files the signed PDF the same way (tries `download-protected`, falls back to `download`). **Provider setting (2027-01-01).** `pandadoc-send` can send through SignWell instead: function secret `ESIGN_PROVIDER` = `signwell` (anything else or unset = PandaDoc, the default). SignWell uses secret `SIGNWELL_API_KEY`; without secret `SIGNWELL_LIVE` = `on` every send is a free SignWell test document (`test_mode`). The same Word file is sent as ONE document with one file (SignWell text tags `{{signature:N:y}}`, `{{date:N:y}}`, `{{initial:N:y}}` written by `_shared/signwellSend.ts`, tag text coloured white); "Check for signed copy" polls each request by its own `esign_request.provider` (so earlier PandaDoc requests still file) and downloads `completed_pdf`. Migration `20270104071300` lets `esign_request.provider` be `signwell`. Not yet run against the real SignWell service (no key). The webhook function stays for a plan that has webhooks. Not built: outside-placement agreements, templates, a status list on the resident page. **Guard:** until the function secret `SIGNWELL_BAA_SIGNED` is `on`, SignWell handles ONLY a resident or lead whose last name is `SignWellTest` (made-up test record, always test mode); every other record goes to PandaDoc even when `ESIGN_PROVIDER` is `signwell` (`providerForOwner`, `_shared/signwellSend.ts`). **Whole packet in one request (2027-01-01).** When two or more generated forms are on screen, "Send all N for signature (one request)" calls `pandadoc-send` with `document_ids` (`generated_form` ids of one person, max 12): one SignWell document holding every form as its own file (`buildSignwellPacketBody`, files named `01-...docx`), one signing email per signer, one `esign_request` row (source document = the first form; the signed PDF is filed as "Signed - <name> admission packet"). SignWell only, same guard; a PandaDoc record is told to use the per-form buttons. **Send button needs a sender check (2027-01-01):** when the dialog offers "Send as", "Send for signature" stays off until the person ticks that they checked the chosen company is the right one; changing the company clears the tick. Not yet run against real SignWell. **Field check (2027-01-01):** a SignWell draft shows no fields, so documents are created for sending at once; a SignWellTest document's stored fields are read back and, if the accept/decline tick boxes are missing, it is removed and the other tag spelling tried (else kept and an error shown). Other documents are created once and the counts logged. **PandaDoc cancelled (2027-01-01):** a real resident or lead with no signed SignWell agreement (`SIGNWELL_BAA_SIGNED` not `on`) is refused with "E-signature is not turned on yet for real residents. Print the form, have it signed, and upload the signed copy"; nothing is sent. **Temporary limit:** until one SignWellTest document comes back with every field, ONLY the SignWellTest record is sent, whatever `SIGNWELL_BAA_SIGNED` says (`isTestOwner` in `pandadoc-send`, remove those two checks to lift). Old PandaDoc requests can still be synced.

**Accept / decline as signer choices (2027-01-01, SignWell only).** A blank accept/decline pair (both boxes empty) becomes two required check boxes in one SignWell group where exactly one must be ticked, assigned to the resident (`addChoiceTags`); a pair staff already ticked stays as is. Anything staff leave blank becomes optional for the signer (`addGapTags`): room type and daily-living help go to the administrator signer (they set the terms), the notice email and mailing address become text fields for the resident. SignWell shows the home's own company name and general address as the sender (`custom_requester_name` / `_email`, from `llc_sender`; fallback name when the record has no home). The send screen has a "Send as" dropdown (`sender`, Sacramento Senior Care or any active `llc_sender` company), pre-picked by `pandadoc-send` by DOCUMENT: a recuperative program paper goes as Sacramento Senior Care, every admission form (LIC 604 included, even for a recuperative resident) as the home's company (no recuperative program form exists in the generator yet); staff can change it before sending. Boxes staff filled are never touched; the send dialog lists what is still blank (`blankStaffChoices`).

   **Everything written after the tokens** goes through one function for residents and leads, `_shared/admissionFinish.ts` (`finishAdmissionForm`): rate answers, choices, responsible party (604 section 2 and every signature block; "self", "n/a" or the resident's own name count as nobody; on the rate form its own box wins), names, fee wording, then signing colors. A spot that cannot be found by its label becomes a `warnings` line under the results, never a silent blank.
   **Signing colors (2026-12-28, owner decision).** `_shared/admissionSignerSpots.ts` shades where each person signs, dates or initials: soft yellow = resident, soft blue = responsible party (only when there is one), soft green = administrator. Any highlight in the original template is replaced, so originals may carry highlights or not. Choices still open are shaded; answered ones are not. `findSignerSpots(xml)` returns the same spots in order (`role`, `kind` signature/date/initials) for placing e-signature fields later.
   **Use the rate on file (2026-12-25).** In the resident generator's rate form, an optional "Use the rate on file (from the billing profile)" tick fills the NEW rate block from the resident's active `billing_profile` rows (`src/lib/rateOnFile.js`: private-pay payers = the resident's portion, other non-charity payers = the program portion with the payer name as funding source; a daily `rate_type` stays per day). Read only (`billing_profile`, `payer_alias`), every amount stays editable, unticking clears it. Not offered on the lead card (leads have no billing profile).
   **Downloads (2026-12-17).** Under the results of the resident generator and the lead packet card, `PacketDownloadButtons` offers each generated form as a Word file, or all of them as ONE PDF (`src/lib/packetPdf.js`: the saved .docx files are drawn in the browser with `docx-preview`, pictured and put into one letter-size PDF with jsPDF). Since 2026-12-28 each form is drawn in its own empty frame and the browser itself makes the picture (SVG), with html2canvas only as a fallback: html2canvas set text a few pixels low, so lines ran through words. Since 2026-12-31 a long form is first laid out as real letter pages and each picture is one whole page, so no line or table row can be cut on any computer: paragraphs and table rows move whole to the next page, a heading stays with what follows, initials and reference lines stay with their paragraph, and the signing section stays on one page. Every page has the form's header and footer and the real "Page X of Y". Nothing is saved to the CRM and no server runs; the saved .docx files are unchanged. The PDF is page pictures, so text in it cannot be selected.
   (The temporary service-role `{ inspect: true }` mode used to check the signature names was removed again on
   2026-12-15; it returned resident data.)
   **Signature names (added 2026-12-15).** After the tokens are filled, `_shared/admissionSignatureNames.ts` patches
   the form's `word/document.xml` (resident and lead packets alike; no template or `document_template` row changes):
   a "Resident Name: ____" line gets the name (underlined), a "Resident Signature" line with no printed name above it
   (Rate Disclosure) gets a "Resident Name: <name>" line inserted, the LIC 604 signatures-table "RESIDENT:" cell gets
   the name beside the label, and every checkbox character goes in its own run in "MS Gothic" (Word's own checkbox font; changed from "Segoe UI Symbol" on 2026-12-17 because that font is missing on Macs and phones, which showed "?"; which boxes are
   ticked is unchanged). No real name (blank or the "Resident" fallback) = only the checkbox step runs. Generated
   files are now saved DEFLATE-compressed.
   The resident's **Assessments** tab shows a read-only "From the lead" section (`LeadPhaseAssessments`): the lead's
   Pre-Assessment (`pre_assessment`, still keyed by the lead id) and Full Assessment (`in_person_assessment`, re-pointed to
   the resident at conversion, looked up under both ids). Summary fields only; the full forms stay on the lead page.
   Who sees it is decided by those tables' read gate, `can_read_placement_assessment_documents()`.
4. **Activate** (`/activation/:residentId`, `ActivationWizard`): the wizard creates the `billing_profile` rows in the
   browser, updates the resident, then calls edge function `triggerCatchUpOnProfileCreate`, which writes catch-up
   invoices for a mid-cycle start (payer-specific rules in that file's header). MasterCare wrap packets go out through
   `submit-wrap-packet`. Only the LIC 602A, Rate Justification and POI are required to send (wizard, resident Billing
   and Compliance cards; `WRAP_PACKET_REQUIRED_TYPES` in `src/lib/wrapPacket.js`, same rule as the lead card); the MC
   Scorecard and discharge paperwork are optional slots, and a medications list goes under Other. A Charity / Subsidy secondary is saved with `billing_type 'supplemental'` (the alias's own
   `calendar_based` is refused by `billing_profile_billing_type_check`; #1075). If the catch-up call fails, activation
   still stands, and the wizard shows a red "Catch-up billing did not run" notice (primary, or a billable secondary) so
   the first invoice is checked by hand (`src/lib/catchUpFailureNotice.js`); before that it went only to the console. The function is declared in `supabase/config.toml` (deployed on merge) and sends CORS headers on every answer
   (2026-12-23): before that only its preflight did, so the browser could not read the answer and the notice showed on
   every activation even though the catch-up invoice had been created.
   **Activated before move-in:** the catch-up at activation refuses a future start date. Daily cron
   `admission-catchup-retry-daily` (12:40 UTC) runs `run_pending_admission_catchups()`, which calls the same
   `generate_admission_catchup_for_profile` once the move-in date arrives (calendar-based, automatic payers, profile
   created before its start date, start within the last 45 days, no invoice yet, placed, not on hold). Each invoice it
   makes gets a `billing_audit_log` row and an info alert (`admission_catchup_retried`).
   **Move-in date:** the wizard reads it only from the active assignment's `start_date` (billing start for a new
   move-in, recoup start, the MC notice). The resident profile Edit writes `resident.move_in_date` only and never the
   assignment, and shows a note saying so. To correct it before activation, Billing Setup has "Wrong date? Correct it"
   (`MoveInDateCorrection`), which calls `correct_move_in_before_activation(resident, date, reason, dry_run)`: gate
   `can_write_billing_data()`, moves `assignment.start_date` and `resident.move_in_date` together, one `audit_log`
   row; refused once the resident has any billing profile or invoice, more than one assignment (transfer/readmission,
   where the two dates are meant to differ), a date outside a year back / 90 days ahead, or an earlier still-open
   assignment on the same bed. The resident update re-runs the placement payout
   trigger, so `placement_payout.move_in_date` and its ready date follow the new date. After activation it is an
   accounting correction, not done here.
   **Private-pay first month (owner decision 2026-12-15):** the old "$500 Deposit Collected" box is gone. A new
   private-pay move-in shows "Collect the first month's rent" (the full monthly rate) with a required "I understand"
   box (the only thing that blocks Next); how it was paid (card, check + number, ACH, Zelle, cash, other, note) is
   optional and, when filled, is saved at activation as one Billing note on the resident. It records no payment.
   Rules: `src/lib/firstMonthRent.js`; card: `FirstMonthRentCard`.
   **"Activation incomplete" alert:** pressing "Exit to Pipeline" in the wizard raises one open `system_alert`
   (`activation_incomplete`, Placement, Resident Services Coordinator) via `fire_activation_incomplete_alert`.
   A later successful activation closes it (`resolved_by 'System'`, since 2026-12-19; before that it stayed open after
   the resident was fully activated). Still-open ones mean the wizard was never finished (no billing profile).
5. Placement payouts to the placement agents are derived from the converted lead (`placement_payout*`, Payroll >
   Placement Payouts).
   **First-week check (added 2026-12-31, migration `20270103171300`).** On the resident's Assessments tab
   (`FirstWeekCheckCard`, rules `src/lib/placementFirstWeek.js`) the home's Administrator Overseer (or leadership) compares
   the new resident with Placement's assessment, item by item (14 items built by `placement_first_week_items()` from the
   newest Full Assessment and Pre-Assessment), marks each Matches / Different / Not seen yet, and gives an overall
   Matches / Does not match. Each save is a new row in `placement_first_week_check` (append-only, keeps a copy of what
   Placement said); a payout seat records Pay / Do not pay in `placement_first_week_review`. Placement Payouts shows a
   "Home check" badge per placement and the Pay dialog warns on a non-matching check. **It never holds, reduces or
   cancels a payout.** The check window is one setting, `placement_quality_setting.window_days` (default 8), read by
   `placement_first_week_window_days()`; it is separate from the payout hold (`placement_payout_hold_days()`, still 8),
   so changing it never moves a payout's ready date. Only an Executive Director or App Manager changes it
   (`placement_quality_set_window`, logged). A reviewer cannot review a check they recorded. Cron `placement-first-week-tasks-daily`
   gives the home's one overseer a `placement_first_week_check` task (placements moving in from `check_start_date`,
   2027-01-01), due move-in + window; saving the check closes it. A home with no single overseer gets no task.
   **Report (added 2026-12-29):** Placement Reports > "Placements & Payouts" (`PlacementMoneyReport`, rules in
   `public.placement_report_summary(from, to)`, read-only). Placed leads by move-in date (first assignment start, else
   expected move-in, else converted date), counted per agent (`lead.assigned_agent`, else the payout snapshot, else
   "Not assigned"), plus Closed - Lost per agent. Money (payout seats only, `can_run_payout()`; others get counts):
   placement fees earned/collected from `placement_fee_item`, agent payouts owed/paid from `placement_payout_line`
   (paid = has a check or contractor payment link), outside-company payouts from `placement_company_item`, and
   Outside Placements fees/collections. Move-ins before Nov 1, 2026 have no payout record and add no money.
   **Who is paid (Troy, 2026-12-15; migration `20261216075000`):** move-in through 2026-12-31, every placement is a
   50/50 pair of lines for Mike Her and Jose Aranda. Move-in from 2027-01-01 (`placement_payout_individual_start()`),
   ONE line for the full amount ($500, or $300 with an outside company) to the Senior Advisor on the lead
   (`lead.assigned_agent`, snapshotted), matched case-insensitively by `placement_payout_individual_payee()` to
   Mike Her, Jose Aranda or Cortney Hunley. A blank or other advisor makes the record Needs review with no amount
   until the lead card is fixed and rechecked. Cortney Hunley is a 1099 contractor (vendor row, ACH only, LLC-0014),
   like Jose; Mike stays an owner draw. Payable at move-in + 8 days, unchanged. Page twin: `PLACEMENT_PAYEES` /
   `SPLIT_PAYEES` / `PLACEMENT_INDIVIDUAL_START` in `src/lib/placementPayouts.js`. A move-in corrected across
   2027-01-01 re-makes the unpaid lines (`trg_placement_payout_era_change`); once any line is paid nothing changes.
   **How each outside company is paid, per paying LLC** (added 2026-12-16): `placement_company_payment_method` (Zelle,
   ACH, check, invoice link or other, with details and a note; RLS on, no client grant; soft remove only), read and
   written through `placement_company_payment_methods` / `_save` / `_remove` (payout seats, `can_run_payout()`).
   Edited under "Edit saved terms"; shown read-only in the Pay dialog with the paying company first. Reference only:
   it never records or changes a payment. Rules: `src/lib/placementPaymentMethods.js`.

### 6.1a Outside placements (one-time placement fees; added 2026-12-19)

Placement places a resident at a facility that is NOT one of our homes; **Sacramento Senior Placement LLC (`LLC-0014`)**
bills that facility a one-time fee. We do not track the resident after the fee is paid. Page `/outside-placements`
(Placement sidebar; `src/pages/OutsidePlacements.jsx`, rules `src/lib/outsidePlacements.js`, calls
`src/lib/outsidePlacementsApi.js`, PDFs `src/lib/outsidePlacementPdf.js`). Migration `20261219170500_outside_placements.sql`,
local proof `runuser -u postgres -- bash scripts/verify-outside-placements-sql.sh`.

- **Separate from resident billing on purpose.** Tables `outside_placement_partner` (the outside facility or company,
  contacts, contract status + signed copy), `outside_placement` (resident name, move-in, monthly rate, fee, plan,
  resident agreement), `outside_placement_bill` (numbered `SSP-YYYY-NNNN`, due date, late date, balance),
  `outside_placement_payment`, `outside_placement_event` (append-only history). None of them touches
  `accounting_invoice`, `accounting_payment`, `collection_case` or any billing engine object (a test pins that):
  every resident invoice has a resident and an A/R / collections path that assumes one.
- **Fee plans** (`outside_placement_plan_schedule()`, twin `FEE_PLANS`; from the master agreement): Pay in full (100% due
  day 30, late after 40), 70/30 (70% day 30/40, 30% day 60/70), Hospice 30/50/20 (days 30/40, 60/70, 90/100), all
  counted from move-in. Saving a placement makes every bill at once; the last bill takes the leftover cents. Fee
  defaults to 100% of the monthly rate. **Left in the first 30 days:** the facility owes 30% of the fee; unpaid bills are
  voided, a part-paid bill closes at what was paid, and one new bill covers the rest.
- **Contract gate:** a placement can be added only for a partner whose contract is `signed` with an uploaded copy.
  PandaDoc is not integrated: "Sent for signature" is a marker, the signed PDF is uploaded by hand.
- **No card pay link:** LLC-0014 has no Stripe account (`stripe_connect_account_id` null, read 2026-12-19), so the
  bill PDF prints the company's remit-to check instructions. Bills are downloaded and sent outside the CRM, then
  marked sent.
- **Late = the collections chase.** Cron `outside-placement-late-daily` (15:25 UTC) runs
  `outside_placement_late_sweep(false)`: one `outside_placement_late` task (department accounting, high) per bill past
  its late date, to the oldest active primary `accounting_manager`; paying, voiding or an early departure closes it;
  a task closed by hand without payment comes back 7 days later.
- **Access:** view and add partners / placements: `can_view_outside_placements()` (primary or backup role
  `placement_agent`, `accounting_manager`, `office_manager`, `executive_director`, `app_manager`; twin
  `canViewOutsidePlacements`). Payments, voids, fee changes, early departure, cancel:
  `can_manage_outside_placement_money()` (the same list without `placement_agent`). A placement agent can add a placement only at the standard fee (100% of the monthly rate) and cannot remove or
  replace a signed contract. Every money action locks the placement, then its bills, so a payment and an early departure
  cannot cross. A payment counted in an early-departure settlement cannot be voided (that would re-bill past 30%);
  any overpayment is kept on `outside_placement.early_departure_overpaid`. All tables RLS on with no client
  grant; every write is a SECURITY DEFINER function; files in private bucket `outside-placement-docs`
  (`<partner>/contract|agreement/<uuid>.ext`).
- **From a lead card (added 2026-12-20, migration `20261220060000`).** `/leads/:id` shows "Place at outside facility"
  (seats of `can_view_outside_placements()`; hidden once converted or closed-lost), which opens
  `/outside-placements?lead=<id>` with the name and expected move-in filled in (`outside_placement_for_lead()`).
  Saving links `outside_placement.lead_id` (FK, one live placement per lead, unique index), copies the lead's
  `assigned_agent` to `lead_agent_snapshot`, moves the lead to `placed` and writes one `lead_event`. The lead's Convert
  button is hidden while it has an outside placement. A converted, closed-lost or already-placed-outside lead is refused.
  Cancelling the placement does not move the lead back. **No agent payout is created for an outside placement** (rule
  pending the owners): converting a lead with a live outside placement is refused in the database (BEFORE INSERT on
  `resident` with `source_lead_id`, BEFORE UPDATE of `lead.converted_resident_id`; trigger
  `outside_placement_block_conversion`, 23514), so the in-house payout trigger never sees it. The pipeline's Placed
  column and `placement_payout_overview_at()` leave outside-placed leads out (`outside_placement_lead_ids()`, ids only,
  pipeline or Outside Placements seats). Deleting the lead keeps the placement and its bills (`on delete set null`).
  The mobile lead page has no button yet.
- **Legacy partnership.** `outside_placement_partner.legacy_agreement` (+ note, who, when), set or cleared only through
  `outside_placement_partner_set_legacy()` by `can_manage_outside_placement_money()` seats, with a reason. A legacy
  partner can take placements with no contract on file; the created event records it.

### 6.1b Anthem Recuperative Care (phases 1-3; added 2026-12-29)

Sacramento Senior Care LLC holds the Anthem Blue Cross Community Supports **Recuperative Care** contract directly with
Anthem. It is **not a MasterCare program** and shares no table, function or card with the MasterCare tracks.
Migration `20261229190500_anthem_recup_track.sql`, local proof `runuser -u postgres -- bash scripts/verify-recup-track-sql.sh`
(throwaway cluster, 19 checks + direct-access refusals), tests `recupTrack.test.js`, `recupCareCard.client.test.jsx`.

- **Payer** `Anthem Recuperative Care` (canonical `anthem_recuperative`, `isAnthemRecup()`), daily $213.37, **automation off,
  schedule manual**. Nothing invoices it: billing (claims in Care Central, one line per date of service) is phase 4 and
  needs the owner's OK. No billing profile, invoice or customer is created.
- **Lead card** (`src/components/leads/RecupCareCard.jsx`, on `/leads/:id`) shows when the lead's primary payer is that
  payer AND the seat passes `can_use_recup_track()` (today = `can_use_mc_lt_track()`: placement agent, RSC, office
  manager, executives; JS `canUseRecupTrack()`). Staff choose **our home** (a facility; convert + activation wizard as
  usual when the member moves in) or an **outside subcontracted home** (`recup_home`; never a resident, never occupancy;
  the record ends at discharge). The choice lives on `recup_track`, not on `lead`.
- **Track** (`recup_track`, `recup_authorization`, `recup_track_event`): intake date, move-in date, Anthem authorizations
  typed in from Care Central (one row per span, at most 91 days, no overlap, a reauthorization filed no earlier than 30
  days before the prior span ends), and the **182-day global cap** over the 12 months ending at the latest authorization
  (`recup_cap_used()`, plus days already used that staff enter from Anthem / TMV). Over the cap is a warning, not a refusal.
- **Due duties** (`recup_due_items()`, Pacific dates, from Provider Guide p.49-51 and P&Ps 006/011): Housing Transition
  Navigation referral by intake + 3 days; progress update by move-in + 10 days then monthly (sent via the RTF);
  reauthorization opens and is due at authorization end - 30; unplanned exit notice by exit + 1 day; discharge summary
  by exit + 1 business day. Each open duty is a `recup_duty` task for every active RSC (reviewer = assignee, key
  md5(track:kind:due), unique index), made and closed by `recup_duty_sync()` from statement triggers and cron
  `recup-duty-daily` (15:15 UTC). Recording the duty on the card closes its tasks.
- **Outside homes** ("Outside homes" button on the card, `RecupHomesDialog.jsx`): license number / capacity / expiry,
  MOU signed date, documents (license, MOU, other), inspections and corrective action notices (open / overdue / closed
  with a note). Files in the private bucket `recup-home-documents`, path `<home id>/<kind>/<uuid>.<ext>`, signed links.
- **Access:** every table RLS-on with no client grant; every read and write is a SECURITY DEFINER function gated on
  `can_use_recup_track()`; anon has nothing. **Not built yet:** billing to Anthem and payouts to homes (phase 4), daily
  wellness / PCP / ECM / supervisor duties, a stand-alone page for outside homes.

### 6.2 Recurring billing (automatic; do not change without Troy's approval)
- **Daily at 13:00 UTC** pg_cron `run-recurring-billing-daily` runs `public.run_recurring_billing()`. It loops over every
  `billing_profile` with `recurring_enabled`, `status = 'active'`, `billing_active`, and `next_invoice_date <= today`
  (Pacific), with a time budget (unfinished profiles keep their date for the next run). Bed-lease residents' private-pay
  portion is skipped and logged.
- **Payers come from the lead card (added 2026-12-28).** The activation wizard's Billing step fills the payer with the lead's Primary Payer and the Resident's Portion with the lead's Secondary Payer (charity or private pay; `src/lib/leadToActivation.js`), once the lead and payer list are loaded, and only when the draft has no payer yet. It says "Filled in from the lead card. Check it is right." and shows the lead's transition (from → to). The assessment's payer text is used only when the lead names no payer.
- **Activation checklist tasks and the proration guard (added 2026-12-22; migration `20261222171730`).** The activation wizard
  still writes its two alerts (`accountant_verify_new_resident_billing`, `rsc_verify_new_resident_setup`); an AFTER INSERT trigger
  on `system_alert` now also makes a task with a step list for the accounting manager (`activation_verify_billing`, includes
  "back-prorate from the approval/start date") and for the RSC (`activation_verify_setup`), due in 2 days, one per alert, never
  back-filled. A fault only raises a WARNING. Daily cron `proration-gap-daily` (15:48 UTC) runs `proration_gap_sweep()`, **warn-only**:
  an active, primary, billable profile (not Kaiser/Sutter/charity) whose authorization/start date is within the last 60 days but
  not covered by any invoice period gets ONE high-priority `proration_gap` task for the accountant naming the uncovered days.
  A payer billed at the end of the period (A Voice for Seniors, MasterCare) is skipped while its upcoming bill still covers the start date.
  It never creates, changes or blocks an invoice or profile. Proof: `scripts/verify-activation-verify-proration-sql.sh`.
- Each profile goes to `generate_invoices_for_profile(profile)`:
  - `kaiser` / `sutter`: LOA invoices via `generate_loa_invoice`, up to the profile's `max_invoices`.
  - **calendar_based:** one full-period invoice. The facility and LLC come from the assignment active on `period_start`.
    If a non-void invoice already overlaps the period, it only advances `next_invoice_date` (idempotent).
  - **usage_based:** the period is split into segments per assignment (`derive_usage_based_segments`), each with its own
    facility and LLC. Holds from `resident_hold_event` are applied per segment by `apply_hold_adjustment` (recuperative
    and long-term rules), the recuperative 90-day cap is applied (`recuperative_stop_date`), and a segment with an
    existing invoice for the same exact period is skipped. `next_invoice_date` advances **only when every segment is
    either created or already covered**. A segment that only PARTLY overlaps an existing invoice is not created; it
    raises an `invoice_period_overlap` alert and the date does not advance.
  - **Overlap guard (2026-12-15, migration `20261215174500`).** Every generator (recurring, transfer final, discharge
    final, admission catch-up) asks one rule, `invoice_period_overlap(profile, payer, start, end)`: any non-void,
    non-soft-deleted, non-credit-memo invoice on the profile with `start <= other_end AND end >= other_start`. A blocked
    invoice is not created; `invoice_overlap_alert_raise` writes one `invoice_period_overlap` alert per profile and
    period to `accounting_manager`. Since migration `20261215184500` the daily `promote_alerts_to_tasks` (cron 37) turns
    that alert into a task for the first active accounting manager, so a skipped month cannot sit unseen. Transfer final
    invoices still auto-send (`transfer_invoice_delivery_mode()` = `'auto_send'`, owner decision 2026-12-13).
  - **Stall fixes (2026-12-16, migration `20261216071500`).** (a) usage_based: when the whole period ends before the
    profile's `start_date` (e.g. first date set to the month before a Nov 1 start), the date now steps forward one
    period instead of finding zero segments and staying put forever with no alert. (b) The roll-forward guard
    `enforce_no_unbilled_skip` (trigger on `billing_profile`, `app_config billing_roll_forward_guard`) now counts a
    period as "skipped" only when it starts BEFORE the period the new `next_invoice_date` itself bills; before this, a
    date one day off its schedule (the 21st on a 20th schedule) was held every night because the not-yet-due next period
    looked skipped. A real skip of an unbilled period is still refused and alerted.
  - Invoice numbers always come from `claim_invoice_number(llc, year)`. Each invoice gets a line item, then
    `apply_held_cash_to_invoice` applies any unapplied cash.
  - Delivery status is set at creation: `portal_required` (portal payers / manual-only), `queued` with
    `scheduled_send_at = now + 15 min` (has an email), or `manual_delivery_required`.
- Other daily money jobs: `billing-date-reconcile` (11:30 UTC), `run-recuperative-autostop-daily` (12:30),
  `run-late-fees-daily` (15:15), `check-wrapped-unbilled-mc-lt-daily`, `stage-mastercare-weekly-friday`.
- One-off invoices: `generate_transfer_final_invoice` (transfer), `generate_discharge_final_invoice` (discharge),
  `generate_loa_invoice`. `transfer_resident` and `discharge_resident` are SECURITY INVOKER RPCs that also end or move
  assignments and profiles; `reactivate_resident` restarts a discharged resident.
- **Discharge billing review survives the discharge (2026-12-16, migration `20261216234700`).** `discharge_resident`
  resolves every open alert for the resident, and the daily `resolve_alert_tasks()` cancels tasks whose alert was
  resolved. That cancelled the `discharge_billing_review` task the morning after the discharge it was raised for
  ("Auto-resolved: resident discharged"). `resolve_alert_tasks()` now skips that task type, like `recurring_task` and
  `walkthrough_item`; accounting closes it. Tasks cancelled before this were not reopened.
- **Credit memo rows show $0 once applied (2026-12-16, screen only).** A credit memo is stored with
  total = balance = -amount; once `applied_to_invoice_id` is set the credit already sits on that invoice's
  `credits_applied`. The resident's invoice list and the invoice drawer now show such a memo as $0.00 "Fully applied"
  (an unapplied one as "Unapplied credit $X") via `src/lib/invoiceDisplayBalance.js`. Stored values and A/R are unchanged.
- **Bookkeeping inbox removed from billing profiles (2026-12-16, migration `20261216225500`).** The internal
  bookkeeping Gmail was on three private-pay profiles as the payer's address; it was cleared (guarded by id and value),
  so two of them now land in the manual delivery queue and the third keeps sending to its real billing contact.
- **PACE payers (added 2026-12-29, migration `20261229041700`).** One payer per PACE organization, named
  "<Organization> (PACE)" (first: `Habitat Health (PACE)`, canonical `habitat_health_pace`, usage_based, reverse /
  arrears, prorate_by_days, collections track `program_slow`). Each member has a patient-specific LOA with a monthly
  cap. Habitat takes claims on paper (Meridian PACE Solutions) or through a clearinghouse (payer ID MPSAB), within 60
  days of service, with the LOA attached, so the payer has no invoice email and its invoices land in the manual
  delivery queue. **Not built yet:** the activation wizard has no PACE branch (a PACE canonical renders no payer
  fields), and the PACE paired Resident's Portion rule ($0 = recurring off) is not enforced.
- **A Voice for Seniors (added 2026-12-29, migration `20261230010600`).** A CalAIM wrap company under Anthem, canonical
  `a_voice_for_seniors`: daily rate, billed on the last day of the month for that month, ongoing approval (start date
  only). The resident's room and board is a separate Private Pay (Resident's Portion) profile. It is a daily-rate payer
  in `isDailyRateAlias` (`src/lib/payerCanonical.js`), and the activation wizard shows a Daily Rate box for it.
- **Hospital pause (`hold_adjustment_type = 'hospitalization_only'`, same migration).** Only ER, hospital and SNF holds
  count. The day out and the day back are billed; full days between are $0; still out = unpaid from the day after they
  left. Dates are Pacific. One rule, `hospital_unpaid_days()`, is read by the monthly bill, the transfer final bill, the
  discharge final bill and the payer form. It depends on staff placing the hold and marking the return: a date
  entered or changed after the invoice was made (it is made the morning of the last day) does not change that invoice;
  accounting gets one `hospital_days_after_bill` alert with both amounts, which closes itself when they agree. The MasterCare rules are unchanged, including that
  the discharge final bill does not apply MasterCare hold rules. Proof: `scripts/verify-payer-invoice-form-sql.sh`.
- Detail: CLAUDE.md §6 and §19, `src/BILLING_ARCHITECTURE.md`, `src/PRIVATE_PAY_BILLING_RULES.md`.

### 6.3 Invoice delivery
- Edge function `send-invoices` is the only sender (Resend email with PDF from `render-invoice-pdf` and a Stripe pay link
  from `invoice_pay_link`). It claims queued invoices whose `scheduled_send_at` has passed, or sends one invoice on
  demand (`base44.functions.invoke("resendInvoice")` routes there).
- **The payer's own invoice form (added 2026-12-29).** When `payer_alias.invoice_form_template` is set, `send-invoices`
  fills that payer's blank form and attaches it beside our invoice PDF, and copies `payer_alias.invoice_cc_emails` when
  the email goes to the payer's `invoice_email`. The facts come from `payer_invoice_form_data(invoice)` (service_role
  only), which refuses a form that does not add up to the invoice. It goes only to the payer's own `invoice_email`.
  If another address is set, the form cannot be filled, or the total is $0, the
  invoice is not emailed: it goes to the manual delivery queue with the reason. Reminders and past-due notices do not
  carry the form. **To add another payer's form:** put its blank in `supabase/functions/_shared/payerForms/`, add its
  layout to `_shared/payerInvoiceForm.ts`, and set the template name on the payer in a migration.
- Portal payers and manual invoices are worked from `/billing-portal-queue` and `/manual-delivery-queue`
  (`notify_delivery_queues` cron reminds the team three times a day).
- The scheduled sweep cron `invoice-resend-sweep` (every 10 min, 10 invoices a run) is **active again since migration
  `20261224162300`** (owner decision 2026-12-22). It was off from 2026-10-28 (after that day's double send) until then, so
  the 2026-12-20 private-pay invoices sat in `queued` unsent. The sweep never emails a `void` or soft-deleted invoice.
- **Send watchdog (2026-12-22).** `invoice_send_watchdog()` (cron `invoice-send-watchdog`, hourly at :37) raises one
  critical `invoice_send_stalled` billing alert (accounting_manager + executive_director) when any invoice has waited in
  `queued` more than 3 hours past its send time while sending is not moving (sweep off, pause on, or no invoice email in the last hour), naming whether the sweep job is on and the pause switch value; it
  resolves the alert once the queue is clear.
- **Auto-send kill switch (2026-12-15, migration `20261215175000`, doc `docs/INVOICE_AUTO_SEND_KILL_SWITCH.md`).**
  `app_config.invoice_auto_send_paused`; fails closed. While `'true'` the blanket sweep, automatic reminders and every
  real `send-collections-reminders` batch run (also one a person starts, since that run sends with the service key) send
  nothing. A person's single send from an invoice is never blocked. Trigger `invoice_auto_send_watch` sets it when one
  invoice is accepted twice by automation within 24 h and alerts `accounting_manager`; only an executive_director /
  app_manager can set it back (`can_write_app_config()`). `send-invoices` and `send-collections-reminders` are declared
  in `supabase/config.toml`, so a merge that touches them deploys them.

### 6.4 Payments, deposits and A/R
- A payment is entered from the invoice / resident billing screens or `/post-payment` (mobile). Code writes
  `accounting_payment` rows (one per invoice) and recomputes the invoice with `src/lib/invoiceBalance.js`:
  `balance = total - amount_paid - credits_applied - write_offs_applied`, always from scratch, never by delta.
  Spreading one deposit across invoices: `applyDepositAcrossInvoices.js` / `paymentCascade.js` (oldest first).
- **P&I posting check (added 2026-12-16, screen only).** When Post Payment carves money out as P&I, or a new P&I
  deposit is saved, the screen asks for a yes first if that resident has an active payment arrangement
  (`collection_payment_plan`) or will still owe a past-due balance after this posting ("Confirm this money is really P&I
  and not a payment toward the past-due balance"). It never blocks. Rules: `src/lib/pniPostingCheck.js`; reads:
  `src/hooks/usePniPostingCheck.js`. Nothing in the database changed.
- **Overpayment cascade (fixed 2026-12-16, migration `20261216104500_cascade_no_double_count.sql`).** When a payment
  is larger than what its invoice still owes, the AFTER INSERT trigger `trg_payment_clears_collections` runs
  `cascade_payment_to_oldest()`, which moves the excess to the payer's older open invoices (oldest first): it inserts a
  child row per target (`cascaded_from_payment_id` = the parent), credits that invoice's `amount_paid` / `balance` /
  `status`, and **reduces the parent row's amount by what it moved**. Before this, the parent kept the full amount and
  nothing credited the targets, so the excess was counted twice (a negative "credit" on the source invoice that was
  not real money, e.g. one resident showed -$7,502). Rules for callers: after inserting a payment, **add the RE-READ
  payment row's amount** to the invoice, never the typed amount (INSERT ... RETURNING does not show the trigger's
  reduction). Screens do this through `creditInvoiceForPostedPayment()` (`src/lib/postedPaymentBump.js`:
  MobilePostPayment, `applyDepositAcrossInvoices`); `stripe-webhook` re-reads the row the same way (hand-deployed,
  not in `config.toml`). Reports that need the whole deposit use `payment_cascade_total(id)` (parent + its live
  children, only for parents the cascade marked `cascade_reduced = true`; older parents already carry the full
  amount). The cascade only reaches invoices of the SAME company (`llc_id`) as the paid invoice, runs once per payment,
  and only from the insert trigger; the pay page's account list and the invoice past-due block
  (`_shared/accountPayment.ts`, `_shared/invoiceArrears.ts`, `sameCompany()`) follow the same company rule. Voiding a
  reduced parent asks for its moved rows to be voided first (`PaymentHistory.jsx`). `check_deposit_expected_amount`, `_collector_work`, `_collector_report` and
  `record_returned_payment` use it. The migration changes no existing row. The four historical double counts were corrected separately the
  same day, after a rolled-back dry run and a second review (`billing_audit_log` action `payment_cascade_correction`).
  Known follow-up: `edit_payment_amount` on a reduced parent writes a new row without `cascade_reduced`, so its
  children are no longer added to that payment's total. Proof: `scripts/verify-cascade-no-double-count-sql.sh`.
- Online payments: `pay-portal` and `stripe-webhook` -> `record_portal_payment`.
- Receipts: Email Receipt dialog -> edge function `render-payment-receipt` (PDF; callers must pass
  `can_use_billing_money_tables()`). Since 2026-12-14 (TKT-01080) it emails the address typed in the dialog with a
  bookkeeping BCC (`LIVE_EMAIL_APPROVED_IN_WRITING = true` in `_shared/receiptAccess.ts`); while
  `app_config.email_sandbox` is on, mail is redirected to the bookkeeping inboxes instead.
- Bank side: `bank_transaction` rows are imported (`/bank-import`, Plaid), coded on `/expense-coding`, and deposits are
  matched to payments on `/deposit-matching` (`suggest_payment_matches`, `reconcile_deposit_to_payment(s)`).
- **Checks Not in Bank (added 2026-12-31, migration `20270103040000`).** Bank Activity > **Checks Not in Bank**
  (`/checks-not-in-bank`, page `src/pages/ChecksNotInBank.jsx`, rules for display in `src/lib/checksNotInBank.js`) lists
  completed, not-deleted check payments that are not tied to a bank line and not cash-not-deposited. Read-only: every
  rule is in `checks_not_in_bank_report(p_from, p_to, p_llc, p_include_matches)` (SECURITY INVOKER, 42501 unless
  `can_use_billing_money_tables()`, anon revoked; default the last 90 days Pacific, range at most 400 days). One
  physical check = every payment row AND every personal-funds (`pni_transaction`) deposit row of one `check_group_id`, or the same company + check number within 10 days (a number already tied to
  the bank is never merged with an untied one, so a mistyped number stays separate). Matching looks back 90 days before
  the range so older checks claim their deposits first. Groups: same-amount untied credit 30 days before to 60 after (checks are often posted weeks after the deposit)
  (same company, or a check-type deposit line in another company) taken one to one, earliest check first
  (`amount_match`, `other_company`, or `shares_deposit` when another check wanted the same deposit); a check-type
  deposit equal to 2-5 open checks of the same company (`deposited_with_others`); numbers starting 01-/PNI/ACH/EFT
  (`electronic`); same number posted twice (`possible_double`); within 7 days of the company's last bank day
  (`too_recent`); an untied same-company credit within $1 (`near_amount`, likely a typo); else `not_found`.
  A check counts as tied when any row is linked by `bank_transaction_id` or `bank_payment_match`; a bank line counts as
  used when a payment, a match row, a live PNI row or an expense-coding allocation points at it. The page hides `amount_match` unless asked, shows each company's bank-data date,
  and exports CSV/Excel. Access = the same seats as Deposit Matching (`permissions.js` lists and the Bank Activity tab
  grant). Proof `bash scripts/verify-checks-not-in-bank-sql.sh`.
- **MasterCare deposits (added 2026-12-24, migration `20261225211700`).** Deposit Matching > **MasterCare** tab lists
  every unmatched MasterCare (Bill.com) deposit from the last 90 days with the plan `mc_deposit_plan()` worked out:
  **Tie to posted payment** (a payment with the memo's Bill.com id as its reference, or one hand-posted payment of the
  same amount for the memo's resident dated 7 days before to 15 days after, whose reference is not another Bill.com
  id and that no other open deposit could also be; `reconcile_deposit_to_payments__impl`, nothing
  new posted), **Post payment** (one `accounting_payment` to the resident's open MasterCare invoice whose balance equals
  the deposit, SAME company as the bank account only; memo invoice number, then memo month picks among equal
  balances (when several fit and the memo names neither, it is Needs a person, listing the invoices it could be;
  migration `20261227153100`; each listed invoice has a button: `mc_deposit_apply_pick(id, invoice)`, dry run first, a
  person only, never the automatic run, re-planned under the lock so the deposit must still be that hold and the invoice
  still in its list, audit `mc_deposit_posted_pick`; a wrong-account hold lists no invoices and gets no button;
  migration `20261227160500`); invoice recomputed, collection cases re-totalled, bank line reconciled, `billing_audit_log`
  `mc_deposit_posted`), or **Needs a person** (no/initial-only name, 2+ residents, same Bill.com id on two bank lines,
  pending at the bank, money in another company = intercompany transfer, no exact-balance invoice). Resident = first
  initial + normalized surname prefix among residents with any MasterCare invoice; a prefix-only match is never
  high confidence. Reversed / returned payments are never tied. Each button calls
  `mc_deposit_apply(id, plan_key)` dry run first, then real; it re-plans under a row lock and refuses a changed plan.
  Gate `money_rpc_caller_ok('money')`. Auto posting `mc_deposit_autopost_run()` takes only HIGH-confidence plans on
  bank-feed rows (`source = 'plaid'`), attributed "System (automatic)"; it ships OFF twice (app_config
  `mc_deposit_autopost` must be `on`; cron `mc-deposit-autopost-daily` 14:47 UTC registered inactive). Proof:
  `scripts/verify-mc-deposit-posting-sql.sh`.
  **Wrong-company deposits (2026-12-31, migration `20270103203100`).** A "money in another company" hold lists the
  resident's open MasterCare invoices in OTHER companies with exactly the deposit's balance, no live transfer and a month
  that started by the deposit date
  (`mc_deposit_transfer_targets`, keyed on the plan's exact wording `mc_deposit_other_company_reason()`), each with a
  **Create transfer for** button: `mc_deposit_start_transfer(id, invoice)`, dry run first, a person only, under the
  same lock. It creates one PENDING `intercompany_transfer` (from the deposit's own bank account to the invoice
  company's one active account, reason "Payer sent payment to wrong LLC", `invoice_id`, `resident_id`, new column
  `bank_transaction_id`), the sender's `intercompany_send` task (`intercompany_send_assignee()`), and audit
  `mc_deposit_transfer_started`; it posts no payment. Confirm on Intercompany Transfers posts the payment when the
  money arrives. The queue (`mc_deposit_queue_row`) then shows the deposit as **Transfer started** and drops it once
  every transfer for it is confirmed; a canceled transfer brings the button back. `mc_deposit_apply__impl` (Post, Tie, picks, the automatic run)
  refuses any deposit with a live transfer, so that money can never also be posted in its first company. A split ("Sent in more than one
  deposit") carries `bank_transaction_id` onto each part. The deposit's bank line in the first company is not coded
  by this; it stays on Expense Coding.
  On a coding line the Staff / Contractor box (`StaffPicker`, rules in `src/lib/staffPickerSearch.js`) and the vendor
  box (`VendorCombobox`) are type-to-search and include INACTIVE staff and vendors (tagged "Inactive", active listed
  first; owner decision 2026-11-23, for coding old charges). Browsing the vendor list without typing shows active only.
- **Card receipt requests (fixed 2026-12-23).** Corporate cards live on `/cardholders` (`card_holder`: LLC, last 4,
  homes, nickname = who carries it; `cardholder_contact`: who is emailed, `notification_email`). When `/bank-import`
  or the manual-transaction dialog CREATES a row (never a deduped one), `src/lib/cardReceiptMatch.js` finds that row by
  the call's `import_batch_id` (one row per call), reads `card_last_four` (set by `ingest_bank_transactions` from
  "CARD ####"), matches an active card holder (prefer the row's LLC), opens one `receipt_pending` request with a random
  token, and emails each active email contact through `crm-send-messages` (from the accounting address, signed with the
  card's company): amount, merchant, date, card ending last 4, and a link to `/submit-receipt/:token` (needs a CRM
  login) to attach the receipt and pick home + category; the accountant approves on `/receipts-review`. The page uploads the photo to `billing-documents` at `receipts/<request id>/<file>`; an Administrator Overseer may add a file only there and only while the request is pending, submitted or rejected (`overseer_can_add_object`, migration `20261225223100`; before it every overseer card holder got "new row violates row-level security policy"). Unique index
  `receipt_pending_one_per_bank_transaction` (migration `20261224160300`) means one request per charge. The import
  result screen lists requests opened / emailed and card last-4s with no card holder. Runs in the importer's browser
  (needs a finance seat) for CSV / manual imports. **Plaid rows:** `plaid-bank` runs the same loop server-side after
  every real sync (`supabase/functions/_shared/cardReceipts.ts`), only for posted debits dated on/after the date in
  `app_config 'plaid_card_receipts_from'` (no row or no date = off). The skip list, last-4 rule and email text live in
  one shared file, `supabase/functions/_shared/cardReceiptRules.ts`, imported by both sides. SQL loads do NOT trigger it. From July to Dec 22 2026 it never fired for a
  CSV debit: the lookup used the signed amount while the table stores abs(amount) + direction. **Recurring bills get
  no request (owner rule 2026-12-23):** a charge the bank marks "RECURRING PAYMENT" (autopay, subscriptions,
  memberships) or whose text names a utility, landlord / rent or insurer (`RECURRING_BILL_PATTERNS` /
  `isRecurringBill()`) stays in Expense Coding with no email; only store and online purchases go to the card holder.
  The import result screen counts them. Add a pattern there to exempt another kind of bill.
  **Missing Receipts start on 2026-12-22 (owner rule 2026-12-23):** every "Missing Receipts" count and list (Finance
  dashboard, Finance Alerts, Alert Center, Daily Operations, the sidebar badge, the phone Accounting home and phone
  Expense Coding) uses `isMissingReceipt()` in `src/lib/receiptRequired.js`: coded, no receipt, charged on/after
  `RECEIPTS_REQUIRED_FROM` and not a recurring bill. Older charges are not chased; nothing about them was changed.
  Receipt requests still open from before that date were closed as `cancelled` (migration `20261225081700`), which the
  submit function refuses.
- **Live bank feeds (Plaid, migration `20261224141700`, edge function `plaid-bank`, page `/bank-connections`).** An
  administrator (`is_exec()`) saves the Plaid keys from the page (`plaid_set_credentials` -> Vault; nobody can read them
  back except the service role) and connects a bank login through Plaid Link (the account holder signs in to the bank in
  Plaid's window). Each bank account is mapped to one CRM `bank_account` (suggested by last four; "Do not import" for any
  other) with a start date (default: the day after the last manual import row). A new login imports nothing until a
  person looks at the preview (a dry run) and presses Start importing (`plaid_item.sync_enabled`). Rows reach
  `bank_transaction` only through `plaid_ingest_transactions()` (service role): posted rows only, nothing before the
  start date, a Plaid id is never written twice, and a same-account / same-date / same-amount / same-direction manual row
  that has no Plaid id yet is CLAIMED (stamped with the Plaid id, its coding untouched; one Plaid row per manual row)
  instead of adding a copy. A transaction the bank later removes gets a note and is never deleted; one it changes gets a note (the
  amount is not overwritten); one it removes and re-sends under a new id is matched back to the existing row. Once a
  login is importing, a manual (csv) row dated on or after its start is refused, on insert or on a date / account
  change (trigger `bank_transaction_block_csv_over_plaid`), because Plaid's wording differs from the download file.
  After a disconnect only the days the feed already wrote are refused, so downloads can take over again. A re-sent row
  is matched back only while the old row is still `pending_coding`. A login's accounts are saved by `plaid_save_mapping()` (one
  transaction), which refuses a start date on or before the last day the feed already wrote for that account, since a
  reconnected login gets new Plaid ids. New rows land as
  `pending_coding`, `import_batch_id 'plaid-<date>'`. Cron `plaid-bank-sync-daily` (14:17 UTC) and `plaid-bank-sync-midday` (18:17 UTC, migration `20261229231700`) sync every started
  production login; Sandbox tests never write a bank row. Each real run also stores `bank_status` in the login's `last_sync_summary` (Plaid `/item/get`: login error, last successful / failed update from the bank) and, when the last successful update is over 12 hours old (it was 24 until Dec 29: a refresh asked at 14:17 left the next morning's check a few seconds under 24 hours, so Wells Fargo went quiet) and there is no login error, asks Plaid for `/transactions/refresh` (a separately billed Plaid add-on, possibly not enabled: asked at most once while the bank's last update stays the same, a refusal is only recorded) (`refresh_requested`: `ok` or Plaid's error code); new days then arrive on the next run (the midday run picks up the morning's refresh). Card receipt emails are NOT sent for feed rows yet (that
  matcher still runs in the browser after a manual import). Proof: `bash scripts/verify-plaid-bank-sync-sql.sh`.
  **Add accounts (migration `20261224201500`):** a login that is already importing gets more accounts through "Add
  accounts", which opens Plaid Link in update mode on the SAME login with the bank's account picker shown again
  (`update.account_selection_enabled`; no second connection). Only accounts not yet on the login are offered;
  `plaid_add_accounts()` inserts them (same checks as `plaid_save_mapping()`, never touches the existing rows). The
  page shows a dry-run preview of the new accounts first. On confirm: every check runs first, an account already
  importing that was unticked at the bank is refused, the NEW accounts alone are read once from the start (saved
  position untouched, so the accounts already importing are never re-read), then they are saved and the normal sync
  runs. Since migration `20261225043000` the function first reads the new accounts' Plaid transaction ids and sends
  them as `own_ids`; the "feed already wrote this account" check leaves those rows out, so the history read (or an
  earlier try whose save failed) never blocks the save. Rows from any other read still block.
- **Check deposits (2026-12-15, migration `20261215163300`, `/check-deposits`, Billing menu).** Replaces the Teams
  "Payment posting" chat. Every new `accounting_payment` row with method `check` (trigger
  `trg_accounting_payment_check_deposit`; skips soft-deleted, reversed, cascaded, bank-matched and imported rows) opens
  ONE `check_deposit` item per physical check (key: `check_group_id`, else LLC + check number + date, else the payment
  id) and one task for the depositor (oldest active primary `office_manager`, `task_type` / `source_entity_type`
  `check_deposit`, due today). She mobile deposits it, photographs the bank's receipt (private bucket
  `check-deposit-receipts`) and types the account's last 4, the amount and the confirmation number
  (`check_deposit_record`), which closes her task; her task cannot be marked done any other way. The CRM compares the
  last 4 against the active `bank_account` of the company the check paid and the amount against the live payment rows
  (plus PNI rows in the same group), and flags wrong account / amount / several companies / duplicate confirmation.
  The audit tab (`check_deposit_audit`: approve, approve-anyway with a note, problem, resolve) refuses the depositor
  auditing her own deposit; "Approve all that match" approves only unflagged items. A check that is voided before it is
  deposited drops off by itself; "Not mobile depositing this check" removes one with a reason
  (`check_deposit_remove`). Who: active login whose PRIMARY role is `accounting_manager`, `office_manager`,
  `executive_director` or `app_manager` (`can_use_check_deposits()` / `canUseCheckDeposits()`, drift test
  `checkDeposits.test.js`). Tables RLS-on with no client grant; reads via `check_deposit_list()`. Go-live forward only
  (no backfill); ACH, cash and card payments are not queued. Nothing here changes how a payment posts.
- **PNI checks reach Check Deposits too (2026-12-31, migration `20270103101700`).** Before this a check posted only to
  a resident's PNI account (PNI tab "Add deposit", or Post Payment with every line on PNI) wrote no `accounting_payment`
  row, so nothing queued it. Now a NEW `pni_transaction` deposit opens an item (trigger
  `trg_pni_transaction_check_deposit` -> `check_deposit_open_for_pni`) when it is a check: method `check`, or method
  blank and the reference is a check number (3-10 digits, "Check #", "Chk" allowed; `check_deposit_pni_check_number`).
  Same key as payments (`check_group_id`, else LLC + check number + date), so a split check (invoices + PNI) stays ONE
  item whose amount includes the PNI part; links in `check_deposit_pni` (RLS on, no client grant);
  `check_deposit.first_payment_id` may now be null (`first_pni_id` set instead). Kept out: cash, ACH, card, other, no
  check number, cash not deposited, already tied to a bank line, voided / deleted / written off, purchases, and any
  insert with no signed-in login (imports, migrations). Only INSERT queues: editing an old row never adds it, and
  there is no backfill (owner rule 2026-12-31). Voiding, deleting or hard-deleting (Post Payment's undo of a failed post) the last live row drops the item; `check_deposit_pni` has no foreign key to `pni_transaction` for that reason. Known limit: the payment side keys a reference only when it is plain digits, the PNI side also reads "#1234" / "Check 1234", so an ungrouped payment and PNI row for one check written as "#1234" make two items (Post Payment always groups them). The PNI deposit
  form now asks "How was it paid?" (required for a new deposit, writes `payment_method`). `check_deposit_list` returns
  `pni_rows` and the PNI receipt photos. Proof `bash scripts/verify-check-deposit-pni-sql.sh` (local PG).
- **Wrong-account check deposit drafts the transfer (2026-12-18, migration `20261218144100`).** When an item is marked a
  problem and its receipt's last 4 is an active bank account of ANOTHER company (exactly one company paid, exactly one
  account matches), `check_deposit_draft_transfer` creates a `pending` `intercompany_transfer` (`check_deposit_id` set, no
  invoice, amount = receipt amount, from the company that owns the deposited account to the company the check paid; the
  receiving account is filled only when that company has one active account) and an `intercompany_send` task for the
  sender: the holder of the `operations` token (else the oldest active `executive_director`), due today. That task closes
  by itself when she presses Transfer (in transit) and cannot be marked done while the transfer is pending. In transit
  then opens the accountant's `intercompany_in_transit` task (above); confirmed resolves the check-deposit problem
  automatically. Resolve is refused while the linked transfer is pending or in transit; re-recording the deposit cancels a
  pending draft and is refused once it is in transit. One live transfer per deposit (unique index). The Check Deposits
  screen shows the transfer on the card (`check_deposit_transfers()`). Existing problem items were backfilled once.
- **AI reads the deposit receipt photo (2026-12-22, migration `20261222093700`, edge function `read-deposit-receipt`).**
  On the To deposit tab (Dec 29: a screenshot can also be pasted with Ctrl+V into the "Paste" box; same upload and read path) the photo uploads as soon as it is picked and the function reads it (account last 4, amount, date,
  confirmation number). It fills only the boxes that are still empty (a date only if within the last 60 days) and shows "Read from the photo: ..."; if what she
  then types differs from the photo the form says so (amber). A blurry or non-receipt photo (confidence low) fills and
  flags nothing; a failed read changes nothing (she types by hand as before). Who may ask, which photo (same path rule
  and uploader check as `check_deposit_record`) and the cost limit (30/hour per login, 10/day per deposit, 300/day) are
  decided in SQL by `check_deposit_receipt_read_start`, called with the caller's own token; the answer is saved by
  `check_deposit_receipt_read_finish` (service role only) in `check_deposit_receipt_read` (RLS on, no client grant), so a
  browser cannot fake what the AI read. The audit tab shows the latest clear (high/medium) AI read of each deposit's
  SAVED photo (`check_deposit_receipt_reads`, the same read the flag uses) and flags a photo that disagrees with what was typed (last 4, amount, or confirmation
  when both have letters or digits); `check_deposit_ai_mismatch` makes `check_deposit_audit` treat that like a wrong account or amount
  (approve needs a note, never in "Approve all that match"). The AI never records or approves a deposit and writes no
  payment. Declared in `config.toml` (merge deploys it); uses the existing `ANTHROPIC_API_KEY` secret, model overridable
  by the `DEPOSIT_RECEIPT_MODEL` secret. Proof: `bash scripts/verify-check-deposit-ai-read-sql.sh`.
- **Outstanding A/R = sum of `invoice.balance` where status is open/overdue and balance > 0.** Never sum `total`.
- Collections: daily `run_collections_automation` (cases for overdue invoices), `carry_forward` / `build` /
  `notify_collections_worklist`, `resolve_promises_to_pay`; trigger `trg_payment_clears_collections` closes items when
  paid. Reminder emails (`send-collections-reminders`) are currently inactive.
- Logging "Payment received" (migration `20261216012000`): closes the case only when nothing OVERDUE is left for the
  case's payer (`collections_case_overdue_balance(case)`, same overdue test as `log_collection_effort`); a partial
  payment keeps it open and sets the next follow-up like "Spoke to them" (3 days). `log_collection_effort` never writes a
  stale status back over a case the follow-up trigger just closed (that bug left open cases with `closed_at` set).
  `ensure_collection_case` (resident Collections tab, no open case yet) creates the case with the payer when the
  resident's open invoices have exactly one payer, its ON CONFLICT matching `uq_open_case_per_resident_payer`.
  Posting a payment (`trg_payment_clears_collections`) is unchanged: it still closes on zero open balance.
- Queue "Payment received" -> Post Payment (2026-12-15): the Log Contact dialog's "Payment received" disposition has a
  "Post the payment" button that opens the normal `PostPaymentSplitDialog` (via `PostPaymentFromCaseDialog`) with the
  case's resident and the case payer's open invoices pre-allocated, oldest first (`caseInvoicesToPrefill` in
  `src/lib/collectionsPostPayment.js`; every open invoice when the case has no payer). Posting is unchanged. After it
  posts, the dialog logs ONE `payment_received` effort for applied + held (PNI excluded) with the posted method and
  reference, credited to the signed-in collector; `payment_clears_collections_queue` writes no effort, so it is one effort
  per payment. Typing the amount by hand still works for payments posted elsewhere.
- Billing-side payments credit the collector (2026-12-17, migration `20261217041500`, window confirmed by the owner: 21
  days). AFTER INSERT trigger `trg_payment_credits_collector` on `accounting_payment` (`credit_collector_for_payment`)
  writes ONE `payment_received` effort per payment event (rows sharing a reference number and date are one event),
  `performed_by` = the collector whose latest real attempt on that case is within 21 days before the payment date
  (`collections_credit_window_days()`; resends, statements, system rows and earlier payment efforts do not count).
  MasterCare (`collections_track = 'mastercare'`) is never credited; no recent collector = no effort. A fault only raises
  a WARNING; the payment still posts. Limit: effort amount is the first row of the event (efforts are append-only).
  `log_collection_effort` returns the existing effort instead of a second one when the queue's own post-then-log call
  matches an auto-credited effort (same case, day, amount).
- Billing - Collections notes in the history (2026-12-16, migration `20261216222000`): saving a resident note of type
  "Billing - Collections" also writes one `collection_effort` with outcome `note` (method `other`, amount 0, notes = the
  note, `performed_by` = the author's name, `contact_date` = the Pacific day, `source_note_id` = the note, unique) on the
  resident's case: an open case first, same company, non-MasterCare, largest balance, newest; no case = nothing. Trigger
  `trg_resident_note_collections_history` (SECURITY DEFINER, no client grant; a fault only WARNs, the note always saves).
  A `note` effort is HISTORY, not work: `collection_effort_is_attempt()` / `isAttemptEffort()` are false for it, and
  `apply_collection_effort_followup()` returns before touching the case (no dates, counters or queue items). The
  Collections Review report lists it but it never clears "no effort", sets the last-effort date or counts for Recently
  Recovered, and a note written from the report's meeting box is shown once (under Meeting notes). Not backfilled;
  a later edit or delete of the note does not change the history row (efforts are append-only). Proof:
  `bash scripts/verify-collections-notes-history-sql.sh` (throwaway PG16).
- Log Contact prefill (2026-12-16): the dialog fills empty Contact name / Phone / Email from the resident's billing
  profile for the case payer (active first; billing contact, else payer name / email), else the responsible party
  (`src/lib/collectionsContact.js`). `log_collection_effort` stores only the name, so the relationship, phone and email
  used are appended to the effort notes as "Contact: ...".
- Bill for the record only (2026-12-16, migration `20261216223000`): for an account that will not pay where Leadership
  knows why. Billing and invoice delivery are unchanged (the unpaid ledger is the record). `collection_case`
  `record_only_since / _review_on / _reason / _set_by`, written only by `collection_case_record_only(case, start|renew|end,
  reason, review_on, dry_run)` (seat = `can_use_billing_money_tables()`; reason required; review defaults to 3 months,
  within a year; each action writes one `note` history row; start/renew defer the case's open queue items).
  `collections_case_stood_down()` is true until the review date, so the queue builder, the performance page and the
  payment trigger leave it alone; on the review date it is back on the normal ladder until someone renews or ends it.
  Case screen: `RecordOnlyCard`; Collections Review report tags it "Billed for the record only". Proof:
  `bash scripts/verify-collections-record-only-sql.sh`.
- Promise history (2026-12-16): only a PENDING promise can be edited (`editablePromise` in `src/lib/ptpStatus.js`, the
  resident Collections tab's Edit button). A kept, partial or broken promise stays as history and a new promise is a new
  row.
- Honest queue (2026-12-15, migration `20261215061500`): an **attempt** is a person-made effort that is not a resend
  (`reminder_resent`, or a note starting "Invoice reminder resent") and not the MasterCare `statement_sent`
  (`collection_effort_is_attempt()`). A resend is recorded but moves no follow-up date, counts no attempt and closes no
  queue item. A worklist item closes only through `collections_worklist_close(ids, reason, note)`: worked (attempt logged
  on that account since the item's day), batch, or a skip reason (`collections_skip_reasons()`: paid / plan / hold /
  someone else / other + note). Trigger `collections_worklist_close_guard` refuses a signed-in direct Done with no attempt
  and records `closed_reason` / `closed_note`. Each resident of a shared contact (CEPS, Kaiser) is still logged one by one.
- Collector Report: `get_collector_report(start, end)` (queue seats, up to 186 days): attempts, calls, queue due vs worked,
  items closed without an attempt, collected (non-MasterCare, and the part paid within 30 days after an attempt), past due
  start/end (approximate: credits and write-offs carry no date), every effort with notes. MasterCare is a separate block
  and never credited. The collector's end-of-day note: `collections_daily_review` via `collections_daily_review_save`.
  `get_collections_performance` counts attempts only (resends shown separately). Friday 23:30 UTC cron
  `collections-weekly-owner-summary` writes one in-app alert per week to executive_director / app_manager.
- My day / end-of-day review: `get_collector_day(date)` (queue seats, own login only, last 31 days) returns the
  collector's attempts by type, queue due / worked / closed with a reason / still open, the carried-to-tomorrow list,
  and her other CRM work from `_collector_work()` (payments she posted by `accounting_payment.created_by_id`, MasterCare
  split out; invoice total changes and invoice creates/deletes from `audit_log`; tasks she closed). The worklist header
  shows a "My day" line (printable report at `/collector-report`, same seats as `/collector-performance`) and
  `DayReviewDialog` opens once when the list is cleared. No grade is stored. The Friday summary adds the week-before
  comparison, workdays with no attempts, open non-MasterCare accounts with no attempt in 14+ days and that work.
- When an account first reaches the queue: `build_collections_worklist` follows `collections_cadence` per
  `payer_alias.collections_track`. private_pay is queued from day 1 past due; program_fast (Alta, ASC, Sutter) from day
  14; program_slow (Kaiser, ILS, CalAIM) and mastercare from day 45 (`contact_floor_days`). Before that floor an
  account has no queue item by design. The Collections Review report (`buildCollectionsReview`, `contactFloorByTrack`
  from `collections_cadence`) shows such an account as grey "First contact due <date>" instead of red "NO EFFORT LOGGED".
  Done on a queue item requires an attempt or a skip reason (`collections_worklist_close_guard`, since #1537).
- Queue timing (2026-12-16, migration `20261216214900`): the queue is **Monday to Friday**. The sweep still runs
  daily (every ladder matches an exact day), but a Saturday, Sunday or holiday (`is_work_day`) writes its items onto
  the NEXT work day's list with "(found Sat Dec 19)", and `carry_forward_collections_worklist` does nothing on those
  days (the old body is `carry_forward_collections_worklist_any_day`). Pre-due reminders move EARLIER instead: a
  work day also covers the pre-due dates up to the next work day. Follow-up repeats count **business days** where
  `collections_cadence.repeat_in_work_days` is true (private_pay, program_fast, program_slow: every 3 business days
  from the end of grace, or from the contact floor); MasterCare keeps 14 calendar days on its Friday batch. A payer
  with a record of paying late (`collections_late_payers`: 3+ invoices due in the last 180 days paid after grace,
  or still unpaid past grace) also gets a "Pays late" call (`pre_due_late_payer`) the day before and the day of the
  due date; the day after is the existing due-now item. Contact-floor-0 tracks only.
- Collections Review layout: one card per resident (`groupAccountsByResident`), one row per payer with its own past-due
  amount, invoices and status (`payerWorkStatus`: red "Not worked", grey "first contact <date>", green "Worked - last
  attempt"), and an "Also billed" line for the resident's other open payers (`otherOpenPayers`). Screen and print match;
  the CSV stays one row per payer effort. Display only.
- Collections Review, meeting fixes (2026-12-16):
  - Arrangements load: `collection_payment_plan` was missing from `KNOWN_TABLES` in `src/api/supabaseEntities.js`, so the
    report's `listAll("CollectionPaymentPlan")` returned [] and no arrangement ever showed. With an active arrangement the
    card shows its own status (`planStatus`: on track / missed N in a row / starts on, from `consecutive_misses` and
    `last_met_period`), and promises dated before the arrangement (`agreed_on`, else `starts_on`) move under "promises
    from before the arrangement".
  - Promises go by the payer they name (`promise_to_pay.payer_alias_id`); only a promise with no payer falls back to its
    case. A promise saved on another payer's case says so. The same promise saved several times (same payer, amount,
    date) shows once with "saved N times" (`dedupePromises`). Statuses are in plain words (`promiseStatusWords`).
  - Effort ↔ payment check (`matchEffortPayment`): one payment of that amount, or one day's payments added together, or
    that day's payments plus that day's P&I deposits (`pni_transaction` deposit). An effort whose money went to another
    payer's invoice is labelled (`paidToOtherPayerId`). Efforts themselves are never changed.
  - Each payer row lists payments received in the last 60 days for that payer, marking payments on a past-due invoice;
    names who pays (`billing_profile.billing_contact_name`); and tags CEPS / payee service (orange), conservator (pink),
    trustee (violet) from the resident and the billing profile (`accountTags`).
  - "Not worked" also covers a NEW past-due invoice with only older attempts (`newInvoiceNotWorked`, after the payer's
    contact floor). A "Not worked only" filter narrows the list.
  - Meeting notes: a box on each resident card saves a `resident_note` (Billing - Collections) starting
    "Collections review meeting: "; they show on the card, in print / CSV, and on the resident's Collections tab
    (`CollectionsMeetingNotesCard`). This is the report's only write.
  - Back from a resident page returns to the same report (`?report=` is kept in the address bar), the same filters and
    MasterCare toggle (sessionStorage, this tab only: `src/lib/collectionsReviewState.js`) and that resident's card.
- Usual payment method (TKT-01039): `collection_usual_payment_method` (resident + payer -> none / zelle / ach /
  recurring; finance-read, written only by `collections_set_usual_payment_method`, set from the resident's Collections
  tab). `build_collections_worklist` skips such a payer's pre-due and inside-grace rows; past grace it is chased as usual.
  Not on the billing profile, and it changes no invoice, due date or late fee.
- Bounced check (TKT-01068): the payment row's **Payment returned** action calls `record_returned_payment(...)` (money
  seats, `can_use_billing_money_tables()`; dry run by default). It soft-voids the payment and every row it was cascaded
  into (`soft_deleted_*` columns plus a `[VOIDED ...: returned unpaid MM/DD/YYYY (...)]` marker, so statements show it
  as a returned check), recomputes each invoice's balance from its parts, optionally adds one "Returned Check Fee" line
  ($35, `returned_check_fee_default()`) to the check's own invoice and queues it to resend. Once per check
  (`returned_payment_event.payment_id` unique). It never charges the $100 late fee (`run_late_fees` does that) and
  leaves the bank deposit reconciled.
- Resident Account Statement (resident Billing -> Statements tab, the phone statement page, the PDF and Print): one
  builder, `buildAccountStatement` in `src/lib/statementDisplay.js`, feeds every view (`StatementLedger.jsx`,
  `MobileResidentStatement.jsx`, `statementPdfGenerator.js`). Display only, it writes nothing. Each invoice's balance is
  `total - amount_paid - credits_applied - write_offs_applied`, the same as the invoice's own balance; a `write_off`
  status invoice owes $0 (whatever was not paid or credited is its written-off part). Credits and write-offs print as
  their own "Credits & Write-offs" lines per home and as their own rows above Balance Due (2026-12-27; before that the
  statement ignored them and showed written-off amounts as owed). A credit memo applied to an invoice is not printed as a
  negative charge, because its credit is already on the target's `credits_applied`; likewise a bad-debt write-off row
  (`invoice_type 'write_off'`, from `CreditMemoDialog`) is not printed, because its amount is on the target's
  `write_offs_applied`. Payments still print from the
  payment rows, so a resident whose payment rows disagree with `amount_paid` still shows a different total there.
  A payment row hidden or shown is decided by `classifyPayment`: the last `[VOIDED]` / `[Reinstated]` note marker
  decides first; with no marker, a row with `status 'returned'` is a bounced check (printed as "Returned unpaid",
  not counted as paid; 2026-12-27), and otherwise `is_soft_deleted` hides it.
  "Email Statement" has no backend route (`emailStatement` is not in `FUNCTION_ROUTES`), so it fails and sends nothing.
- Finance Reports -> "Bad Debt Write-Offs" (rules in `src/lib/badDebt.js`, display only): lists every invoice with any
  written-off part: `write_offs_applied > 0` (a partial write-off on an invoice that still reads "paid"), status /
  type `write_off`, or a legacy credit memo with `credit_reason 'bad_debt_write_off'`. The Write-Off Amount, the CSV and
  the total use `write_offs_applied` when it is set, else the invoice total (older full write-offs). Original Amount
  stays the invoice total. Before 2026-12-27 it listed only status `write_off` and missed partial write-offs.
- Returned deposit (bank side, migration `20261227083700`): on Expense Coding a money-out line whose wording reads like
  a returned item (`looksLikeReturnedItem`, `src/lib/returnedDeposit.js`: RETN, DEPOSITED ITEM RETURNED, NSF, ...)
  gets a **Returned deposit** button (`ReturnedDepositDialog`). `bank_returned_item_candidates(return_txn)` lists the
  deposits on the same bank account dated up to 60 days before and at least the returned amount, with the payments
  posted from each (via `accounting_payment.bank_transaction_id` or `bank_payment_match`). The user picks the deposit
  and ticks the bounced payment(s); `bank_record_returned_item(...)` (money seats via `money_rpc_caller_ok('money')`,
  dry run by default) calls `record_returned_payment` for each ticked payment not already returned (so the SAME invoice
  reopens for the unpaid amount, optional fee, queued once to resend; an already-returned one is only linked), codes
  the returned line to **985 Returned Deposit Items** (`non_expense`, so it never moves the P&L), and, when the deposit
  carries no payments and is the same amount, recodes the deposit to 985 too so the pair cancels (a larger or
  reconciled deposit is left alone with a warning). A posted deposit stays matched and untouched: its money was real and
  the reopened invoice carries the debt. One row per returned line in `bank_returned_item` (unique `return_txn_id`;
  keeps the earlier coding of both lines; RLS read for money seats, no client write) and one `billing_audit_log` row
  (`bank_returned_item`). It does not touch collection cases: `run_collections_automation` picks the reopened invoice
  up when it is past due, and collector reports already drop the voided payment. Rules: the returned-check fee is
  charged at most once per returned line (on the first payment reversed; none when a payment from that deposit was
  already returned on the Payments screen); ticking more than the bank returned is refused; a deposit whose payments
  were all voided by hand needs no tick (only the return line is coded); a deposit flagged matched or carrying any
  payment row is never recoded; the dry run is the real run undone in a subtransaction, so the preview fails where
  saving would. One returned line per deposit.
- Deleting an invoice (resident Billing tab, `InvoiceList.jsx`) is refused while ANY `accounting_payment` row points at
  it, voided rows included (`accounting_payment_invoice_id_fkey`, ON DELETE RESTRICT). The screen checks first and says
  so in plain words (`src/lib/invoiceDelete.js`); the audit row is written only after a delete succeeds. A duplicate
  invoice that carries its own copy of a payment is the usual cause (2026-12-18 legacy re-entries 155232 / 155018 were
  removed with their duplicate payments by guarded migration `20261221231000`). Never move the payment onto the kept
  invoice: that pays it twice.
- Cash on account = a resident's `accounting_payment` rows with `invoice_id` null, not soft-deleted, status not
  `reversed`; `apply_held_cash_to_invoice` draws it onto new invoices oldest first. **Refund Cash on Account**
  (TKT-01057, resident billing tab, finance seats = `has_finance_access()`): `refund_cash_on_account(...)` (dry run by
  default) refuses more than is held, marks the refunded part `reversed` oldest first (splitting like the apply path:
  the original row keeps its deposit link), writes one `check_register` refund (category 970, no vendor, payee in memo
  and allocation) and a `billing_audit_log` row; links in `resident_cash_refund(_part)`. Voiding that check puts the
  money back on account (`trg_check_register_void_cash_refund`). The billing engine is unchanged.
- PNI (personal needs) account, resident Billing -> PNI tab (`PniTab.jsx`, rules in `src/lib/pniStatement.js`):
  balance = deposits - reimbursable purchases, voided and soft-deleted rows never count (`computePniTotals`, the same
  rule as `get_pni_outstanding()`). Two PDFs: the **PNI Account Ledger** (every row, running balance, informational)
  and the **PNI Reimbursement Statement** (owed cycle, creates a `pni_statement` row). Both print one contact line,
  "Questions: contact billing@sacseniorcarecrm.com", in the header, and the Statement Date as a Pacific calendar date
  (`pniStatementDateText`, `todayLA()` from the tab). A balance above zero shows green with "Credit on account", below
  zero red with "Amount owed", zero plain (`pniBalanceTone`), on the tab and in the ledger's Balance column / Current
  Balance. The Admin Settings > Maintenance "Backfill card receipts" button follows the same rule: it offers only charges dated on/after that day.

Resident photo zoom (2026-12-19): the resident's photo on the profile header, the sticky header and the phone resident page (`ZoomablePhoto`, `src/components/residents/ZoomablePhoto.jsx`) opens larger in a dialog on click or tap; tap outside, Escape or the X closes it. Change Photo is a separate button and is unchanged.

### 6.5 Staff time to payout
Staff profile photo (2026-12-17): the camera button on `/staff/:id` uploads to `care-home-files` at `<staff id>/<ms>-<name>`
(the staff-files lock covers that folder) and saves the link on `staff.profile_image_url`; the profile header and the
care-home Staff tab show it through `SignedImage` (the bucket is private). Before this the button called an unrouted
`uploadStaffPhoto` function and no staff had a photo.
1. Shifts are planned on the scheduling board (`schedule_assignment`).
2. `issue-timesheet-links` (hourly) creates `timesheet_link` rows and `drain_timesheet_link_dispatch` sends them; a signed-in call (Send / Resend buttons) must pass `can_manage_timesheet_links()` (declared in `config.toml` 2026-12-16, so a merge deploys it);
   caregivers submit through the public `timesheet-portal` edge function, which writes `timecard`. The portal refuses
   a link that was revoked, or whose caregiver / home no longer match the shift on the board ("reassigned"); it is
   declared in `supabase/config.toml` (`verify_jwt = false`, the link token is the authentication), so a merge deploys it.
   Board edits after a time report is filed: a staff / home change revokes unused links and raises
   `timesheet_link_submitted_by_other` if one was used; a DATE change raises `timecard_shift_date_moved` when a filed
   time report for that shift carries another date (warn only, nothing is moved; it closes itself when the dates agree).
   `check_mismatched_timesheet_links` runs hourly at :32.
3. Timecards are approved (`/timecard-approval`; a trigger requires the shift to be on the board). Pay periods are
   created weekly (`ensure_pay_periods`) and locked by `close_lapsed_pay_periods` (held open while shifts are past due).
4. Payout preview and runs price each day with `payout_rate_at_home()` (home rate, else the staff default rate).
   Since 2026-12-17 the preview's amounts (and the check list / run figures built from it) count only days with an APPROVED time report. A scheduled day with no report is listed in red ("on the schedule, no time report") but is in no amount; a pending report is listed in amber; a REJECTED report is not shown at all and does not mark a day open. `app_config.payout_require_approved_timecard` now only decides whether a run may start with no-report days outstanding.
   Recording a payout writes `contractor_payment` + `check_register`; triggers stamp the settled timecards, release
   them on void, and flag 1099 status. Read `docs/PAYMENT_1099_ARCHITECTURE.md` before touching this.
   **Payout checks from Check Register (2026-12-30, migration `20261231183100`).** The accountant
   (primary or backup `accounting_manager` with finance access, plus the payroll tier; `can_log_labor_check()`) logs a
   caregiver's live check in Check Register > Add Check by picking the worker as payee and the pay period. It saves
   through `record_labor_check()` (dry run first), which codes it to 320 Contract Labor and records the payout with the
   same shared core as the Payments page (`_record_contractor_payment_core`, no client can call it), for exactly the
   approved days, adjustments and advance installment the checks-to-cut list used; it is refused unless the typed amount
   equals that list's net for that worker and company. Refused too: a check number already on that bank, a check number
   the bank feed already coded, a worker in an open payout run, a payout already recorded for that worker, company and
   period, a payee that is not a worker. No rate, day count or gross appears on the screen or in any
   answer or message. Voiding the check in Check Register reverts the payout (deferred trigger); a logged check cannot
   be deleted, un-voided, voided after it cleared, or have its amount / payee / company / bank / number changed. A check
   coded to 320 on a non-worker payee is refused on the screen. `labor_check_log` links the check to the payment (RLS
   on, no client grant). Proof: `bash scripts/verify-labor-check-register-sql.sh`.
   Refusal messages say what to do (migration `20270103193100`, messages only): no payment method set (payroll sets
   Payment Method: Live Check on the staff profile), another method (named), the company whose list does owe the check
   (switch the bank account), or the company a payout for that period was already recorded from. No amount in any of them.
   **Any payment method (migration `20270103235800`, owner decision 2026-12-31):** a check that was really written is
   logged as the worker's payout even when the staff profile says direct deposit or has no method; the profile is not
   changed. The amount, 1099 and double-pay rules are unchanged. A worker already in a direct deposit / payout run batch
   for that company and period is refused with "already sent" (batch paid) or "not paid yet, take them out of the
   batch first"; an already recorded payout names how and when it was paid. Logging marks the period's time reports
   paid, so it drops off the payout preview and out of any new direct deposit batch.
5. ACH payees (`staff_llc_ach_enrollment`, one row per worker per paying company; row security and every write gated
   by `can_manage_ach_enrollment()`). A worker has one bank account, so the account last 4 and the bank name are set
   for ALL of the worker's companies at once, only through `save_ach_account_last4` / `save_ach_bank_name`
   (migration `20261216041000`; dry run by default, one `audit_log` row per changed record, actor via
   `effective_actor_uuid`). The staff profile's ACH Payees card and `/ach-setup` "Mark submitted" both use them; the
   upsert on submit never writes those two columns.
6. Holiday / special day pay from an approval request (since 2026-12-23, migration `20261223050000`). An approval request
   of category `holiday_pay` names the worker (`task.regarding_staff_id`), a day rate (`approval_day_rate`) and 1-14 dates
   (`approval_pay_dates`). When an `executive_director` / `app_manager` approves it (checked once, at approval, and kept in
   `approval_pay_decision`), triggers add ONE `staff_payroll_adjustment` (addition) per approved/paid time report on those
   dates: (day rate - usual home day rate from `payout_rate_at_home()`) x pay days, pay days capped at 2 per report, one
   premium per worker per day. The adjustment rides into the next payout run like any other; no payout function changed.
   `approval_pay_application` (RLS on, no client grant) is the pay-once record per time report. A report that arrives
   later is picked up when it is approved; a report rejected / moved / deleted, or the request taken back, takes the
   unpaid adjustment back; an already-paid one is flagged `paid_needs_review` (never deleted); a discarded payout run
   re-checks it at once. Hourly staff, no usual rate, no home company or a rate not above the usual one: nothing added,
   shown on the request. Guard `task_approval_day_pay_guard`: a request cannot be created approved, the approval is
   recorded only as the approving login, only an executive can take an approval back, and rate / dates / worker are
   fixed once approved. Read: `approval_pay_rate_preview(task)` (amounts for payroll seats only, nothing for overseers);
   payroll can re-run `approval_pay_rate_apply(task, dry_run)`. Proof: `bash scripts/verify-approval-day-pay-sql.sh`.
   **Several workers on one request (migration `20261223101500`):** the form asks for each person's TOTAL pay for the
   day (team leads do not know the usual rate); extra workers on the same dates go in `task.approval_pay_staff_ids` with
   their own totals in `approval_pay_staff_rates` (same order; CHECK `task_approval_pay_workers_check`: pairs match, up
   to 25 workers, each total 0-5000, the main worker not repeated). Every rule above applies per worker with that
   worker's own total (`approval_pay_rate_for`); the extra lists are fixed once approved too. The request shows on each
   listed worker's staff record. Rollback: `supabase/rollbacks/20261223101500_rollback_holiday_pay_several_workers.sql`. The database refuses a direct contractor-type check, a payment row written
   directly, a 320 Contract Labor check to a payee who is not a worker, and a Payments-screen payout on top of a
   logged check; details in `docs/PAYMENT_1099_ARCHITECTURE.md`.

### 6.6 Tasks and alerts

- **Alerts follow a resident who transfers (2026-12-31, migrations `20270104031000` + `20270104031500`).** An alert keeps the `facility_id` / `llc_id` it was created with. Trigger `trg_resident_alerts_follow_transfer` on `resident` now moves that resident's OPEN person alerts (domains `compliance` and `insurance`, not coverage lapse; billing, task and setup alerts stay with the company the charge belongs to) from the old home to the new one (and its company) when `assigned_facility_id` changes; resolved alerts and alerts on any other home are untouched. The backfill re-pointed the 18 open alerts that were already on a home the resident had left.
- **New-task pop-ups (2026-12-30).** `NewTaskPopups` (mounted in Layout, rules in `src/lib/newTaskPopups.js`) toasts a task once per person when it is assigned to their REAL login (pending / rework, not snoozed, created in the last 3 days, not made by them). It reads the shared `["tasks"]` query (re-read every minute and on focus), so it fires on opening the CRM and through the day. More than 3 new at once collapse into one summary pop-up (the morning recurring job). Already-shown ids are remembered per person in the browser (`crm-task-popups-seen:<uid>`), so a different browser may show them once more. No database change.
- `task` holds every kind of task (manual, approval requests, walkthrough items, recurring, legal / permit / licensing,
  insurance follow-ups, ...). `task_type` decides the row security branch and which guard triggers apply (about 28
  triggers on `task`). Read `docs/TASK_ROUTING_AND_VERIFICATION.md` and `docs/TASK_ERROR_FOUND_ROUTING.md` before changing
  assignment or routing. Only `executive_director`, `app_manager` or the `operations` token holder may reassign.
  Licensing deadline / target-date tasks (assigned to a CRM person) are ticked done with `licensing_task_mark_done()` (assignee or executive); the licensing review task is never ticked, it ends on Resolve / Remove.
- **Who sees and edits all tasks (2026-12-30).** Read: primary or backup `executive_director`, `app_manager`, `home_director` or a platform admin see every task (`can_see_task()` / `seesAllTasks()`); everyone else sees only their own. **Edit / cancel any ordinary task** (`canEditTask`): the same executive tier plus the `home_director` (new), and may also **reopen** an approved task and **reassign** (`canReopenTask`, `canReassignTask`). She never edits or reopens a money approval request (`task_type approval_request`), never sees lawsuit or permit tasks, and delete stays executive-only. Recurring copies (migration `20261230234500`): `task_recurring_task_guard()` now also lets an active login whose PRIMARY role is `home_director` (`is_home_director_for_recurring_copies()`) change a recurring copy's due date, assignee or reviewer, cancel it and reopen it; every other non-executive role (overseer, team lead, accountant, caregiver, a Home Director only as an additional role, an inactive login) is still refused, and inserting, deleting or re-typing a copy is refused for everyone. The Home dashboard task cards read `v_task_metrics` through `listAll` too (same 1,000-row cap, same query key as the Tasks page). The database already allowed her UPDATE through `can_see_task`; only the screen refused. Every edit still writes a `task_event` with the editor. The **Per-person performance** table on All Tasks reads `v_task_metrics` through `listAll` (a bare `list()` stopped at 1,000 of 2,398 rows and undercounted each person's Tasks; it counts all of a person's tasks, open and closed, not just this week's).
- Approval requests (since 2026-12-23): `task.regarding_kind` (caregiver, overseer, office_staff, leadership, resident) +
  `regarding_staff_id` / `regarding_user_id` say who a request is about; the staff record shows "Approval requests about
  this person". The Tasks page has an **Approval history** tab (search by person, staff or subject; quick filters for
  status, who it is about and type; dropdowns for who submitted and who approved; rules in `src/lib/approvalHistory.js`).
  **Money approvals are readable by the accountant role** by role: `task_select` has an `approval_request` branch =
  `can_see_task(...)` OR (`approval_is_money(category, amount)` AND `can_view_money_approvals()` = active login holding
  `accounting_manager`, primary or backup). Read only; deciding is unchanged. Money = every category except
  `policy_exception` / `other` without a dollar amount and `task_extension`. Comments and events on those tasks follow.
- Approval request form (since 2026-12-29, migration `20261230053500`): the Approver list comes from
  `task_approver_options()` (active `executive_director` / `home_director`, ids and roles only), because an Administrator
  Overseer cannot read other logins' role rows and used to see only "Any executive". A **Contractor pay rate change** asks
  only for the increase: the Amount box reads "Increase by" with a Per choice (hour / day / week / month,
  `task.approval_rate_unit`); nobody is asked for or shown a current rate, and every screen, email and the executive alert
  show it as "+$2.00 per day increase" (`formatApprovalAsk`). Approving still changes nobody's pay.
- `system_alert` is the alert feed (readable by every signed-in login, so never put private detail in it).
  `refresh_compliance_alerts` (14:00 UTC) raises compliance alerts; `promote_alerts_to_tasks` (15:45) turns allow-listed
  alert types into tasks; `send-alert-task-emails` (15:50) emails a count ("You have 3 new tasks. Open the CRM."), no titles.
- **Task alerts clear themselves (since 2026-12-24, migration `20261224164300`).** Task alerts carry
  `source_entity_id` = the task id. Before this only the browser (`src/lib/taskAlerts.js` `resolveTaskAlerts`) resolved
  them, so a task closed or deleted any other way left its alerts open. Triggers `trg_task_resolve_own_alerts_upd` /
  `_del` (`task_resolve_own_alerts()`, SECURITY DEFINER) now resolve, as `System`: every open task-domain alert of a
  deleted task, and the action alerts (assigned, reminder, overdue, escalated, review, rework, comment, question,
  approval, reassign, error, due today) when a task becomes `approved` or `cancelled`. FYI notices stay. A failure only
  raises a WARNING, never blocks the task save.
- **Billing gap alerts clear themselves.** `billing_gap_detected` (raised by the 11:30 UTC reconcile, before the 13:00
  billing run) never resolved its own rows. `resolve_cleared_billing_gap_alerts(p_dry_run default true)` (cron
  `resolve-cleared-billing-gap-alerts`, 13:40 UTC, after the billing run) resolves an open one once
  `billing_expected_periods()` shows no due, unbilled period for that profile. It writes `system_alert` only.
- **Billing date check alerts clear themselves (since 2026-12-24, migration `20261226193300`).** `reconcile_billing_dates()`
  (11:30 UTC, observe mode) now closes, as `System`, any open `billing_date_reconcile_observe` / `_verify` alert it did not
  raise again in that run (profile back in sync, stopped, or a newer date superseded it); skipped if any profile errored.
  For Kaiser and Sutter (rolling 30-day periods) the expected next date is the day after the last billed period, not a
  calendar-month walk (that walk raised false month-end alerts). Both payers stay alert-only; no date is ever written for them.
  CalAIM and ASC also carry `billing_period_days = 30` but are left on the old walk.
- **Settled invoice alerts clear themselves.** `resolve_settled_invoice_alerts(p_dry_run default true)` (cron
  `resolve-settled-invoice-alerts`, 13:45 UTC) closes `invoice_no_email` once the invoice is paid, void, soft-deleted or
  delivered, and `invoice_past_due_notice_failed` once it is paid, void or has no balance. Writes `system_alert` only.
  The same migration gave each billing alert that needs a person a task (one-off, not a job): `billing_manual_delivery`
  (accounting) for no-email invoices and failed past-due notices, `revised_sba_upload` (RSC) after a transfer, and the
  existing `auth_renewal` task moved off an inactive login. Task `source_entity_id` = the alert id; the alert keeps no
  `task_id` (`idx_system_alert_task_once` reserves that for the task's own "task assigned" alert).
- `sync_payer_auth_tasks()` uses the Pacific date. Its `auth_renewal` tasks (ILS / ASC / CalAIM / ALTA authorization missing or
  expiring) go to the **Accountant seat** since 2026-12-31 (migration `20270103223000`): `coverage_lapse_accounting_assignee()` =
  oldest active login whose PRIMARY role is `accounting_manager`, platform owner only if none; by role, no backup copies. The
  same migration moved every open `auth_renewal` task to that seat. (Before: the active RSC, and before that a hard-coded inactive login.)
- `task-reminder-sweep` (edge function, 15:00, 15:10, 15:20, 15:30 and 15:40 UTC; declared in `config.toml` since 2026-12-31 with `verify_jwt = false`, so a merge deploys it, as it does `send-alert-task-emails`) emails
  reminders for any open task with an assignee; it has a skip list (`SKIP_SWEEP_TASK_TYPES`) and no other task-type filter.
  **One run sends at most 25 emails** (`MAX_EMAILS_PER_RUN`): measured 2026-12-23, after exactly 30 `crm-send-messages` calls in one
  invocation every further call fails at once ("Failed to send a request to the Edge Function"; 15 to 49 emails a day failed from
  Dec 12 to Dec 22, all single-task reminders and escalations, never the walkthrough summaries, which go first). The overflow is
  recorded as `reminder_deferred` and goes first on the next run (jobs `task-reminder-sweep-daily` and `-daily-2` to `-5`); a task
  already reminded today is skipped, so a repeat run never double-sends. Failures are listed in `task_sweep_send_failure`.
- **Task emails say no name, title or detail, and the same sentence goes to the phone (2026-12-31, migration `20270104051700`, owner
  decision).** Every task email is one general sentence and a link: "You have 2 tasks due today. Open the CRM." The wording lives in
  one file, `supabase/functions/_shared/privateTaskEmail.ts`. The sweep sends **one** email per person per run with the counts
  (due today, overdue, other) for every task type, walkthrough tasks included. `crm-send-messages` **rebuilds** any mail on a
  `communication_thread` whose `inbox_type` is `task` from that file, whatever the caller sent, so an old open browser tab or a new
  caller cannot put a resident's name in a task email. The details stay on the task in the CRM. After a task email is sent,
  `task_push_enqueue` queues the same sentence for that person's phones (active login with a phone on; the same sentence still
  waiting is not queued twice) and `calendar-push` sends the queue on its 5-minute run (a row goes out once, never after 6 hours).
  `task_push_queue` has row security on and no browser access; its CHECKs refuse any text that is not a general sentence and any
  link outside `/tasks`. People turn it on with the "Phone notifications" card on the Tasks page or the calendar (same phone list).
  Emails stay on for now. Proof: `bash scripts/verify-calendar-push-sql.sh`, `privateTaskEmail.test.ts`.

### 6.7 Communications

**Inbox search reads the whole mailbox on the server (2027-01-01).** The search box used to match the typed text as one exact phrase against only the loaded threads' subject, preview, sender and date, so a resident name plus "bill" found nothing even though the emails were in the Billing inbox. Now every typed word must appear (any order; a one-letter word such as "J" must stand alone) and the page (`Communications.jsx`) asks `communication_search_threads(query, inbox_type, department_key, department_inbox_id, limit, offset)` (migration `20270104110000`) for every thread of the inbox being viewed, not just the newest loaded ones, with a "Show more matches" button (200 at a time, up to 1,000). The function is SECURITY DEFINER but applies the same rule as the `communication_thread` policy (`can_file_incident_report()` + `email_thread_visible()` with `email_my_scope()`), and the rows still go through `filterThreadsByAccess`. It reads `communication_message_search` (one lower-cased row per message: sender, recipients, subject, first 10,000 characters of the body; trigram index; kept by trigger `trg_communication_message_search_sync`; RLS on, no client grant). A separate table is used so the index build never blocks inbound mail. Proof: `bash supabase/tests/email_search_all/run.sh`. Since migration `20270104133000` the function narrows to the inbox's visible threads first and then tests each one (instead of collecting every matching message in the mailbox first): a common word such as "invoice" in Billing went from about 1.4 s to about 0.18 s on live (read-only timing); same results. The right-hand panel toggle is a chevron tab on the divider plus "Hide right panel / Show right panel" in the action bar, and a thin "Details" tab when it is closed.

**Shared inbox folders, subfolders and rules (2027-01-01, migration `20270104124500`).** Besides each person's own folders (`communication_folder` / `communication_thread_folder`, unchanged), a team inbox has SHARED folders (`communication_shared_folder`, up to 3 levels deep) that everyone who can open that inbox sees (`shared_folder_dept_ok()` = the same access rule as the inbox: `can_file_incident_report()` + `email_thread_visible()`). A thread sits in one shared folder (`communication_shared_thread_folder`); a personal filing overrides it for that person. Filed mail leaves the inbox list, like Gmail labels. Rules (`communication_folder_rule`: sender domain incl. subdomains, sender address, or subject contains) file a NEW inbound email (the first message of a thread) automatically through trigger `communication_message_apply_folder_rules` (a fault only warns, never blocks inbound mail); when a rule is created the screen asks how many emails already in the inbox match and offers to move them (`shared_rule_preview` / `shared_rule_create(..., apply_existing)`). All three tables are RLS-on, read-only for signed-in users; every change is a definer function (`shared_folder_create/rename/delete`, `shared_rule_*`) that re-checks inbox access. Deleting a folder never deletes mail. `bulk_set_thread_folder` and `delete_folder` accept shared folder ids (drag and drop and "Move to" work unchanged). Screens: `SharedFoldersSection.jsx`, rules in `src/lib/sharedFolders.js`. Proof: `bash supabase/tests/email_shared_folders/run.sh`. **Always-visible controls (2027-01-01):** every inbox a person can open shows its own "<Inbox> folders" heading with a "New folder" button even before its first folder exists (`getAccessibleDepartments`), each folder row shows "Add rule" and the other buttons without hovering, the LLC inbox list collapses/expands from its "LLCs" heading (remembered in the browser), and the New Email window's "Pop out" button is labelled. **Read / unread and reading (2027-01-01):** the checked-rows toolbar has "Mark read" / "Mark unread" (any number of checked emails, chunked), right-clicking a row opens Open / Open full width / Mark read / Mark unread (on the whole selection when the row is checked), and double-clicking a row hides the folder list and message list so the reading pane fills the screen ("Back to list" or Esc returns). Read state is the person's own `communication_thread_read_state` rows (`setThreadsReadState` in `useThreadReadState.js`: read = upsert, unread = delete own rows); chats keep their own unread count and are skipped. No database change. **Folders sit directly under their inbox (2027-01-01):** each inbox's shared folders and subfolders are drawn right beneath that inbox's own row in the sidebar (`InboxFolders`, with a "New folder" link at its end), not in a separate Folders list; a folder row is also a drop target, so emails can be dragged onto any folder or subfolder. **Company (LLC) inbox folders (2027-01-01, migration `20270104141500`):** the per-company inboxes (time reports and general) get the same shared folders, subfolders and rules. Their folder key is `workforce:<department_inbox_id>` (`shared_folder_scope_of()`); `shared_folder_dept_ok()` allows it only to people who can open the LLC inboxes (supervisors and the workforce-inbox roles) and only for an inbox that has threads, and every function matches threads by that scope, so a rule in one company inbox never files mail from another. The rail shows a company's folder heading only while that inbox (or one of its folders) is open; the bulk "Move to" list follows the same rule. Proof: `bash supabase/tests/email_shared_folders_llc/run.sh`. **Personal vs inbox folders (2027-01-01, migration `20270104151500`):** the old sidebar list is labelled "My folders (only you see these)"; its "+" makes a personal folder. A folder for a whole inbox is made with "New folder" under that inbox. A personal folder can be moved under an inbox with its hover button "Move under inbox, with its emails" (`shared_folder_adopt_personal(personal_folder_id, department_key)`: caller must own the folder and be able to open the inbox; creates or reuses the shared folder of the same name; moves the caller's team-inbox threads of that inbox into it; removes the personal folder only when it ends empty; returns counts). Personal folders have no rules. Nothing is deleted.

**New Email window can be dragged and opened in its own window (2027-01-01).** The New Email window (`ComposeEmailModal`) no longer dims or locks the page: drag it by its title bar, and the "Open in its own window" button moves it into a separate browser window (second screen) through `ExternalWindowPortal` (`src/components/communications/workspace/`). The reply / forward window (`PopoutCompose`) has the same real pop-out. The composer is moved, not rebuilt, so the draft, attachments and the Protected box and its rules stay exactly as they were. If the browser blocks the popup the window stays where it is.
> **Internal Chat unread (added 2027-01-01, migration `20270104093000`).** `chat_read_state` (RLS on, no client grant) + `chat_unread_counts()` / `chat_mark_read(thread)`: SECURITY DEFINER, real `auth.uid()`, active logins only, participants only (same rule as `isInternalParticipant`), own rows only. The blue count beside Communications in the menu (`ChatUnreadBadge`) reads it; opening a chat in `Communications.jsx` marks it read. No message text is returned.
> **Internal Chat phone notifications (added 2027-01-01).** Sending an internal chat message (`communication_message`, direction `internal`) fires trigger `trg_chat_push_on_message` (migration `20270104090200`), which queues ONE phone notification per other participant into `task_push_queue` (url `/communications`, widened by `20270104090100`): "You have a new chat message. Open the CRM." No name, resident or text. Only participants (thread `participant_ids` or creator) with an ACTIVE login and phone notifications turned on; never the sender; a sentence still waiting is not queued twice; a failure is a WARNING and never stops the send. `calendar-push` sends it (`taskPayload` in `rules.ts` accepts that one sentence, title "Chat"). Chat threads are still private to participants by `email_recipient_access()` / `isInternalParticipant`. Live use on 2027-01-01: 2 threads, 3 messages ever.
> **Internal Chat version 1: edit / delete, seen by, @mentions, files, groups, search (added 2027-01-01, migration `20270104130200`).** Side tables `chat_message_state`, `chat_message_mention`, `chat_attachment` and append-only `chat_audit` (RLS on, no client grant); `communication_message` is never changed or deleted. Functions (SECURITY DEFINER, real `auth.uid()`, active logins, participants only): `chat_edit_message` / `chat_delete_message` (sender only; the original text stays, an edit stores the new text beside it, a delete only hides it and shows "This message was deleted"; every edit, delete, attachment and group change writes a `chat_audit` row with old and new text), `chat_message_meta`, `chat_seen_by` (from `chat_read_state`), `chat_search` (40 newest matches in your own chats, deleted messages skipped), `chat_group_update` (rename, add, remove people in a group; at least two must stay; anyone in the group may, and it is logged), `chat_attach_record` + `chat_attachments`. Files go to the PRIVATE bucket `chat-attachments` (25 MB each, 10 per message) under `<chat id>/...`; the storage policies ask `chat_storage_path_ok()` (participant of the chat named by the first folder); screens open them with 60-second signed links. An `@First Last` in a message queues "You were mentioned in a chat. Open the CRM." instead of the general sentence (`CHAT_MENTION_SENTENCE` in `calendar-push/rules.ts`). Screens: `GHLThreadPanel` (Edit / Delete on your own messages, paperclip, @ suggestions, "Seen by" line, group settings button, search box), `GHLInboxPanel` (bold/blue unread by `chat_unread_counts`); helpers `src/lib/chatV1.js`, `src/components/communications/chat/ChatExtras.jsx`. Calls and video stay out (Teams). Proof: `supabase/tests/chat_v1/01_local_pg16_proof.sql`.

> **Internal Chat is live and instant (added 2027-01-01, migration `20270104130100`).** The trigger now also calls `calendar-push` (action `send_tasks`, scheduler token from Vault, via pg_net after commit) so the phone buzzes in seconds; the 5-minute sweep stays as the backup. In the open CRM, `NewEmailNotificationsProvider` also subscribes to `direction=internal` inserts (Realtime): for a participant (`isInternalParticipant`, rules in `src/lib/chatAlerts.js`) it refreshes the chat list, the open thread and the unread badge at once and shows the same pop-up, chime and desktop notification the email alert uses (same per-person desktop toggle), with generic text only (no name, resident or message text); nothing for your own message or the chat you have open.
> **Internal Chat for Administrator Overseers: chat only (added 2027-01-01, no migration).** She has no email inboxes (`/communications` is not on `OVERSEER_ROUTE_ALLOW_LIST`), so her chat is its own page, `/team-chat` (`src/pages/TeamChat.jsx` = `Communications` with `chatOnly`), on her allow-list, a "Chat" menu item with the blue unread count (desktop sidebar and the phone menu; `navHardGate` shows it to `home_overseer` only) . In chat-only mode the page loads no personal, team, workforce or supervisor threads, no folders rail, contacts, drafts, Sent/Starred tabs, email compose or whole-mailbox search, ignores `?tab=`, and filters every thread (deep links included) to chats she takes part in. An old `/communications` link, a chat pop-up or a phone push that points there opens `/team-chat` for her (`Layout.jsx`). The database already decides the same way (`email_thread_visible`: internal threads only for participants; email inboxes need a department scope she does not have). Pop-up, chime and phone push work as for everyone (`calendar__is_seat` includes overseers; she turns phone notifications on in the Calendar's Phone notifications card). Pinned by `overseerTeamChat.test.js`.

> **Chat is its own menu item for everyone (added 2027-01-01, no migration; owner request).** Every seat that sees Communications now has **Chat** as its own item in the left menu, directly under **Emails**, with the blue unread count (desktop sidebar and phone menu), opening the same chat-only page `/team-chat`. The Administrator Overseer keeps her one top-level Chat item (`buildNavGroups` keeps exactly one copy of the item; `/team-chat` sits beside `/communications` in every role list in `permissions.js`, so anyone who can open Emails can open Chat). "Internal Chat" is no longer a folder in the email folder list (`FolderRail`). Old links land on Chat: `/communications?thread=<chat thread>` redirects to `/team-chat?thread=` (`Communications.jsx`), and the chat phone push now opens `/team-chat` (`calendar-push/rules.ts`; the queue row's stored url stays `/communications`, which the database CHECK allows, and the sender rewrites it). The access rules are unchanged: chat-only mode, participants only. Pinned by `overseerTeamChat.test.js`. In the chat box Enter sends on a computer; on a phone or tablet it starts a new line and the Send button sends (`enterSends`, `src/lib/chatV1.js`).

> **Chat page that works like the Teams app (added 2027-01-01, migration `20270105211700`; owner request).** `/team-chat` is now its own screen (`src/pages/TeamChat.jsx` + `src/components/chat/*`, rules and calls in `src/lib/chatTeams.js`) and no longer renders `Communications` (its `chatOnly` mode is left in the code but nothing opens it). On a phone an open chat fills the whole screen with the message box at the bottom (the chat list keeps the CRM bars), also when the browser is set to "Desktop site"; on a computer the chat list sits beside the open chat. New: favorites (star, own list on top), last-message preview per chat, search over people, chats and messages, thumbs-up / heart / laugh / wow / sad / party reactions, Reply with the quoted message, emoji, "+" for photos, camera and files, paste or drop a picture, links that open, and **Activity** (who mentioned you, replied to you or reacted to your message, searchable, with its own red count). Links: `?thread=`, `&msg=`, `?view=activity`. **Names only:** chat screens show a person's name, never an email address. Tables `chat_reaction`, `chat_reply`, `chat_favorite`, `chat_activity_seen`: RLS on, no client grant; read and written only through `chat_react`, `chat_reply_set`, `chat_favorite_set`, `chat_activity_mark_seen`, `chat_thread_extras`, `chat_list_extras`, `chat_activity` (SECURITY DEFINER, real `auth.uid()`, active logins, participants of that chat only; favorites and seen time are the caller's own). On a phone, **Chat** is also a tab in the bottom bar just before More, with the unread count, for everyone who can open Chat (`withChatTab` in `MobileBottomTabBar.jsx`; no other tab was removed). A reaction sends no phone notification. Proof `supabase/tests/chat_teams_style/01_local_pg16_proof.sql`; tests `chatTeams.test.js`, `overseerTeamChat.test.js`.


**Open team inbox is read in full (2026-12-31).** `Communications.jsx` loads the newest 500 threads (supervisors, all inboxes together) or 300 (one department); a quiet inbox such as Placement therefore showed a supervisor only 23 threads while 665 exist. When a team inbox is open, a second query (`comm-threads-dept-full`) pages through every thread of that department (only one the viewer may open), merged before the same `filterThreadsByAccess` check. No access rule changed. The phone bell count was already limited to seats that can open Alerts (PR 2062); lead SLA tasks (PR 1975) are live for both placement agents.
- **Emails linked to a home, and links that open the exact email (2026-12-31).** In the inbox details panel, beside Linked
  Resident / Lead, **Linked Home** (`+ Home`) saves `communication_thread.facility_id` (the column the visit-correction
  emails and the timesheet threads already stamp; no migration). A care home's **Emails** tab (`/care-home?facility_id=..&tab=emails`,
  `ResidentCommunicationsTab facilityId=`) lists every thread with that `facility_id`, through `filterThreadsByAccess`, so
  licensing correspondence shows next to the home. A row, like a resident's Communications row, opens `/communications?thread=<id>`.
  The inbox loads only the newest 300/500 threads, so a deep link to an older thread used to be dropped and land on the plain
  inbox; `Communications.jsx` now fetches that one thread by id (`comm-thread-deeplink`), keeps it in the access-filtered pool and
  switches to Trash / Junk when it lives there. A thread has one home; pinned by `emailHomeLink.test.js`.
  **Linked Lead is saved too** (`communication_thread.lead_id`, migration `20270103110500`, nullable text, partial index); the lead page
  has an **Emails** card listing its threads. Before this the lead link lived only in the open panel and was lost on leaving the email.
- Inbound email: Resend posts to edge function `resend-inbound`, which writes `communication_thread` / `_message` and
  routes by address (`<dept>@inbox.sacseniorcarecrm.com` -> team inbox; personal address -> that user).
- Outbound: `crm-send-messages` (Resend email; declared in `supabase/config.toml` with `verify_jwt = false`, so a merge
  deploys it). When the send names a thread it writes the `communication_message` row and then one
  `communication_attachment` row per attached file (`_shared/outboundAttachments.ts`: bucket-relative `storage_path`,
  the filename the recipient saw), so sent files show on the thread like received ones. A failure writing those rows is
  logged and never fails the send. **Internal staff mail (a send with `bypass_sandbox` or `internal_notification` true) is never delivered to a login that is turned off** (2026-12-31, migration `20270103232400`): `public.inactive_login_emails()` (service role only) lists addresses whose profile is `is_active` not true or whose Auth login is banned and that no active login shares; `crm-send-messages` drops them from to/cc/bcc, and skips the send (`skipped: recipient_inactive`, nothing logged) when no recipient is left. Invoices and other payer/family/vendor sends set neither flag and are untouched. `task-reminder-sweep`, `send-alert-task-emails` and `taskAlertEmails.js` also skip inactive assignees. `send-timesheet-reminders` skips a staff record that is not active (the link stays valid, so a link sent by hand to pay a former worker still works); pay recaps and link issuing are left as they were. **SMS is not connected**: a text is answered `sms_not_enabled` until the
  `SMS_SEND_ENABLED` function secret is `true`; past that, `_shared/smsProvider.ts` is a Telnyx-shaped adapter that
  refuses with `sms_provider_not_configured` when it has no credential.
- **Protected email (Paubox; sending part, 2026-12-31, migration `20270104073500`).** `crm-send-messages` sends an email through
  the Paubox Email API instead of Resend when it must be protected. Rules: `_shared/pauboxMail.ts`, browser twin
  `src/lib/secureEmail.js`. Switch `app_config 'secure_email_mode'`: `off` (also when missing), `test` (protected when somebody
  ticks **Protected**, a box only executives see), `on` (live value since migration `20270104081500`: box for everyone on the office inboxes, and any
  Anthem, CHCA clinic or MasterCare address (`ALWAYS_PROTECTED_DOMAINS`) on To / CC / BCC is always
  protected). A conversation with a message to or from `@secure.sacseniorcarecrm.com` stays protected. The email goes out from the
  same name at `secure.sacseniorcarecrm.com` with Reply-To there, and our own inboxes on To / CC / BCC are swapped for their secure
  address. **It fails closed:** no key (`PAUBOX_API_KEY` function secret), a company inbox (no secure address yet), a file outside our storage or
  over 20 MB in total, or a refusal from Paubox means the email is not sent; it never falls back to Resend. The saved message
  carries `paubox:<tracking id>` in `resend_email_id`. Drafts keep the tick in `communication_draft.is_protected`. An open email that used a secure address shows a **Protected** badge beside its time. Free plan: 100 a day and
  1,000 a month, every recipient counted. Covered: mail sent through `crm-send-messages`, plus the MasterCare emails from `submit-wrap-packet`,
  `mc-referral-send` and `mc-navigator-update` (2027-01-01), which go protected or not at all. Invoices and the other functions that
  call Resend themselves are not covered. All four use `_shared/pauboxSend.ts`.
  **Send log and limit warning (migration `20270104101700`):** every accepted protected email is a row in `protected_email_send` (our own
  send key, which function, how many recipients, tracking id; no address, subject or body). Paubox has no retry key, so this key is what stops
  a retry from emailing twice; a try that got no answer is reported as not confirmed and is not sent again by itself.
  At 80% of the day's or month's limit (`protected_email_limit`, changed by a migration when the plan changes) executives get one
  alert and a phone notification, and another when the limit is reached or Paubox refuses for it. Days and months are counted in UTC, like
  Paubox's. Both tables have no client access at all; only the service role can call `protected_email_begin` / `_finish`.
  Proof: `bash scripts/verify-protected-email-sql.sh`. Receiving: Paubox posts each email
  for a secure address to `paubox-inbound` (signature checked with `PAUBOX_WEBHOOK_SECRET`), which files it in the inbox of the same
  ordinary name and keeps the secure address on the message, so answers stay protected. An email it cannot file is refused so Paubox
  sends it again; the webhook log keeps no subject or body.
- **Signatures follow the From mailbox** (`src/lib/mailboxSignatures.js`, pinned by `mailboxSignatures.test.js`):
  Resident Services (and Alyssa Kerswell's mailbox) sign "Thank you, / Resident Services / (916) 538-6066 Office";
  Billing, Accounting and Desiree Morales's mailbox sign "Thank you, / Accounting Department / (916) 538-6066 Office";
  other departments sign "Thank you," + their display name; LLC mailboxes use `buildLlcSignatureHtml()` (LLC name);
  any other address uses the sender's saved signature. No signature says "Sacramento Senior Care" and none carries
  the old Resident Services cell number (owner rule 2026-10-20; checked live 2026-12-15: no saved signature or draft
  holds it). The MasterCare Outstanding Report email (sent from billing@) signs with the Accounting block too.
- **A general inbox per company (2026-12-29, migration `20261230154500`).** Owner rule (Troy): no two companies may share a name (`office@` everywhere would link the LLCs, as the time report addresses were kept apart), and the time report addresses and inboxes are NOT changed: this is a SECOND inbox per company. `llc_sender.general_local_parts` (empty until set; each company gets its own different name, never shared, and the names are deliberately kept out of the repo because it is public) holds the name; the first entry is the company's general address, `<part>@<domain of its time report address>` (`llcGeneralAddress()` in `src/lib/llcSenders.js`, pinned by `llcGeneralSender.test.js`), so it can never point at another company. `useLlcSenders` adds one extra sender row per company with a general address: `llc_id` = `<llc>:general`, From and Reply-To both the general address, label "<name> - General". Mail to that address is filed by `resend-inbound` (hand-deployed; checked after the time report address, so that routing is untouched) as `department_key 'workforce'`, `department_inbox_id '<llc>:general'`, threaded by subject. Access is the same as the time report inboxes (the workforce class: supervisors, `home_director`, `compliance_manager`, `office_manager`; `threadAccess` strips the suffix). A company's general inbox appears only after its name is set, which is done only once a test email to that address has reached the CRM. Not mirrored in the SQL twin `email_recipient_access()`.
- Who sees which inbox is an application rule (`src/lib/threadAccess.js`, `getAccessibleDepartments`), mirrored in SQL by
  `email_recipient_access()`; the thread tables themselves are open to any signed-in login. CLAUDE.md §8.
- **New-email alerts and the menu badge.** `NewEmailNotificationsProvider` (mounted once in `Layout.jsx`) toasts each
  inbound email the person may see (`src/lib/newEmailAlerts.js`, per-inbox checkboxes on the Emails page, workforce off by
  default). The Communications menu group and its Emails item carry a red count (`CommunicationsNavBadge`, added
  2026-12-16): threads with an inbound email since this person last opened Emails (kept in the browser,
  `comms-emails-last-seen:<user>`) that they have not opened since, summed over the inboxes they left ticked, capped at
  "99+". The count comes from `communication_new_email_counts(p_since)` (SECURITY INVOKER, read only, same visibility
  rule as `email_recipient_suggestions()`, own read state, window clamped to 14 days, no anon). Hidden on the Emails
  page, while "view as" is on, and for any seat the Emails route refuses; refreshed every minute and on each alert.
- **Emails screen readability (2026-12-22, screens only, no database change).** Rules live in `src/lib/emailTimes.js`
  (pinned by `emailTimes.test.js`). Every thread row and every message card shows date AND time in Pacific ("Today, 9:41
  AM", "Dec 10, 9:41 AM"; hover for the weekday and year). The list search matches name, subject, preview, the sender
  address and the date text ("dec 22", "12/22"), so a code email with no resident name can be found by sender or day.
  The right-hand Details panel (links and contacts) remembers open/closed per browser (`comms_contact_panel_open_v1`,
  `usePersistedBoolean`); the folder rail already collapsed. **"Emails around this one"** (`RelatedEmails.jsx`, under the
  thread header on email threads): other threads within 2 hours (or a day on click), same sender first, one click to open.
  It is built only from the threads already loaded for that person, so it never reveals a thread they may not open. No
  table, policy or function was touched; the 2026-12-22 email-table gate is unchanged.
- IVR (Telnyx voice): only the configuration screens are in the repo. There is no `telnyxVoiceWebhook` or call-recording
  edge function in the repo or on live, so CLAUDE.md §9's endpoints describe the retired Base44 setup.

### 6.8 Help & Support tickets and the AI developer
0. **Who can read a ticket (since 2026-12-22):** the person who filed it, its assignee, executives, Operations Manager, IT and the existing support admins (`can_manage_support_tickets()`); messages and attachments follow the ticket (`can_see_support_ticket()`). Edge functions use the service role and are unaffected.
1. Staff file a ticket on `/support` or through the assistant bubble (`ai-help-assistant`). `support_ticket` gets a
   number (`TKT-NNNNN`) by trigger; replies are `ticket_message`. `ai-triage-ticket` writes the legacy `ai_diagnosis`.
2. **Assess:** cron `ai-dev-assess-tickets` (every 10 min) calls edge function `ai-dev-assess`, which picks eligible
   tickets (`ai_dev_assess_candidates()`), redacts them (resident names become initials, then a fail-closed privacy
   scan), and opens a GitHub issue through `ai-dev-github` (the CRM's GitHub App). Both functions are declared in
   `supabase/config.toml` (ai-dev-assess since 2026-12-14), so a merge deploys the brief they bundle
   (`_shared/githubHandoff.ts`).
   **Live data rides along:** the agent has no database connection, so `ai_dev_assess_prepare` attaches a
   `LIVE CRM DATA` block from `ai_dev_ticket_live_facts(ticket)`: for the residents the ticket names
   (`support_ticket.resident_id`, else a first + last name match in subject/description) their status, move-in,
   assignments, every billing profile with its billing fields and payer rules, every invoice (voided and hand-made
   included, "made by a person / the system") and the last 10 `billing_audit_log` notes. Labels only (R1, R1P1,
   invoice numbers), never uuids, names or contact fields. The agent must reason from it and never ask the reporter
   what a record holds; questions are only for intent, what was seen, or the wanted outcome.
3. The GitHub issue starts the Claude Code scheduled task running the `crm-engineer` agent (`.claude/agents/`,
   `.claude/skills/crm-assignment/`). An `assess` run answers a structured assessment; an `implement` run writes code and
   opens a draft PR on a `claude/` branch with `care-hub-ref:` in the body.
4. `github-engineering-webhook` records issue comments, labels and PR events into `ai_developer_message` /
   `ai_developer_github_link`; `ai-dev-supervisor` (every 5 min) and `ai_dev_recover_stalled_runs` (every 15 min) keep
   runs moving; `ai_dev_ask_reporters_sweep` (every 10 min) sends the agent's questions to the reporter.
5. Assessments that ask for a code change, are not protected and have no open questions become implement candidates
   (`ai_dev_implement_candidates()`). The release gate (`scripts/agent/lib/releasePolicy.mjs`) decides whether a PR may
   be released automatically; billing objects and destructive migrations are always held.
6. When the PR merges, a trigger closes the ticket and sends the reporter one "fixed and live" reply.
- **Sidebar badges on Help & Support.** Blue (admin) = `get_admin_unread_support_count()`: tickets assigned to the
  viewer (or unassigned, for the `support_default_admin_id` admin) with a reporter message newer than their
  `ticket_seen.last_seen_at`, counting a resolved / closed ticket only when that message came after it was resolved
  (a reply does not reopen a ticket). Opening a ticket (`mark_ticket_seen`) clears it. The reporter badge
  (`SupportNotificationsProvider`) counts the viewer's own tickets with an unseen staff / system reply, never an archived ticket (the My Tickets list hides those, so counting them left a badge with nothing behind it; fixed 2026-12-17).
- **Manage Queue** (`/support?tab=queue`, admins only, `ManageQueue.jsx`) opens showing only tickets that still need
  work: Open, In Progress, Waiting on reporter, Escalated. Resolved and Closed start unchecked in the status filter
  (owner decision 2026-12-16); tick them, or "All", to see finished tickets. Archived tickets have their own view.
- Detail: `docs/agent/README.md`, `TICKET_ASSESSMENT.md`, `AUTO_IMPLEMENT.md`, `ACTIVITY_AND_FOLLOWUPS.md`,
  CLAUDE.md "AI Developer" sections.

#### 6.8a The in-app AI assistant ("Ask AI", `ai-help-assistant`)

Added 2026-12-22 (the live function had been a temporary 503 shut-off stub since 2026-11-27, so every question ended in "I hit a snag").

- **Where:** the Ask AI panel (`src/components/assistant/AssistantContext.jsx`) calls edge function `ai-help-assistant`. It is declared in
  `supabase/config.toml` (`verify_jwt = true`), so a merge deploys it. It still refuses any caller that is not an active staff login (401 / 403).
- **What it knows:** step-by-step how-tos (`docs/assistant/HOW_TO_GUIDES.md`), this map (§4, 5, 6, 8) and the screen list, compiled into
  `supabase/functions/_shared/helpKnowledge.generated.ts` by `src/lib/__tests__/helpAssistantKnowledge.test.js`. **The generated file is checked
  in and a test fails when it is stale:** after changing a nav list, `ROLE_PERMISSIONS`, `canAccess`, this map or the how-to file, run
  `UPDATE_HELP_KNOWLEDGE=1 npx vitest run src/lib/__tests__/helpAssistantKnowledge.test.js`. The file is written one entry per line and one source line per line of each guide (2026-12-30), so two pull requests that change different parts of this map merge without a conflict in it; if one still conflicts, take either side and regenerate. It also searches Team Hub articles (`kb_article`) and
  `security_policy` live, **through the caller's own client**, so those tables' row security decides what comes back.
- **Role limits are enforced on the server.** The caller's role is read from `functional_assignment` (exactly one row; none, several or an unknown role =
  only the screens every login has; a platform admin with no row = the administrator set). The screens a role can open are the app's own `canAccess()`
  run for every role at build time. Each guide carries the screen needed to be told it; a guide the role cannot open is never returned, and a question
  whose best answer sits behind such a screen gets exactly "You do not have access to this data at this time." Additional roles and tab grants are
  ignored (conservative). `open_page` only opens catalogued routes the role can open, and the app's route guard re-checks on arrival.
- **Never names the owner:** replies are post-processed ("Troy" becomes "Leadership"), and the prompt says to say "Leadership" or "the system".
- **Resident / billing tools are unchanged** (billing only when `can_read_billing_data()`; home-limited seats see only their own homes; IT seat none).
- **Model:** default in the function, overridable with `app_config` key `ai_assistant_model` (no deploy). Needs the `ANTHROPIC_API_KEY` function secret.
- **Actions (2026-12-30, first one: add to my calendar).** Tool `propose_calendar_event` saves nothing: it asks the database (as the caller) `calendar_invitable()` (refuses a role with no calendar, 42501), matches any coworker names (more than one match = the assistant must ask), converts the Pacific date and times (`supabase/functions/_shared/askAiActions.ts`, pure, tested in `askAiActions.test.js`) and returns a **proposal** that the Ask AI panel shows as a card with Confirm and Cancel. **The write happens in the browser on Confirm** (`src/lib/askAiActionsApi.js`), as the signed-in person, through `calendar_entry_save()` (the screen's own save path, so role and home rules are the database's) and then one `audit_log` row (`source = 'ask_ai'`) through `ai_assistant_audit()` (migration `20261231013100`; whitelisted actions only). The assistant's prompt says only the person's own typed request may start an action; text from guides, notes or records never does. Invitees get the normal calendar request task. The panel has a microphone button where the browser supports speech input (phone keyboard dictation also works). Billing, payments, payouts, collections, medications, resident status, deletes, email and user access are not actions.
- **Actions: resident appointment (2026-12-30).** Tool `propose_resident_appointment` finds the resident with the same scope rules as `find_resident` (a home-limited seat sees only its homes; two matches = the assistant asks, showing home and status), reads the PCP from the resident and the `transport_driver` list, and builds a card with `_shared/askAiAppointments.ts` (pure). It saves nothing. On Confirm the browser (`src/lib/askAiAppointmentRun.js`) builds the SAME row the PCP & Transportation tab builds for an our-driver or family ride (`rideFormError`, `buildRidePayload`) and saves it with `ResidentTransportation.create` as the signed-in person, so the existing triggers make the overseer's day-before / day-after tasks when `appointment_tasks_enabled` is on, and RLS decides who may. A driver not on the list (Lyft) goes in as the write-in "Other" driver. **It never charges a resident**: the card is always "Charge the resident: No"; a charge request or a Modivcare ride opens the tab's form instead. Audit action `resident_appointment_add` (migration `20261231030000`).
- **Actions: resident compliance date (2026-12-30).** Tool `propose_resident_compliance_date` (same resident scope rules; two matches = asks) reads the resident's newest `lic602_record` / `lic603_record` / `lic625_record` and builds a side-by-side card with `_shared/askAiCompliance.ts` (pure). It saves nothing. On Confirm the browser (`src/lib/askAiComplianceRun.js`) does what the Compliance tab's Update Date does: sets `expiration_date` and the status (`expired` / `expiring_soon` / `active`) on the newest record, or adds the first; it refuses if the date on file changed since the card. It never attaches the scanned form (the card says so; Renew + Upload is where it goes). TB test and LIC 603A are not covered. RLS decides who may write. Audit action `resident_compliance_date` (migration `20261231031500`).
- **Actions: own tasks (2026-12-30).** Tool `propose_task_action` (kind add / note / done / extension) builds cards with `_shared/askAiTasks.ts` (pure). Only the caller's OWN plain tasks: `task_type` null or `task`, `source` manual, assigned to them, open (`pending` / `rework`), no approval fields, no source entity (`isPlainOwnTask`). So approvals, payments, payouts, collections, licensing, legal, recurring and system tasks never go through chat. On Confirm the browser (`src/lib/askAiTaskRun.js`) re-reads the live row and does what the Tasks page does as the signed-in person: add = `Task.create` (assignee and assigner = self, no reviewer) + assigned alert + created event; note = `postTaskComment`; done = the page's self-close writes (refused if another person is the reviewer, which needs the page's submit); extension = `task_extension_submit` (Administrator Overseers only; the database decides applied-now vs needs approval). Audit actions `task_add_self`, `task_add_note`, `task_mark_done`, `task_extension` (migration `20261231040000`).
- **Actions: move / cancel own calendar event (2026-12-30).** Tool `propose_calendar_change` (kind move / cancel) builds cards with `_shared/askAiCalendarChange.ts`. The server reads `calendar_entry` with the service client but only rows the caller created, not cancelled, no resident or home, and no other person on `calendar_entry_person` (`isPlainOwnEntry`). On Confirm the browser runs `calendarEntryCancel` or `calendarEntrySave` (with the entry id, everything but the time kept) as the signed-in person, so the calendar functions' own checks apply. Audit actions `calendar_event_cancel`, `calendar_event_move` (migration `20261231050000`).
- **Cost: model, caching, usage log (2026-12-30).** Ask AI runs on Sonnet 5.6 by default (`DEFAULT_MODEL` in `ai-help-assistant`; $2 in / $10 out per million tokens, was $3 / $15). Switch back without a deploy: `app_config` key `ai_assistant_model` = `claude-sonnet-4-6`. Version 5 models think before answering (billed as output) and 5.6 cannot turn that off, so the request sends `output_config: {effort: "low"}` for them and retries once without it if the model answers 400 about it. The big instruction block is a cached system block; the clock line follows it. `ask_ai_usage` (migration `20261231020000`; RLS on, no client grant, written by the function with the service role) holds one row per question: user, model, turns, token counts, estimated cost, whether an action card was proposed. **No question or answer text.** `ask_ai_usage_summary(days)` (executive_director / app_manager only) gives cost per Pacific day; price table in `_shared/askAiUsage.ts`.

### 6.9 Care operations (overseer portal and care records)
- Administrator Overseers work their homes in the overseer portal: weekly walkthroughs (`walkthrough*`, photo rules),
  MAR checks, scorecards, the Today tab ranking, staff tab, reports. Their homes come from `overseer__my_homes()`; every
  restrictive policy asks `overseer_lock_applies()`. Many features ship behind `overseer_rule` switches that are off.
- **Home info and hold history (2026-12-16).** An overseer edits the Overview of her own homes (care_home admin staff / address / notes / region,
  facility phone / `facility_email`); name and licence number stay read only. Enforced in the database by per-command restrictive policies and a
  column guard (`overseer_home_info_column_guard`, migration `20261216224500`); insert and delete stay refused. Overview saves the real
  `facility.phone` column (it used to write a non-existent `facility_phone`). **Hold History is its own resident tab** (staff page and overseer
  page), no longer a Billing sub-tab; hers is read only (`HoldHistory readOnly`), and she still changes a hold with Update Hold / Mark Returned. Since 2026-12-31 a returned hold also shows **Add discharge document** (staff and overseer pages): it appends files to `discharge_document_urls`, never replaces or removes one, and each file shows when it was added (read from the upload's file name); the first file, the pending flag, alerts and return email are untouched (`src/lib/holdDischargeDocs.js`).
  Assignment History was already on her resident page. Proof: `bash scripts/verify-overseer-home-info-sql.sh`.
- **Discharge: one pop-up, one database door, same rules for everyone (draft, pending owner OK; migrations `20270103194100`, `20270103194200`, `20270103194300`; owner decisions 2026-12-31).** The staff resident page (Discharge button, gated by `canTransferOrDischargeResident`) and the overseer's resident page (her Discharge button: active, placed resident in one of her homes today or a home she covers today; the 7-day grace home does not count) open the SAME pop-up, `src/components/residents/DischargeDialog.jsx` (overseer mode = `isOverseer`). Rules (screen copy in `src/lib/dischargeTypes.js`, `DISCHARGE_REASONS` / `dischargeBlocker`): pick a reason (hospital, higher level of care, moved to another facility, moved home with family, self-discharge, self-discharge left without signing, passed away, other); a note is required (5+ characters); the date cannot be in the future or before the placement started; **self-discharge needs the signed move-out form first** (pick one on file for this stay or upload it; saved as a `move_out_form` resident document; the server checks it is this resident's, that type, has a file and was filed on or after the placement start); **left without signing** needs a 20+ character note, is saved as `self_discharge` with "Left without signing the move-out form." in front of the note, and sends no office alert. Overseer only: the date may be at most 31 days back. It calls `discharge_resident_with_rules(resident, date, type, reason, move_out_document_id)` (SECURITY DEFINER; overseer for her current/cover homes, or an office seat passing `can_change_resident_records()` or an active platform admin; everyone else 42501), which runs the unchanged `discharge_resident()` with bill-through = the discharge date (stops monthly billing, final invoice through the discharge day for program payers, frees the bed, ends the assignment, closes holds, accounting's "Verify final billing" task via trigger) and then **writes the billing log (`billing_audit_log`) in the same transaction** (one Resident "discharged" row, one row per billing profile ended, one per final invoice made; attributed with `effective_actor_uuid`; a log failure only raises a WARNING). `discharge_resident()` itself is no longer executable by `PUBLIC` / `anon` / `authenticated` (only the service role and the wrapper's owner), so the wrapper is the only signed-in door. The screens no longer call `discharge_resident()` directly and no longer write the discharge billing log themselves (`logDischargeAudit` is unused). The resident Edit form never discharges: Discharged / Deceased are not offered on an existing resident (only when typing in a NEW past resident), and the save refuses a discharge with "use the Discharge button". After a staff discharge the page still offers to stop an active bed-lease payout rate. Side effect: a Home Director discharging from the staff page used to leave billing profiles active (row security refused the update); through the definer door the discharge completes. The overseer still gets no other billing access and `TRANSFER_DISCHARGE_BLOCKED_ROLES` is unchanged. **On every discharge (overseer or office)** trigger `trg_discharge_fyi_notify` sends an FYI in-app alert (`resident_discharged_fyi`, not a task, not promotable, no email) to every active login whose PRIMARY role is `placement_agent`, and (since `20270103211800`, owner rule) a **task** instead of an alert to every active primary `resident_services_coordinator`: `resident_moved_out`, "Resident moved out: <name> (<date>)", reviewer = assignee so Mark done closes it, due the discharge date or today, one per resident, date and person (backups only when a role has no active primary; excluded logins skipped). Since `20270103212300` / `20270103212400` it also goes to anyone holding Resident Services in full as a dual role (`functional_dual_role`, e.g. Julie Vunimatana), and it is shared: each person gets a copy and the first Mark done closes the others (`trg_task_close_moved_out_siblings`, note "Closed automatically - done by <name>"). The alerts carry no `resident_id` (so the discharge does not auto-resolve them), no dollar amount and no health detail; Placement's adds the open beds at that home and across all main homes, by the Vacancy Tracker rule. The accounting task text now starts "Must collect any past due balance within 7 days"; its due date is unchanged (discharge date, or today if later, + 3 days). Its in-app alert to the accountant no longer carries `resident_id`, because the discharge used to close it at once (all 43 on live were closed as `auto_discharge`). Proof: `bash supabase/tests/overseer_discharge/run.sh` and `bash supabase/tests/move_out_routing/run.sh`; `dischargeWithRules.test.js` pins the screen rules to the function; `dischargeFyiAndTaskWording.test.js` pins the task function to the live body plus the two added lines.
- **Schedule board: current and last pay period (owner decision 2026-12-18).** The overseer's view-only board (`/scheduling`, `readOnly`) shows the Current period / Last period toggle and nothing else to move dates (no arrows, no day/week/month). `Scheduling.jsx` reads any anchor she sets as today minus 14 days, so she can never go further back or forward. Rows come from `schedule_assignment_overseer` (her homes, no date limit). Caregiver names come from `staff_directory`, whose overseer rule 3 (on a shift at her home) now covers the current AND last pay period (migration `20261218134500`, rollback in `supabase/rollbacks/`, local proof `supabase/tests/overseer_staff_directory_last_period/`).
- **Walkthrough sections (owner decision 2026-12-17, starts Mon Dec 21).** The walkthrough is a stack of tap-to-open bars, one per part of the home (Exterior Front, Mandatory Compliance Postings & Sign-in sheet, Kitchen and Dining Room, Hallway(s), Living Room(s) with an add-a-second button, Bedroom 1..N, Bathroom(s), Laundry, Garage, Rear and Side Exterior, Toxins/Chemicals/Hygiene/Medications locked, Staff Room, then the old Forms, Resident Care and Resident Check). Bars start closed, can be done in any order, and turn green when every item is answered (`barState`, `src/lib/walkthroughSections.js`). The sections are `walkthrough_item.section` values (migration `20261217071000_walkthrough_sections_redesign.sql`; the old Physical Plant items were re-sectioned by code, P21, P35 and P36 switched off). **Bedroom N bars follow the home's own room list**: `room` rows of type private / shared_male / shared_female, status not inactive (the same rooms the Vacancy Tracker uses), max 10; an unreadable list or a practice walkthrough gets 4. Living Room 2 shows only after she adds it. Migration `20261217071500_walkthrough_week_dec14_reset.sql` removed the ten walkthroughs of the week of Dec 14 (with their answers, 63 repair tasks, urgent/repair rows) and set `walkthrough_late_start_week` to 2026-12-21.
- **Phone layout: section map (2026-12-18, owner chose "Option B").** On the overseer's own walkthrough screen the bars are replaced by a numbered section map (navy header with "done / N" and a segment bar; each row shows its state and a problem count; Continue opens the first unfinished section; Finish goes to check-out). One section is open at a time with "All sections" / "Next". On a phone the bottom bar slides away while she scrolls and comes back when she stops. Numbers stay fixed per section and nothing tells her what order to work in. Resident Check, Resident Care and the resident form rows are grouped **per resident** (names from who lives there today, collapsed until tapped): "All met", or tick only what needs work (a bottom sheet asks Needs attention / Not met / N/A, who fixes it, unsafe); one notes box and one "Add photos" per resident (written to every row of that resident in the section); "Not here today? Mark the rest N/A". Showers, meals, activities and clothing stay whole-home items. An unticked "Everything else is met" box flashes once when she presses Next. Unticking a ticked item saves Met (never blank, so an older server answer cannot survive). The employee file (F02) and bathroom (P21B) rows are never filled with resident names. Saving, submit rules and the database are unchanged; leadership and tests still see the older bar layout (`sectionsStartOpen`). Rules: `src/lib/walkthroughResidents.js`; screens: `src/components/overseer/walkthroughMap/`. Wording (migration `20261218145500`): C13, C06, SR01 and F02 say "caregiver" instead of "staff", the Staff Room section is "Caregiver Room" (key `staff_room` unchanged) and the toxins title uses "&".
- **End of a walkthrough: who fixes it, caregiver list, print (2026-12-18, migration `20261218153500`).** After the departure photo a walkthrough with any Needs attention / Not met answer goes to a **Summary**: each finding with a chip Caregiver / I'll fix it / Leadership (cleaning, resident care and safety start on Caregiver; a repair follows the route she picked while walking; anything else starts on I'll fix it). Then the **caregiver list**: the whole list is due the next Thursday unless she changes it (Tomorrow / Wed / Thu / Fri / pick a date), each line can have its own date, and she can add up to 30 lines of her own. Then Review and Submit. Submit first calls `walkthrough_set_fix_plan(walkthrough, plan, extras)` (owner only, draft only; stores `walkthrough_answer.fix_by` / `fix_due`, keeps `maintenance_route` in step, stores her own lines in `walkthrough.caregiver_extras`; due dates today to +60), then `walkthrough_submit`, which now routes by `fix_by`: Caregiver -> a task for her titled "Caregivers: ..." due that line's date (she checks it was done); I'll fix it -> her task (her date if she picked one, else the usual Thursday); Leadership -> a repair goes to the repair owner as before (with its repair-review row), any other item to the first active Home Director (else the first Executive Director, else her). Each own line becomes a "Caregivers: ..." task too. A walkthrough submitted without a plan (older screen) routes exactly as before. The done screen shows the printable caregiver list grouped by due date, soonest first, with no overseer name. Rules: `src/lib/walkthroughWrap.js`; screens: `src/components/overseer/walkthroughWrap/`; proof `supabase/tests/walkthrough_fix_plan/`. Not built yet (held until after the first live week): showing last week's caregiver list at the start of the next walkthrough.
- **Who gets walkthrough tasks, LIC 602 / 603A / 625, guided visit (2026-12-18, migration `20261218163500`; replaces the routing above).** The Summary offers **Caregiver / I'll fix it** on every finding, and **Leadership only on a repair** (category `maintenance`; `choicesFor` in `walkthroughWrap.js`). A repair sent to Leadership (Summary chip, or the item's "Forward to leadership") goes to the Maintenance Primary (`overseer__repair_owner()`, today the primary active `maintenance_group_member`) with its `overseer_repair_state` row, so it shows on the home's Maintenance tab where the overseer follows his updates and messages him (`home_task_post_message`). Every other task, Caregiver included, goes to the overseer: a caregiver task says the caregivers do it and she is responsible. **The Home Director never gets a walkthrough task** (`walkthrough__leadership_owner()` is no longer called; an old draft's Leadership on a non-repair is read as I'll fix it). A repair with no pick is still refused at submit. **602 / 603A / 625:** the row shows the CRM date (`lic602_record` / `lic603_record` / `lic625_record`, newest record per resident, `src/lib/walkthroughFormDates.js`); a form the CRM shows as expired starts marked Out of date; the task says to renew it in the resident's Compliance tab (Renew + Upload asks for the new expiration date) and is due the first Thursday at least 14 days after the walkthrough (Thursday 2 weeks after a Monday) unless she picked a date; she can move it one more week herself with the free extension (`task_extension_submit` takes `walkthrough_item`). **The guided visit** (`GuidedVisit.jsx`, what overseers see while `page_open.visit_guide` is on) now uses the same section map, Summary, caregiver list and Print as `WalkthroughForm` (shared hooks `useHomeWalkthroughItems`, `useWalkthroughWrap`); the map's Finish moves to the next step (or back to check-out). Proof `supabase/tests/walkthrough_lic_forms_renew/` (local PG16).
- **A started walkthrough opens on any phone (2026-12-22, front end only).** The answers live in `walkthrough_answer`; the copy on the phone is only a draft. When the phone has no copy (another phone, a cleared browser), the guided visit asks `overseer_today(home)` and, if that home has a draft this week, opens it by itself (no visit plan pop-up) and loads the saved answers from `walkthrough_get` under any on the phone (`withServerAnswers` in `walkthroughAnswers.js`, `loadServerAnswers` in `useWalkthroughAnswers`; the plain `WalkthroughForm` loads them too). Before this, "Finish it" on a visit with a recorded departure opened as a new visit with nothing answered (Home #28, Dec 22).
- **Visit plan pop-up, 2-hour cap, Practice Home for all overseers (2026-12-18, migration `20261218171500`).** The guided visit no longer has five "Next step" screens: "Start visit" opens a visit plan pop-up (allowed time plus the five parts with guide minutes) before the clock, then she goes straight to the section map and its Finish goes to check-out; no step time is stored (`docs/GUIDED_VISIT.md`). The allowed time counts at least 3 homes (`walkthrough_visit__create`, `visit_get`'s practice branch, `allowedMinutes`): four homes 90 minutes, three or fewer 120, never more (the test login with one home had 360). Every active `home_overseer` got an `overseer_practice_access` row, so Practice Home shows on her phone. Proof `supabase/tests/visit_two_hour_cap/` (local PG16).
- **Walkthrough test fixes (2026-12-18, migration `20261218180500`).** Every active maintenance item has `photo_requirement = 'required_if_problem'` (photo only on Needs attention / Not met; owner rule). The reason code `staff_shortage` now reads "Caregiver shortage" on screen (`OVER_REASON_LABELS`) and in `overseer_accountability_report` / `overseer_my_reports` (code unchanged). Pause / stop: any number of pauses, 60 minutes excused in total; one stop per walkthrough. The pause / stop panel names why its button is grey. `PullToRefresh` has no transform at rest: a transform made the fixed walkthrough bottom bar on the phone's Home tab scroll away with the page.
- **Walkthrough screen fixes from overseer feedback (2026-12-22, front end only).** Next / tapping a section opens it at its header (`SectionView` scrolls its top into view when the section changes). Item photos (question cards, the Needs attention / Not met sheet, per-resident "Add photos", the bar layout row) offer **Upload saved photo** beside the camera button, a file picker with no `capture` so the phone or iPad can choose from its library (`PhotoCapture` `allowUpload`); arrival, departure, pause and resume proof photos stay camera-only. The Needs attention / Not met sheet (`TickSheet`) is drawn on `document.body` above the phone tab bar, scrolls inside itself, keeps Done in a sticky footer, and closes from the dark area, an X button or Escape (before, the tab bar covered its lower part and nothing outside it closed it).
- **Forms: one item per form, Missing / Out of date / Worn / N/A (2026-12-18, migration `20261218160500`).** The old one-question items F01 (resident files) and F02 (employee files) are switched off (kept, `active = false`) and replaced by one per-person item per form: residents' files `F01-604A, F01-601, F01-602, F01-603A, F01-625, F01-605A, F01-627C, F01-613C, F01-621, F01-9158, F01-406, F01-PUB325` and caregivers' files `F02-ID, F02-501, F02-CPR, F02-503, F02-TB, F02-9163, F02-9182, F02-508, F02-SOC341A, F02-9052, F02-40HR, F02-W4, F02-308` (category `files`). The phone groups them as **Resident files** (names from the CRM, like Resident Check) and **Caregiver files** (everyone on shift at the home today, from `schedule_assignment_overseer`, plus 2 more of the home's active caregivers from `staff_directory`, picked at random but fixed per walkthrough; names are "First L."; she can add more). F04 / F05 / F06 stay whole-home under "Other paperwork". Ticking a form offers Missing / Out of date (saved Not met) / Worn (saved Needs attention) / N/A, and the choice is stored in the new `walkthrough_answer.form_issue` (CHECK `missing`, `out_of_date`, `worn`; `walkthrough_save_answers` keeps it only on a `files` item answered Needs attention or Not met, and clears it on any other save). `walkthrough_get` returns it; `walkthrough_submit` titles the task "Resident file: LIC 602 (Out of date)" / "Caregiver file: CPR (Missing)", and the Summary and printout use the same words. Scorecards are unaffected (no scorecard source maps F01 / F02). Rules: `src/lib/walkthroughResidents.js` (`FORM_CHOICES`, `caregiverFileNames`), read `src/lib/caregiverFileApi.js`; proof `supabase/tests/walkthrough_forms_choices/`.
- **Hint button (2026-12-17).** Every walkthrough item that has hint text shows a separate "Hint" button beside Met / Needs attention / Not met, whatever the answer; it opens and closes the hint. The hint still opens by itself on a problem answer. `WalkthroughItemRow.jsx`.
- **Ask for more time (since 2026-12-16 also on walkthrough and MAR-check tasks).** An overseer cannot edit her own task's due date. On any ordinary task, or a task made from a walkthrough (`walkthrough_item`) or MAR check (`mar_check_item`), she gets ONE free extension (a date up to 7 days later, applied at once, heads-up alerts to Team Lead / Home Director / Operations); every later request, or a date more than 7 days out, creates an approval task that the approvers decide on the Tasks page ("Requests for more time"). Recurring, past-due-report, make-up and approval tasks stay fixed. `task_extension_submit()` / `task_extension_decide()`, `docs/OVERSEER_TASK_EXTENSIONS.md`.
- **Scan with phone (2026-12-31, no database change).** The upload boxes on the resident Compliance tab (LIC 602 / 603A / 625 Renew + Upload, TB test) and the Documents tab Add Document dialog have a "Scan with phone" button (`src/components/scan/ScanDocumentButton.jsx`, rules `src/lib/scanToPdf.js`): one camera photo per page, pages can be removed, then one PDF (letter, shrunk to 1800 px, JPEG) is built in the browser with jsPDF and put in the same file state the plain file box fills, so saving, document type, PIN lock and renewal dates work exactly as before. Nothing is uploaded by the button and no outside service sees the pages. Not yet wired: other upload boxes, and medication bottle / med list scanning (its own thread).
- **Combined admission packet upload (2026-12-31, no database change).** The resident Compliance tab's Admission Packet card (`AdmissionPacketSection.jsx`) shows "Were these all combined into one PDF?" with an Upload combined PDF button while any of the five checklist forms is missing. The PDF is stored once; each form type still missing gets its own `resident_document` row (name prefixed `Combined packet:`) pointing at that same file, so all five rows turn green and open it. Types already on file are untouched, and an unresolved packet is marked signed (`admission_packet_resolved_by` "signed — combined packet on file"). The green "Signed (on file)" badge comes only from `resident.admission_packet_resolved_at`, set by "Mark admission packet signed" (needs only the 604A) or "No record on file"; it does not check the other four rows.
- **Compliance Docs tab (2026-12-17).** The care-home page has a "Compliance Docs" tab (every role that sees the page; the overseer sees it for her own homes only, once resident pages are open, through the existing `*_overseer_home_lock` policies) listing, for the residents living in that home, each expired or soon-to-expire (30 days) LIC 602 / 603 / 625 **and TB test** (2026-12-23), with counts and a link to the resident's Compliance tab. Reads `lic602_record` / `lic603_record` / `lic625_record` / `tb_test_record` (latest record per resident; TB newest by test date); rules in `src/lib/complianceDocsSummary.js`. A resident with no TB test on file is not counted or flagged (most have none yet); LIC forms still count "none on file". The tab shows only the TB test date and status, never the result.
- **LIC 602 / 603 / 625 reminder routing and escalation (2026-12-23, migration `20261224000500`, owner rule 2026-12-22: same as the TB reminders).** The reminders are still raised, updated and auto-resolved by `sync_compliance_system_alerts()` (30-day window, context keys `lic602_expiry_<resident>` / `lic603_expiry_` / `lic625_expiry_`). A new step `sync_lic_alert_routing()` runs right after it inside `refresh_compliance_alerts()` (own exception block): each open reminder is assigned to the one Administrator Overseer of the resident's home (`appointment_task_home()` / `appointment_task_overseer()`), otherwise it stays with the `resident_services_coordinator` role (also when the home has none or two overseers); a reminder open 7 days raises a `lic_form_escalated` alert (key `lic602_escalated_<resident>` etc.) to the `compliance_manager` role (Team Leads), closed with the reminder. Alert Center only, no task, no email. **No day-one flood:** 273 reminders were open when this shipped (about 270 older than a week, 122 in an overseer's home), so at most 10 reminders per overseer move to her per daily run (oldest first, the rest wait with the RSC role), at most 20 escalations are raised per run, and the 7 days count from the later of the reminder's creation and 2026-12-23, so no escalation appears before 2026-12-30. Live rolled-back dry run: first run routed 40 (10 per overseer), later runs 30 more each, 20 escalations a run.
- **The overseer gets those reminders as ONE task per home (2026-12-29, migration `20261229201700`).** Overseers have no Alert Center (no `/alerts` route, bell hidden), so the routed reminders above never reached her. `generate_overseer_form_renewal_tasks(p_dry_run default true, p_date)` runs every morning as the last guarded step of `refresh_compliance_alerts()`: for each active, non-excluded overseer and each of her duty homes where she is the ONLY overseer, it lists every open `lic602/603/625_expiry_*` and `tb_test*` reminder for a resident placed in that home (one line per resident and form, with the record's expiration date) and keeps one open `overseer_form_renewals` task, "Resident forms to renew - Home #N" (due 5 work days, reviewer = assignee so Mark done closes it). A line is left out while the home has an open `walkthrough_item` task for the same form and resident ("Resident file: LIC 602 (...)" + "For: <name>"), so nobody gets two tasks for one form. The description is rewritten each morning; the task closes itself (approved, `task_event` `auto_closed`) when the list is empty; after Mark done with forms still listed, the next one comes the following week (md5 key per week, home, overseer; unique index `uq_task_overseer_form_renewals_once`). The alerts, their routing and the Team Lead escalation are unchanged. Writes `task` / `task_event` only, no alert or email from here. First run measured on live 2026-12-29: 9 tasks (60 lines), 66 of 126 reminders already on walkthrough tasks. Proof `bash scripts/verify-overseer-form-renewal-tasks-sql.sh` (local PG16, stubs); rollback in `supabase/rollbacks/`. **Type fix (migration `20261229203100`):** the first version stopped on `uuid = text` (`system_alert.source_entity_id` is text), so no task was made on 2026-12-29; the expiration lookups now compare `x.id::text`, the proof fixture uses text like live, and the fix's own first run makes the tasks (rolled-back live run: 9 tasks, 58 lines).
- **Health flag colors (2026-12-23).** Flag colors are not stored in the database; `STANDARD_HEALTH_FLAGS` in `src/lib/healthFlags.js` maps each exact flag name to a Tailwind color, used by the resident Health Flags section and the Occupancy bed cards. Every catalog flag now has its own distinct color (a test fails if two share one). A flag created later with a new name shows gray until it is added to that list.
- **Repositioning every 2 hours, BEDRIDDEN / PRESSURE WOUND flags, lead rate check (2026-12-30, migration `20261230194700`, rollback in `supabase/rollbacks/`, local proof `bash supabase/tests/resident_reposition_orders/run_local.sh`).** New catalog health flags **BEDRIDDEN** and **PRESSURE WOUND**. Adding either one to a resident (trigger `trg_resident_health_flag_care_order` on `resident_health_flag`, AFTER INSERT/DELETE, wrapped so a fault never stops the flag save) starts ONE active care order `resident_care_order` kind `reposition_q2h` (unique per resident; a second flag adds nothing). It is **not** a `medication` row, so the med-list compare, MAR check and printed medication lists are unchanged; the MAR tab (desktop and phone) shows it in the **Repositioning** card (`RepositioningCard`, rules `src/lib/careOrders.js`) with the 12 turn times, recorded on the paper MAR. **HOSPICE alone is a question, not automatic:** it opens a `resident_care_review` (`hospice_reposition`) and a `care_order_review` task to the home's one Administrator Overseer (else the RSC), answered Yes (starts the order) / No on the card. **Removing the flag never ends the line:** it opens a `flag_removed` review and task; a person ends it on the card with a required note, and ended lines stay as history. Answer / end: edit-level MAR roles, the home's overseer, or a `home_admin` at that home (`care_order__can_answer`); read: anyone who can read that MAR. Tables RLS on, no client grant; reads/writes only through `care_order_read` / `care_review_answer` / `care_hospice_answer` / `care_order_end`. The card also warns when a BEDRIDDEN resident's room is not set Bedridden in Home Setup (`room.room_level`). The LIC 602 **Renew** dialog has a "says bedridden" tick that adds the BEDRIDDEN flag. Converting a lead now carries a pre-assessment `flag_bedridden` to BEDRIDDEN (was Non-ambulatory). **Lead rate check:** when a lead's pre-assessment (`flag_bedridden` / `flag_hospice` / `flag_wound_care`) or full assessment (`ambulatory_status = 'Bedridden'`, `wounds_present`, `hospice_enrolled`) shows any of them, one `system_alert` `lead_care_rate_check` (once per lead ever, open leads only) goes to `executive_director` + `home_director` + `app_manager` (not promotable, generic text, no health detail), and the lead page shows a warning that the rate must go up. **No rate, billing profile or invoice is changed.** Nothing was back-filled: existing residents get a line only when a flag is added.
- **TB test and the HIV/AIDS health flag (2026-12-22, migration `20261223143900`).** The resident Compliance tab has a **TB Test** card under LIC 625 (`TbTestSection`, rules `src/lib/tbTest.js`): date the TB test was read, expiration date, **Negative / Positive** (stored as `pass` / `fail`, so the alerts, Compliance Docs and exports are unchanged), and a scanned document, with Expired / Expiring Soon (30 days) / Current; **Renew + Upload** (yearly) adds a new row with the scanned file (also saved on the resident's Documents tab as type "TB Test"; expiration defaults to a year after the read date); Edit can attach a file to an existing row (`tb_test_record.document_url` / `document_id`, migration `20261223152500`); earlier tests stay as history. Table `tb_test_record` (RLS on; same seats as the LIC tables, `can_open_resident_records()`; read, add, edit, no delete). **Expiry reminders (2026-12-23, migration `20261223151500`):** `sync_tb_test_alerts()` runs inside the daily `refresh_compliance_alerts()` job (own exception block, so a failure never stops the other reminders) and keeps one open in-app `system_alert` per active resident whose latest test is expired or expires within 30 days (types `tb_test_expired` / `tb_test_expiring_1/3/7/15/30`, context key `tb_test_expiry_<resident_id>`, link to the resident's Compliance tab, updated in place, auto-resolved when a newer test is entered or the resident leaves). **Routing (migration `20261223163000`, owner rule 2026-12-22):** the reminder goes to the one Administrator Overseer of the resident's home (home = active Assignment -> Bed -> Room -> Facility, via `appointment_task_home()` / `appointment_task_overseer()`); no overseer, or more than one, falls back to the `resident_services_coordinator` role; routing is refreshed every run. **Escalation:** a reminder still open 7 days after it was first raised also raises a `tb_test_escalated` alert (context key `tb_test_escalated_<resident_id>`) to the `compliance_manager` role (Team Leads), closed with the reminder. Alert Center alerts only, no task, no email. (The LIC 602 / 603 / 625 reminders follow the same routing and escalation, see the next bullet.) The alert text says only that a TB test on file expires or expired on a date; it never says the result and never mentions any flag. The care-home Compliance Docs tab lists TB too (see above). **"HIV/AIDS"** is a new catalog health flag. Restrictive policies `hiv_aids_flag_gate` on `health_flag` and `resident_health_flag` hide every HIV/AIDS row, and refuse writing one, unless `can_manage_sensitive_resident_data()` (app_manager, it_department, executive_director, office_manager, compliance_manager, home_admin, home_director, resident_services_coordinator). Everyone else (caregivers, overseers, placement, accounting) gets zero such rows, so it never reaches bed cards, face sheets or lists for them. Nothing writes the flag into an alert, task, email or note. Proof: rolled-back dry run on live as exec, home director, overseer and placement seats.
- **Overseer Maintenance tab (2026-12-17).** The care-home Maintenance tab now opens for the Administrator Overseer as a read-only list of her home's repairs (status, who is on it, latest message, link to the task to write back), from `home_repairs_read(facility, status)` (migration `20261217073000`; gate `maintenance_review_scope_ok()`, so she only gets her own homes; reads only). Everyone else's Maintenance tab is unchanged. The maintenance log stays role-gated.
- **Repair plan (2026-12-17, migration `20261217090000`).** On a walkthrough repair a Maintenance member (or leadership) can tick "Large item (30 days)" (deadline = 30 days from the day it is ticked, stored as `overseer_repair_state.large_due`; from migration `20270103161100` the repair task's own due date also moves out to that date, so a large item is not overdue or escalated until day 30; the guards are untouched) and choose "Fix it" or "Buy new". "Buy new" opens ONE follow-up task "Buy new: <item> - Home N" for the person holding the repair (due the large-item deadline, else 7 days). Written only by `maintenance_set_repair_plan`; shown in the repair queue and the overseer Maintenance tab (`maintenance_repair_list` and `home_repairs_read` carry the new fields). Open: the buy task is a plain task; who actually purchases is not modelled.
- **Ask for purchase approval from a repair, and Reimbursement requests (2026-12-31, migration `20270103161000`).** Each open repair in the Maintenance repair queue has an "Ask for purchase approval" link that opens the new-approval form on `/tasks` already set to category Repair / maintenance, the home (looked up by home number) and a title; it is the ordinary approval form, so the named-approver picker, resident / home links and the executive alert work as before. A new approval category **Reimbursement request** (Purchasing group) takes an amount, a receipt (attachment picker enabled for this category only) and either an earlier APPROVED purchase approval of the requester (stored as `source_entity_type 'approval_request'`, `source_entity_id` = that task) or the box "Urgent purchase, made without asking first" (description starts "Urgent purchase made without prior approval."). It is a request and a decision only: approving it sends and records no payment. `approval_is_money()` already counts it, so the accountant can read it like other money approvals. The new-approval alert reads "Reimbursement" (migration `20270103161200`, live `task_approval_notify_executives` plus one label line). Proof: `supabase/tests/reimbursement_large_item/01_local_pg16_proof.sql` (throwaway PG16: CHECK before/after, money-read per role, alert label, large-item due date). **Follow-up (2026-12-31):** the Approvals card shows a heads-up (never a block) when another live reimbursement points at the same earlier purchase approval (`duplicateReimbursements`, `src/lib/taskApprovals.js`); the receipt is readable by anyone who can see the task (accountant included, `task_attachment_can_read` follows task visibility); the resident note for an approval prints "Reimbursement" (migration `20270103171500`, `approval_note_body`).
- **Ask to buy from a walkthrough finding (2026-12-31, front end only, no migration).** While an overseer walks a home, every answer she marks Needs attention or Not met shows an **"Ask to buy (send for approval with the cost)"** link (QuestionCard, TickSheet and the plain checklist's AnswerFields; `src/components/overseer/PurchaseApprovalButton.jsx`, rules in `src/lib/purchaseApprovalLink.js`). It is the SAME deep link as the repair queue's "Ask for purchase approval", opened in a new tab so the walkthrough stays where it was: category Repair / maintenance for an item with the repair route choice, else Supplies / bulk order; the home; title "Buy for Home #N: <item>"; and, because the link says `from=walkthrough`, a description (item, person or room for a per-person item, her note, "Photos are on the walkthrough."), the done-when line "The purchase is approved or declined." and a due date 3 days out. She types the cost and presses Create; routing, the executive alert and the Approvals tab are the ordinary approval request flow. Never on the Practice Home (the screens give no home number there). The walkthrough photos are not copied onto the request.
- **Who fixes a repair: Maintenance or an outside vendor (2026-12-21, migration `20261221201500`).** On every open walkthrough repair in the Maintenance repair queue, a Maintenance member (or leadership) picks "Who's fixing this?": **I'll handle it**, a vendor from `maintenance_vendor` (seeded: CJ the bug guy and Tru Solution Pest Control, paid by Zelle; Jose Resendiz, Zelle from the SSC Main account only; Cesar Salas, appliances, check only, linked to his `vendor` row) or **Other** with a typed name (`maintenance_set_fixed_by`; stored on `overseer_repair_state.fixed_by` / `maint_vendor_id` / `vendor_other_name`). A vendor is suggested per item (`maintenance__suggest_vendor`: `maintenance_vendor_suggestion` patterns, appliances to Cesar, pest checks to CJ, else the vendor last used for that item). The queue groups open vendor jobs by vendor; **Make work order** lets him tick jobs and Download or Share one PDF (homes with address and phone, each job with its note and plan, and the walkthrough photos; never the payment note) built in the browser (`src/lib/vendorWorkOrderPdf.js`). The CRM records the work order (`maintenance_work_order`, `maintenance_work_order_record`), marks the jobs "Sent to vendor" and gives the sender a follow-up task due 7 days later listing the jobs. **Nothing is emailed to a vendor by the CRM**: sending is his own Download / Share. When the vendor finishes, **Vendor finished: send bill** takes the cost per home (`maintenance_vendor_bill_record`, one bill per work order, $0 to $100,000 a line) and gives the accounting task assignee (`coverage_lapse_accounting_assignee()`) a "Pay vendor" task with the cost per home, total and how that vendor is paid; it writes no payment or check table. The overseer Maintenance tab shows "Vendor: X (sent Dec 21)" or "Maintenance is fixing this in house." (`home_repairs_read`), never how the vendor is paid. **Task photos:** `walkthrough_task_photos(task)` returns the walkthrough photos of a `walkthrough_item` task to anyone who can see the task; the Tasks page and the repair queue show them as thumbnails (signed links from the private `walkthrough-photos` bucket). Tables RLS on with no client grant; every function SECURITY DEFINER, PUBLIC and anon revoked, gated by Maintenance membership / leadership / `maintenance_review_scope_ok`. On the Tasks page, a walkthrough task shows a **Who's fixing this?** chip to Maintenance members and leadership (`canSeeRepairQueue`) that opens that repair in the Repairs list (`repairReviewUrl`). Proof: `bash scripts/verify-maintenance-vendor-routing-sql.sh` (local PG16). Rules: `src/lib/vendorRouting.js`; screens: `src/components/overseer/VendorRouting.jsx`, `src/components/tasks/WalkthroughTaskPhotos.jsx`.
- **Maintenance requests in the same flow, and which walkthrough tasks are repairs (2026-12-21, migration `20261221220500`).** A hand-made `maintenance_request` task (not from a walkthrough) is listed in the Repairs list (marked "Maintenance request", "No home picked" when it has none) and can be routed and put on vendor work orders like a walkthrough repair. Its routing lives in `maintenance_request_route` (one row per task; RLS on, no client grant); `maintenance_set_fixed_by` takes either kind, `maintenance_request_route_get` reads one, and its picture attachments (`task.attachments`, signed from `task-attachments`) appear as `request_photo_urls` in the list, the jobs and the work order PDF. A bill line with no home is allowed once when the order has a no-home request. The request is still closed on its own task page; the task page shows **Who's fixing this?** inline (`RequestRoutingPanel`). **Only walkthrough tasks with an `overseer_repair_state` row are repairs**: resident files (LIC 602 / 603A / 625), caregiver lists and the other walkthrough follow-ups stay with the overseer. `maintenance_repair_task_ids(ids)` (SECURITY INVOKER, so row security on `task` decides) answers which ids are repairs; the Tasks page shows the Maintenance tab / Who's fixing this? chips only on those (`useIsRepairTask`), the care-home Maintenance tab lists only those plus maintenance requests, and the Checklist / To-Do tabs group them as "Walkthrough repairs" vs "Walkthrough follow-ups" (`src/lib/repairTaskIds.js`). Proof: `bash scripts/verify-maintenance-request-vendor-routing-sql.sh`. The Team Hub SOP for Maintenance is under Team Lead (migration `20261221220600`).
- **Level 10 Admin Overseer Playbook in Team Hub (2026-12-23, migration `20261224050900`).** New Team Hub category **Level 10 Playbook** (slug `level-10-playbook`, visible to `home_overseer`, `compliance_manager`, `home_director`, `executive_director`, `app_manager`) holds the playbook as a start-here index article plus 34 page-sized articles (`level-10-NN-...`; maintenance, CRM workflow, priorities, small fixes, HVAC, plumbing, power, alarms, appliances, Wi-Fi, pest control, purchasing, decorating, vendors, references). One topic per article on purpose: the Help assistant (`ai-help-assistant`) reads only the first 3,500 characters of each matching `kb_article`, so page-sized articles answer whole. Content only; read access follows the existing `kb_category_visible` / `kb_article` policies. The full PDF is attached to the start-here article as a download link (uploaded through the Team Hub editor).
- **Level 10 Caregiver Playbook, full packet (2026-12-24, migration `20261224150500`).** The same Team Hub category (slug `level-10-playbook`, now named **Level 10 Caregiver Playbook**, child of the Administrative Overseer role box) also holds the complete caregiver packet: 219 page-sized articles `level-10-cg-PPP-...` titled `<Chapter>: <page title>` (resident care, rights, activities, dementia care, family communication, belongings, food service, oral care, infection prevention, medication assistance, mobility, nighttime care, incident response, abuse reporting, emergency preparedness, hospital transfers, transportation, handoffs, staffing, upkeep, training, licensing visits). The earlier maintenance / purchasing / pest control / decorating articles were retitled `Maintenance & Decorating: ...`, and the start-here article lists every chapter. Visibility unchanged. Content only; the PDF download is attached to the start-here article by hand in the Team Hub editor.
- **Modivcare ride SOP in Team Hub (2026-12-24, migration `20261224071700`).** New Team Hub category **Modivcare Rides** (slug `modivcare-rides`, visible to `home_overseer`, `resident_services_coordinator`, `accounting_manager`, `executive_director`, `app_manager`) with 7 short articles: start here, add a member, book a ride, the four legs / Leg B pickup, PCS form, what Modivcare asks and where it is in the CRM, ride types and errors. Content only (kb rows). The Modivcare login is deliberately NOT in the articles (public repo); they say to ask the office for it.
- **Level 10 Admin Overseer Playbook in Team Hub (2026-12-23, migration `20261224050900`).** New Team Hub category **Level 10 Playbook** (slug `level-10-playbook`, a child of the Administrative Overseer role box `your-role-administrative-overseer`, which gained `home_overseer` in migration `20261224090500`; visible to `home_overseer`, `compliance_manager`, `home_director`, `executive_director`, `app_manager`) holds the playbook as a start-here index article plus 34 page-sized articles (`level-10-NN-...`; maintenance, CRM workflow, priorities, small fixes, HVAC, plumbing, power, alarms, appliances, Wi-Fi, pest control, purchasing, decorating, vendors, references). One topic per article on purpose: the Help assistant (`ai-help-assistant`) reads only the first 3,500 characters of each matching `kb_article`, so page-sized articles answer whole. Content only; read access follows the existing `kb_category_visible` / `kb_article` policies. The full PDF is attached to the start-here article as a download link (uploaded through the Team Hub editor).
- **Modivcare ride SOP in Team Hub (2026-12-24, migration `20261224071700`).** New Team Hub category **Modivcare Rides** (slug `modivcare-rides`, visible to `home_overseer`, `resident_services_coordinator`, `accounting_manager`, `executive_director`, `app_manager`) with 7 short articles: start here, add a member, book a ride, the four legs / Leg B pickup, PCS form, what Modivcare asks and where it is in the CRM, ride types and errors. Book at least 6 days ahead (migration `20261224130500`). Content only (kb rows). The Modivcare login is deliberately NOT in the articles (public repo); they say to ask the office for it.
- **Maintenance log: invoice and payment-proof files, and Send to accounting (2026-12-23, migration `20261223131700`).** Two ways a maintenance job exists: the **Repairs list** (walkthrough repairs and hand-made maintenance requests; Who's fixing this? -> vendor work order -> Vendor finished: send bill -> a "Pay vendor" task for the accounting assignee) and the home's **Operations > Maintenance log** (`facility_maintenance`, a record book for jobs already done or paid: vendor, invoice number and amount, warranty, paid, notes). Start new jobs in Repairs; use the log to keep the record. On the log, **Log maintenance** now has an **Invoice** box and a **Payment proof (Zelle screenshot or check image)** box: pick files or click the box and press Ctrl+V to paste a screenshot (`filesFromClipboard`, also works in every Upload dialog). The record saves first, then the files upload to the private `facility-documents` bucket as `facility_document` rows (`entity_type 'maintenance'`, type `invoice` or the new `payment_proof`). A log row with an unpaid invoice amount has **Send to accounting to pay** (`maintenance_log_request_payment`, gate `can_use_facility_ops_records()`): it makes one "Pay vendor" task for `coverage_lapse_accounting_assignee()` (stored in `facility_maintenance.pay_task_id`; a second press returns the same task) and writes no payment, check or billing table. Accounting pays by Zelle or check outside the CRM, ticks Invoice paid on the row and attaches the proof. Proof: `bash scripts/verify-maintenance-log-pay-request-sql.sh` (local PG16). Not built: the log row is not linked to a Repairs work order, so the same job can have both a work-order Pay vendor task and a log one if both buttons are used.
- **Maintenance Payouts: one "not paid yet" queue, and how each vendor gets paid (2026-12-30, migration `20261231063700`, proof `bash scripts/verify-maintenance-payout-queue-sql.sh`).** Payroll > **Maintenance Payouts** (`/maintenance-payouts`, in `PAYROLL_PATHS`, page wrapped in `PayrollAccessGuard`; every function re-checks `maintenance_payout_can_use()` = `can_run_payout()` on an active login, i.e. `app_manager` / `executive_director` / `office_manager`) lists every vendor bill not paid yet, grouped by vendor with totals and the vendor's payment note: (1) home maintenance-log rows (`facility_maintenance`) with an invoice amount over $0 that are not marked paid and not cancelled, and (2) bills from vendor work orders (`maintenance_vendor_bill`). **Mark paid** (`maintenance_payout_mark_paid(kind, id, method, pay date, reference, dry_run default true)`) records how and when it was paid (Zelle / Check / ACH / Card / Cash / Other; a check needs its number; date not in the future and within 2 years), stamps who, and closes the item's own "Pay vendor" task as approved (only a task whose source is that log row or work order; a `pay_task_id` pointing at any other task is ignored). An old typed "how to pay" text on a log row is copied into its notes, not lost; a cancelled row is refused. **Undo paid** (`maintenance_payout_reopen`, reason required, kept in the notes) puts it back; the task stays closed, and on a log row it is unlinked so Send to accounting to pay can make a new one. It is a **record of a payment made outside the CRM**: it writes no check register, contractor payment, bank, 1099 or billing row. Each maintenance vendor has a default **pay method** (`maintenance_vendor.pay_method`; seeded Zelle for CJ the bug guy, Tru Solution Pest Control, Jose Resendiz, Check for Cesar Salas, NRN not set), changed on the page (`maintenance_vendor_set_pay_method`, payout or Maintenance seats). **Add a maintenance bill** on the page (pick the home) and **Log maintenance** on the home's log share one form (`MaintenanceDialog` / `saveMaintenanceRecord`): Type of work (Pest control, HVAC repair / service, Appliance repair / replacement, Plumbing, ...), Maintenance vendor (`facility_maintenance.maint_vendor_id`, fills the name, type and pay method from the vendor; picker list `maintenance_vendor_pick_list()`), How this vendor gets paid, and Confirmation / check # (`pay_reference`). The log shows "Not paid yet" on a row with an amount that is not paid. Rules: `src/lib/maintenancePayouts.js` (pay-method list pinned to the migration by `maintenancePayouts.test.js`); calls: `src/lib/maintenancePayoutsApi.js`. Not built: a link between a log row and a work order (the same job can still appear once from each); 1099 reporting for these vendors (not written anywhere).
- **Side payout pages granted to one login (2026-12-30, owner request, migration `20261231135500_payout_page_grants.sql`, rolled-back live proof `supabase/tests/payout_page_grants/01_live_rolled_back.sql`, pinned by `payoutPageGrants.test.js`).** Transportation Payouts, Placement Payouts and Maintenance Payouts can be opened by a named login without the rest of Payroll. Table `payout_page_grant (user_id, page)` (pages `transportation`, `placement`, `maintenance`; RLS on, no client grant, changes only by a migration) seeded with Desiree Morales for all three. `can_use_payout_page(page)` = `can_run_payout()` OR an active login with that grant; the 20 payout functions behind those pages (`record_transport_payout`, `correct_transport_payout`, the `placement_*` page functions and `record_placement_payout`, `maintenance_payout_can_use`) now ask it instead of `can_run_payout()`. Not widened: `placement_payout_backfill`, `placement_report_summary`, and every other Payroll page and function. Screens: `my_payout_pages()` (the real login) adds, and while an executive uses View As, `payout_pages_for(user)` (migration `20270103190500`, `_can_impersonate()` only) adds the viewed login's, `payout-page:<page>` tokens to `tabAccess`; `TAB_ACCESS_PATHS` maps each to its one route, the sidebar shows that one Payroll item (`itemHasTabAccess`), and `PayrollAccessGuard` lets the token's page through. The tokens are not offered on Admin Users.
- **Full Payroll for one login, her own pay blocked (2026-12-30, owner decision "Rates shown, own pay blocked", migrations `20270103010000_payroll_page_grant_own_pay_block.sql`, `20270103010100_payroll_grant_staff_read.sql`, `20270103010200_payroll_grant_timecard_read.sql`, rolled-back live proof `supabase/tests/payroll_page_grant/` (`PROOF_RESULT.txt`), pinned by `payrollFullGrant.test.js`).** Desiree Morales (accounting_manager) opens every Payroll page the way the office manager does, rates included. Table `payroll_full_grant (user_id)` (RLS on, no client grant, changes only by a migration); `can_use_payout_page(page)` is true for every page for an active login in it, and `my_payout_pages()` returns `payroll` plus the three side pages. 30 payroll functions (preview, runs, payments record/edit/void, disbursement batch, advances, 1099 totals and the IRIS export, pay-rate lookups, payout warnings) now ask `can_use_payout_page('payroll')` instead of `can_run_payout()`. Additive SELECT policies keyed on `payroll_full_grant_holder()` (the grant row and an active login, never an additional role) on `staff`, `timecard` (each in its own file), `staff_role_assignment`, `staff_llc_ach_enrollment`, `schedule_assignment`, `pay_cycle_setting`, `pay_period`, `staff_loan`, `staff_loan_installment`, `staff_payroll_adjustment`, `payout_check_list_dispatch`, `payout_import_hold`; the only added write is a `staff_payroll_adjustment` UPDATE that a trigger limits to marking unapplied adjustments applied by a disbursement batch. No timecard, pay period, advance or adjustment-insert write is added: advances still need the loan write gate. **Not widened:** ACH Setups (platform admin only), ACH enrolment and bank edits (`can_manage_ach_enrollment`), staff pay-rate edits (`can_view_staff_pay`; staff edits from a Payroll page fail for her), pay cycle and payroll adjustment approval (`can_manage_payroll_adjustments`), extra-days payouts, the unbacked-paid revert, placement backfill and report. **Own pay:** `payroll_self_payee` (RLS on, no grant) lists her vendor, and `payroll_is_own_payee()` also matches any vendor whose name equals her login's first + last name. BEFORE triggers on `contractor_payment`, `check_register` and `disbursement_entry` refuse (42501) any signed-in insert or delete of her own payment or check and any edit, void or un-void (only status outside void, and on a check the bank-match columns, may change); a vendor trigger refuses her giving any other vendor her name, DBA or tax ID; other payroll logins and jobs with no signed-in user pass. **Payout Runs "Mark paid" and "Close", and a batch built with mark-paid, stay with the payroll tier** (they write time cards, advances and pay periods as the caller, which she cannot write; without the refusal the payment would record while the time cards stayed unpaid and the next run would pay the same days again). Known limit: a vendor she creates under a different name and never renames is not caught. The IRIS 1099 export gives her the full tax IDs behind the PIN, the same as the office manager. Screens: the `payout-page:payroll` token opens all `PAYROLL_PATHS` (`hasFullPayrollGrant`); the pay-rate READ flag is on for that real login (never while viewing as), the WRITE flag stays on the role (`setPayRateVisibility(read, write)`, `writesPayTables()`), and the transport dialog reads ACH enrolment for it.
- **Payout queues give accounting a task (2026-12-30, owner request, migration `20261231194700_payout_queue_accounting_tasks.sql`, proof `bash scripts/verify-payout-queue-tasks-sql.sh`).** Every new item in a payout queue makes one shared task (`task_type 'payout_queue'`, department accounting, reviewer = assignee so Mark done closes it, one person finishing closes every copy). Queues: a **placement payout** (one task per placement, title "Placement payout: <resident> (moved in ...)", due on the ready date, lists the LLC-to-Sac Senior Placement fee, the agent lines and any outside company; closes by itself once every line, fee and company item is paid, cancels if the payout is cancelled); an **outside placement** with open bills (bill and collect the fee from the outside facility; closes when no open bill is left); a **maintenance bill** (a `facility_maintenance` row with an amount, not paid, not cancelled; closes on Mark paid; "Send to accounting to pay" returns the existing task instead of a second one); **transportation** (one task per ride pay period, due the period's pay date, counts unpaid rides and rides with no payer; closes when none are left). Recipients (`payout_queue_recipients(page)`): active logins holding `accounting_manager` (primary or additional) who can open that payout page (a `payout_page_grant`, or `office_manager` / `executive_director` / `app_manager`); outside placements go to every accounting holder. Nobody qualifies -> the accounting fallback login. These replace the calendar tasks: the Tuesday "Process all placement fees ..." template is paused and `generate_transportation_payment_tasks()` (1st/15th) now creates nothing; copies already open were left open. A trigger fault only raises a WARNING, so a payout, bill, ride or maintenance save never fails because of a task. Writes `task` / `task_event` only; no payout, payment, billing or money row changes. Not changed: vendor work-order bills (`maintenance_vendor_bill`) keep their own task; the monthly "Pay out placement agents" template still runs.
- **Work order / vendor bill cast fix (2026-12-22, migration `20261223013000`).** `maintenance_work_order_record` and `maintenance_vendor_bill_record` wrote `task.source_entity_id` (uuid) as `<work order id>::text`, so Share / Download PDF on the Repairs list failed with "column source_entity_id is of type uuid but expression is of type text" and no work order was saved. The cast is removed; nothing else changed. The old proof fixture declared that column as text (why it passed); it is now uuid like live, and `bash scripts/verify-maintenance-request-vendor-routing-sql.sh` fails on the old functions (`SKIP_FIX=1`) and passes with the fix.
- **Work order PDF: readable layout, English or Spanish, heading = what needs fixing (2026-12-22, no migration).** The Repairs list's work order dialog now has a **Language of the PDF** choice (English / Español). The PDF is larger and plainer: the header names the home and its address (one home) or counts the homes, each home sits in a shaded block with address and phone, and each job is headed by **what needs to be fixed**: the overseer's own note on a walkthrough repair (first line; a very long one is cut and the full text goes in Details), or a hand-made request's title (`jobHeading()` in `src/lib/workOrderLanguage.js`). The walkthrough question label is now only the small "Area:" line, so nothing saved in a walkthrough changed; the walkthrough note box now says "What needs to be fixed, and where (e.g. wall painting needed)" so overseers write the fix there. **Spanish:** fixed labels come from `STRINGS`; the free text (headline, details, area, plan note, vendor specialty) is translated by the edge function `translate-work-order` (declared in `supabase/config.toml`, verify_jwt ON, also requires `maintenance__can_route()` as the caller, uses the existing `ANTHROPIC_API_KEY`, reads and writes nothing in the database; rules in `supabase/functions/_shared/translateWorkOrder.ts`). The English original is printed small under each Spanish job. If the translation fails, no PDF is made and the dialog says so (the work order is already saved; Download again retries, and English still works). Nothing else about work orders, the follow-up task or the bill flow changed. Tests: `workOrderLanguage.test.js`.
- **Home setup (2026-12-17, migration `20261217080000`).** Care-home tab "Home Setup" (overseers see it for their own homes): bathrooms, living rooms and staff rooms counts (`home_setup`, no client grant) and a per-bedroom "hospice or bedridden" tick (`room.hospice_bedridden`). Read and saved only through `home_setup_read` / `home_setup_save`, gated by `maintenance_review_scope_ok(home)` (leadership and Maintenance members every home, an overseer her own). The walkthrough draws Living Room 2 from the start when the home has two or more living rooms. **Since 2026-12-18 (migration `20261218150500`) the room counts drive the walkthrough too:** the hot-water check P21B (Bathroom(s), photo required) starts with one row per bathroom ("Bathroom 1", "Bathroom 2", ...), and the new SR02 "Caregiver room is locked" starts with one row per caregiver room; setup not filled in = one row each, caregiver rooms 0 = no Caregiver Room section. SR01 (one answer for the whole home) is switched off, its past answers kept. Rows are filled by the screen (`useSeedSetupRows`, `setupRowNames` in `walkthroughSections.js`) only when the item has no rows yet; she can still add or remove rows. If the setup read does not answer in 8 seconds the defaults are used.
- **Home setup update (2026-12-17, migrations `20261217103000`, `20261217104000`).** Each special bedroom is picked as a hospice room or a bedridden room (`room.care_kind`; `room.hospice_bedridden` is kept equal to "has a kind"), the labels ask for a number and say "caregiver rooms" (the `home_setup.staff_rooms` column keeps its name), and there is an "Other notes about this home" box (`home_setup.other_notes`). `home_setup_save` now takes `(facility, bathrooms, living, caregiver rooms, room kinds jsonb, notes)`. The overseer Maintenance tab also lists the home's other maintenance tasks (`home_maintenance_tasks`: tasks at the home assigned to a Maintenance member, plus the "Buy new" tasks) and has a message box on every repair and task (`home_task_post_message`; same `maintenance_review_scope_ok` gate). Words shown to overseers avoid "staff" and "contractor"; everyone is a 1099 caregiver.
- **Home setup: ambulatory rooms (2026-12-18, migration `20261218140500`).** Each bedroom also gets Ambulatory or Non-ambulatory (`room.mobility`, NULL = not set), separate from hospice / bedridden; a bedridden room is always stored non-ambulatory. Saved through a new seven-argument `home_setup_save(..., p_room_mobility jsonb)` with the same `maintenance_review_scope_ok` gate; the six-argument save stays and leaves mobility alone (the screen falls back to it if the new one is not there yet). `home_setup_read` returns `mobility`. Nothing else reads it yet; the walkthrough redesign will.
- **Home setup: hospice waiver per house, one setting per room (2026-12-30, migration `20261230180000`, rollback in `supabase/rollbacks/`, local proof `bash supabase/tests/home_setup_room_level/run_local.sh`).** Owner decision: the hospice waiver belongs to the house, not a room, and a room is only ever Bedridden, Ambulatory or Non-ambulatory. Home Setup now has one "Does this house have a hospice waiver?" drop down (`home_setup.hospice_waiver` yes / no, NULL = not answered; **never guessed from the old room settings, every house starts unanswered**) and ONE three-choice drop down per bedroom (`room.room_level`; NULL = not set). Existing answers carried over: bedridden room -> bedridden, else the room's saved mobility; a room that was only a "hospice room" stays not set. Saved by `home_setup_save_levels` (same `maintenance_review_scope_ok` gate); `home_setup_read` also returns `hospice_waiver` and `room_level`. The old columns (`care_kind`, `hospice_bedridden`, `mobility`) and the old saves are left untouched (an open old tab keeps working; nothing reads them but Home Setup, checked 2026-12-30), and the new screen falls back to the old save if the migration is not applied yet.
- **Home setup: who is in each room, and facility sketch (2026-12-30).** Home Setup tab > "Who is in each room": one dropdown per bed (`HomeRooms.jsx`, `homeRoomsApi.js`). Picking a person shows a preview (move, or swap with the person already in that bed, plus any male / female / private room warning, which never blocks) and changes nothing until Confirm. `home_room_move()` only changes `assignment.bed_id` on the existing active assignment (and the resident's bed / room copy and `bed.status` for a move); it never creates or ends an assignment, so billing, move-in dates and the Assignment -> Bed -> Room -> Facility chain stay the one source of truth. Same home only, residents with exactly one active assignment. Residents of the home with no active assignment are listed read-only (placing them stays on the Assignments page); caregiver rooms are only a count on Home Setup, not residents. Who may change: leadership, `can_change_resident_records()` seats, and an overseer for her own homes; anyone who can open the home's Home Setup may read. Every change is one row in `home_room_move_log` (who, when, from, to, warnings), shown under "Recent room changes". "Facility sketch": pictures of the home's sketch in the private bucket `home-sketches` through `home_sketch_*` functions (older pictures kept, remove is a soft delete); stored so the per-home walkthrough and regenerated sketches can use them later, which are not built. Migration `20261230190000_home_setup_rooms_and_sketches.sql`, proof `bash supabase/tests/home_rooms_sketches/run_local.sh`. **Overseers and photo uploads (2026-12-30):** an Administrator Overseer is held by the restrictive storage policy `overseer_files_lock_insert` -> `overseer_can_add_object(bucket, name)`, which refuses every bucket it does not list; `home-sketches` and `home-shutoff-photos` were missing, so her sketch and shutoff photo uploads failed with "new row violates row-level security policy". Migration `20270102003000_overseer_home_setup_photo_upload.sql` adds both buckets, each asking the same helper the permissive policy uses (her own home's folder only). Any new bucket an overseer must write to needs a branch in that function. The Home Setup Save button now sits in a sticky bar that says "You have changes that are not saved yet", warns before the page closes with unsaved answers, and shows the database's reason when a save fails. **More overseer upload branches (2026-12-31, migration `20270102021000_overseer_upload_buckets_visits_photos_profile.sql`, proof `bash supabase/tests/overseer_upload_buckets/run_local.sh`):** a bucket-by-bucket check found three more refused uploads: Licensing / Ombudsman visit photos, documents and report scans and civil-penalty photos (`facility-documents`, only `<her home>/licensing_visit` and `<her home>/civil_penalty`), the care-home Photos tab Log Activity (`care-home-activity`, only a care_home of her own home) and her own profile photo (`user-profile-photos`, only her own folder). The buckets she can add to are now: resident-documents, walkthrough-photos, task-attachments, care-home-files (task photos), support-attachments, billing-documents (receipts), home-sketches, home-shutoff-photos and these three.
- **Resident diets in Home Setup (2026-12-23, migration `20261229140500`, step 1 of home menus).** `resident` gains `diet_type` (regular / diabetic / low sodium / renal / cardiac / other), `food_texture` (regular / soft / pureed / liquid), `food_allergies text[]`, `diet_note`, `diet_order_date`, `diet_updated_at/by` (all nullable; the old free-text `allergies` box is untouched). The Home Setup tab lists the residents placed in the home (Assignment -> Bed -> Room -> Facility, active) with these dropdowns (`HomeDietList`). Read and saved only through `home_diet_list` / `home_diet_save`, same `maintenance_review_scope_ok(home)` gate as Home Setup, and the resident must be placed in that home; a non-regular diet or texture needs the doctor's order date on screen. Rules and options: `src/lib/residentDiet.js` (a test pins them to the CHECKs). **Diet options + reason (2026-12-29, migration `20261230020000`):** adds vegetarian, vegan, halal, kosher (low sodium already existed), `resident.diet_reason` (doctor ordered / religious / personal choice; a special diet needs a reason, the doctor's order date only for doctor ordered; `home_diet_save` gained a trailing `p_diet_reason`) and the health flag `Self Neglect - Diet`. The placement (full) assessment's Diet section now uses the same lists (`DIET_TYPES` / `DIET_REASONS` / `FOOD_TEXTURES`, one source in `residentDiet.js`; new columns `in_person_assessment.diet_reason` / `food_texture`, migration `20261230020100`; old label values are normalized on screen), and converting the lead copies the diet answers onto the new resident (`dietFromAssessment`, in `ConvertToResidentDialog`). Extras (organic, other + text), a store the resident will not eat from and placement's "included in their rate" yes/no are stored on both `in_person_assessment` and `resident` (home_diet_save has three more optional parameters and does not touch `diet_in_rate`). No charge is created; billing for non-doctor diets is a plan only: `docs/HOME_DIET_BILLING_PLAN.md`. **Several diets per resident (2026-12-31, migration `20270102020500`).** A resident can follow more than one diet (e.g. Renal + Diabetic): `resident.diet_types text[]` (same list as `diet_type`, CHECKed) and `resident.diet_reasons jsonb` (diet -> doctor_ordered / religious / personal_choice, one reason per diet). Home Setup shows a tick box per diet and a reason box under each ticked special diet; "Regular" stands alone. `diet_type` and `diet_reason` stay as the first diet and the strongest reason (doctor ordered wins) and `home_diet_save` keeps them in step, so anything reading them still works; existing diets were carried over. The doctor's order date is asked when ANY diet is doctor ordered (still one date per resident). `home_diet_save` has two more optional parameters (`p_diet_types`, `p_diet_reasons`); `home_diet_list` returns `diet_types` / `diet_reasons` (falling back to the single old diet). Food texture stays one choice. The placement assessment and lead conversion still carry one diet (copied to `diet_type`). Future menu / cook / shopping screens must read `diet_types`, never only `diet_type`. **Diet follow-ups (2026-12-31, migration `20270103121000`).** (1) The "Other" diet keeps its text box (`home_diet_save` saved `diet_other_text` only when the separate Other extra was ticked; now also when Other is a ticked diet). (2) Health flags `Self Neglect - Medications` and `Self Neglect - Mobility` beside `Self Neglect - Diet` (self-neglect is a behavior; the flag says what is neglected; colors in `healthFlags.js`). (3) A loud red texture banner (`textureAlert()`: PUREE ONLY / SOFT FOOD ONLY / LIQUIDS ONLY) on Occupancy bed cards, the resident overview health-flags block and the Home Setup row, so an overseer visiting a home that is not theirs cannot miss it. (4) A record-only charge note: table `resident_diet_charge_note` (billed yes/no, amount, note; RLS on, no client grant) read and written only through `diet_charge_note_list` / `diet_charge_note_save`, gated by `can_read_billing_data()` / `can_write_billing_data()` plus the Home Setup home scope; shown in Home Setup to billing seats only. It reads and writes no charge, invoice, billing profile or payer rule and nothing reads it; the billing plan is still `docs/HOME_DIET_BILLING_PLAN.md`. Not built yet: overseer alert on a diet change, the resident edit dialog, the 14-day menu, recipes, cook screen, shopping list and supply min/max (steps 2-4; they will use these fields).
- **Level 10 Admin Overseer Playbook made to match the CRM (2026-12-24, migration `20261226214700`).** (1) Eight new walkthrough checks, photo only on a problem: EF10 front and RX11 rear/side steps, ramps and handrails (health and safety, Urgent offered), EF11 mail collected and business mail to the office by Friday, CP04 the home's own locked toolkit (with touch-up paint), HW09 walls/corners/corner guards, HW10 door knobs and hinges tight, HW11 sliding and closet door tracks, BA07 grab bars and nonskid surfaces (health and safety, Urgent offered); hint text added to EF07 (battery or video doorbell) and HW04 (points at the monthly task). (2) The monthly overseer task keeps its rules, key and `task_type overseer_filter_change` but is now titled **"Monthly safety check - Home #N"** and lists four steps: replace every filter (photos), test every smoke alarm, test every reset-button (GFCI) outlet, check every exit chime. (3) **Shutoffs** card on the Home Setup tab (`HomeShutoffs.jsx`, `src/lib/homeShutoffApi.js`): location text and one photo each for the water main, irrigation, electrical main and gas, in `home_shutoff` (RLS on, no client grant) through `home_shutoff_read` / `home_shutoff_save`, photos in the private bucket `home-shutoff-photos` at `<facility_id>/<uuid>.jpg` (policies through `home_shutoff_photo_ok(name)`); all gated by `maintenance_review_scope_ok(home)`, the Home Setup gate. (4) Vendor phones: CJ the bug guy 916-215-2078, Cesar Salas 279-444-6607, new vendor NRN Appliance Repair (appliance repair, 916-533-6059); the "Who's fixing this?" list and the work order show the phone. (5) Team Hub: the overseer articles on risk levels, toolkit, filters, shutoffs, GFCIs, smoke alarms, exit chimes, appliances, RCFE checks and vendors now describe what the CRM does; five new articles (Doorbells, Mail, Walls/touch-up paint/corner guards, Sliding doors and closet tracks, Ramps/steps/handrails) and a new overseer start-here article `level-10-overseer-playbook-index` (the old index slug holds the caregiver playbook).
- **Resident Roster page date sort and filters (2026-12-22).** `/roster` (`src/pages/Roster.jsx`, rules `src/lib/rosterSort.js`): click any column header (Resident, Facility, Room, Since, Move-in, Date of birth) to sort ascending/descending; empty dates always sort last. Filters: name search, home, and a From/To range on a chosen date (Since = current bed start, Move-in, Date of birth); rows with no date are left out of a date range. Read-only screen, no database change, access unchanged.
- **LIC 624 Unusual Incident/Injury Report (2027-01-01, Diana's request).** Document Generators > "LIC 624 - Unusual Incident/Injury Report" (`src/components/documents/Lic624Generator.jsx`) and an "LIC 624 (PDF)" button on every saved incident report (care-home Incidents tab and the resident's Incidents tab, `Lic624Button.jsx`). It fills the state's own form (CDSS rev. 4/99, stored unchanged at `public/forms/lic624.pdf`) with `pdf-lib` in the browser: home, file number, phone, address, each resident (age from date of birth on the incident date, sex, move-in date), date, type box and the saved description. Rules `src/lib/lic624.js`, fill `src/lib/lic624Pdf.js`, loads `src/lib/lic624Api.js`. Only an unambiguous type is ticked (fall/injury, AWOL, hospitalization, death -> "Other (explain)"); behavioral, medication and plain other are left for a person. Everything the CRM does not know (observers, immediate action, treatment, signatures, who was notified) stays blank or is typed on the page. Text that does not fit the form's lines is continued on one added page. Read-only: nothing is saved, no row written, nothing sent to licensing; reporting deadlines and tasks are still not in the CRM. Anyone who can reach Document Generators or the incident lists sees it (overseers: own and covered homes only, by the existing row locks).
- **Resident Roster generator (2026-12-17).** Document Generators > "LIC 9020A - Resident Roster" (`src/components/documents/RosterGenerator.jsx`, rules `src/lib/rosterForm.js`): pick a home and the register of facility residents fills from current residents (Assignment -> Bed -> Room, active residents only; physician from the resident's current PCP, representative from the responsible party). Language read and ambulatory status come from `resident.language_read` / `ambulatory_status` (migration `20261217113500`, edited on the resident's PCP & Transportation tab in the Language & Mobility card, `LanguageMobilitySection.jsx`), every cell is editable, rows can be added or removed, and it prints landscape with the header on each page. Nothing is saved; reprint after any move-in or move-out. Column layout follows the CDSS description of the form, not a copy of the official PDF.
- **Document Generators regrouped + ASC CalAIM invoice (2026-12-17).** `/documents` sidebar now has four headed groups: Licensing & Admission, Assessments & Placement, Letters & Rates, Accounting (CEPS form, both auto-pay letters, ASC CalAIM Invoice). "Staff Documents" is now "Team Member Documents" (label only; `?category=staff_document` unchanged) and there is an `accounting_document` category for uploads. **ASC CalAIM Invoice** (`CalAIMInvoiceGenerator.jsx`, rules `src/lib/calaimInvoice.js`): one member, one billing period; charge = count x cost; flags missing fields, mixed periods and future periods the way ASC rejects them; print / Save as PDF to email to accounting@aseniorconnection.com. Nothing is posted to billing. The accountant SOP is a Team Hub article in the new Accountant category (migration `20261218023000`, visible to accounting_manager, office_manager and executives).
- **Home filter (2026-12-17).** The Tasks page has a "Home" dropdown next to "Show snoozed" that narrows My Queue, Review inbox, Finished and Created-by-me to one home (`facility_id` on the task). It lists only homes that appear on a task. Screen-only; rules in `src/lib/taskHomeFilter.js`.
- **Where an overseer is recorded (owner decision, 2026-12-16).** An Administrator Overseer is a worker, so she is a **Staff** record
  (`staff.role = 'administrator_overseer'`, role rows per home in `staff_role_assignment`, a linked `vendor` row when she is paid
  as a 1099 contractor, `status = 'inactive'` when she leaves). Her portal login is separate: a `functional_assignment` row with
  `home_overseer` plus `user_facility_access` homes (Admin Users). The executive-only **Owners** directory (renamed from Administrative Personnel 2026-12-29;
  `admin_personnel`, same route and gate) is for the owners and does not hold overseers. The Operations executive and the two office staff rows were set inactive (owner decision 2026-12-29).
- **Guided visit check-out (2026-12-15, migration `20261215054500`).** A first departure needs at least one saved answer:
  `walkthrough_stamp_departure` and `visit_skip_departure` return `no_answers` ("Answer at least one item first.") while the
  walkthrough has no `walkthrough_answer` row, and the screen blocks Record departure and Finish the same way. "Back to items"
  returns from check-out before the departure; after it, "Add or change answers" is LATE ENTRY (answers added once the clock has
  stopped; arrival and departure never change). `walkthrough_get` reports `entered_after_checkout` (derived: answers created after
  `departure_at`; nothing stored) and the leadership walkthrough viewer shows it. Every greyed check-out button shows one plain
  reason line; the save before the departure stamp waits 20 seconds, then shows "Try again". The sign-in code screen's
  "Back to login" signs out this device only.
- **Leadership walkthrough viewer: count chips filter (2026-12-29, owner ask).** On a home's Walkthrough tab (leadership,
  `LeadershipWalkthroughs.jsx`) the chips above an opened walkthrough's answers (Met, Needs attention, Not met, Urgent, Tasks)
  are buttons: a tap shows only those answers and scrolls to them, with "Showing N of M answers. Show all"; the same chip again
  or "N answers" shows every answer. Rules `filterAnswers` / `nextAnswerFilter` (`overseerLeadershipWalkthroughLogic.js`).
  Screen only; nothing is read or written differently.
- **Guided visit steps can go back (2026-12-15).** "Previous step" on steps 2-5 returns one step on the screen only (no step
  time is saved or changed; `visit_step_mark` keeps each step's first start and first end, so tapping Next again is safe).
  A second Next tap within 1.5 seconds of a step change is ignored, so a double tap cannot skip a step.
- **A tap outside a box never throws away typing (2026-12-15).** The walkthrough itself is not a pop-up (it saves every answer on
  the device and to the server as it goes). Every pop-up an overseer can type into (MAR, repair close, Tasks create / edit,
  Add Care Note, document upload) uses `BLOCK_OUTSIDE_CLOSE` + `useDiscardGuard` (`src/components/common/DiscardGuard.jsx`):
  an outside tap or Escape does nothing, and X / Cancel asks "Discard?" once something is typed. New typing pop-ups follow it.
- **7-day grace (2026-12-15, `20261215070000`).** Taking a home off an overseer in Admin Users is logged in
  `user_facility_access_removal`; for 7 days `overseer__my_homes()` still returns it, so she can finish open work there.
  Duty, appointment, past-due time-report, birthday and ranking functions use `overseer__current_homes()` (no grace).
- **Monthly filter check (2026-12-29, migration `20261230061500`, owner request).** The monthly overseer task (same generator, key, `task_type overseer_filter_change`, first business day, due 2 work days later) is now **"Monthly filter check - Home #N"** and covers air filters only. It closes with one of two buttons instead of Mark done: **"Filters replaced"** (with before and after photos) or **"Not needed this month"**; the choice is stored in `task.review_note` (rules `src/lib/filterTask.js`, Tasks page queue card and detail). Smoke alarms and exit chimes stay on the weekly walkthrough (bedroom, hallway, door items). The reset-button (GFCI) outlet test moved to the weekly walkthrough: KD05 (kitchen outlets) now includes it, and two new items BA08 (bathrooms) and RX12 (laundry, garage and outside), health and safety, photo only on a problem. HW04 reads "Air filters checked this month: replaced, or still clean". The Team Hub playbook sentences that described the four-step monthly check were reworded where the text matched.
- **Walkthrough rules from the Dec 29 overseer meetings (migration `20270103131700`).** Outlets are a visual check only (not broken, cover plate on, no exposed wires; a dead outlet gets a note so maintenance can go out): KD05 and every room's outlet item say so, and the GFCI test items BA08 and RX12 are turned off (`active = false`; the monthly task no longer mentions GFCIs either). Every room item that was `optional` is now `required_if_problem`, so any Needs attention / Not met answer needs a photo; forms, compliance postings, resident care and resident check stay `optional` (documents, files and people). Bedroom linen hint adds the fitted and flat sheet; R10 repositioning says each turn must also be on the MAR.
- **Walkthrough photos and food batch (2026-12-29, migration `20261230190500`, owner asks).** A fourth photo setting `always` (photo on every answer, N/A included; the item must be answered before Submit) on two new items, EF00 (front main photo) and RX00 (back main photo). P25's hint states 3 meals a day x beds x 2 days (perishable) and x 7 days (non-perishable); the screen appends this home's numbers from its resident-bedroom bed rows (`foodSupplyLine`, `bedCount` in `walkthroughSections.js`). New KD11 (leftovers labeled with the date made, thrown out 2 days after) and HW12 (night lights light the hallway). LR08 turned off (same as P32). Bedroom linen items B0108..B1008 list what must be on each bed and one spare set per resident (P37 too). LIC 603 is its own resident form box just before LIC 603A. The first-business-day overseer job now makes a second task per home, **"Monthly food and fire extinguisher check - Home #N"** (`task_type overseer_monthly_food_safety`, own key and unique index, due with the filter check): check expiration dates and throw out expired food; make sure a fire extinguisher is in the home (missing = comment + maintenance request). First run Mon Jan 4 2027.
- **Whole-room photo in every room (2026-12-29, migration `20261230231500`, owner ask).** Every room section opens with a whole-room photo item (`always`): kitchen and dining, hallways, living room, Living Room 2, each bedroom, bathrooms (one photo of each on one item), caregiver room; laundry and garage photos are `required` so N/A stays possible. Leadership zooms in on them. Submit owes a room photo only once that room's section has an answer (hidden rooms are never owed); the front / back photos stay owed every time.
- **Every room the home has owes its photo (2026-12-30, migration `20261230235700`, owner rule "at least one for every room").** Submit now owes the kitchen, hallway, living room and bathroom photos every time, each bedroom up to the home's count of active resident rooms, Living Room 2 when Home Setup says 2 or more living rooms, and the caregiver room unless Home Setup says none, even when nothing else in that room was answered. These are the same rooms the screen shows, so a direct API call can no longer skip a room. When Home Setup is not saved, the Review step lists the rooms with no answer as a warning (it does not stop Submit).
- **Monthly filter task and weekly birthday heads-up (2026-12-16, migration `20261216093000`, owner rule).**
  `generate_overseer_filter_tasks(p_dry_run default true, p_date)`, cron `overseer-filter-tasks-daily` (weekdays 15:24 UTC,
  acts only on the first business day, `recurring_task_occurs_on('monthly_first_work_day')`): one task per overseer per home
  from `overseer__duty_homes()` (active `main` homes, numeric number, not home 5), task_type `overseer_filter_change`,
  `facility_id` = the home, due 2 work days later, reviewer = assignee, unique per (month+home key, assignee). The same file
  switched `birthday-heads-up-daily` ON (generator `generate_birthday_heads_up_tasks`, unchanged: Monday, covers the next week).
- **Duties are issued before their due day (2026-12-16, migration `20261216091000`, owner rule).** `rhythm.<duty>.issue_work_days_before`
  (work days, 0-5; missing = 0) says when a duty is issued: walkthrough = 1 (due Monday, issued the Friday before), scorecard = 1
  (due Friday, issued Thursday); MAR check has none (shown on its due day). `overseer_upcoming_duties(p_today)` (read-only, overseers
  only) lists every issued, not-yet-submitted duty for her work homes from its issue date through its due date, with `usable_from`
  (a walkthrough counts for the week of the day it is done, so next Monday's can only be started Monday; scorecards any day of their
  week; MAR from its window day). Her Today tab (desktop all-homes view and phone) draws it as "Coming up" above the home list
  (`UpcomingDutiesSection`, wording in `src/lib/overseerUpcomingDuties.js`); a failed call draws nothing. The duty engine is
  unchanged: its due-day reminder and the Team Lead / Home Director late alerts still count from the DUE date. Note: the engine's
  alerts are `system_alert` rows, and the overseer's route list has no Alert Center, so she does not see those alerts herself.
- **"Appointments today" on her Today tab (2026-12-29, owner request; front end only, no migration).** On the day of a resident
  appointment at her homes, her My Today list (phone, and desktop all-homes or single-home view; not the practice home) shows it at the
  top under "Appointments today": time (or "Time not set"), resident, home, where and why, linking to the resident's PCP &
  Transportation tab. It is a day list, NOT a task: the day-before / day-after appointment tasks are made as before. Rows come from the
  existing `calendar_read(today, today, [me])` (`source = 'appointment'`, cancelled left out, timed first); nothing is stored.
  `TodayAppointmentsSection`, rules `src/lib/todayAppointments.js`; a failed call or no appointments draws nothing.
- **Today tab day sections (`TodayRhythmSection`, switch `page_open.today_rhythm`).** Above the plain home list it draws the
  order `overseer_tuesday_ranking()` computed. Which day it is comes from `todayLA()` (Pacific), rules in
  `src/lib/overseerTodayRhythm.js` (`rhythmDay`): on Monday a "Today - Monday" block comes first and lists the homes whose
  walkthrough is still not submitted ("Walkthroughs are due today"; "All walkthroughs are in" when none), and the Tuesday block
  then does not repeat them; on Tuesday / Wednesday that day's heading reads "Today - Tuesday" / "Today - Wednesday". Thursday
  to Sunday: Tuesday and Wednesday headings as before. Front end only; the ranking function is unchanged.
- **Switches turned on 2026-12-15 (owner):** `page_open.my_reports`, `duty_alerts_enabled` + cron `overseer-duty-engine-daily`,
  `walkthrough_escalation_enabled` + cron `walkthrough-task-escalation-daily` (in-app alerts only). Still off:
  `document_requirements_enabled` (every requirement row is an unreviewed proposal) and `page_open.verify` (not built).
- **Care-home Checklist and To-Do tabs (2026-12-15).** Both read the live `task` table by the home's `facility_id` (row
  security decides which rows a login sees; cancelled tasks hidden). Checklist = every task grouped by kind; To-Do = open
  tasks, oldest due first. "Add photo" uploads to `care-home-files` at `care-home/<task id>/<ms>-0.<image ext>` (the path
  `care_home_task_photo_can_add()` accepts) and appends the URL to `task.attachments`; it never closes the task (done on
  `/tasks?task=<id>`). Rules: `src/lib/careHomeTasks.js`; screen `CareHomeTaskList.jsx`.
- **Other old care-home tabs rewired (2026-12-15).** They all read the retired `ComplianceTask` table and showed nothing:
  Meals & Diet Menus = `facility_document` (entity `general`) of types `meal_plan` / `diet_order` (overseer views only; the
  table refuses her inserts); Staff Association = types `staff_association` / `lic500` (migration `20261215073200` added the
  three types); Appointments = `resident_transportation` for residents placed in the home (`residentsInHome`, Assignment
  chain), filters Upcoming / Needs outcome / Completed / Cancelled; Maintenance = walkthrough repair tasks + the
  `facility_maintenance` log; Daily Operations = tasks due today, today's appointments, incidents reported today
  (`incident_report`). Facility Licensing = this home's licensing items
  (`licensing_item_summary` by `facility_id`, Licensing seats only, linked to `/licensing/:id`); Facility Information's
  attachments box = files on this home's live tasks (`task.attachments`). The old Weekly Walkthrough tab is offered nowhere
  (care-home page and caregiver portal); the guided visit replaced it. No care-home screen reads `ComplianceTask` any more;
  nothing was deleted.
- **Licensing & Ombudsman Visits tab (2026-12-22, migration `20261222093100`).** Care-home tab `visits` (`FacilityVisitsTab.jsx`, rules
  `src/lib/facilityVisits.js`, calls `facilityVisitsApi.js`; deep link `/care-home?facility_id=..&tab=visits`). It REUSES the CCLD visit
  tables (`facility_licensing_visit` + `facility_licensing_deficiency`), so a visit logged here also shows in Operations > Licensing and
  the header chips. New columns: visit `visit_agency` ('licensing' | 'ombudsman'), `cited` (NULL on older rows), `leadership_notified_at`;
  citation `responsible_user_id` / `responsible_name` / `task_id` / `leadership_notified_at`. A citation's "Cited for" is a starter list of
  Title 22 reasons (unchecked against the official text; section number only where well known) plus "Other" write-in, stored in
  `regulation_title` / `section_cited`; plan of action = `poc_text`; correction due date = `poc_due_date`. **Who:** executive_director,
  app_manager, home_director, compliance_manager, office_manager (`is_facility_licensing_access()`) for any home, and an Administrator
  Overseer for her OWN homes (`can_use_facility_visits(facility)`). The overseer gets home-scoped READ on the two tables (the old blanket
  overseer lock on the visit table is now a restrictive read lock that lets her homes through, plus unchanged insert / update / delete
  locks) and writes only through the RPC; she cannot upload documents, open allegations / penalties / licenses, or remove a citation.
  **Every write is `facility_visit_save()`** (SECURITY DEFINER, one transaction): it saves the visit and citations, keeps ONE task per
  citation (`task_type 'facility_visit_correction'`, assigned to the responsible CRM person, due the DAY BEFORE the correction due date,
  high priority; re-dating moves the same task, clearing / overturning / removing the citation or the person cancels it) and writes one
  in-app `system_alert` per active Team Lead / Home Director / executive the first time a citation is recorded (once per citation,
  no names, no email). Responsible people are chosen from `facility_visit_responsible_candidates()` (executive / home director / team lead /
  office manager, or an overseer of that home) or typed ("Other": no task). An overseer cannot change the date or person on a task assigned
  to her (the existing task guard; she uses "Ask for more time"). Proof: `bash scripts/verify-facility-visits-sql.sh`.
  **Photos and documents on the form (2026-12-29, migration `20261230104500`, owner request).** Choosing "Cited" opens the first
  citation box at once. Every seat that can use the tab, the overseer included for her own homes, can "Take photo" or "Add files" on
  the form (new or existing visit); the files are kept on the form and uploaded when Save succeeds, to `<home>/licensing_visit/` in the
  private `facility-documents` bucket, then recorded by `facility_visit_attach_document(visit, path, ...)` (SECURITY DEFINER: the caller
  must pass `can_use_facility_visits(home)`, the path must be that home's visit folder, and the object must exist and be the caller's).
  Licensing_visit objects and rows: READ = licensing seats or an overseer for her homes; ADD objects = the same; direct row insert,
  update, remove and object change / remove stay licensing seats only (the overseer still cannot delete). An existing visit lists what
  is already attached ("Already attached", view only for the overseer).
  **Responsible person, Type A / B, who was on site (same migration, owner rules 2026-12-29).** "Who is responsible" lists ONLY the
  home's Administrator Overseer and the home's administrators (`facility_visit_responsible_candidates(home)` returns `user_id` or, for an
  administrator with no CRM login, `staff_id`, plus `role`): an administrator = active staff with an active `stationed_administrator` role
  row at the home or an administrator certificate on record there. Executives, Home Director, Team Lead and office manager are no longer
  offered and the database refuses them; "Other (type a name)" is gone (an older typed name is kept until changed). A pick is saved as
  `responsible_user_id` or the new `responsible_staff_id` (a staff pick whose `contact_email` matches an active login is saved as that
  login). Each citation needs a type (`deficiency_type` `type_a` / `type_b`, the existing column). The correction task (still one per
  citation, kept by `facility_visit_sync_tasks`) is due ON the correction date for Type A (usually due the next business day) and the day
  before for Type B; it goes to the picked login, or, for an administrator with no login, to the home's overseer (only when the home has
  exactly one), with "Responsible: <name> (no CRM login ...)" in the description. **Who was on site** at the visit: table
  `facility_visit_onsite_staff(visit_id, staff_id, shown_as)` (RLS on, no client grant), pick list `facility_visit_onsite_candidates(home)`
  (the licensee(s), administrator(s) and caregivers shown on that home's staff list through `staff_shown_on_home_list`, so a Home Director or
  Team Lead never appears unless she is one of those), read with `facility_visit_onsite_list(visit)`, replaced with
  `facility_visit_set_onsite(visit, staff_ids)` (a person already saved is kept even if they later left the home). All three need
  `can_use_facility_visits(home)`. Each person is a link to the staff record, so caregiver onboarding can read who needs POC training.
  **Fill from a scanned report (2026-12-29, migration `20261230111500`, edge function `read-visit-report`, owner request).** The visit
  form has a "Fill from a scanned report" box: "Scan report" (phone camera) or "Choose file" (photo or PDF of a LIC 809 / 809D / 9099 or an
  Ombudsman report). The file is uploaded to `<home>/licensing_visit/` like any visit photo, then `read-visit-report` (declared,
  `verify_jwt` on) calls `facility_visit_report_read_start(home, path)` AS THE CALLER (needs `can_use_facility_visits(home)`, the path
  directly in that home's visit folder with an image or PDF extension, the object uploaded by the caller, at most 20 reads per login per
  hour and 200 a day for everyone), downloads it with the service role and asks the AI model (ANTHROPIC_API_KEY; model in
  `VISIT_REPORT_MODEL`, a code default otherwise) for the date, agency, inspector, cited yes / no and each citation (Type A / B, section,
  what it said, plan of correction, correction due date), and, for a complaint report (LIC 9099, owner report 2026-12-29), the kind of
  visit, the complaint control number, the visit times, who the evaluator met with, each allegation and its finding, the overall result
  and the evaluator's phone; those go into Notes as a short summary when Notes is blank (`reportNotesSummary`). Rules:
  `supabase/functions/_shared/visitReportRead.ts`. The model is told to copy no resident names; the only staff name it returns is
  "met with". The answer only FILLS the form (`applyReportRead` in `src/lib/facilityVisits.js`: blank fields only,
  a section is matched to the reason list, otherwise "Other"); nothing is saved until the person checks it, picks who is responsible
  and presses Save, and the scan is then attached to the visit through `facility_visit_attach_document`. `facility_visit_report_read`
  keeps who / which home / which file / ok or failed and the reason only, no report text (RLS on, service role only;
  `facility_visit_report_read_finish` is service role only). Caveat: the report is sent to an AI service, the same open privacy
  agreement question as the medication-list reader. Proof: `bash scripts/verify-facility-visit-report-scan-sql.sh` (local PG16).
  **Citation types, several files, civil penalty (2026-12-29, migrations `20261230161500` + `20261230161600`, owner request).** The
  citation type list is Type A, Type B and **Technical violation** (`deficiency_type 'technical'`; its task is due the day before, like
  Type B). Take photo and Add files both take several files at once. "Who is responsible" lists the home's overseer and its administrators
  even while their login is set not to take tasks (`exclude_from_task_assignment`, the four overseers until they start); the option says
  "not taking tasks yet" and that citation's task goes to the fallback until it is switched off. **Fallback = the Team Lead, not the Home Director (2026-12-30, migration `20261231235950`):** the Home Director is for escalation only; `facility_visit_fallback_director()` and `staff_onboarding_recipients()` try the named Team Lead (`staff_association_assignee`), then any Team Lead, and the Home Director is last for citations only. A home goes back to its overseer by itself once that person has a login that takes tasks. **Repeat citation:** a
  citation whose EXACT VIOLATION matches one at the same home within the repeat window is flagged on the form and counted in the save
  answer, because a repeat brings an immediate civil penalty; it does not create a penalty by itself. **Exact violation (2026-12-29 meeting,
  Home Director's rule; migration `20270103150700`):** each citation carries `facility_licensing_deficiency.violation` (short text, max 300,
  required on the form, a list of common ones offered plus the ones used before at that home; a scan never fills it). One code section holds
  several violations (87411: no fingerprint clearance, fingerprinted but not associated, fingerprinted but not cleared, TB test), so the
  reason and the section do not decide a repeat: the violation does (case and spaces ignored; a citation with no violation is never a
  repeat). `findRepeatCitation` on screen and `facility_visit_save` use the same match. The window is the `overseer_rule` row
  `citation_repeat_window_months` (seeded 6, read by `citation_repeat_window_months()`: whole months 1-36, else 6; the screen asks it, the
  task text says it). The 6 is the Home Director's recollection, not checked against the official code: change the row, not code. **Civil penalty:** every licensing visit asks "Was a civil penalty imposed?" (`facility_licensing_visit.civil_penalty_imposed`).
  Yes needs an amount, a due date and a photo or file of the notice (it shows where to mail the payment). It is stored in
  `facility_visit_civil_penalty` (status awaiting_invoice -> ready_to_pay -> paid, or cancelled) with files in
  `facility_visit_civil_penalty_file` (kind notice / invoice / receipt, folder `<home>/civil_penalty/<penalty>/` in the private
  facility-documents bucket, recorded only by `facility_visit_penalty_attach`). Saving creates a task for the home's overseer (type
  `civil_penalty_invoice`, due 30 days after the visit): watch the mail and bring the invoice to the office. When that task is approved
  (trigger `trg_task_civil_penalty_done`, migration `20261230161600`), the penalty moves to ready_to_pay and accounting gets a task (type
  `civil_penalty_payment`, `facility_visit_penalty_payer()`: the first active accounting_manager, else executive_director). Only the
  penalty's OWN mail task moves it (`mail_task_id = task.id`). Paying is recorded ONLY by Mark paid on Civil Penalties
  (`civil_penalty_mark_paid`, date and note), which closes the pay task; the pay task's own Mark done is hidden and refused.
  **Guards (independent review 2026-12-29, migration `20261230161650`):** `task_civil_penalty_guard` stops a signed-in login inserting,
  deleting or re-typing a civil penalty task, editing its wording, or changing the pay task's status; `facility_visit_civil_penalty_keep`
  refuses deleting any penalty that is not taken off (cancelled) by any route, a visit or home cascade included (break glass:
  `set local app.civil_penalty_allow_delete = 'on'`). Once ready_to_pay, only a `can_pay_civil_penalties()` seat may change the amount or
  due date (the open pay task's title and due date follow), take it off, or put back one that already reached accounting; a visit with a live penalty cannot become an ombudsman visit;
  the amount is read exactly as typed (digits, at most 2 decimals, under $1,000,000; never rounded; the screen accepts commas only as
  thousands separators). Taking the penalty off before then cancels its tasks. It is a record only: no money table
  is written, and the check is still written the usual way. **Payroll > Civil Penalties** (`/civil-penalties`, `src/pages/CivilPenalties.jsx`)
  lists them by status with the files and a Mark paid dialog (receipt upload optional). **Who:** read the list and mark paid =
  `can_pay_civil_penalties()` / `canPayCivilPenalties()` (primary or backup role accounting_manager, office_manager, executive_director,
  app_manager); a home's penalties on the visit form = `can_use_facility_visits(home)`; both tables RLS on with no client grant, every
  function SECURITY DEFINER with PUBLIC and anon revoked. The older `facility_licensing_penalty` table (Operations > Licensing, per-day rate)
  is separate and had 0 rows on 2026-12-29. Proof: `bash scripts/verify-visit-type-penalty-sql.sh` (local PG16, 67 checks).
  **Saved visits, task wording, Delete (2026-12-29, owner request; migrations `20261230161700` + `20261230161800`).** The tab lists
  visits newest visit date first (`sortVisitsByDate`), each as one header line (date, agency, cited, how many citations and how many
  open, civil penalty); a click on the header (`VisitRow`) shows everything: notes, evaluator, who was on site, each citation with its
  plan, due date, person and task link ("No task yet" when none was made), the civil penalty and its files, and the visit's report,
  photos and files (`FacilityDocuments`, each opened by a signed link; view-only for a seat without `canAttachVisitDocuments`). **One
  task per citation** (already so; the single leadership alert is a heads-up listing them, not a task). The task **title is what to do**:
  `<Home #N Name>: [Repeat citation - ]<first sentence of the plan>`, falling back to `Fix <citation name>.`; the description has
  **WHAT HAPPENED** (visit, date, type, section, name, what the evaluator wrote, repeat) and **WHAT TO DO** (the whole plan, the
  correction date and why the task is due when it is, the responsible person, and to keep the proof on the visit). Tasks made before
  this keep their old wording. **Delete** (trash icon, licensing seats = `canRemoveCitation`, confirm dialog) calls
  `facility_visit_delete(visit)` (SECURITY DEFINER, `is_facility_licensing_access()` and not overseer-locked, PUBLIC and anon revoked):
  refused while the visit's civil penalty is ready to pay or paid; otherwise it cancels the open citation and penalty tasks (one
  `task_event` each), resolves the visit's `facility_visit_cited` alerts, deletes its `facility_document` rows and the visit (citations,
  allegations, penalty and on-site rows cascade) and returns the file paths, which the screen then removes from the private bucket
  (best effort; a file that cannot be removed stays private and unlinked). Migration `20261230161800` deleted the one test visit at Home
  #27 (dated 2025-02-19, made 2026-12-29) by its exact id, refusing if any task was attached; its file stays in the private bucket.
  **Proof of correction by email (2026-12-29, migrations `20261230235500` + `20261230235600`, owner rules).** Every citation on a
  licensing visit has a "Proof of correction email" panel (`CorrectionEmailPanel.jsx`, rules `src/lib/visitCorrectionEmail.js`, calls
  `src/lib/visitCorrectionEmailApi.js`). The visit stores the evaluator's email (`facility_licensing_visit.lpa_email`). The proof is
  photos, documents and signed training statements ("I, <name>, have read Title 22 CCR <section> and understand it."; finger signature,
  PDF made in the browser by `visitStatementPdf.js`, the sentence stored is the database's own from the citation's section), each
  uploaded to the visit and linked in `facility_visit_correction_file`. The database builds the email (`facility_visit_correction_build`):
  "Hello, Please see the attached correction for this home." + home name (no `#NN`), address, license number, the citation, visit and
  due dates, an optional line, the file list, signed with the company's name. **Sender = the home's company general address**
  (`facility_visit_correction_sender`: `llc_sender` active + verified, first `general_local_parts` at its domain; also the reply-to).
  It refuses to send while anything says "Sacramento Senior Care" (subject, message, sender, file names), or there is no evaluator
  email, no proof, no address / license, or the citation is closed. Send = `facility_visit_correction_prepare` (makes or reuses one
  `communication_thread` in that company's general inbox, `department_inbox_id '<llc>:general'`, `from_email` = the evaluator, a fixed
  subject with a short ref, so replies thread there), then `crm-send-messages` (`bypass_sandbox: true`, the person saw the preview; it
  saves the copy on that thread), then `facility_visit_correction_record_sent` (only against that saved copy's `resend_email_id`;
  idempotent): citation -> `poc_submitted` with today's date, its correction task approved, an open reply task closed. **Replies:**
  trigger `trg_comm_message_visit_correction_reply` (inbound rows only, never blocks mail) calls `facility_visit_correction_reply_task`:
  status "Evaluator replied" and one task `facility_visit_correction_reply` for the citation's task owner, due the next work day, with no
  reply text in it (a second reply refreshes it); sending again closes it. The whole conversation shows on the citation. Clearance
  still closes the citation as before. **Who:** `can_use_facility_visits(home)` (licensing seats, and the home's overseer); the three
  tables are RLS-on with no client grant; every function is SECURITY DEFINER, anon revoked. Removing a citation keeps the email record
  (`deficiency_id` set null). Proof: `bash supabase/tests/visit_correction_email/run_local_proof.sh` (local PG16).
- **Overseer cover and training pairs.** `overseer_cover` gives one overseer another's homes for a dated window (`docs/OVERSEER_COVER.md`). A training window can also **share work** (2027-01-01, migration `20270105030000`, `shared_work`, turned on by an executive on the training card): at that pair's homes both people see and complete each other's tasks, and under Training on Today either can take over a walkthrough, MAR check or scorecard the other started (`overseer_form_take_over()`; one owner at a time, every hand-over logged in `overseer_form_handoff`). A walkthrough either of them submitted shows as submitted on both Today pages (`20270105040000`). Duties, reminders and late alerts still go to one responsible overseer per home.
- **Overseer calendar, Phase A: database (2026-12-22, migration `20261223093700`; screens follow; switch `page_open.calendar` ships `"false"`).** Kristine's idea, owner rule: the calendar is a **view of the CRM, one source of truth**. `calendar_read(from, to, people)` reads, live from where they already live: holidays, her walkthrough visits (`walkthrough` + `walkthrough_visit`: real arrival / departure, minutes, location result, photos; practice and cancelled left out), her open duties (walkthrough / MAR check / scorecards from `overseer__duty_due` / `_submitted`, MAR and scorecards only while their `page_open` switch is on; a submitted walkthrough shows as its visit), her tasks by due date, resident appointments at her homes (`resident_transportation` via `appointment_task_home`), birthdays at her homes (`weekly_birthday_rows`), licensing visits (only for a viewer `is_facility_licensing_access()` lets in, so not overseers), time off (`time_off` via `staff.contact_email`) and cover (`overseer_cover`). Only what had no home before is stored: `calendar_entry` (activities she adds: caregiver training, resident visit, doctor call, meeting, purchasing, admin work, other; and meetings Leadership adds) and `calendar_entry_person` (whose calendar it is on; one meeting can be on several). What they produce goes back to the CRM: a follow-up is a real task (`calendar_entry_followup`, type `calendar_followup`, hers, due the date she picks), "put it in her queue" is a real task per overseer (type `calendar_entry`, Leadership only; moving the day moves it, removing the meeting cancels it), a resident-visit note is a normal resident note written by the screen and then linked (`calendar_entry_link_note`: her own note on that resident, made in the last 30 minutes), a resident appointment is made on the existing PCP & Transportation tab. Check-in / out (`calendar_entry_check`) is on the day only and saves location or "location off" (homes have no coordinates, so no distance check). **Who sees whom (`calendar__relation`):** herself; Leadership (`overseer__is_leadership()`) any active overseer; another overseer only after she turns sharing on (`calendar_share_set`), and then times, kinds and homes only (no tasks, appointments, birthdays, overdue count, and a resident name / note only where `overseer_can_access_resident` allows). An overseer adds only to her own calendar, at her own homes and residents; she cannot edit or remove an entry Leadership added. Entries are cancelled, never deleted. `overseer__role()` now calls a new `overseer__role_of(user)` (same body; same answer for every login); homes per person use the existing `overseer__own_homes_of`. Three tables RLS on, no client grant; every function SECURITY DEFINER, PUBLIC and anon revoked. The Add activity resident list is `calendar_home_residents(home)` (who lives in that home today via Assignment -> Bed -> Room; an overseer only for her own or covered homes). Proof: `bash scripts/verify-overseer-calendar-sql.sh` (local PG16, 82 checks). Rollback: `supabase/rollbacks/20261223093700_rollback_overseer_calendar.sql`. `task-reminder-sweep` reminds on the two new task types like any task.
- **Overseer calendar, Phase A: screens (2026-12-22).** Page `/my-calendar` (`src/pages/OverseerCalendar.jsx`, parts in `src/components/calendar/`, rules in `src/lib/overseerCalendar.js`, every call in `src/lib/calendarApi.js`). Day / Week / Month, Today and back / forward; a Mon-Fri strip on Day; tap an empty hour to add there. Tags: walkthrough and done duty = Auto-logged, her own activity = Manual, Leadership's = Assigned, tasks = Assigned, everything else = Reminder. Opening an item shows the **Connected CRM records** panel (walkthrough, photos, minutes, the home's history; or the resident, the note, the follow-up task, the queue task, check-in / out), each a link into the CRM. After a resident visit is saved the page asks "Add this note to the resident's account?" (never automatic); yes writes a care note through the usual `ResidentNote` path and links it. **Who:** route and sidebar item (Facilities > Overseer Calendar) for primary role `home_overseer` plus Leadership (`executive_director`, `app_manager`, `home_director`, `compliance_manager`; `canViewOverseerCalendar`, twin of `calendar__is_seat`). Leadership always sees it; an overseer only while `overseer_rule` `page_open.calendar` is `"true"`, or `"test"` for the login marked `exclude_from_task_assignment` (`calendarOpenFor`); while closed her sidebar item and phone tab are hidden and the page says it is not turned on. With it open her phone tabs are Today, My Homes, Calendar, Tasks, More (Residents moves to More). **On for every overseer since 2026-12-23** (test mode `20261224013700`, then `20261224043100` sets the switch to `"true"`). The sidebar item sits directly under Care Homes (Facilities); an overseer, who has no Facilities section, gets it as its own top-level "Calendar" item right after Tasks (`buildNavGroups`). Adding or changing an activity first reads that day for everyone it is for and, if one of them already has an activity, meeting or walkthrough visit overlapping the time, or a day off, shows an "already scheduled ... double-book?" pop-up (`findConflicts` / `conflictHeading`); "Book it anyway" saves, nothing is blocked, and a failed read never stops the save. Leadership's "For" list has a Select all box. Leadership picks Everyone (side-by-side Team day) or one overseer and may add an activity to one or more overseers' calendars, optionally into their task queue. "View as" does not change what it shows (the database answers for the real login) and blocks adding.
- **Overseer calendar, round 2: places, Doctor's appointment, Other reason, requests to join, moving a task (2026-12-23, migration `20261224180700`, Kristine's feedback via the owner).** Rollback `supabase/rollbacks/20261224180700_rollback_calendar_locations_invites_task_plans.sql`, proof `bash scripts/verify-calendar-round2-sql.sh` (local PG16: the round-1 checks again plus the round-2 checks). **Kinds** gain `doctor_appointment` ("Doctor's appointment", besides "Doctor call"); "Other" needs a reason (`calendar_entry.other_reason`, 200 characters). **Where** (`location_type` care_home / hospital / emergency_room / doctor_office / other, `location_name`, `location_address`, `location_facility_id`): a care home picked from the list stores its id and the database fills "Home #N Name" and the home's address; any other place is typed or picked from `calendar_places(type, resident)`, which suggests, from the CRM only: the active numbered homes (hers first), the resident's own doctor (`resident.current_pcp_name` / `pcp_address`, only where she may see that resident), places used before on the calendar, and ride destinations with an address (`resident_transportation`, hospital / ER / doctor only). There is no separate address book. The item shows the place with an "Open in Maps" link. A doctor's appointment points to the resident's PCP & Transportation tab for the ride or Modivcare (the existing ride form; nothing is booked from the calendar). **Requests to join** (`p_invites` on `calendar_entry_save`, `calendar_invitable()`, `calendar_entry_respond(id, accept)`): anyone with a calendar seat may ask any other active, non-excluded seat (overseers and the four Leadership roles; never a caregiver). Each person asked gets a `calendar_entry_person` row with `response 'invited'` and one task (`calendar_invite`, "Calendar request from <name>", due within 2 days, **no resident on it** because a colleague may work at another home); the request shows dashed on her calendar and in a "requests to join" list at the top of the page; Accept keeps it on her calendar and closes the task, Decline takes it off and closes the task; the creator sees each answer. Only someone who accepted may check in or add a follow-up; only the creator changes the entry. Taking a person off the list withdraws the request and cancels its task; moving the day moves an open request task; removing the entry cancels them. An invited overseer from another home sees time, title and place, never the resident or the notes. Leadership's "For" (straight onto an overseer's calendar) is unchanged, and now also offers "Me"; Leadership also has a "Mine" view. **Moving a task** (`calendar_task_plan`, `calendar_task_plan_set(task, date)`): the task's own assignee may show an open task on another day of her calendar (today to a year ahead); the task's due date never moves (the overseer due-date guard and extension rules still apply), it stays late after its due date, and the calendar says so. Three new tables/columns RLS-on with no client grant; every new function SECURITY DEFINER, PUBLIC and anon revoked. `task-reminder-sweep` reminds on `calendar_invite` tasks like any task.
- **Overseer calendar: phone notifications (2026-12-23, migration `20261224223500`, owner rule "Let's try it #2").** A real phone notification (Web Push, the same kind any app sends, shown at the top of the screen even with the CRM closed) the **morning of an activity** (from 7:00 AM Pacific, for activities starting at 8:00 AM or later, more than an hour away, when the person was on it before 7:00) and **one hour before it** (when the person was on it more than an hour before). Who: every person on the activity whose `calendar_entry_person.response` is `accepted` (their own, one Leadership put on their calendar, or a request they accepted), still an active calendar seat (`push__can_use` = active login + `calendar__is_seat`), on an activity that is not cancelled. Unanswered or declined requests, caregivers and inactive logins get nothing. The text is the kind of activity, the time and the place (`location_name`, else the home name without `#NN`), **never the title, the notes or a resident's name** (it shows on a locked screen); tapping it opens `/my-calendar?date=<day>`. A moved activity (new start time) gets new reminders; each reminder goes out once (`calendar_push_sent`, claimed before sending). **Turning it on:** the "Phone notifications" card on the calendar page (`PhoneNotificationsCard`, rules `src/lib/calendarPush.js`, calls `src/lib/calendarPushApi.js`): "Turn on for this phone" asks the phone once, registers `/push-sw.js` at its own scope `/push-sw/` (so the `/sw.js` kill switch at `/` is untouched; the push worker has no fetch handler and no cache) and saves the phone through `push_subscribe` (at most 10 phones per person; a shared phone signed up by someone else moves to them); "Send a test" (sent 15 seconds later, so the person can go to the Home Screen or lock the phone first: an iPhone shows nothing from the CRM while the CRM is open; the function answers at once and finishes the send with `EdgeRuntime.waitUntil`) and "Turn off for this phone". On a phone, toasts sit below the status bar (`ToastViewport` top padding `env(safe-area-inset-top)`). **A phone only gets its signed-in person's own reminders:** the browser records which login turned it on (`localStorage` `crm.calendarPush.owner`, set before subscribing); every sign-in and sign-out (`AuthContext` `runForSession` -> `syncPhonePushOwner`) makes the phone let go of the subscription when nobody or a different login is signed in (the push service then refuses that address and the next send turns it off on the server), and Log out first removes the phone on the server (`releasePhonePushBeforeSignOut`, at most 2 seconds). Leadership gets reminders only for activities they are on and accepted, never for others' calendars they can view. An iPhone shows notifications only for the CRM added to its Home Screen (the card says so). **Sending:** edge function `calendar-push` (declared in `supabase/config.toml`, `verify_jwt` on; pure rules in `calendar-push/rules.ts`) run every 5 minutes by cron `calendar-push-reminders` (`body.cron_token` from Vault `timesheet_cron_token` = its `CRON_TOKEN`); it reads `calendar_push_due()`, claims each reminder, sends with the `jsr:@negrel/webpush` library and records each phone's answer (`calendar_push_record`: a 404 / 410, or 5 failures in a row, turns that phone off). The Web Push signing key is made by the function on first use and kept in Vault (`web_push_vapid_public` / `_private`, through `push_vapid_init`, which keeps the first pair if two runs race); it is never in the repository. A signed-in caller must pass `push_status()` (42501 for anyone who cannot open the calendar). Tables `push_subscription` / `calendar_push_sent`: RLS on, no client grant; the sign-up functions are `authenticated` only, the sender's functions `service_role` only. Overseers get these notifications by owner decision (their other reminders stay tasks). Proof: `bash scripts/verify-calendar-push-sql.sh` (local PG16: round 1 + round 2 + notification checks).
- **Calendars for placement, office and executives; "Block out" on every calendar (2026-12-24, migration `20261225031500`, owner request).** Same calendar, extended: no second one. Rollback `supabase/rollbacks/20261225031500_rollback_calendar_groups_and_blocks.sql`, proof `bash scripts/verify-calendar-groups-sql.sh` (local PG16: the round-1 and round-2 checks on the old functions, then the migration applied twice, then 60 more checks). **Groups** (`calendar__group_of(role)`, one place; JS twin `calendarGroupOf`, drift-tested): `overseer` = `home_overseer`; `placement` = `placement_agent`; `office` = `office_manager`, `accounting_manager`, `resident_services_coordinator`; `executive` = `executive_director`, `app_manager`; `leadership` = `home_director`, `compliance_manager` (unchanged: they see overseers only). `calendar__is_seat` now includes every one of those roles (so `calendar_people`, `calendar_read`, the save functions and the phone-notification eligibility `push__can_use` follow it; the push code was not touched). **Who sees whom (`calendar__relation`):** herself; an **executive sees every calendar of every group** (`calendar__is_exec`) and may put an activity on any of them (the 'leadership' relation, with the same task-queue option); Home Director / Team Lead see overseers only, as before; a person in overseer / placement / office sees a colleague **in the same group** only after that colleague turns sharing on (`calendar_share_set`, same-group only; times, kinds and homes, never tasks or residents they cannot open), never another group. A non-overseer seat may pick any active home on an activity (she has no home list); an overseer is still limited to her own and covered homes. **Screens:** placement and office seats open `/my-calendar` by role (no page switch; the overseer's `page_open.calendar` switch is unchanged, and they get "Calendar" as a top-level sidebar item after Tasks, like the overseer). An executive sees the item as "Calendar" under Facilities and picks a view with buttons: **Everyone, Mine, Overseers, Placement, Office** or one person (`group:<name>` focus). **Block out** (all calendars, button on the toolbar): a person marks days she is away (vacation, out sick, personal day, other, up to a year, optional note) in table `calendar_block` (RLS on, no client grant), written only by `calendar_block_save` / `calendar_block_cancel` on her own calendar (cancelled, never deleted; a block can start up to 31 days back). It shows as a day out (`source 'time_off'`, so the double-booking warning counts it); **everyone else sees only "Out"**, she and executives (and Home Directors / Team Leads for overseers) also see the reason and note. A block-out does not reassign tasks, change due dates or notify anyone; when someone asks colleagues to join an activity, the dialog says "(out that day)" next to anyone blocked out or on approved time off (`calendar_out_on`: ids and names only, never the reason), and still lets her ask. Placement / office calendars show their own entries, tasks, holidays and block-outs; no lead-pipeline or placement-referral source is read yet (a later step).
- **Home #27 associations (2026-12-30, migration `20270101183700`).** The home had no `facility_association` rows; the 32 people with a staff record who are on the state roster notice dated 2026-12-03 were added (licensee and overseer by their roles, everyone else `other`, status `active`; inactive staff the state still lists carry a note that they should come off). Adds only, no task / alert / email (the table has only an `updated_at` trigger). One more roster person was added by `20270101234500` once the owner confirmed his name (33 rows).
- **Staff Association documents name their worker (2026-12-21, migration `20261221183700`).** `facility_document.staff_id`
  (nullable FK to `staff`, set null on delete). The care-home Staff Association tab's upload asks "Worker this document is about"
  and requires it for types `staff_association` / `lic500` (screen rule, `src/lib/staffAssociationDocs.js`; older rows stay
  NULL so there is no database CHECK). Each row shows the worker's name linked to `/staff/:id`, or "No worker linked" with a
  "Link worker" action, and the same file is listed on that worker's profile (`StaffLinkedDocuments`). The migration linked the
  2026-12-21 Golden Legacy upload and the Trello-imported confirmations whose notes name a worker, only where exactly one staff
  record has that full name. Reads fall back to the old column list until the column exists. No policy or grant changed.
- **Home Directors and Team Leads are kept off home staff lists (owner rule 2026-12-29, migration `20261230101500`).** A staff
  row is a "home leader" when its job title or any role row is `care_home_director` / `home_director` / `team_lead` /
  `compliance_manager` (legacy `care_home_admin` / `manager`), or its login (by `contact_email`) holds primary role
  `home_director` / `care_home_director` / `compliance_manager` (`staff_is_home_leader`). A leader shows on a home's list
  ONLY when at that home she is the licensee (active `licensee` role row), the administrator on record
  (`admin_cert_home.is_on_record` through her `admin_cert_person`), or a caregiver (active caregiver role row; a shift on the
  board alone does not count), and is then labelled as that role, never as Director / Team Lead
  (`staff_home_leader_exception`, `staff_shown_on_home_list`). The one place screens ask is `home_staff_leader_rows(home)`
  (SECURITY DEFINER, signed-in only, returns staff ids, a yes/no and the role key; no names), applied by
  `src/lib/homeStaffLeaderRule.js` on the care-home Staff tab, the Staff Association "Scheduled here" list and the LIC 500
  print. Before the function exists it hides leader titles only.
- **Scheduled here in the last 4 weeks, and the LIC 500 printout (2026-12-29, front end only).** The top of the care-home
  Staff Association tab (`ScheduledStaffCard`) lists everyone with a non-cancelled shift at that home on the scheduling board
  in the last 28 days (Pacific): role, shift count, weekdays, usual hours, last shift. Rules in `src/lib/homeScheduledStaff.js`,
  reads in `src/lib/homeScheduledStaffApi.js` (an overseer reads `schedule_assignment_overseer`, everyone else
  `schedule_assignment`; names from `readTableFor('staff')`). "Schedule board" opens `/scheduling?home=<facility_id>`, which
  now pre-selects that home for every seat (it was view-only seats before). "Print LIC 500 roster" opens a printable page laid
  out like the CDSS LIC 500 Personnel Report (facility name without `#NN`, facility number = `care_home_license_number`,
  prepared by, date; name, job title, first shift here, days and hours on duty, license number left blank; signature line).
  "First shift here" is the earliest shift on the board at that home, not a hire date (staff has no hire-date column). For an
  overseer a worker outside her staff directory scope shows as "Name not available". Not built (owner, 2026-12-29): a staff
  pool per LLC that becomes the LIC 500 for every home in that LLC.
- **Caregiver onboarding and training, database part (2026-12-29, migrations `20261230124000`, `20261230124500`, `20261230125000`, rollback Overseer-kind tasks skip logins set to "Don't assign tasks" and go to the Home Director, then Team Leads, then the app manager (migration `20261230134500`). Screen: the "Onboarding and training" card on the staff profile (`StaffOnboardingCard`, calls only the onboarding functions through `src/lib/staffOnboardingApi.js`): hiring steps, associations, per-company health/TB and hours, a timed session start/stop, and a print button; it draws nothing for a seat the database refuses. **Turned ON 2026-12-29** (migration `20261230141500`: switch true, daily job active, first run in the migration). **POC training (migration `20261230143500`):** the visit form has "Is POC training now required for the staff?" (`facility_visit_poc`); when yes, each person on the visit's on-site list gets one row to record the POC training (`facility_visit_poc_training`, hours, trainer, date). Same gate as the visit (`can_use_facility_visits`); only on-site people can be recorded; no task is created. **Screens (2026-12-30, no migration):** the care-home Staff tab shows a "Training and onboarding at this home" table (`HomeOnboardingCard`, `staff_onboarding_overview`: people scheduled within 30 days either way or associated, with association, health/TB, initial hours, renewal due; it draws nothing when the database refuses); the scheduling board's shift dialog asks "Is this a training?" when `staff_llc_training_status` says the person never worked at that company and has not finished the initial hours (the existing trainee switch does the marking, still no pay effect); Care Home Reports gains "Staff missing a LIC 501" (executives, `staff_lic501_report`, CSV). **One association task per association (migration `20261230153000`):** association tasks go to one Team Lead listed in `staff_association_assignee` (locked table, changes only by migration); if that person is inactive or excluded it falls back to every Team Lead. The first run made a copy for each Team Lead; the untouched extra copies were cancelled, not deleted. **40-hour log (PR 2032):** the profile card has a "40-hour log" button per company that downloads a PDF laid out like the paper "Employee Orientation / 40hrs Training" form (`src/lib/trainingLogPdf.js`): topics with start/end dates filled from recorded hours, blank initial boxes and signature lines.
  `supabase/rollbacks/20261230125000_rollback_staff_onboarding_training.sql`; OFF until `overseer_rule staff_onboarding_enabled` is `true`
  and cron `staff-onboarding-sync-daily` is activated; the daily job is registered INACTIVE).** Association is per HOME, health screen / TB test
  and the 40 training hours are per LLC (`staff_home_association`, `staff_llc_onboarding`, `staff_training_entry`, `staff_hiring_record`,
  `training_module`; RLS on, no client grant, every read and write is a SECURITY DEFINER function). A person with no earlier shift at a home
  before the 30-day window gets an association task for the Team Leads; with no earlier shift in the LLC the overseer of the home gets TWO tasks
  (`staff_health_screen_tb`, `staff_training_first20`). Hours can be recorded in short timed sessions (`staff_training_session_start` / `_stop`, 8-hour cap, one open session per person per LLC); Stop writes an ordinary training entry, so renewal hours can accumulate in small pieces through the year. 20 hours recorded closes the first and opens `staff_training_next20` due hire date + 28
  days; 40 hours starts the yearly 20-hour renewal per LLC. Existing staff are NOT given tasks (only new pairs). Trainer is a certified
  administrator or a LIC 308 authorized representative. The overseer Staff list (`staff_directory`) now also shows anyone scheduled within 30 days
  back / 30 forward or with a completed association. Home Directors and Team Leads never show on a home's staff list unless licensee, caregiver
  or administrator on record (helpers in `20261230101500_home_staff_leader_rule.sql`). Team Hub has the 40-hour manual (homes under 15 beds) and
  the first-20 / next-20 six-bed manuals. Screens, the scheduling-board "Is this a training?" prompt, POC training and the LIC 501 executive
  report screen are not built yet; `staff_lic501_report()` exists.
- **Fire Extinguishers (added 2026-12-15, migration `20261215185000`).** Care-home page -> Operations -> Fire
  Extinguishers (`FireExtinguishersTab`, rules in `src/lib/fireExtinguisher.js`). One row per service visit in
  `facility_fire_extinguisher_service` (service date, expiration, vendor, notes; receipts are `facility_document` rows with
  entity `fire_extinguisher`); the home's current expiration is the latest on file. Read / write:
  `can_use_fire_extinguisher_records()` = primary role app_manager, executive_director, office_manager, compliance_manager,
  home_director, accounting_manager, resident_services_coordinator, or an active platform admin, and never an overseer
  login (`overseer_lock_applies()`); delete: platform admins only. Reminder: when the current expiration is 60 days out,
  `fire_extinguisher_sync_facility()` makes one task (`task_type 'fire_extinguisher_service'`, due 14 days before expiry,
  never before today) per Administrator Overseer of the home, else per active Team Lead, else the first app_manager. It
  runs on every save (AFTER trigger) and daily (`fire-extinguisher-reminders-daily`, 15:35 UTC). One task per person per
  record (unique index); saving a later expiration closes it as approved with a `task_event`; `task_fire_extinguisher_guard`
  refuses Mark done / submit before that, a hand-made copy, and a cancel by anyone but a platform admin. The overseer cannot
  open Operations, so her task tells her to send the receipt to her Team Lead or the office. No alert or email of its own;
  `task-reminder-sweep` reminds like any assigned task. Proof: `supabase/tests/fire_extinguisher/verify_local.sh`.
- **My Homes at any width.** `/care-home` with no `id` / `facility_id` / `practice` shows the overseer's My Homes list on a phone
  and on a computer (`OverseerCareHomeRoute`); it used to say "Care home not found." on a computer.
- Resident care records: notes (`resident_note`, written only through `note_*` RPCs; a follow-up snoozed 4 times needs a
  manager's approval for each further snooze, `note_request_snooze_approval` / `note_decide_snooze_approval`, see
  `docs/RESIDENT_NOTES.md`), MAR and pharmacy, appointments
  (`resident_transportation`), documents (some PIN-locked; `sensitive-doc-access`), insurance (`insurance_policy`,
  weekly check).
- **Overseers pick each resident's pharmacy (2026-12-29, migration `20261229202300`, owner decision).** On the Pharmacy card at the
  top of the MAR tab an Administrator Overseer can now pick a listed pharmacy or write in "Other" for residents in her own homes.
  Her save goes through `overseer_set_resident_pharmacy()` (SECURITY DEFINER, `overseer__is_overseer()` + `overseer_can_access_resident()`),
  which writes only the six pharmacy columns of that resident; she still cannot edit the shared pharmacy list
  (medications are the next bullet). Client switch `OVERSEER_PHARMACY_PICK_ENABLED` in `src/lib/pharmacy.js`.
  `generate_overseer_pharmacy_tasks()` (job `overseer-pharmacy-tasks-daily`, weekdays 15:26 UTC, plus one run at deploy) gives each
  overseer one task per home ("Pick each resident's pharmacy - Home #N", task_type `overseer_pharmacy`) listing the active residents
  with no pharmacy; same homes and one-overseer rule as the form renewal tasks, list rewritten each run, closes itself when empty.
  Homes with no overseer get no task. Proof: `bash scripts/verify-overseer-resident-pharmacy-sql.sh`.
- **Overseers add and edit medications (2027-01-01, owner decision; replaces the 2026-12-02 view-only rule).** On a resident's MAR
  tab an Administrator Overseer has Add Medication and the edit pencil, for residents in her own homes and in homes she covers
  today (a cover or training pair, until its end date). Switch `OVERSEER_MAR_EDIT_ENABLED` in `src/lib/marPhase.js`; the database
  decides the homes (`overseer_can_access_resident()` in the `medication` insert / update policies and the restrictive
  `medication_overseer_home_lock`). Every add and edit is kept in `medication_audit` (real login, time, old row, new row). She
  cannot delete a medication (she sets its status to Discontinued), or upload / review a medication list. She may scan a bottle
  (on since 2027-01-01). Dose
  logging is closed to her in the database too (restrictive `medication_log_overseer_no_insert` / `_no_update`, migration
  `20270104163000`), and the Log buttons stay hidden for every role: paper is still the record.
  Proof: `bash scripts/verify-overseer-medication-entry-sql.sh`.
- **Medication list upload, AI read, compare to the MAR (2026-12-24, migration `20261224041700`, edge function `read-med-list`).**
  On a resident's MAR tab (desktop and phone) the "Medication list" card lets an edit-level login upload an updated list (PDF or
  photo, one file per upload) and say whether it is the whole current list or only changes. The AI only READS the sheet
  (`_shared/medListRead.ts`: name, dose, how often, times, route, prescriber, the printed line, how sure); the comparison with the
  resident's active `medication` rows is plain code (`compareToMar`), and SQL re-validates it. The result is one proposed line per
  medication: **add / change / stop / already matches / unclear**, each showing the line of the sheet it came from. **The AI never
  changes the MAR.** A person presses Apply or Reject on each line (`med_list_line_decide`); Apply writes `public.medication` only
  then, refuses when the MAR row changed after the read, never deletes (stop = `status 'discontinued'`), never applies an unclear
  line, and never invents a start date or prescriber (left blank unless on the sheet). Times go in brackets at the end of
  Frequency, as the hand-entered MARs do. A medication missing from a "whole list" upload is proposed as a stop (medium
  confidence), but only when every row of the sheet was readable; a "changes only" upload never proposes a stop on absence.
  Tables `med_list_import` (also the cost log) and `med_list_import_line` (RLS on, SELECT only for the 'edit' level and for an
  overseer on her own homes' residents, no client write grant); private bucket `medication-lists`; functions `med_list_read_start`
  (caller; limits 20/login/hour, 15/resident/day, 200/day), `med_list_read_finish` (service_role only), `med_list_line_decide`,
  `med_list_import_close`. One gate, `med_list_can_review()` = `medication_access_level() = 'edit'` (client
  `canReviewMedList`, `src/lib/medListReview.js`); the Administrator Overseer sees the list read-only (she adds and edits
  medications by hand) and will approve only if that one function is changed. No resident name goes to the model and no alert, email or log
  carries a medication. The model call uses `ANTHROPIC_API_KEY`, optional `MED_LIST_MODEL`. Declared in `config.toml`, so a merge
  deploys it. Fax / low-stock messages to the pharmacy are NOT part of this (separate work). Proof:
  `bash scripts/verify-med-list-import-sql.sh`; tests `src/lib/__tests__/medListReview.test.js`. **Has an on/off switch**
  (`overseer_rule` `med_list_read_enabled`, migration `20270105041700`; **ON since 2027-01-01**, owner decision, migration `20270105193900`).
  Set to `false` by a migration, the upload button is hidden and `med_list_read_start()` refuses with `switched_off` before any model call.
- **Printed MAR, centrally stored record (LIC 622) and the extra medication fields (2026-12-31, migration `20270104160000`; draft until Troy
- **Monthly "Print next month's MARs" task (2026-12-31, migration `20270104160500`, ships PAUSED).** A recurring-task template with a new cadence `monthly_last_week_monday`: the copy is created on the Monday of the last business week of the month (last Mon-Fri work day's week; a holiday Monday moves by the template's non-work-day rule) and is due 4 work days later, the Friday, so MARs are in the homes by the 1st. Only `recurring_task_creates_on()` (live body plus one branch) and the cadence CHECK changed; the generator, cron and guard are untouched. Recipient role `office_manager` (backups included, shared) is a starting choice: an executive picks the recipient on the Recurring Tasks screen and unpauses it. Proof: `bash scripts/verify-recurring-print-mars-sql.sh`.
- **Matching, supply countdown and "Needs a person" (2026-12-31, same PR as the printed MAR; read-only, nothing stored or emailed).** `src/lib/medMatch.js` compares one medication across the med list, bottle label, MAR and LIC 622 in code (never the AI): any difference in drug, strength, number per dose, how often, clock times or route is reported; two 250 mg tablets against an order for one 500 mg is a difference even though the total matches; anything unreadable is "could not compare", never "same". The med-list review card shows "Needs a call" on a line whose own check disagrees with the AI. `src/lib/marSupply.js` + `MarChecksCard` (top of the MAR tab): new columns `bottle_start_date` and `days_supply` start a countdown for the whole bottle (default reorder prompt 14 days before run-out, `REORDER_LEAD_DAYS`; zero refills turns it into "call the doctor"); a missing start date is asked about 3 days after the bottle was entered; prescription-number problems (none, or one number on two drugs) and lines marked "call the prescriber" are listed. Nothing here changes a MAR line.
- **Printed MAR: duration written as text (2027-01-01).** Only a real end date entered by a person shades days after it. A Duration note like "21 days, refill by primary doctor" with no end date is never acted on (it can be a 21-day supply of a medication that continues): the sheet keeps the boxes open and prints "21 days noted, no end date: confirm with prescriber or pharmacy", and the MAR tab's "Needs a person" box lists the same line (`durationNeedsConfirm`, `src/lib/marPrintRules.js`). "Only from this date" on the Print dialog reprints only the sheets from a change onward.
- **Scan a bottle (2027-01-03, overseers and new medications added 2027-01-01 by `20270105041700`; MAR tab desktop and phone; MAR-edit seats, plus the Administrator Overseer for residents in her own and covered homes; the photo and label text are never stored).** `BottleScanCard` sends one shrunk photo to the edge function `read-bottle-label` (declared in `config.toml`, `verify_jwt` on), which asks the AI to copy what is printed (drug, strength, directions, quantity, refills, Rx number, pharmacy, fill and discard dates, days of supply when printed; it is told to leave out the patient). The gate and cost limits (40 per login per hour, 30 per resident per day, 300 per day) are `med_bottle_read_start()` (migration `20270104161000`, log table with RLS on and no grant, no resident name or medication in it). The person picks the medication, the label is compared with that line by `medMatch` (differences shown as "Needs a person", the order is never changed), and only the ticked supply boxes (Rx number, refills, pharmacy, quantity, filled, expires, days of supply, bottle started) are saved through the normal Medication update (`SCAN_SAVE_KEYS`). A bottle that is not on the MAR can start a NEW medication (`AddFromBottleDialog`): the Add Medication form is filled as printed (directions go in Frequency), anything unreadable is blank and named (`unclear`; if the reader is unsure but does not say of what, drug, strength and directions are all dropped), route and start date are always the person's, `newMedChecks` lists what needs a person (unreadable values, a form that no longer matches the label, the drug or Rx number already on the MAR), and Add stays grey until the person ticks that every box was checked against the bottle. A scan never changes a MAR line on its own. **ON since 2027-01-01** (owner decision, migration `20270105193900`; it shipped off). Switch: `overseer_rule` `bottle_scan_enabled`; while it is not true the button is hidden (`bottle_scan_enabled()`) and `med_bottle_read_start()` refuses with `switched_off` before any model call. Turn off by setting it to `false` in a migration. Proofs `scripts/verify-med-bottle-read-sql.sh` and `scripts/verify-overseer-bottle-scan-sql.sh` (overseer logins); rules `src/lib/bottleScan.js`.
  approves the print samples).** The MAR tab has a **Print** button (`MarPrintMenu`, shown to everyone who sees the tab; nothing is saved;
  the PDF code loads only when pressed) that opens either the **seven-day MAR sheets** for a month or the **LIC 622**. Group decision
  (meeting of 2026-12): sheets are seven days, the first on the 1st, so a 31-day month prints five (days past the month end shaded); PRN
  medications are merged into the same sheet (three dose slots per day: time, dose, reason, result, initials, plus a "not requested / not
  needed" box); scheduled medications A to Z first, PRNs A to Z at the end (`MAR_ROW_ORDER` in `src/lib/marPrintRules.js`; the group left
  alphabetical vs list order open); "Only from this date" prints just the sheets from a change onward. The layouts and MAR codes (WR, HP,
  R, H) follow the paper forms; **no company name is printed** and a home name is printed without its `#NN` prefix. LIC 622 "Admission
  Date" = the date the resident arrived at the CURRENT home (`currentHomeStart`, `src/lib/homeSince.js`) and is left blank with a warning,
  never guessed. Rules: `src/lib/marPrintRules.js`, drawing: `src/lib/marPdf.js` (jsPDF). `public.medication` gained 19 optional columns
  (prescription number, refills, pharmacy, date filled, expiration, quantity, custody, administration times, instructions, PRN + reason,
  sliding-scale text for meals and bedtime, weekdays, duration note, supply flag, change status new/changed/unchanged, "needs a call"
  flag + note); no policy, grant or function was touched, existing rows stay NULL, and the form sends a new field only when it has a
  value (so the site can go live before the migration). A line flagged "needs a call to the prescriber or pharmacy" prints shaded with
  that note; the CRM never decides it for the person. Not built yet: matching of list / bottle / MAR / LIC 622, start-date prompts and
  refill alerts, bottle scanning, the monthly "print MARs" task, pharmacy fax. Proof `bash scripts/verify-medication-fields-forms-sql.sh`;
  tests `marPrintRules.test.js`, `medicationFields.test.js`, `marPrint.render.test.js`.
- **Resident document types: Medi-Cal group (2026-12-31).** The Compliance Upload Document dropdown has its own "Medi-Cal" group (submission receipt, renewal packet, renewal letter, approval notice of action, approval letter, MC 382, MC 383, GEN 853, MC 604 IPS); the two older Medi-Cal types moved out of "Income / Payee" with their keys unchanged, so existing files keep their type. "MasterCare Breach Notice" is in "MC Wrap / Conversion Packet". No database check exists on `resident_document.document_type`; overseers do not see any of the new types (`OVERSEER_HIDDEN_MONEY`).
- **Medi-Medi policy option (Insurance tab, 2026-12-24).** Policy Name dropdown offers "Medi-Medi (Medicare + SSI)" with an on-screen hint: Medicare plus Medi-Cal that came automatically through SSI, no separate county renewal. The label deliberately omits "Medi-Cal": `sync_insurance_renewal_due_alerts()` matches `policy_name ilike '%medi-cal%'` and the mailing-address section uses `includes("Medi-Cal")`, so a Medi-Medi policy raises no renewal alert and shows no mailing-address verify. It gets the Medicare/Social Security address reminder. `coverage_lapse` rules only look at the exact Anthem policy name, so nothing changes there. No migration.
- **Medi-Cal mailing address (Insurance tab).** "Verify Mailing Address" (card button, and now also inside the policy's Edit
  window) saves through `save_insurance_mailing_address` only (one save path: address, confirmed date and alert clearing).
  Who sees it: `canVerifyInsuranceAddress()` in `permissions.js` = primary role OR a backup role in `additional_roles` of
  `resident_services_coordinator`, `accounting_manager`, `home_admin`, `executive_director`, `app_manager` (so a Team Lead
  holding Resident Services as an additional role, e.g. Julie Vunimatana, has it). The RPC has no role list of its own
  Migration `20261225140000_insurance_mailing_address_gate.sql` puts the same role list inside the RPC (primary or additional
  role, or platform admin) and sets the "confirmed by" name in the database from the signed-in login (`p_saved_by` is ignored
  for a signed-in caller); executive_director / app_manager / platform admin are recorded as "Leadership", never by name.
  Overseers are not on the list. Proof: `runuser -u postgres -- bash scripts/verify-insurance-address-gate-sql.sh`.
- **Insurance coverage lapse (MasterCare / Anthem).** A lapse is a `coverage_lapse_event` row, written by "Mark Coverage
  Lapsed" on the Insurance tab or by a Lapsed save on `/weekly-insurance-check`. **Saving a lapse never pauses billing**
  (owner decision 2026-10-28; migration `20261216051500_coverage_lapse_notice_tasks.sql`). The 30-day clock runs from
  `notice_received_date` (the date the breach/lapse notice came in), entered in the dialog, on the weekly check, or later on
  the Insurance tab banner. `coverage_lapse_sync()` (trigger on save + cron `coverage-lapse-daily` 15:35 UTC, active
  residents only) raises: a high-priority `coverage_lapse_followup` task for the RSC (`weekly_insurance_rsc_assignee()`),
  due today and recreated the next day while the lapse is open (one open copy, unique index); an executive alert when no
  notice date is set (resolved when it is added); on notice + 30 days, if MasterCare billing is still on, one
  `coverage_lapse_pause_billing` task for the first active `accounting_manager`; executive alerts when the RSC task is
  untouched 3 days or the accounting task 2 days. Billing is paused only by `coverage_lapse_pause_billing(lapse, dry_run)`
  ("Pause billing now" on that task, which first shows a "Pause billing?" confirm saying MasterCare billing stops as of today; `accounting_manager` / `executive_director` / `app_manager` by primary role): it turns
  off `billing_active` / `recurring_enabled` on the resident's active MasterCare profiles only, stamps the lapse
  (`paused_billing`, `billing_paused_at/_by`) and closes the task. Closing the lapse (re-established) cancels the open lapse
  tasks and resolves its alerts; billing that was paused stays paused until the wrap is redone. A resident whose MC profile
  was paused for an open lapse stays on the weekly insurance list (`v_insurance_verification_targets`). The task/pause
  columns are refused to a direct signed-in write (trigger). **Final bill after a pause (owner decision 2026-12-26,
  migration `20261227064500_lapse_paused_final_invoice.sql`):** when a resident whose MasterCare profile is paused for a
  lapse is discharged or moves home, the final bill covers only days still owed: unbilled days up to the day before
  billing was paused (Pacific; `billing_profile_lapse_last_owed_day(profile)`, NULL when the profile is not lapse-paused).
  Nothing owed means no final bill, and the skip says "billing paused for insurance lapse; nothing owed". On a transfer a
  paused profile is billed from the day after its last invoice (never before the month of the pause) at the old home; every other
  profile is billed exactly as before. Proof: `runuser -u postgres -- bash scripts/verify-lapse-paused-final-invoice-sql.sh`.
  Not built: deciding whether lapse months are billed after a backdated reinstatement.
- **Documents that carry an SSN (Cheema packet, Social Security Card).** They upload like any document into
  `resident-documents`, but the file is locked in place (migration `20261216003000`): `resident_locked_object` lists every
  such object (filled by a trigger on `resident_document`, never emptied by a client), and a restrictive storage policy
  refuses those objects to every signed-in login (read, sign, overwrite, delete). `SensitiveDocLink` opens them through
  `sensitive-doc-access` (view only), which checks the one PIN and `can_open_pin_locked_doc(type)` on the server and
  returns a 60-second signed link. A direct retype / repoint of such a row is refused (`_guard_ssn_resident_document`).
  Deleting the row leaves the file locked. No file was moved or copied. Proof: `supabase/tests/ssn_documents_storage_lock/`.
- **Staff PIN-locked documents** (staff profile > Documents card, lock icon). Types `w9`, `ach`, `social_security_card`,
  `passport`, `photo_id` (passport / photo ID / SS card added 2026-12-16, migration `20261216084500`), in the private
  `staff-sensitive-documents` bucket, opened only through `sensitive-doc-access` after the PIN. Who opens which type:
  `can_open_pin_locked_doc(type)`: the document seats open all five; Team Leads and Home Directors open W-9, Social
  Security Card, passport and photo ID (owner 2026-12-16), never ACH. Type list in three synced places:
  `src/lib/staffSensitiveDocTypes.js`, the edge function's `STAFF_DOC_TYPES`, the `doc_type` CHECK
  (`staffSensitiveDocs.test.js`). The older "ID / Passport" tab (`care_home_file`, unlocked, 19 files) is kept, labelled
  "old, unlocked"; its files were not moved.
- Rides a home pays for itself with no PNI account behind it (TKT-01086): payer `home_covered` ("Home covers (no PNI)")
  on `resident_transportation.who_pays`, with the charge typed in `covered_charge` (required, > 0) and
  `covered_recovered_on` / `_note` set by "Mark recovered" on the resident's Transportation tab. No driver, no payout
  (`payout_status` excluded) and no PNI entry. The tab shows "Home is covering $X on N rides, still to recover" and
  groups those rides first. Rules: `isHomeCovered` / `ridesToRecover` / `amountToRecover` in `src/lib/transportRides.js`;
  CHECK `resident_transportation_home_covered_check` keeps the charge and recovery fields to this payer only.
- Resident charge vs driver pay (2026-12-15): `ride_total` (= `coalesce(override_total, calculated_total)`) is what
  the RESIDENT is charged and drives the PNI charge (`transport_ride_pni_sync`). `driver_pay_amount` is what WE pay
  the driver; NULL means "same as `ride_total`" (every ride before this change). Generated `payout_amount` =
  `coalesce(driver_pay_amount, override_total, calculated_total)` is what Transportation Payouts lists, totals and pays
  (`record_transport_payout`, `transport_payout_allocations`, the void-restore guard, `transport_payout_history`).
  A write-in driver's ride form asks "Who drove?": outside driver (pay = ride total), our overseer / staff (typed pay,
  e.g. $50) or in-house / family (pay $0: `payout_status` `excluded`, never on the payouts screen; the resident is
  still charged). A paid ride's `driver_pay_amount` is locked like its price. Rules: `driverPayAmountFor` /
  `ridePayAmount` in `src/lib/transportRides.js` / `transportPayouts.js`; migration `20261215181500`.
- Two questions on every driver ride (2026-12-23, replaces the "Who drove?" choice): "Are we paying this driver?"
  (yes + amount -> `driver_pay_amount`, Transportation Payouts and the driver's 1099 payout history; no -> 0,
  `excluded`) and "Are we charging the resident?" (yes + amount -> `who_pays` resident_rp / backbill and the PNI back
  bill through `ride_total`, `override_total` holding the typed charge when it differs from the calculated rate;
  no -> `who_pays` llc, no PNI charge). Listed drivers (Jim $65) and write-ins (a caregiver $50) work the same way,
  so the typed pay never becomes the resident charge. A write-in's rate is the pay on a new ride and kept on edit; an
  unchanged re-save leaves money and payer columns out (paid-ride lock); a ride whose payer was set to Modivcare /
  pays company directly / home covers keeps its payer and amounts. Rules: `rideFormError` / `buildRidePayload` /
  `payChargeFromRecord` in `src/lib/transportRides.js`, fields in `TransportRideDriverFields.jsx`. Completion gate
  (owner decision 2026-12-23, migration `20261224123500`): `transport_ride_pni_sync` creates a NEW PNI charge only
  once the ride's status is `completed` (the overseer's day-after "mark completed", or a ride entered as completed);
  a charge that already exists keeps its old behaviour. Until then the ride card says "charged after the ride is
  marked completed". Driver payouts have no such gate (some old rides were paid while still "scheduled").
- Family / responsible party appointments (2026-12-23): third "Who is driving?" choice. `transport_type` 'family',
  `who_pays` 'family': a reminder only, no driver, pay, charge or Modivcare fields, never on payouts (`excluded`) or the
  PNI back bill, no payer dialog. The overseer's day-before / day-after tasks are made as for any appointment. CHECK
  `resident_transportation_family_no_money_check` (migration `20261224110700`) refuses a family row with a driver,
  pay, payout or PNI link.
- Modivcare notice (2026-12-23): the 6-day date floor, the "Pre-scheduled 6+ days in advance" switch and the "Date
  booked with broker" box are gone. A Modivcare date fewer than 6 business days (Mon-Fri) out shows a soft warning
  ("Don't forget: Modivcare requires a minimum of 6 business days notice for appointments.") and still saves.
  `prescheduled_6_days` / `scheduled_on` are no longer written; saved values stay. Rule:
  `needsModivcareNoticeWarning` in `src/lib/transportationType.js`.
- Card payouts (2026-12-15): Record Payout offers "Credit / debit card" for a driver paid by a company card (Square,
  Stripe and the like). Only the card's last 4 digits are kept (reference `Card ending NNNN`); no bank account and NO
  `check_register` row, because no money leaves a CRM bank account. The `contractor_payment` row is method `other`,
  `taxable_1099 = false` (the card processor reports it, so it stays out of the 1099-NEC total), and its rides are
  marked paid like any other payout; voiding it puts them back to unpaid. Rule: `isCardLast4` in
  `src/lib/transportPayouts.js`; migration `20261215183000`.
- Correct this payout (2026-12-15): on the Paid tab, a recorded payout has "Correct this payout". Type the corrected
  driver pay on any of its rides and a reason, Preview, then Save. `correct_transport_payout(payment, ride_pay, reason,
  dry_run default true)` (payroll seats, `can_run_payout()`) changes the rides' `driver_pay_amount`, the payment's
  gross / net and ride snapshot, and the check register entry's amount and coding together, and stamps a dated note
  on the payment and the check memo. The resident charge and PNI charge never change. Refused once the check is
  cleared, matched to a bank line or void (record a separate correcting entry then), for $0 pay (void and re-record
  instead), and for a ride not on the payout. The paid-ride guards allow exactly those fields only while the
  transaction-local flag `app.transport_payout_correct` is on. Migration `20261215190000`.

### 6.10 Security records, incident report clock and security logging

Added 2026-12-15 (migration `20261216004000_security_records_and_logging.sql`, rollback in `supabase/rollbacks/`,
rolled-back live proof `supabase/tests/security_records_and_logging/`, tests `securityRecordsAndLogging.test.js`).

- **Records.** `/security-incidents`, `/access-reviews` and `/hipaa` (BAA and risk assessment tabs) now have their
  tables: `security_incident`, `access_review`, `business_associate_agreement`, `risk_assessment`. Read, add and edit:
  `can_read_security_logs()` only (it_department, app_manager, executive_director, or a platform admin with no
  functional role). No delete for anyone signed in. `created_by` / `created_at` are stamped by the database.
- **Incident report clock.** An incident marked "Must be reported to a partner" gets `external_report_due_at` =
  detected time + the window (default 24 hours, editable). `security_incident_clock_sweep()` (cron
  `security-incident-clock`, every 15 minutes) raises a `security_alert` and a personal `system_alert` to every security
  seat at "logged", "due within 6 hours" and "overdue"; recording `external_reported_at` (who is stamped by the
  database) or closing the incident resolves them. **The CRM never sends the report.** A person sends it and records
  the time. Alerts carry no incident detail, only a link.
- **Resident record views.** `/residents/:id` and the phone resident page call `record_resident_record_view()`: one
  `audit_log` row (`event_category 'access'`, action `record_viewed`) per person + resident + screen every 15 minutes.
- **Access changes.** Changes to the access columns of `user_profile`, `functional_assignment` and
  `user_facility_access` write one `audit_log` row (`event_category 'security'`, `access_granted / access_changed /
  access_removed`). PIN hashes and attempt counts are never copied. A PIN lockout also raises a `security_alert`.
- **Security Ops feed.** `activity_log` is append-only for signed-in logins (two restrictive policies).
- **Access report.** The Access Reviews page shows "Who has access right now" from `security_access_report()`: every
  login with roles, two-step enrolment, ban and last sign-in, plus database roles that bypass row security; CSV export.
  It cannot see who holds the Supabase dashboard or a service key.

---

#### Administrator Certificates: documents per certificate and the editable packet checklist (added 2026-12-23)
`admin_cert_file` gains `kind` (certificate / approval_email / exam_results / mailing_receipt / other; existing rows = certificate), an optional `note` (200 characters) and a removal record (`removed_at/by/reason`, reason 5 to 200 characters). Only `kind = 'certificate'` keeps the one-current-file rule. **Removing a document hides it** (the row and stored file stay): only `executive_director` / `app_manager` (`is_exec_projects_access()`) may, only through the owner-rights function, and a removed row is readable by those two only. `admin_cert_packet_template` holds the packet checklist items (seeded from the old hard-coded lists, same keys so saved ticks still match); the five tab seats read it, only the two executive roles add, rename, reorder or hide an item (no delete). Migration `20261225151500`, rollback in `supabase/rollbacks/`, screens in `src/components/admincerts/`. Supersedes the duplicate pair #1506/#1507.

## 7. Scheduled jobs (pg_cron, live 2026-12-14; times UTC)

Active: `run-recurring-billing-daily` 13:00, `billing-date-reconcile` 11:30, `run-recuperative-autostop-daily` 12:30,
`admission-catchup-retry-daily` 12:40,
`refresh-compliance-alerts-daily` 14:00, `sync-payer-auth-tasks-daily` 14:10, `run-collections-automation-daily` 14:30,
`check-wrapped-unbilled-mc-lt-daily` 14:35, `resolve-promises-daily` 14:40, collections worklist 14:44-14:50,
`notify-delivery-queues` 14:52/17:52/20:52, `task-reminder-sweep-daily` 15:00 (+ `-2` to `-5` at 15:10/15:20/15:30/15:40), `close-lapsed-pay-periods` 15:15,
`run-late-fees-daily` 15:15, `check-pay-period-coverage-daily` / `birthday-report-tasks-daily` 15:20,
`check-ach-enrollment-gaps-daily` 15:25, `bed-lease-payout-due-daily` / `transportation-payment-tasks-daily` 15:30,
`fire-extinguisher-reminders-daily` / `coverage-lapse-daily` 15:35,
timesheet-link checks 15:35-15:40 (the mismatch check is hourly at :32), `promote-alerts-to-tasks` 15:45, `send-alert-task-emails` 15:50,
`escalate-stale-unavailability-daily` 16:00, `bed-lease-obligation-rollforward-daily` 08:00,
`ensure-pay-periods-weekly` Mon 09:00, `stage-mastercare-weekly-friday` Fri 19:00, `issue-timesheet-links-hourly`,
`send-timesheet-reminders-5min`, `drain-timesheet-link-dispatch` (5 min), `drain-period-recaps` (2 min),
`deactivate-paid-payment-links-10min`, AI developer: `ai-dev-assess-tickets` (10 min), `ai-dev-supervisor` (5 min),
`ai-dev-recover-stalled` (15 min), `ai-dev-ask-reporters` (10 min), `security-incident-clock` (:03/:18/:33/:48).

Registered but **inactive** (each waits on an owner decision): `invoice-resend-sweep`, `send-collections-reminders-daily`,
`accounting-exceptions-digest-daily`, `insurance-verification-daily` (replaced by the weekly
check), `past-due-timesheet-tasks-daily`, `pcp-followup-chase-daily`.
Active since 2026-12-15/16 (overseer go-live): `overseer-duty-engine-daily`, `walkthrough-task-escalation-daily`,
`birthday-heads-up-daily` (Mondays), `overseer-filter-tasks-daily` (first business day of the month).
Active since 2026-12-30 (migration `20261231143500`): `payout-check-list-daily` at 18:00 and 19:00 UTC; the
`send-payout-check-list` function acts only at 11 AM Pacific, and only on the Wednesday of a caregiver payout week (the
Mon-Sun week holding `pay_period.pay_date`; if the pay date is Monday-Wednesday, the weekday before it). It emails the
accounting seat the checks-to-cut list from `payout_check_list` (approved time reports, not payout runs): name, paying
LLC, check amount, period, memo only. No day count, rate, gross or deduction is ever in the email, CSV or dialog.
The Payout Runs "Send the checks-to-cut list" button calls the same function (signed-in caller must pass
`can_run_payout()`; the read runs as the caller). `get_period_payout_preview` also answers the service role (so the
scheduled run is not empty); signed-in callers are still gated by `can_run_payout()`.
Active since 2026-12-16: `recurring-tasks-daily` 14:07 Mon-Fri, with all 16 office recurring task templates unpaused
(migration `20261216101700`; list and first dates in `docs/RECURRING_TASKS.md`).
Added 2026-12-30 (migration `20261231191500`, both PAUSED until an executive types the limits into the instructions): two accounting_manager templates (backups on, shared, no reviewer, first copy Jan 2027): "Check LLC bank balances and move extra funds to SSC Main" (every other Tuesday from 2027-01-05) and "Check Sac Senior Placement bank account can cover staff pay" (every Monday from 2027-01-04). Limits and staff amounts are kept out of the public repo. Existing monthly "Check the placement bank account" (Nina, 14th) left as is.
Added 2026-12-30 (migration `20270101002900`, active): "Sort the mail and send it to the right people", every work day, person-named to Sophia Castro (shared, no reviewer, normal), first copy 2026-12-31, no end date.
Recurring Tasks settings screen (2026-12-30): `/settings/recurring-tasks` (Executive group, `RecurringTaskSettings.jsx`), primary role executive_director / app_manager only (`canManageRecurringTasks`, twin of `can_manage_recurring_tasks()`; the table's own policies are the real gate, no new migration). Lists every template, edits its instructions text and pauses or unpauses it; cadence, recipients and dates still change only by migration. Saved text applies to copies made from then on. Amounts and limits can live only in the database this way.
Added 2026-12-21 (migration `20261221160300`): template "Pay the Florin County Water District bills (both homes)" (accounting_manager role, backups on, shared, monthly on the 5th, due 5 work days later, first copy 2027-01-05) and two `facility_utility_account` water rows (#15 Abounding Peace acct 158905-0, #30 Loving Legacy acct 194102-1, manual payment, due the 20th). Login and password are entered in the Utilities tab, never in the repo.

Active since 2026-12-18: `llc-annual-fee-tasks-daily` 14:12 UTC Mon-Fri (migration `20261218052200`,
`generate_llc_annual_fee_tasks()`). On the first Monday work day of January that is not Jan 1 (Jan 4 2027) the active
accounting_manager gets one `llc_annual_fee` task per ACTIVE LLC (sole proprietorships are left out; a new LLC is picked up
automatically; a missed day is caught up until April 1), due April 1 (the state deadline is April 15). On April 1, if any of
that year's fee tasks is open, each active executive_director gets one `llc_annual_fee_escalation` task listing the unpaid
companies; it closes itself once all are paid. Tasks only, no alert or email of its own. Proof: `supabase/tests/llc_annual_fee/`.
The care-home **Taxes** tab (`taxes`, `TaxesTab.jsx`) stores tax returns, payments and confirmations as `facility_document`
rows with `entity_type 'tax'` (types `tax_return`, `tax_payment`, `tax_notice`); read and write only for
`can_use_facility_ops_records()` seats (restrictive policy on the table and on the `<facility_id>/tax/` storage folder);
overseers and every other role neither see the tab nor get a row.

The care-home **Company Filings** tab (`company-filings`, `CompanyFilingsTab.jsx`, added 2026-12-21, migration `20261221223000`)
holds the company's formation and state paperwork (Articles of Organization, Statement of Information, EIN letter, operating
agreement, CDSS application / submission) as `facility_document` rows with `entity_type 'company_filing'`. Same gate and same
restrictive-policy design as Taxes (`can_use_facility_ops_records()` seats only; overseers and other roles see nothing). It is
per home, so a company with several homes keeps its filings on each home it should appear under.

The **Anthem** tab (`anthem`, `AnthemTab.jsx`, added 2027-01-01, migration `20270104060700`) is a place on the company offices (not care homes) to file
Anthem contract and compliance papers (business associate agreements, the Anthem contract, correspondence) as `facility_document` rows with
`entity_type 'anthem'`. Same gate and restrictive-policy design as Company Filings (`can_use_facility_ops_records()` seats only, on the table and on the
private storage folder `<facility_id>/anthem/`); it shows only on an office and only for those seats. A file kept there is a copy on file, not a record
that an agreement is signed; it is not linked to the `business_associate_agreement` security table (that would need a UI to create the row and a
signed-URL field, since `document_url` cannot point into a private bucket). More Anthem work will be added to this tab later.

**Company offices (added 2026-12-22, migration `20261223080900`, `src/lib/officeFacility.js`).** Sacramento Senior Care's main office A "Company Offices" item under Facilities in the sidebar opens `/facilities?tab=offices` (the same page and gate as Care Homes, landing on the Company Offices tab).
(7000 Franklin Blvd Ste 140, LLC-0013) and Sacramento Senior Placement's office (Ste 145, LLC-0014) are `facility` rows with
`facility_type 'office'`, so they hold the same Operations records (utilities, insurance, services, maintenance, associations),
Documents, Taxes and Company Filings as a home, under the same `can_use_facility_ops_records()` gate. They are NOT care homes: no
rooms, beds, residents, staff roster or walkthroughs, not in My Homes (`isCareHomeFacility` is `main` only), not in the scheduler,
occupancy or billing lists, and `office` is in `NON_OPERATING_FACILITY_TYPES` and `NON_LICENSED_FACILITY_TYPES`. Open them from
Facilities > "Company Offices" tab; the care-home page shows only the `OFFICE_TAB_IDS` tabs for them. Known side effect:
`get_reserve_targets()` lists any facility with a utility account or lease as a row, so an office with an Xfinity account appears in Reserve Planning with its own costs.

Document lists on every care-home tab (`FacilityDocuments.jsx`, changed 2026-12-21): each row's big heading is the document TYPE (for
example "Articles of Organization"), the file name is the small line under it. A dated document is shown grey as "Replaced by a newer
one" when another document on the same record has the same type (and same worker) and a later expiration date, so it no longer reads
red and is not counted as expiring (`replacedByNewer`). An expiring or expired, not-replaced row has a "Renew / upload new" button that
opens the upload dialog with that type and title filled in.

Care-home **Operations > Insurance** (added 2026-12-21): the Add / Edit policy form has an "Insurance documents" file picker; files upload
when the policy is saved as `facility_document` rows (`entity_type 'insurance_policy'`, `entity_id` = the policy). Each policy card's
"Documents" section is open by default. A failed upload still saves the policy and says so.

`outside-placement-late-daily` (15:25, added 2026-12-19): late outside-placement bills -> accountant task (6.1a).

Cron jobs that call edge functions send `cron_token` read from Vault at run time (CLAUDE.md §11). Refresh this list with
`select jobname, schedule, active from cron.job order by jobname`.

---

## 8. Business rules to apply when deciding how to build something

0. **No company name on printouts (owner rule 2026-12-29).** The browser's print header and footer (date, tab title "Sacramento Senior Care | RCFE CRM", sacseniorcarecrm.com address, page number) are taken off every printout by `src/lib/printChrome.js`, installed once in `main.jsx`: an `@page` rule with empty margin boxes, and a plain tab title while printing (the printout's `data-print-title`, else its first heading, else "Printout"; the privacy policy keeps its title), which also keeps the company out of a saved PDF's file name. A document printed in its own window (`window.open` + `document.write`) puts `NO_BROWSER_HEADER_CSS` in its own `<style>`; `printChrome.test.js` fails on a new such document that is not listed. **Since 2026-12-30 (owner: "the printed page cannot say sac senior care anywhere or in any way"):** the app frame never prints. The sidebar with the logo, the desktop top bar, the phone top bar and bottom tabs, the update bar and the install prompt carry `data-print-hide` and the main column `data-print-main` (`APP_FRAME_PRINT_CSS` in the same style tag hides them and drops the sidebar margin), so a Ctrl+P of any page prints only the page. A `data-print-title` or heading that contains the name is never used as the print title (`hasCompanyName`). The schedule PDF's company line is the homes' own LLC when all homes on it share one, else nothing (`scheduleOrgName`); the vendor work order PDF has no company line. **Browser limit:** Chrome and Edge 131+ honour the empty margin boxes; Firefox and desktop Safari still print the address and title unless "Print headers and footers" is unticked, and Safari on iPhone always prints them (the CRM cannot stop it). **Left with the name on purpose (billing / payment / statement documents, not changed):** invoice and statement PDFs, the PNI statement, 1099 payout statements, the MasterCare and PNI outstanding exports, the SBA cover sheet; also the security policy PDF, the Report Center analytics export, and email signatures / templates.
1. **Placement comes from Assignment -> Bed -> Room -> Facility.** Never from `resident.assigned_facility_id` or
   `bed.status`. LLC comes from `facility.llc_id`.
2. **Billing never controls occupancy**, and billing is assignment-driven (profiles are not cloned on transfer).
3. **One payment row per invoice.** Balance is recomputed from scratch. A/R sums `balance`.
4. **Invoice numbers only from `claim_invoice_number`.** Invoices are never regenerated for a covered period.
5. **Dates are Pacific.** SQL: `(now() at time zone 'America/Los_Angeles')::date`; client: `todayLA()`; never a UTC
   ISO slice (an ESLint rule errors on it).
6. **Facility names in PDFs drop the `#NN` prefix.**
7. **Secure by default (CLAUDE.md §0B):** a new table has RLS on with real per-command policies; a new SECURITY DEFINER
   function revokes PUBLIC and anon; new views are `security_invoker`; new buckets are private. Say in the PR who can
   read and write it and how that was tested.
8. **Gates use the PRIMARY functional role** unless a rule says otherwise; `additional_roles`, tab grants and platform
   admin widen only where a rule says so. A database gate and its JavaScript twin change together.
   **Backup roles (owner rule 2026-12-17):** a backup role (`additional_roles`) gets the same access, reminders and tasks
   as the primary holder. Check Deposits honors it (`can_use_check_deposits()` / `canUseCheckDeposits(role, additionalRoles)`).
   Task generators: recurring tasks and the collections worklist task include backups; the MasterCare follow-up fan-out
   includes backup placement agents; the single-person accountant picks (coverage-lapse pause task, intercompany in transit,
   LLC annual fee tasks, collector of the weekly summary) use `public.role_holder_ids(role)` = primary holders, else
   backups as a fallback. **Follow-up (not built):** "shared role tasks" - everyone in the role (backups too) gets a copy
   of those single-person tasks and the first to finish clears it for all.
   **Dual-role holders (owner decision 2026-12-18):** a person who is half one job and half another holds the second role
   IN FULL, not as a backup. Table `public.functional_dual_role` (RLS on, no client grant, changed only by a migration;
   seeded: Julie Vunimatana, Team Lead, holds `resident_services_coordinator`). `public.dual_role_holder(roles[])` /
   `public.my_dual_roles()` answer for the signed-in login. Database gates that read the primary role for RSC (`batch_c_seat`,
   weekly insurance check, MC-LT track, room type, income pathways, lease read, reserve records, inbox grants in
   `email_recipient_access()`) also say yes to her. Client twin: `src/lib/dualRoles.js` (set by AuthContext, cleared during
   "view as"), used by `canAccess`, the gates in `permissions.js`, `mcLongTermTrack.js`, `getAccessibleDepartments`, the
   Team Lead trimmed alert view and three RSC banners. **Not covered (follow-up):** single-person RSC tasks (the weekly
   insurance PCP tasks go to one RSC, Sophia, see `weekly_insurance_rsc_assignee()`), role dashboards and mobile home, which stay
   on her primary (Team Lead) layout. To give someone else the same, add a row by migration.
   **Admin team inbox for named people (2026-12-23):** `public.admin_inbox_member` (RLS on, no client grant, migration only; seeded with one login by id) lets a non-owner-tier login open the Admin inbox without any role change. `my_admin_inbox_access()` answers for the
   caller; `email_recipient_access()` and the client flag `src/lib/adminInboxGrant.js` (read by `getAccessibleDepartments`, cleared
   during "view as") add `admin`. Nothing else about her access moves. To add someone, add a row by migration.
9. **"Who did it" uses `effective_actor_uuid(auth.uid())`; "may they" uses the real `auth.uid()`.**
    **Show the person's name, not their login email (2027-01-01).** Many columns store the email (`created_by`, `performed_by`,
    `uploaded_by`, `completed_by` ...). The stored value stays as the record; screens show a name through `usePersonLabel()`
    (`src/hooks/usePersonLabel.js`, rules in `src/lib/personLabel.js`): a known email becomes that person's name, the owner's
    login becomes "Leadership" (the owner's own name is never shown), anything else shows as stored. Use it for any new
    "by ..." line; email addresses stay only where the address is the content (email From/To, contacts, user admin).
10. **Features that can surprise people ship OFF** (an `overseer_rule` or config switch seeded false, cron registered
    inactive) and are turned on by the owner.
11. **`system_alert` and `app_config` are readable / writable by every signed-in login.** Put no private detail in an
    alert and no security switch in `app_config`.
12. **Changes that directly affect automatic billing or the billing cycle need Troy's approval** (billing tables,
    invoice generation, the billing schedule, Stripe and payment settings).

---

## 9. Known gaps found while building this map (2026-12-14)

1. **(Resolved 2026-12-22, migration `20261224162300`: sweep back on + watchdog.) Queued invoices were not being sent automatically.** The cron `invoice-resend-sweep` (calls `send-invoices` for
   queued invoices) last ran 2026-10-28 and is inactive. Since then a send happens only when someone clicks send. Effect:
   `run_late_fees` adds a late fee and sets `delivery_status = 'queued'` with a send time 15 minutes out, so the updated
   invoice is never re-sent. On 2026-12-14, 16 invoices dated 2026-11-20 were in that state (fee added Dec 11; 2 already
   paid, 3 with no email). Six MasterCare Long-Term invoices were moved to a send date a year out in one change on
   2026-12-01, apparently to keep them from being emailed. Whether to send them or turn the sweep back on is Troy's
   decision (billing delivery).
2. **CLAUDE.md §9 and §13 describe Base44-era functions** (`telnyxVoiceWebhook`, `processCallRecording`,
   `recurringBillingRun`, ...) that exist neither in the repo nor on live. The real equivalents are in §6 of this map.
3. **CLAUDE.md §7 "known bugs" items 1, 2 and 4** (hold clipping, early `next_invoice_date` advance, duplicate-invoice
   check) are handled in the live `generate_invoices_for_profile` as described in §6.2. Item 3 (multi-payer atomicity)
   is per profile: one payer's profile can advance while another's fails. Items 5-14 were not re-checked here.
4. Edge functions on live but not in the repo: `deactivate-paid-payment-links`, `migrate-files`,
   `migrate-resident-photos`, `send-mc-notification`, `send-contact`, `stripe-ping`, `alert-portal-invoices`,
   `send-support-notification`. Their source can only be read from live.
5. **Password reset emails come from Supabase Auth's built-in sender** (`noreply@mail.app.supabase.io`, seen in the auth
   logs on 2026-11-30), which has a low hourly limit. Several requests in a row hit "email rate limit exceeded", and each
   new request cancels the earlier links. Sign-in (`Login.jsx`, "Forgot password") and the reset page
   (`ResetPassword.jsx`, shown by `PreAuthBoot.jsx` for a recovery link) now say this in plain words: a rejected link
   (`#error=...` in the URL, or "Auth session missing" on save) shows "This reset link no longer works" with a "Send a
   new reset link" button (`/?forgot=1`), never a password form that cannot save. Rules: `src/lib/passwordReset.js`.
   Moving Auth email to the CRM's Resend domain (custom SMTP) is a Supabase dashboard setting, not in the repo.

- **Tasks to Maintenance tab link (2026-12-17).** A walkthrough task on the Tasks page carries a "Maintenance tab" chip that opens `/care-home?facility_id=<home>&tab=maintenance` (`maintenanceTabUrl` in `src/lib/repairReviewLink.js`); the Maintenance tab already links back to the task.
- **Maintenance tab filter fix (2026-12-17).** Migrations `20261217131000` and `20261217131500`: the overseer Maintenance tab's "other tasks" card and its message box now cover only walkthrough repairs and a repair plan's purchase task, not every task assigned to a Maintenance member; it also lists tasks created by hand with the Maintenance choice (`maintenance_request`). The LIC 9020A roster is first in Document Generators.
- **Viewer watermark (2026-12-17).** Administrator Overseers (primary role home_overseer, real login) see a faint tiled watermark with their own name over every screen, and the page is hidden when printing (`ViewerWatermark.jsx`, `src/lib/viewerWatermark.js`). A web page cannot block phone screenshots; this only makes one traceable. No screenshot-blocking code existed before.
- 2026-12-17: Administrator Overseer gets the full Documents page (all generators incl. LIC 9020A roster); data reads stay limited by the existing overseer locks.
- **Viewer watermark (2026-12-17).** Added in #1674 and removed the same day at the owner's request (a permanent mark on every screen). No screenshot blocking exists in the CRM; a website cannot stop phone screenshots.
- 2026-12-17: Administrator Overseer sees no alert bell or alert count (she has no Alert Center; the count was every open company alert).
- **Walkthrough phone fixes (2026-12-17, migration `20261218060000`).** Walkthrough sections now start closed and draw as colored bars (grey nothing answered, yellow started, green all answered, orange all answered with problems; `barState` / `BAR_CLASS` in `walkthroughSections.js`) in both the guided visit and the plain checklist. Sections follow the walking order in `SECTION_ORDER` (Resident Care and Resident Check near the end; labels "Exterior of home", "Caregiver room", "Rear Exterior of Home"). Resident Check and Resident Care fill in every active resident of the home by name (`mar_check_home_residents`, `useSeedResidentRows`); the five resident-by-resident Resident Care items became per-resident (migration). Each open section has an "All met" button (`markSectionMet`). Write It Down and Send is capped at a 15-minute guide (`stepGuides`; the extra time goes to the walkthrough step). The phone action bar leaves more room at the bottom of the page. The same migration cancels the old system-made walkthrough tasks (type `walkthrough_item`, source `auto`, pending, due before today) of Administrator Overseers, except any tied to a repair plan; tasks people made or were given are untouched.
- **Walkthrough fixes (2026-12-29, migration `20261229222700`).** (1) The fire extinguisher service-date item (KD07, "service tag or receipt is current") is left off a home's walkthrough while Operations -> Fire Extinguishers has a current expiration for it (latest expiration today or later, Pacific). `home_setup_read()` returns that date as `fire_extinguisher_expires`; `fireExtinguisherOnFile()` / `itemsForHome()` in `walkthroughSections.js` hide the item. P29 now only asks that it is charged and easy to reach, for every home. No date, or an expired one: KD07 is asked as before. (2) TX02 (kitchen chemicals locked) also asks her to open the kitchen drawers for sharps (knives, scissors, peelers). (3) The section "All met" / "Everything else is met" box can be unticked: tapping it again takes back the Met answers it filled in (`clearSectionMet` in `useWalkthroughAnswers`; with no record, every Met answer in the section with no note, photo or urgent flag). A taken-back answer is sent as `{item_id, resident_label, clear: true}` and `walkthrough_save_answers` deletes that row of her own draft, only while it is still Met and no repair or urgent alert points at it (same pause rule as answering). The per-resident boxes are unchanged (unticking an item there still saves Met).
- **Continuity fixes (2026-12-18, migrations `20261218130500`, `20261218130600`).** (1) The derived "Out of Facility" billing flag is now kept by `sync_billing_flags_from_hold_event()` through `_sync_resident_billing_flags_core()` (no login check; not executable by signed-in roles), so a hold recorded by an Administrator Overseer sets the flag; before, the guard on `sync_resident_billing_flags()` refused her and the trigger only logged a warning (4 of 8 active holds had no flag; back-filled). `sync_resident_billing_flags()` keeps its guard for direct calls. The flag is display only: no invoice or late-fee logic reads it. (2) `user_profile.display_role_label` now exists (the app read it since #703 and logged an error on every page load); only an account administrator may set it from a signed-in session (`guard_user_profile_display_role_label`). (3) The chart of accounts (`expense_category`, entity `ChartOfAccounts` / `ExpenseCategory`) is global, with no `llc_id`: the Post Payment split dialog and Recurring Expenses now read it unfiltered by company, so their GL Code lists are no longer empty.
- **2026 payout import hold (2026-12-18, migration `20261218142500`).** The 1,585 timecards (198 staff/company/pay-period groups, Jun 27 - Aug 21 2026) marked paid with no payment record are listed in `payout_import_hold` (payroll tier reads, nobody writes) and left out of `check_unbacked_paid_timecards()` until `review_by` (2027-03-31); their alerts were resolved. **The 2026 payout import must link each imported payment to its timecards (`timecard.contractor_payment_id`)**, then run `payout_import_hold_reconcile(false)` after each batch and `payout_import_hold_reconcile(false, true)` once finished: a group whose linked payments' gross is within $1 of the estimate (days x the staff member's CURRENT default rate) is `matched`; otherwise `amount_differs`, or `still_unpaid` on the final run, each raising one `payout_import_discrepancy` alert. Proof: `scripts/verify-payout-import-hold-sql.sh`.
- **2026 pre-CRM bank payouts, batch 1 (2026-12-22, migration `20261223234500`, owner approved 2026-12-22).** Pay sent from the bank in 2026 before the CRM recorded it (checks, Direct Pay, Zelle) is recorded as `contractor_payment` rows: `source 'manual'`, `status 'cleared'`, `taxable_1099` true, notes `2026 bank payout import (bank_txn <bank_transaction id>), split k/n` (the marker the migration's guard and any later batch search for), id `md5('payout_import_2026:<bank_txn>:<split>')::uuid`, no `check_register` row. Rows that pay a `payout_import_hold` group list its time cards in `covered_timecard_ids`, so the existing stamp trigger links them; when two bank lines together pay one group, each covers the days its amount pays. 156 rows, $181,247.66, 554 time cards, 74 hold groups. Left out until the owner answers: the 159 online-payroll office-staff lines (W-2 or 1099) and 4 lines the review excluded. All-or-nothing, quiet on a second run. The hold check ran once by migration `20261223235500` (74 groups matched, $92,360.00, no alert). Proof: `supabase/tests/payout_import_2026/`.
- **Licensee pay from their own company is an owner draw (owner decision 2026-12-23, migration `20261224152300`).** A licensee paid by the company they are licensee for is taking an owner draw, not 1099 pay; pay from any other company stays 1099. The migration sets `taxable_1099 = false` (and adds a dated note) on exactly 71 existing 2026 payments at LLC-0005, LLC-0007 and LLC-0009, $106,477.78; nothing else on those rows changes. It warns and changes nothing if the rows differ from what was read on live, and is quiet on a second run. New payouts are not yet defaulted this way: whoever records a licensee's own-company pay must untick 1099.


### Time cards: who can read and write (since 2026-12-22)

`timecard` follows the scheduling-row seats (migration `20261222101500_timecard_role_gate.sql`). Write: workforce seats or an approver for that home. Read: those plus Home Directors, payout seats and the accounting manager. Caregivers, placement agents and other roles get nothing; the overseer lock is unchanged. Proof: `supabase/tests/timecard_gate/`.

### System alerts, activity log and task reassignment requests: who can read and write (since 2026-12-22)

`system_alert`, `activity_log` and `task_reassignment_request` each had a policy that let any signed-in login read and write every row. Migration `20261222131500_alerts_activity_reassign_role_gate.sql` alters those policies in place so read and write need `can_file_incident_report()` (an active login that holds a functional role). Anonymous callers and inactive or role-less logins get zero rows and cannot write. The restrictive legal / licensing / permit guards and the activity log's no-update / no-delete policies are unchanged. This is a minimal gate: finer per-row limits (an alert only for its addressee) need the client to stop reading back rows it just wrote, which is a later change. Proof: `supabase/tests/alerts_gate/`; rollback in `supabase/rollbacks/`.

### Logins and roles (`user_profile`, `functional_assignment`): who can read and write (since 2026-12-22)

Both tables had one policy that let any signed-in login read and write every row. Migration `20261222134700_logins_roles_read_gate.sql` alters it in place: a login needs an active functional role (`can_file_incident_report()`) OR the row must be its own (`user_profile.id = auth.uid()`, `functional_assignment.user_email` = the token email), so first login, the under-construction screen and own-profile edits still work. A role-less or inactive login sees only its own row. The BEFORE triggers that decide who may change roles, emails and account fields, and the overseer restrictive policies, are unchanged. Known limit: an active role-holder can still write non-guarded columns of another person's profile at the policy level (as before); narrowing that needs an audit of every client writer. Proof: `supabase/tests/logins_gate/`; rollback in `supabase/rollbacks/`.

### Leads (`lead`): who can read and write (since 2026-12-22)

The `lead` table had one policy that let any signed-in login read and write every row. Migration `20261222140500_lead_role_gate.sql` alters it in place so read and write need `can_file_incident_report()` (an active login with a functional role). Anonymous, inactive and role-less logins get nothing. The duplicate-person guard, stage check and tentative-hold triggers are unchanged. A tighter per-role split (for example billing roles not reading leads) is a later owner decision. Proof: `supabase/tests/lead_gate/`; rollback in `supabase/rollbacks/`.

### Email inbox tables: who can read and write (since 2026-12-22)

`communication_thread`, `communication_message`, `communication_attachment` and `communication_contact` had one policy that let any signed-in login read and write every row. Migration `20261223000500_email_tables_role_gate.sql` alters each in place so read and write need `can_file_incident_report()` (active login with a functional role). Anonymous, inactive and role-less logins get nothing. Which inbox a person sees is still decided by the app (`threadAccess.js`, `filterThreadsByAccess`) and the SQL twin `email_recipient_access()`; putting those per-department rules into row security is a later decision. Proof: `supabase/tests/email_gate/`; rollback in `supabase/rollbacks/`.

### Screen-vs-rule fixes after the 2026-12-27 role locks

Method: read each screen's reads and writes in the code and compared them with the new policies. Only the overseer upload fix has a database proof (`supabase/tests/overseer_upload_types/`, local PG16, stub table, 11 checks); the two client fixes are covered by unit tests of the role lists, not by running the screens as each seat. Three screens would have blocked a seat Leadership allowed, and are corrected:

- **Overseer adds a resident SSN (TKT-01083, owner answers 2026-12-16).** On her Insurance tab an Administrator Overseer sees the last four of a saved SSN ("●●●-●●-1234"), and on a policy with none saved she can type one 9-digit number. It is saved only by `overseer_add_resident_ssn(policy, ssn)` (migration `20270103060500`; SECURITY DEFINER, overseer only, resident must pass `overseer_can_access_resident()`, refused once a number exists, same encryption as `edit_ssn`, one `ssn_access_log` row `overseer_add`, returns the last four only, anon revoked). No PIN, no reveal, no edit: the full number stays behind `reveal_ssn` / `_can_access_ssn()`, which overseers do not pass. Screen: `OverseerSsnLine` in `OverseerResidentView.jsx`, rules `overseerInsuranceRows` / `overseerSsnMask` / `overseerSsnBlocker`, call `src/lib/overseerSsnApi.js`. Proof: local PG16 run of the function (11 checks).
- **Overseer Compliance / Documents upload.** The restrictive INSERT policy `resident_document_overseer_insert_pcs_only` (20261204013000) only allowed `pcs_form`, so the LIC 602 / 603 / 625 uploads (and every other type on her Documents tab) were refused. Migration `20261227090000_overseer_document_upload_types.sql` allows the types on `overseer_visible_doc_types()` (the list her SELECT already uses; mirrored by `OVERSEER_UPLOAD_DOC_TYPES`). SSN, ACH, payee and similar types stay refused; update and delete stay refused for her. Rollback in `supabase/rollbacks/`.
- **Lead conversion.** It creates the resident, then updates the lead. A Team Lead (reads leads, cannot change them) reached the wizard and would have left a resident with an unconverted lead. `canConvertLeadToResident()` = activation route AND `canWriteLeads()` (twin of `can_write_leads()`), used by the lead page and `ConvertToResidentDialog`.
- **Transfer / Discharge buttons.** Those RPCs write assignment, bed, resident and hold rows as the caller. `TRANSFER_DISCHARGE_BLOCKED_ROLES` now also hides them for caregiver, home_admin, care_home_admin, care_home_staff, home_overseer and it_department (plus placement_agent), so a click cannot half-finish.
- **Edit buttons for IT and Home Admin.** `canEditResidentRecordFields()` hides Edit on the PCP, dentist, language and resident-alert sections for `it_department` and `home_admin` (the database refuses their resident writes). `home_overseer` is unchanged: her PCP edit was an earlier explicit decision and is an open question against the resident-records lock.
- **Overseer PCP / dentist / language save (2026-12-27, migration `20261227180000`).** Owner decision 2026-12-04 let overseers use the PCP & Transportation tab (`canEditPCP` includes `home_overseer`: PCP, dentist, language/mobility Edit buttons). After the resident-records lock she has no resident UPDATE policy, so her saves go through `overseer_resident_fields_save(resident, group, fields)` (SECURITY DEFINER, overseer only via `overseer_lock_applies()`, resident must pass `overseer_can_access_resident`, whitelist per group `pcp` / `dentist` / `language`; any other column raises 42501; a bypass's by/date are stamped by the database). Audit: `trg_audit_resident` records old/new per field. Everyone else still writes the row directly. Proof: `supabase/tests/overseer_resident_fields_save/01_local_pg16_proof.sql` (21 checks, local PG16, stubbed lock/home/audit trigger). Rollback: `supabase/rollbacks/20261227180000_rollback_overseer_resident_fields_save.sql`.
- **Overseer upload, full-rules proof.** `supabase/tests/overseer_upload_types/02_with_real_resident_policies.sql` runs the upload against the real 20261227063000 policies plus the live restrictive overseer policies (stubbed lock, home and type list): 17 checks pass.

### Resident records: who may change them (since 2026-12-27)

Owner answer (Q38, 2026-12-26). Migration `20261227063000_resident_records_change_roles.sql`, rollback `supabase/rollbacks/20261227063000_rollback_resident_records_change_roles.sql`, local proof `supabase/tests/resident_records_roles/01_local_pg16_proof.sql` (677 checks, 13 seats + anon), pinned by `residentRecordsChangeRoles.test.js`. Replaces the one policy on the 13 tables of the section below with one policy per command.

- **Read is unchanged** for any active login with a role (caregiver screens, overseers and every office seat still list residents, beds and homes). **Write** counts a backup role like the primary role.
- Residents, alerts, bed-lease homes, resident-document change/delete: resident services, accounting, executives, Operations Manager, Home Directors, Team Leads. Resident UPDATE also placement agents (the Assignments page re-syncs the resident after a placement).
- Billing flags and insurance policies: accounting, resident services, executives only.
- Hold events: the resident seats plus home admin. Assignments and beds: plus placement agents (reservations) and overseers. Rooms, facilities, care homes, facility documents: plus overseers. Resident document INSERT: plus overseers (Compliance tab upload).
- Overseers stay bounded by the restrictive home policies already on these tables (own homes, allowed document types on insert, no delete); nothing here widens them.
- The invoker procedures (activate, discharge, transfer, swap, convert, sync) run as the caller, so only these seats can run them. A seat that tries a blocked write gets no rows updated, which the screen shows as an error; the screens already hide most of those buttons.

### Email inbox rows: each login reads what its inbox screen shows (since 2026-12-27)

Owner answer (Q41, 2026-12-26): lock each login to the email its screen shows. Migration `20261227060000_email_inbox_row_access.sql`, rollback `supabase/rollbacks/20261227060000_rollback_email_inbox_row_access.sql`, local proof `supabase/tests/email_row_access/01_local_pg16_proof.sql` (127 checks, 16 seats + anon, backups and the Admin-inbox member included), pinned by `emailInboxRowAccess.test.js`.

- `communication_thread`, `_message`, `_attachment` now have one policy per command. A thread is visible exactly as `filterThreadsByAccess` in `src/lib/threadAccess.js` decides, through the SQL twin `email_recipient_access()`: supervisors see all; internal chat only to participants; personal only to the assignee (id or email); team inboxes by the login's departments and role grants (accounting manager / RSC four inboxes, office manager five, the named Admin-inbox member Admin, Team Lead / Home Director / office manager the workforce inboxes). Everything still requires `can_file_incident_report()` (an active login with a role).
- A message follows its thread; an attachment follows its message, and a resident-linked attachment stays readable to role-holders (the resident Documents tab lists them).
- Non-inbox system threads (task, timecard, attendance, unavailability alerts, created by screens for any login) are unchanged: any role-holder. `communication_contact` is unchanged.
- `created_by` is now stamped on a direct insert, and a creator can read back what she created, so composing and replying keep working. Side effect: a creator keeps database read of a thread after reassigning it away; the inbox screens still filter it out.
- Reassigning a thread to someone else goes through `communication_thread_reassign()` (the person would otherwise lose sight of the row mid-update); `GHLContactPanel` calls it.

### Resident records, placements and homes: who can read and write (since 2026-12-22)

Thirteen tables had one policy that let any signed-in login read and write every row: `resident`, `resident_document`, `resident_alert`, `resident_billing_flag`, `resident_hold_event`, `insurance_policy`, `assignment`, `bed`, `room`, `facility`, `facility_document`, `care_home`, `bed_lease_facility`. Migration `20261222150500_resident_homes_role_gate.sql` alters each policy in place so read and write need `can_file_incident_report()` (active login with a functional role). Anonymous, inactive and role-less logins get nothing. Every existing restrictive policy (overseer locks, document PIN locks, facility licensing and ops-record gates) and trigger is unchanged. Per-role limits (for example caregivers seeing only their own home) are a later owner decision. Proof: `supabase/tests/resident_gate/`; rollback in `supabase/rollbacks/`.

**Hold events and overseers (2026-12-29, migration `20261229031500`).** `can_change_resident_holds()` (write gate on `resident_hold_event`) had left out `home_overseer`, so an overseer pressing Mark Returned on her own resident matched zero rows and saw "Cannot coerce the result to a single JSON object". She is now in the list; the restrictive `resident_hold_event_overseer_home_lock` still limits her to residents in her own homes.

### Leads: who reads and who changes them (since 2026-12-27)

Owner answer to Q40 (2026-12-26). Migration `20261227050000_lead_read_write_roles.sql`, rollback `supabase/rollbacks/20261227050000_rollback_lead_read_write_roles.sql`, local proof `supabase/tests/lead_read_write_roles/` (96 PASS), pinned by `leadReadWriteRoles.test.js`.
- **Read** (`can_read_leads()`): placement agents, Resident Services, executives, Operations Manager, plus Team Leads, Home Directors and the accountant; also the Document Generators packet seats (`can_generate_lead_packet()`, which includes Administrator Overseers) because that picker lists leads. **Write** (`can_write_leads()`): placement agents, Resident Services, executives, Operations Manager. Team Leads, Home Directors and accounting are read only.
- A role held as a backup (`additional_roles`) counts like the primary role. A "Placement" tab grant and a platform admin with no functional role keep access, as in `can_access_pipeline()`. One policy per command replaced the single open one; a change by a read-only seat matches no row and the screen shows an error. Home Admin and caregivers no longer see leads.
- `can_manage_support_tickets()` (Q45, support tickets) now also counts a backup role for its four staff roles; nobody gains or loses access today.
- Not changed: `lead_event` and `lead_document` (still `can_access_pipeline()`), every lead trigger, and which screens a role can open.

### Financial Reports: click-to-sort headers (2026-12-29)
Column headers on the Financial Reports tables sort the rows on screen: click once for ascending, again for descending, a third time to go back to the original order. Display only; no report number, filter or query changes. Dates and money sort by value, text sorts naturally (#9 before #10), blanks always go last, and the CSV button exports rows in the order shown. Shared pieces: `src/lib/tableSort.js` (`useTableSort`) and `src/components/finance/SortableHead.jsx`. Wired into the invoice / bad-debt tables, collections cases, payment summary, LIC 602 / 603 / 625 and Transportation. Insurance and the Payer Type conversion list already had their own sorting. A new report should use these two pieces for its headers. Each header also has a small filter menu (pick values from the column, search within the list, Clear); blank shows as "(blank)", and date and money columns are sort-only. Grouped reports (Residents by LLC, by Billing Contact, Payer Type roster) sort and filter inside the groups. The summary cards and totals above a table still describe the report's own filters, not the column filters. A new report passes the whole `useTableSort` result to each header: `<SortableHead id="x" {...tbl}>`.
