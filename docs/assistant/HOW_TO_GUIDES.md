# CRM how-to guides (read by the in-app Ask AI assistant)

This file is the assistant's step-by-step library. It is turned into `supabase/functions/_shared/helpKnowledge.generated.ts`
by `src/lib/__tests__/helpAssistantKnowledge.test.js` (run `UPDATE_HELP_KNOWLEDGE=1 npx vitest run src/lib/__tests__/helpAssistantKnowledge.test.js`
after editing). One `## Title` per guide. The two lines under the title are read by the generator:

- `Gate:` the sidebar path whose access is required to be told this guide (`any` = every signed-in login). The assistant only
  repeats a guide to someone whose role can open that screen, so a guide about pay rates is never shown to a caregiver.
- `Keywords:` extra words people use when they ask (helps the search).

Write for non-technical staff, menu names exactly as they appear in the sidebar. Never write a person's name for the
organization's leadership: say "Leadership". Never put resident or staff real names, amounts or account numbers here.

## How the CRM is organized
Gate: any
Keywords: where, find, menu, sidebar, navigate, tabs, getting started, overview
The left sidebar is grouped: Dashboard, Team Hub, Help & Support, Tasks and Links at the top; then groups such as Alerts, Placement,
Residents, Facilities, Workforce, Payroll, Billing, Bank Activity, Documents, Reports and Communications. You only see the groups and
screens your role is allowed to use. If a screen you expect is missing, your role does not include it. Ask Leadership or open a
Help & Support ticket if you think it should. On a phone, the same screens are in the menu drawer.

## Open a resident's record
Gate: /residents
Keywords: resident, find resident, profile, directory, search resident, face sheet
1. In the sidebar open Residents, then Resident Directory.
2. Type the resident's name in the search box (first or last name works).
3. Click the name. The resident page has tabs such as Profile, Billing, Care, MAR, Insurance, Transportation, Documents and Notes.
4. Which tabs you see depends on your role. Home-level roles only see residents at their own homes.

## See a resident's invoices and balance
Gate: /billing-profiles
Keywords: invoice, balance, owe, statement, billing tab, outstanding, account
1. Open the resident (Residents > Resident Directory > click the name).
2. Open the Billing tab, then the Invoices view. Each invoice shows its number, period, total, amount paid, balance and status.
3. The outstanding balance is the sum of the open and overdue invoices' balances (what is still owed after payments).
4. For all invoices and payments across residents use Billing > Invoices & Payments.

