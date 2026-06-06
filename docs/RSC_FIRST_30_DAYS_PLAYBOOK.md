# RSC First-30-Days Playbook

*A non-developer's guide to what happens after a resident finishes the Activation Wizard, what the system watches for, and what the RSC has to do to close it out.*

---

## Part 1 — The Activation Score, in plain English

Every placed resident gets a single percentage on their record called `activation_score`. It is the system's view of how "fully set up" they are. It maxes at 100 and is the sum of five independent components.

**Source:** `base44/functions/backfillActivationScores/entry.ts` (lines 60-127)

| Pts | What earns it (system) | What the RSC actually does | Where in the UI |
|----:|---|---|---|
| **30** | An active BillingProfile exists with `billing_active=true` and `recurring_enabled=true` | Finish the Activation Wizard. The wizard creates the BillingProfile and turns these flags on automatically at submit. | Wizard end (`/activation/:id`). No further action needed for these 30 pts. |
| **20** | If the payer requires authorization: `authorization_start_date` is set and `authorization_exp_date` is in the future. If the payer **doesn't** require auth (e.g., Private Pay), the resident gets the full 20 by default. | For MC Recup, MC Long-Term, Kaiser LOA, Sutter — enter the authorization start + expiration dates from the payer's approval letter. | Resident → **Billing** tab → primary BillingProfile → Authorization fields. |
| **20** | A `WrapPacket` record exists with all three of `form_602_completed`, `form_603_completed`, `form_604_completed` = `true`. | Open the resident's wrap packet checklist, check off each form as it's collected/completed. | Lead detail → assessment section, component is `WrapPacketChecklist.jsx`. Also visible read-only on Resident → Compliance tab (`WrapPacketSection.jsx`). |
| **15** | Any BillingProfile for the resident has `billing_contact_id` or `billing_contact_name` populated. | Add the person who receives statements/invoices (typically RP or conservator). | Resident → Billing tab → BillingProfile → "Billing Contact" field. |
| **15** | An `InPersonAssessment` record exists with `status='complete'`. | Conduct the in-person assessment and submit the form. | Lead detail → "In-Person Assessment" form (`InPersonAssessmentForm.jsx`). |

**Important quirk:** `activation_score` is **not** recalculated on a schedule. It only updates when something explicitly runs `backfillActivationScores` (admin-triggered). The 6-hour `sweepUnactivatedResidents` cron has a fallback that *guesses* a score from current billing data when the score is null, but a stale score can persist if nothing forces a recompute. **This is gap #1 below.**

---

## Part 2 — Alerts, end to end

The two alerts the Activation Wizard fires the moment a resident is activated:

### `accountant_verify_new_resident_billing`
- **Created:** end of `handleActivate` in `src/pages/ActivationWizard.jsx:768-781`.
- **Audience:** Accounting Manager (`assigned_role='accounting_manager'`).
- **What they're confirming:** (1) the BillingProfile is correctly set up for the payer alias, (2) the first invoice was generated correctly, (3) recurring billing is enabled.
- **Where they act:** the alert's `action_url` is `/residents/:id?tab=billing`.
- **What clears it:** manual resolution. If left open, `runBillingAlertSweep` auto-clears stale verify alerts after a window.

### `rsc_verify_new_resident_setup`
- **Created:** same place in the wizard, `src/pages/ActivationWizard.jsx:782-795`.
- **Audience:** RSC (`assigned_role='resident_services_coordinator'`).
- **What they verify:** the resident's setup is complete — assignment correct, insurance entered, LIC 602 on file, PCP appointment scheduled.
- **Where they act:** `/residents/:id?tab=compliance`.
- **What clears it:** manual resolution.

### `pending_activation` (Tier 1 / 2 / 3)
**Source:** `base44/functions/sweepUnactivatedResidents/entry.ts`. Cron runs **every 6 hours**.

| Tier | Trigger | Severity | Notifies | Description shown |
|---:|---|---|---|---|
| 1 | >6 h since move-in AND score < 100 | warning | RSC | "Activation is incomplete. Score: X%." |
| 2 | >24 h since move-in AND score < 80 | warning | RSC + supervisor escalation | "SLA BREACH — 24 hours since move-in. Supervisor review required." |
| 3 | >48 h since move-in AND score < 80 | **critical** | Admin (App Manager) | "CRITICAL — 48+ hours since move-in. Immediate admin review required." |

**Auto-resolve:** the moment `activation_score = 100`, the next sweep run closes the open `pending_activation` alert for that resident (line 96-107). No manual close needed.

### Other first-30-days alerts

**Wrap-packet alerts** (`base44/functions/syncSystemHealthAlerts/entry.ts:309-353` — runs every 15 minutes, MasterCare Recup residents only):
- `wrap_packet_due` — warning, fires at **3 business days** since move-in if no packet submitted. RSC.
- `wrap_packet_overdue` — critical, fires at **5 business days**. RSC.
- `wrap_packet_submitted` — info, auto-resolved instantly. Confirmation that the packet was emailed to MasterCare via `submitWrapPacket`.

**Insurance / Medi-Cal expiration** (`checkInsuranceExpiration/entry.ts` — daily):
- One alert type `insurance_expiring`, but it fires at **5 milestones**: 60, 30, 15, 7, 1 days before `InsurancePolicy.insurance_expiration_date`, plus an `expired` state.
- Severity: warning at 8-30 days, critical at ≤7 days.
- Recipients: RSC, Compliance Manager. App Manager escalation at ≤1 day.
- Resolves automatically when the policy is renewed (new exp date in the future) or removed.

**Authorization expiration** (`checkAuthorizationExpiration/entry.ts` — daily):
- Reads `BillingProfile.authorization_exp_date` for any profile with `authorization_required=true`.
- `authorization_expiring` — warning at ≤30 days, critical at ≤7 days.
- Auto-resolves when the date is renewed past 30 days or cleared.

**MasterCare Long-Term authorization** (`checkMCLongTermAuthExpiration/entry.ts` — daily):
- `mc_long_term_auth_expiring` — fires at ≤30 days. Accounting Manager + RSC.

**LIC document expirations** (`checkLIC602Expiration`, `checkLIC603Expiration`, `checkLIC625Expiration` — daily each):
- Shared milestone alerts: `expiring_30`, `expiring_15`, `expiring_7`, `expiring_3`, `expiring_1`, `expired`.
- Recipients: RSC, Compliance Manager, Home Admin. Escalates to Home Director at ≤3 days (`admin_escalation`).

**Recoup / MasterCare Recuperative 90-day window** (`syncSystemHealthAlerts/entry.ts:244-310` + `autoStopRecuperativeBilling/entry.ts`):
- `recuperative_expiring` — warning when 75-89 days into the recoup window. RSC.
- `recuperative_exceeded` — critical, >90 days. RSC.
- `recuperative_auto_stop` — fired by the daily 6:30 AM cron when day 90 hits: it generates the final prorated invoice, flips `billing_active=false`, `recurring_enabled=false`, `status='ended'` on the recuperative profile. Accounting + RSC.

**Billing-setup gaps** (`runBillingAlertSweep` — daily 8:05 AM, multi-check):
- `resident_no_billing_profile` (critical), `missing_secondary_profile` (warning), `recurring_no_rate` (critical), `duplicate_primary` (critical), `discontinued_payer_alias` (warning), `missing_billing_contact` (warning), `invoice_delivery_failed` (warning), `billing_profile_stale_no_invoice`, `recup_agreement_overdue`, `sba_conversion_overdue`.
- All assigned to RSC + Accounting Manager. Auto-resolve when the underlying record is corrected.

**PCP-related** (fired from the wizard via `firePCPAlert`):
- `cheema_appointment`, `existing_pcp_appointment`, `pcp_override` — track PCP scheduling per the resident's chosen path on wizard Step 5.

**Insurance workflow followup** (`checkInsuranceWorkflowAlerts`):
- `new_resident_setup_reminder`, `stalled_workflow`, `missing_case_number`, `insurance_workflow_followup_overdue`.

---

## Part 3 — The actual workflows

### Wrap Packet (forms 602, 603, 604)