## Record or post a payment
Gate: /transactions
Keywords: payment, post payment, record payment, check, ach, received, apply payment
1. Open Billing > Invoices & Payments (or the resident's Billing tab).
2. Choose Post Payment, pick the resident and the invoice(s) the money pays.
3. Enter the amount, date, method and the check or reference number. One payment line is recorded per invoice; a payment that
   covers several invoices is saved as several lines that share the reference number.
4. Save. The invoice balance goes down; a fully paid invoice becomes Paid. Never edit an old invoice to hide a payment.
5. Checks also open a task on Billing > Check Deposits so the deposit receipt can be uploaded and checked.

## See just expired or ended recuperative (recup) residents
Gate: /billing-profiles
Keywords: recup, recuperative, expired, ended, mastercare, 90 day, stop date
1. Open Billing > Billing Profiles.
2. Set the Type filter to Recuperative and the Status filter to the status you want (Active, Inactive or ended).
3. The list shows each recuperative profile with its payer, start date and status. Recuperative billing stops automatically at the
   90-day cap; the profile then shows as ended.
4. For money still owed on those residents open Reports > MasterCare Outstanding Report.

## Add a lead and move it through the pipeline
Gate: /pipeline
Keywords: lead, pipeline, placement, new lead, stage, move stage, assessment, tour
1. Open Placement > Placement Pipeline.
2. Add the lead (the add button on the board), filling name, date of birth, contact and payer. The system warns if the person already
   exists as a resident or lead; give a reason only if they really are a different person.
3. Open the lead to work it. Stages are Lead, Pre-Assessment, Full Assessment, Facility Tour (optional), Decision, then Placed.
   Closed - Lost and On Hold - Recheck are side lanes that need a reason.
4. Move a lead with the Move to menu or by dragging on the board. Any activity on a lead resets its follow-up timer.
5. When the lead is placed, use Convert to Resident, then finish in the Activation Wizard (Placement > Pending Activations).

## Activate a new resident (Activation Wizard)
Gate: /pending-activations
Keywords: activation, activate, move in, new resident, billing profile, sba, loa
1. Open Placement > Pending Activations and pick the resident.
2. Work through the wizard: confirm the home, room and bed, the payer and rate, and upload the signed SBA or LOA when it applies.
3. Finishing activates the resident and creates the billing profile. The wizard does not send paperwork to anyone.
4. After activation the accountant checks the billing profile and recurring dates.

## Check vacancies and beds
Gate: /vacancy-tracker
Keywords: vacancy, vacant, beds, room, openings, occupancy, tentative
1. Open Placement > Vacancy Tracker.
2. Each home shows its rooms and beds with occupied, vacant and tentative move-ins. Bed counts count main care homes only.
3. A tentative card is a note that a lead may move in; it does not reserve the bed or change billing.

## Put a resident on hold, or return them
Gate: /residents-on-hold
Keywords: hold, hospital, ER, SNF, out of facility, return, absence
1. Open the resident and use the hold action on their record (or check Residents > Residents on Hold for everyone currently out).
2. Pick the hold type (ER, Hospital, SNF) and the start date. One hold record is kept for the whole stay; changes are added to its
   history, not made as new records.
3. When the resident returns, record the return date on the same hold. Billing rules for MasterCare residents follow the hold days.

## Transfer a resident to another home
Gate: /transfers
Keywords: transfer, move, change home, new room, relocate
1. Open the resident and choose Transfer, or open Residents > Transfers.
2. Pick the new home, room, bed and the transfer date.
3. The system closes the old assignment, opens the new one and creates the final prorated invoice for the old home. Billing
   profiles are not copied; billing follows the assignment.
4. Check the resident's Billing tab afterwards that nothing is missing or doubled.

## Find and work my tasks
Gate: any
Keywords: task, to do, tasks, assigned, mark done, due, approval, reassign
1. Open Tasks in the sidebar. By default you see your own tasks (some roles also see everyone's).
2. Click a task to read what is needed and when it is due.
3. When done choose Mark done. If the task has a reviewer, choose Submit for review instead.
4. To create a task use the new task button, pick who it is for, the due date and what done looks like.
5. If a task is not yours, ask for it to be reassigned; only certain roles can change the assignee.

## Alerts: what they mean and how to clear them
Gate: /alerts
Keywords: alerts, alert center, billing alerts, notification, resolve, dismiss
1. Open Alerts in the sidebar. The group has All Alerts plus Billing, Finance, Compliance, Insurance, Placement, System and Task lists.
2. Open an alert to see what triggered it and the link to the screen to fix.
3. Fix the underlying issue (for example finish a missing billing profile). Many alerts clear themselves when the data is corrected;
   otherwise resolve the alert with a short note.

## Find a procedure (SOP) or policy
Gate: any
Keywords: sop, procedure, policy, policies, training, how do I, team hub, handbook, instructions
1. Open Team Hub in the sidebar. Articles are filed in boxes by role. You only see the boxes and articles that are meant for your role.
2. Use the search box at the top, or open the box for your role.
3. Security policies for leadership are under Security > Security Policies when your role has it.
4. If you cannot find a procedure, tell the assistant what you need or open a Help & Support ticket and it will be added.

## Open a help ticket
Gate: any
Keywords: ticket, support, bug, problem, broken, help desk, report issue, request
1. Open Help & Support in the sidebar and choose to create a ticket.
2. Say what you were trying to do, what you saw, and what you expected. Do not paste passwords or full SSNs.
3. Submit. You get updates on the ticket; when a fix is live you are told.

## Code a bank transaction (Expense Coding)
Gate: /expense-coding
Keywords: expense, code, coding, categorize, bank transaction, receipt, vendor, home, allocate
1. Open Bank Activity > Expense Coding.
2. Filter by LLC or month if needed. Each row is a bank transaction waiting for a category.
3. Pick the Category and the Facility (home) it belongs to. Choose Code Transaction. If the cost belongs to several homes use Allocations.
4. Attach or check the Receipt on file when one is required. Use Bulk coding with Apply this home to all selected for many rows.
5. Rows marked Still need a home cannot be finished until a home or an allocation is chosen.

## Match a deposit to a payment
Gate: /deposit-matching
Keywords: deposit, matching, bank deposit, reconcile, match payment
1. Open Bank Activity > Deposit Matching.
2. Select a bank deposit and the CRM payment(s) it is made of; confirm when the amounts agree.
3. Anything that does not agree stays on the list for review.

## Check deposits (mobile deposit receipts)
Gate: /check-deposits
Keywords: check deposit, receipt photo, mobile deposit, wrong account, audit
1. Open Billing > Check Deposits. Every posted check payment creates one item and one task for the depositor.
2. Upload the mobile deposit receipt and type the last 4 digits of the account, the amount and the confirmation number.
3. The CRM flags a wrong account or amount. A wrong account creates an intercompany transfer draft for the person who sends transfers.
4. An accountant audits the item and marks it Resolve, Approve anyway or Mark a problem.

## Work collections
Gate: /finance-collections
Keywords: collections, overdue, past due, follow up, call, collector, promise to pay
1. Open Billing > Collections to see overdue invoices as a queue.
2. Open a case, log the contact (call, email, note) with the outcome. Done needs a real attempt or a skip reason.
3. Record a promise to pay with its date; a payment received can be posted straight from the contact dialog.
4. The Collector Report summarizes the work done.

## Run the weekly insurance check
Gate: /weekly-insurance-check
Keywords: insurance check, anthem, availity, weekly, verify coverage
1. Open Compliance > Weekly Insurance Check.
2. For each resident in the list, look the coverage up in the payer portal and save a screenshot that shows the transaction ID and time.
3. Tick all five checklist boxes and answer the PCP question. Save. Each resident needs one counting check per week, due Friday.

## Clock in, view my shifts and timesheet
Gate: any
Keywords: clock in, clock out, time clock, my shifts, timesheet, hours, schedule, caregiver
1. Caregivers use the link sent to them (time-report link) or the Dashboard to see their shifts and enter or confirm their hours.
2. Enter the actual start and end times and breaks for the shift date, then submit. Only the scheduled shift for that person can be entered.
3. If a shift or time is wrong, tell your Home Director or Team Lead; they can correct it before the pay period locks.

## Approve timecards or review time reports
Gate: /timecard-approval
Keywords: timecard, approve, reject, pending timecards, hours approval
1. Open Workforce > Timecard Approval.
2. Review each pending card for your homes: did this person work this shift, and are the times believable?
3. Approve, or Reject with a note. Pay amounts are not shown on this screen.

## Change the schedule
Gate: /scheduling
Keywords: schedule, shift, scheduling, coverage, assign caregiver, swap
1. Open Workforce > Scheduling. Use the home and LLC filters to narrow the grid.
2. Click a cell to add, change or remove a shift. Download the Schedule PDF or Data CSV from the page.
3. Staff time-off and unavailability requests are under Workforce > Unavailability.

## Find a staff member's record
Gate: /staff
Keywords: staff, employee, caregiver record, contact, directory, phone, email
1. Open Workforce > Staff Directory and search the name.
2. The record shows the person's role, home, contact details and documents. Pay and tax details are visible only to the roles allowed to see them.

## Where to see staff pay rates
Gate: /payout-preview
Keywords: pay rate, rates, wage, hourly, pay, staff rates, payroll, how much paid
1. Pay rates are on the staff member's record (Workforce > Staff Directory > the person) and in the Payroll group (Payout Preview,
   Payout Runs, Payments).
2. A person's default rate applies at every home; a home can have its own different rate shown on that role row.
3. Only payroll roles can open the Payroll group.

## Preview and run a payout
Gate: /payout-runs
Keywords: payout, payroll, pay period, run, mark paid, contractor payment, pay caregivers
1. Open Payroll > Payout Preview to see what each person is owed for the pay period (only approved time counts).
2. Open Payroll > Payout Runs; one run exists per company per pay period.
3. Move the run forward: review, approve, pay each person (check or ACH), then close. Marking someone paid writes the payment record
   that feeds reconciliation and the 1099 report.
4. Fix wrong entries by voiding and re-recording, not by editing amounts.

## Reports: where are they
Gate: /reports
Keywords: reports, report center, finance reports, care home reports, placement reports, export
1. Open the Reports group in the sidebar. Which reports appear depends on your role.
2. Examples: Financial Reports and Profitability (finance), Placement Reports (placement team), Care Home Reports (care homes),
   Weekly Birthday Report, MasterCare Outstanding Report, Compliance Reports and Report Center.
3. Most reports can be exported to CSV, Excel or PDF from the page.

## Weekly birthday report
Gate: /reports/birthdays
Keywords: birthday, birthdays, weekly birthday, cake
1. Open Reports > Weekly Birthday Report. It lists the following Monday to Sunday's resident birthdays by company and home.
2. A task is created each Monday for the people who send the list to the care homes. Mark done once sent.

## Generate a document (admission packet, forms)
Gate: /documents
Keywords: document, generate, admission packet, lic 604, form, template, pdf, referral form
1. Open Documents > Document Generators.
2. Choose the document type and the resident or lead. Details fill in from the record; complete any blanks.
3. Generate and Save. The file is saved to the record and can be downloaded.

## Use the email inbox
Gate: /communications
Keywords: email, inbox, communications, message, compose, reply, department inbox
1. Open Communications > Emails. You see your own inbox and the department inboxes your role is allowed to open.
2. Compose or reply; recipients are suggested as you type. Tick Save as contact to save a new address.
3. Billing, accounting, placement and resident services threads are only visible to those teams.

## Care home page and the overseer portal
Gate: /facilities
Keywords: care home, my homes, overseer, walkthrough, mar check, scorecard, facility
1. Open Facilities > Care Homes and pick a home, or use My Homes if you are an overseer.
2. The home page has tabs for Today, Walkthrough, MAR check, Scorecard, Staff, Reports and more, depending on your role.
3. Administrator Overseers only see their own homes. Duties are issued a work day early and appear under Coming up on Today.

## Licensing items
Gate: /licensing
Keywords: licensing, license, ccld, citation, appeal, annual visit, deadline
1. Open Licensing in the sidebar. Each item is a licensing matter with a stage, a review date and an optional deadline.
2. Add an item, log updates, move its stage and set a responsible person. A person assigned gets a task for the review and one for each deadline.
3. Resolve closes the item; only leadership can remove it.

## Request or change user access
Gate: /user-management
Keywords: user, access, role, new hire, deactivate, login, permission, tab access
1. Open System Settings > Users (or User Access Control) as a user administrator.
2. Pick the person; change their role, home access or tab access, or deactivate the login. Deactivating also locks their sign-in.
3. If you cannot open that screen, ask Leadership.

## Security policies
Gate: /security-policies
Keywords: security policy, policies, incident response, access review
1. Open Security > Security Policies. Policies are listed with their version and effective date.
2. Leadership-level documents are visible to executives; technical documents are limited to the technical owners.
3. Editors save a new version with a change note; old versions are kept.

## Sign-in, password and PIN
Gate: any
Keywords: password, reset, login, mfa, authenticator, pin, locked out, sign in, 2fa
1. Use Forgot password on the sign-in page to reset your password by email.
2. The CRM asks for a 6-digit code from your authenticator app after the password (a push approval is not used).
3. The 6-digit PIN protects Social Security numbers and sensitive documents. Set it from your Profile (bottom left). Five wrong tries
   lock it for 15 minutes. If you forget it, open a Help & Support ticket.

## Caregiver and home dashboard
Gate: any
Keywords: caregiver, dashboard, overview, residents, schedule, daily operations, photos, activities, to-do, care notes
1. After you sign in, the Dashboard is your home screen. Caregivers see Overview, Residents, Schedule, Daily Operations, Photos & Activities and To-Do.
2. Residents lists the people at your home. Open one to see their care information (only residents at your own homes appear).
3. Schedule shows your shifts. Daily Operations and To-Do hold the day's care tasks and checklists.
4. Your time report for a shift is entered from the link you were sent for that shift.
5. Anything missing from your screens is not part of your role. Ask your Home Director or open a Help & Support ticket.

## Ask AI can add an event to your calendar
Gate: any
Keywords: ask ai, assistant, add to my calendar, calendar, schedule a meeting, appointment, do it for me, microphone, voice
Ask AI can do a few things for you, not only explain. Right now: add an event to YOUR OWN calendar, and add an appointment to a resident (see the next guide).
1. Open Ask AI (on a phone, the Ask AI button at the top).
2. Type, or tap the microphone and say, what you want. Example: "Add to my calendar a meeting with a coworker from 9 to 11 AM tomorrow." Times are Pacific time.
3. If it needs something you did not say (the end time, or which person when two share a name), it asks one short question.
4. A card shows exactly what will be saved. Nothing is saved until you press Confirm. Press Cancel to drop it.
5. After Confirm the event is on your calendar. A coworker you named gets a request to accept or decline.
Only roles that have a calendar can do this (Administrator Overseers, Leadership, Placement, Office). If your role has no calendar, Ask AI says you do not have access. Ask AI cannot yet change billing, payments, medications, resident status, send email or delete anything.

## Ask AI can add an appointment to a resident
Keywords: ask ai, assistant, add an appointment, resident appointment, pcp appointment, doctor appointment, transportation, driver, lyft, ride, do it for me, microphone, voice
Ask AI can put an appointment on a resident's PCP & Transportation tab for you, the same as filling in the form there.
1. Open Ask AI. Type, or tap the microphone and say, what you want. Example: "Add an appointment for Pat Example on January 16 at 9 AM seeing the PCP. We are not charging the resident and the driver will be Lyft."
2. Ask AI asks ONE short question for anything the form needs that you did not say (the date, the time, the kind of visit, how they get there, whether we pay the driver and how much).
3. If two residents have the name, Ask AI shows each one's home and status so you can pick.
4. A card shows the resident, home, date and time, kind of visit, doctor, driver and "Charge the resident: No". Press Confirm to save it, or Cancel.
5. After Confirm it appears on the resident's tab, and the Administrator Overseer's get-ready and mark-completed tasks follow exactly as for an appointment typed on the form.
Ask AI only adds rides with our driver (a named driver, Lyft and so on) or by family. It never charges a resident: if you ask for a charge, or for a Modivcare ride, it opens the resident's PCP & Transportation tab so you fill in the form yourself. You can only add appointments for residents your login can already open (an Administrator Overseer: residents in her own homes).
## Ask AI can change a resident's LIC 602, 603 or 625 date
Keywords: ask ai, assistant, lic 602, lic 603, lic 625, expiration date, compliance date, update date, do it for me, microphone, voice
Ask AI can change a resident's LIC 602, LIC 603 or LIC 625 expiration date for you, the same as Update Date on the resident's Compliance tab.
1. Open Ask AI. Type, or tap the microphone and say, what you want. Example: "Add Pat Example's 602 expiration date to 9/1/27."
2. Ask AI asks ONE short question if the form or the date is missing, and shows each resident's home and status if two have the name.
3. A card shows the date on file and the new date side by side. Press Confirm to save it, or Cancel.
4. It saves on the resident's newest record (or adds the first one) and sets the status the same way Update Date does.
Ask AI does NOT attach the scanned form. If none is on file the card reminds you: add it later with Renew + Upload on the Compliance tab. The TB test and LIC 603A are not available through Ask AI yet. You can only change dates for residents your login can already open (an Administrator Overseer: residents in her own homes).


## Ask AI can add reminders and update your own tasks
Keywords: ask ai, assistant, reminder, add a task, remind me, note on a task, mark done, more time, extension, my tasks, do it for me, microphone, voice
Ask AI can work on YOUR OWN tasks for you, the same as the Tasks page. Say which one you want:
1. Add a reminder or task for yourself: "Remind me to call the pharmacy on January 5." It is assigned to you only; nobody else is notified.
2. Add a note to one of your open tasks: "Add a note to the vendor task: left a voicemail."
3. Mark one of your own open tasks done: "Mark the vendor task done."
4. Ask for more time (Administrator Overseers): give the new date and a reason of at least 20 characters. Your first extension of up to 7 days applies at once; anything else goes to your approvers and the date only moves if they approve.
Ask AI shows a card first and nothing is saved until you press Confirm. If two tasks match, it asks which one.
It only works on your own plain tasks. Approval requests, payments, payouts, collections, licensing, legal and system-made tasks (walkthroughs, recurring tasks and so on) are not available through Ask AI; use the Tasks page. A task that has to go to a reviewer is not closed from chat either: submit it from the Tasks page.

## Ask AI can move or remove your own calendar event
Keywords: ask ai, assistant, move meeting, reschedule, cancel meeting, remove event, calendar, do it for me, microphone, voice
Ask AI can change an event you added to your own calendar: "Move my meeting with Mark to Thursday 10 to 11:30" or "Cancel my meeting with Mark."
1. Say which event (a few words of its title) and what should change. Anything you do not mention stays as it is.
2. Ask AI shows a card with the event as it is now and as it will be. Nothing changes until you press Confirm.
It only works on upcoming events you added yourself that have nobody else on them and no resident or home attached. Visits, appointments, shared events and anything with invited people are changed on the Calendar screen.