1. **Creation.** A WrapPacket record is created/upserted when the RSC opens the wrap packet checklist on the lead detail page and starts checking items off (`src/components/assessment/WrapPacketChecklist.jsx:25-34`). The first checkbox interaction does `WrapPacket.create({ resident_id, ... })`.
2. **Marking forms complete.** Each form's checkbox toggles `form_NNN_completed=true` plus `form_NNN_completed_at=now` (lines 39-45). The Compliance tab on the resident page shows the same items read-only (`WrapPacketSection.jsx`).
3. **Submission to MasterCare.** When all items are in place, the RSC triggers `submitWrapPacket`, which emails the packet to MasterCare via Resend, sets `Resident.wrap_packet_submitted=true`, fires the info-level `wrap_packet_submitted` alert (auto-resolved), and stamps `wrap_packet_submitted_at`/`wrap_packet_submitted_by`.
4. **Monitoring.** `syncSystemHealthAlerts` (15-min cron) walks every MC Recup resident; if their packet isn't submitted by **3 business days** post-move-in it raises `wrap_packet_due`; by **5 business days**, `wrap_packet_overdue` (critical).
5. **What does NOT exist:** No per-form expiration tracking. No `form_602_follow_up_date` field. No reminder if 602 is the only one missing — only the omnibus packet-not-submitted alerts.

### Insurance / Medi-Cal verification

1. **Where it lives.** Insurance is entered on the Resident → **Insurance** tab (`src/components/residents/InsuranceTab.jsx`). The workflow panel at `src/components/insurance/InsuranceWorkflowPanel.jsx` walks through renewal stages and accepts the policy number / CIN.
2. **The cadence.** `checkInsuranceExpiration` runs daily, reading `InsurancePolicy.insurance_expiration_date`. It looks for policies whose days-to-expiration matches one of the milestones **[60, 30, 15, 7, 1]** and fires `insurance_expiring` alerts; expired policies fire an `expired` variant.
3. **What the RSC does when one fires.** Open the resident's Insurance tab, work the renewal (the InsuranceWorkflowPanel tracks `stalled_workflow`, `missing_case_number`, `insurance_workflow_followup_overdue` as side alerts). Update the expiration date — the alert auto-resolves on the next daily run.
4. **For Medi-Cal specifically:** the CIN # lives on `Resident.medi_cal_cin` (set during the wizard or directly on the resident overview card). It feeds into wrap packet emails (`submitWrapPacket/entry.ts:47`) and any insurance billing checks. There is **no separate "monthly Medi-Cal verification" cron** in source — only the dated-expiration milestones above.

### Recoup / MasterCare authorization (90-day Recuperative window)

1. **Where dates are entered.** Wizard Step 2 captures the authorization start + exp dates on the BillingProfile. After activation, they're editable on Resident → Billing tab → primary profile. The recoup clock anchors to `BillingProfile.recoup_start_date` (or falls back to `.start_date`).
2. **The 90-day timeline.**
   - **Days 75-89:** `recuperative_expiring` (warning) fires from `syncSystemHealthAlerts`. RSC must confirm re-authorization or plan the transition.
   - **Day 90:** `autoStopRecuperativeBilling` (6:30 AM cron) generates the final prorated invoice for days 1-90, sets the recup profile to `status='ended'`, and fires `recuperative_auto_stop` (Accounting + RSC).
   - **Day >90 without conversion:** `recuperative_exceeded` (critical) keeps firing until the profile is closed or converted.
3. **Long-Term conversion is manual.** There is no automated "convert to Long-Term" action. The RSC creates a new BillingProfile with the MasterCare Long-Term alias on Resident → Billing tab, ends the recup profile, and re-runs the activation wizard's intent through the billing edit flow. (This is gap #3.)

### In-Person Assessment

1. **Where completed.** `InPersonAssessmentForm` is embedded on the Lead Detail page. Submitting the form does `InPersonAssessment.create({ resident_id, status: "complete", completed_at: now, ... })`.
2. **What depends on it.** Only one thing — the 15 points in `activation_score`. There is no separate alert if it's never completed; it only surfaces as a missing component pulling the score down.

---

## Part 4 — Day-0 to Day-30 timeline for the RSC

### Day 0 (the moment Activate is clicked)
- Wizard creates BillingProfile (primary + secondary if MC Long-Term).
- Wizard sets `Resident.responsible_party_*`, `Resident.medi_cal_cin` (if provided).
- Wizard sets `BillingProfile.billing_setup_complete=true` (this is what removes the resident from the Pending Activation column in the placement pipeline).
- Wizard fires **`accountant_verify_new_resident_billing`** and **`rsc_verify_new_resident_setup`** — both land in the queue immediately.
- PCP-track alerts fire if the resident's PCP path requires follow-up (Cheema appointment, existing PCP appointment, or override).
- Catch-up invoice generation kicks off via the `billing_setup_complete` update.

### First 24 hours
- **Score is likely 30-65%** depending on whether the wizard's choices already covered auth (full credit if non-applicable) and whether a billing contact was added during the wizard.
- **At hour 6:** the next `sweepUnactivatedResidents` run raises **`pending_activation`** Tier 1 (warning, RSC).
- **RSC priorities today:**
  - Clear the `rsc_verify_new_resident_setup` alert by reviewing the resident's compliance tab.
  - Open the wrap packet checklist if MC Recup — start collecting forms 602/603/604.
  - Enter insurance details on the Insurance tab if not already captured.
  - Add a billing contact on the BillingProfile (worth 15 pts toward the score).
- **Accounting priorities today:** clear `accountant_verify_new_resident_billing` by spot-checking the first invoice and recurring config.

### Days 1-7 (Week 1)
- **Day 1 24-hour mark:** if score still < 80, `pending_activation` escalates to **Tier 2** — SLA breach, supervisor visibility.
- **Day 2 48-hour mark:** Tier 2 → **Tier 3** if still < 80 (critical, admin gets it).
- **Business day 3 (MC Recup only):** `wrap_packet_due` (warning).
- **Business day 5 (MC Recup only):** `wrap_packet_overdue` (critical).
- **RSC focus this week:**
  - Get the in-person assessment completed and marked `status='complete'` (+15 pts).
  - Get 602/603/604 all checked (+20 pts in one go).
  - Submit the wrap packet — this fires the info-level `wrap_packet_submitted` and quiets the wrap-packet-due/overdue alerts.
  - Confirm authorization start + exp dates are populated on the BillingProfile (+20 pts if not already credited).

### Days 8-30 (Weeks 2-4)
- Once `activation_score` is recalculated (admin runs `backfillActivationScores`, or the next sweep recomputes a null), the score should reach 100 and the open `pending_activation` alert auto-resolves.
- **Standing watches start running:** insurance expiration milestones (60/30/15/7/1), LIC 602/603/625 expiration milestones, authorization expiration milestones.
- **For MC Recup residents only:** the 90-day clock is now ticking. Mid-month status doesn't matter yet, but the RSC should already be planning the Long-Term conversion or re-auth window.
- **Insurance workflow alerts** (`stalled_workflow`, `missing_case_number`, `insurance_workflow_followup_overdue`) start firing if the renewal panel sits idle.
- **Billing alerts** from `runBillingAlertSweep` (daily 8:05 AM) catch any drift: missing rate, missing contact, duplicate profile, stale profile with no invoice, etc.

### "Fully set up" looks like
- `activation_score = 100`.
- `BillingProfile.billing_setup_complete = true` (single canonical sentinel).
- No open `pending_activation`, `wrap_packet_due/overdue`, `accountant_verify_new_resident_billing`, or `rsc_verify_new_resident_setup` alerts on the resident.
- BillingProfile has authorization start + exp dates, a billing contact, and recurring billing enabled.
- WrapPacket record exists with all three form_*_completed flags set; `Resident.wrap_packet_submitted=true`.
- InPersonAssessment exists with `status='complete'`.
- After this, the resident is "in standing watch" mode — the system monitors the LIC, insurance, and auth expirations going forward.

---

## Part 5 — Gaps (honest list)

1. **`activation_score` has no event-driven recompute.** The wizard sets `billing_setup_complete=true` and creates profiles, but `activation_score` only changes when an admin runs `backfillActivationScores`. The 6-hour sweep has a fallback that infers a score *only when the stored value is null*; if a stale score sits at 30, the sweep won't refresh it after later wrap-packet/assessment progress. **Effect:** residents can be fully set up but still show < 100 until someone runs the backfill, which keeps `pending_activation` alerts open spuriously.

2. **In-person assessment has no dedicated alert.** It's worth 15 points but the only way the system surfaces "assessment never done" is through the omnibus `pending_activation` alert. If the score happens to reach 85 (everything else green), the resident stays just below 100 forever with no specific reminder telling the RSC the assessment is the missing piece. No `assessment_incomplete` / `assessment_missing` / `care_baseline_missing` alert_type exists in source.

3. **Long-Term conversion is fully manual.** When `recuperative_expiring` or `recuperative_exceeded` fires, there is no guided workflow — the RSC has to know to open Resident → Billing, end the recup profile, and create a new MC Long-Term profile by hand. No "Convert to Long-Term" button exists.

4. **`Resident.responsible_party_name / _phone / _email`** are set by the wizard (`ActivationWizard.jsx:286-290`) but a code search found no downstream consumer. They appear to be records-only fields with no validation, no usage in statements, no enforcement. If they're meant to drive statement delivery, the path is not wired.

5. **`Resident.wrap_packet_submitted` and stamps** are set by `submitWrapPacket` but not used to gate or surface anything downstream — wrap-packet-completeness checks in `backfillActivationScores` read the per-form flags on the WrapPacket record itself, not the resident summary flag.

6. **No `billing_contact` reminder runs for residents who never had one.** `runBillingAlertSweep` fires `missing_billing_contact` (warning) but it's bundled with broader billing checks and doesn't escalate. A resident can sit at 85% (with billing contact missing) indefinitely without that specific issue surfacing on the RSC dashboard's main cards.

7. **PendingActivations.jsx doesn't deep-link.** The page shows badges like "No Billing Profile" / "Billing Not Active" / "Auth Missing" / "No Billing Contact" but the only action is a single "Activate" button that routes to `/activation/:id` — even for residents whose wizard has already run. (After the recent Pipeline.jsx fix, those residents drop out of the Placement Pipeline column but they still show up here, with the same wizard-bound button. This is consistent — `PendingActivations` is the dedicated incomplete-RSC-setup page — but the page itself has no jump-to-billing-contact or jump-to-wrap-packet shortcuts.)

8. **No "60-day insurance pre-renewal" prompt before the first milestone window opens.** The earliest milestone is 60 days out from expiration. If insurance is missing entirely (no `InsurancePolicy` record), `checkInsuranceExpiration` has nothing to watch — it doesn't alert on the absence of a policy. The RSC dashboard's `InsuranceAlertsBanner` only surfaces expiration alerts, not missing-policy state.

9. **`recurringBillingRun` and the wizard share no atomic check** that the resident's first invoice actually generated. `accountant_verify_new_resident_billing` is the only mechanism that surfaces a failure, and it relies on the accounting manager noticing and clearing it.

10. **No `in_person_assessment_overdue` cron equivalent of wrap-packet-overdue.** The system has a tight escalation for the MC Recup wrap packet (3-day / 5-day) but no parallel "assessment overdue" timeline for the 15-point assessment component.

---

**Source citations (for spot-check):**
- `base44/functions/backfillActivationScores/entry.ts` — scoring formula, lines 60-127
- `base44/functions/sweepUnactivatedResidents/entry.ts` — Tier 1/2/3 logic, lines 95-208
- `base44/functions/syncSystemHealthAlerts/entry.ts` — wrap-packet + recup alerts, lines 244-353
- `base44/functions/submitWrapPacket/entry.ts` — submission + wrap_packet_submitted alert, lines 47, 239-255
- `base44/functions/checkInsuranceExpiration/entry.ts` — 60/30/15/7/1 milestones
- `base44/functions/checkAuthorizationExpiration/entry.ts` — ≤30/≤7 day thresholds
- `base44/functions/checkMCLongTermAuthExpiration/entry.ts` — MC Long-Term ≤30 day
- `base44/functions/checkLIC602Expiration/entry.ts`, `checkLIC603Expiration`, `checkLIC625Expiration` — LIC milestones
- `base44/functions/autoStopRecuperativeBilling/entry.ts` — 90-day stop, daily 6:30 AM
- `base44/functions/runBillingAlertSweep/entry.ts` — daily 8:05 AM billing-gap sweep
- `src/pages/ActivationWizard.jsx:286-298` — RP + medi_cal_cin writes, 724-727 billing_setup_complete, 768-795 verify alerts
- `src/components/assessment/WrapPacketChecklist.jsx:25-45` — packet creation + form toggle
- `src/components/assessment/InPersonAssessmentForm.jsx` — assessment completion
- `src/components/residents/InsuranceTab.jsx`, `src/components/insurance/InsuranceWorkflowPanel.jsx` — insurance entry
- `src/pages/PendingActivations.jsx:65-91, 219` — incomplete-items badges + Activate button
- `src/components/dashboard/ResidentServicesCoordinatorDashboard.jsx:56-95` — dashboard alerts surfaced
