# Appointment tasks for the Administrator Overseer

Status: **draft, pending the owner's approval.** Nothing in it is live. The switch ships `false`, no cron job is
created, nothing is backfilled, and the `task-reminder-sweep` change it depends on is hand-deployed.

Migration `supabase/migrations/20261212124900_appointment_overseer_tasks.sql`
Rollback `supabase/rollbacks/20261212124900_rollback_appointment_overseer_tasks.sql`
Local proof `runuser -u postgres -- bash scripts/verify-appointment-overseer-tasks-sql.sh` (54 pass, 0 fail on
2026-12-10; `supabase/tests/appointment_overseer_tasks/LOCAL_PROOF_RESULT.txt`, which also lists what it does not show)
Live rolled-back batch `bash supabase/tests/appointment_overseer_tasks/assemble.sh` — **built, not run on live**
Repo tests `src/lib/__tests__/appointmentTasks.test.js`

---

## The rule (owner, 2026-12-10)

Every resident appointment in the CRM creates **two** tasks, both for the Administrator Overseer of the home that
resident lives in:

| | due | title |
|---|---|---|
| the day before | appointment date − 1 | Get ready for the appointment |
| the day after | appointment date + 1 | Mark the appointment completed or canceled |

No money, no "who took them", no staff pay. That is a separate piece of work.

## What an appointment is

`public.resident_transportation` — one row per appointment, 59 columns, written **directly from the browser** by
`src/components/residents/TransportationTab.jsx` through `base44.entities.ResidentTransportation.create/update/delete`.
There is no RPC in front of it, so a database trigger is the only place that sees every save. The Transportation tab
itself is **not changed by this work**.

`resident.pcp_appointment_date` and `resident.cheema_appt_date` are a second, weaker record of an appointment (15
residents hold a value; **0 dated today or later**, read 2026-12-10). They are **not** used here: they are a date on the
resident, not an appointment with a status to record, and `sync_motivecare_prep_alerts` already raises an alert from
them.

## Nothing created tasks from appointments before this

Read on live, 2026-12-10:

* the five triggers on `resident_transportation` (`trg_transport_ride_before_write`, `…_paid_price_lock`,
  `…_payout_guard`, `…_pni_sync`, `…_zz_paid_charge_lock`) write no task;
* `generate_transportation_payment_tasks` makes a twice-monthly **payment** task and reads no appointment row;
* `sync_motivecare_prep_alerts` writes a `system_alert`, not a task;
* `task` holds **0** rows whose `task_type` starts `Appointment:` — so `src/components/carehome/AppointmentsTab.jsx`,
  which lists exactly those, renders empty.

So this adds a new behaviour; it replaces nothing and no existing task type changes.

## The switch

`overseer_rule` key **`appointment_tasks_enabled`**, seeded `false` in the migration with `on conflict do nothing`, so
re-applying never turns it on. Read only through `public.appointment_tasks_enabled()` (SECURITY DEFINER, because
`overseer_rule` has RLS on with no policy and no client grant). While it is false the trigger fires and does nothing: no
task, no read of a resident, no write anywhere.

Turning it on is three steps, in this order:

1. deploy `task-reminder-sweep` **v55** by hand (it adds these two task types to its skip set);
2. decide what happens at the 15 homes with no overseer (below);
3. `update public.overseer_rule set value = 'true'::jsonb where key = 'appointment_tasks_enabled';`

Turning it on **backfills nothing** (proof C1). An appointment that already exists gets its pair the next time somebody
saves it.

## Which overseer, and which home

The home is derived `Assignment → Bed → Room → Facility` from the resident's **active** assignment, never from
`resident.assigned_facility_id` (architecture rule 1). The home must be `facility_type = 'main'`, `status = 'active'`,
have a numeric `home_number`, and not be home **5** (the pilot test home, the same exclusion the care-home reports use).

The overseer is whoever `public.overseer__my_homes()` returns that home for — the one central definition of "her homes",
asked once per active, non-excluded `home_overseer` login by borrowing her sign-in claim for that one call and putting
the claim back afterwards. Recipients come from the **role**, never from a name.

**If a home has no overseer, or more than one, no task is created and nothing is guessed** (proofs I1, I2). The sync
says which case it was.

### The 15 homes with no overseer — the owner's decision, not made here

Read on live 2026-12-10: 4 active, non-excluded overseers; **29 active main homes; 14 have an overseer; 15 have none; 0
have two or more.** The 15: **#2, #5, #6, #7, #8, #10, #11, #15, #20, #23, #24, #25, #26, #27, #30** (about 93 active
residents).

And so **77% of recent appointments are in a home with no overseer** (34 of the last 44), which means that as written
roughly a quarter of appointments would produce tasks. That is a fact about who is assigned to what, not about this
engine, and it is why the switch ships off.

## Due dates, and what happens on a weekend

The due dates are **the calendar day before and the calendar day after, Pacific** — literally. There is no weekend or
holiday rule, because none was given: a Monday appointment puts "get ready" on the **Sunday**, and a Friday appointment
puts "record the outcome" on the **Saturday** (proofs L1, L2). `past_due_task_due_date()`'s Friday→Monday shift belongs
to the past-due timesheet task and is deliberately **not** reused. If the owner wants one, it is one function and one
proof case.

## One pair per appointment

Enforced by the partial unique index `uq_task_appointment_pair_once on task (source_entity_id, task_type) where
task_type in ('appointment_prep','appointment_followup')`, not by hoping the engine does not run twice. Ten edits leave
two tasks (proofs E1, E2).

## Every status

| what happens to the appointment | the day-before task | the day-after task |
|---|---|---|
| created, or a field that matters is edited | made / updated | made / updated |
| **rescheduled** | due date moves, `original_due_date` cleared | due date moves, `original_due_date` cleared |
| **cancelled** | closed, "the appointment was cancelled" | **stays open**, description now says the appointment was CANCELLED, so she records it |
| cancelled, then booked again | reopened on the right date | left as it is |
| **completed** | left as it is | closed as approved, "recorded as completed" |
| the appointment row is deleted | closed, "the appointment was removed" | closed, same |
| the resident leaves the home, loses her placement, or the home loses its overseer | closed, with the reason | closed, with the reason |

**A task the overseer closed herself is never reopened** (proof G5). No task row is ever deleted: a task that no longer
applies is closed as `cancelled` with a `review_note` saying why, so the history survives.

**One thing in the owner's rule reads two ways** and this is the reading implemented: "cancel … leaves the day-after
task open to record the cancellation" and "marking completed or canceled closes the day-after task" are the *appointment*
being cancelled and *her* recording the outcome. So cancelling the appointment leaves her task open, and she closes it
with Mark done; recording the appointment **completed** closes it for her. Reviewer = assignee on both tasks, so Mark
done closes straight to `approved` (proof P1).

## Reschedule and lateness

`task_due_date_guard()` stamps `original_due_date` on **any** due-date change to an overseer's task, and
`v_task_metrics.days_late` reads `coalesce(original_due_date, due_date)`. Left alone, a rescheduled appointment would
make her look late against the old date. The engine therefore clears `original_due_date` after its own reschedule
(proofs F0, F3) — F0 first shows the live guard really does stamp it, so F3 is testing something.

## Email: none

**This writes no `system_alert`, no thread, no message, and sends no email.**

`task-reminder-sweep` reads **every** open task with no task-type filter, so without a change it would email the
overseer on each due date and every second day after — on the morning after the Dec-8 flood that is exactly what must
not happen. Its walkthrough **summary** path is hard-coded to the single type `walkthrough_item` and is not general, so
the answer taken is **send no email**: both types are added to `SKIP_SWEEP_TASK_TYPES`, where a skip means no email, no
alert and no reminder stamp.

That is a **hand-deployed** edge function (it is not in `supabase/config.toml`, so a merge does not deploy it). The repo
copy is **v55**; **v54 is live** (deployed 2026-12-08 17:10 UTC). Until v55 is deployed, turning the switch on WOULD
produce reminder emails. Deploy first.

`promote_alerts_to_tasks` cannot pick these up either: it promotes alerts, and nothing here writes one.

## Late-task logic, reports and scorecards

* `v_task_metrics` has no task-type filter, so these tasks are in it.
* `overseer_accountability_report`'s "tasks late" section has no task-type filter either (only her as assignee, not
  cancelled, due in the week, home ≠ 5) — so **appointment tasks will count towards her lateness** in that report. That
  is why each task carries `facility_id`.
* Scorecards read `walkthrough_answer`, not tasks, and are unaffected.
* `overseer_tuesday_ranking` reads walkthrough answers, not tasks, and is unaffected.

## What it is allowed to write

`task`, `task_event`, and the one `overseer_rule` switch row. Nothing else. The proof counts and compares
`system_alert`, `accounting_invoice`, `accounting_payment`, `contractor_payment` and `check_register` before and after
(M1, M2) and checks `resident_transportation` gained no column (M3).

## A fault can never stop an appointment saving

The trigger wraps the whole sync in its own exception block and only ever raises a WARNING, so a bug in this engine
leaves the appointment saved and its tasks untouched (proof N1 breaks the engine on purpose and checks the insert still
succeeds). `appointment_task_sync` is also not executable by any signed-in login (proof O4): only the trigger, which
runs as the function's owner, calls it.

## Volume (reported, not gated on)

Appointments per ISO week over the last nine weeks: 8, 6, 8, 5, 6, 4, 3, 1, and 3 already dated today or later. Mean
about **5.3 a week ⇒ 8–16 new tasks a week** at today's assignment, fewer while 15 homes have no overseer.

**3 appointments are dated today or later.** None of them is backfilled.

## Still open

* the 15 homes with no overseer;
* whether a weekend due date should shift;
* whether an appointment with no `appointment_date` should prompt somebody (today it simply makes no task);
* concurrency: two people saving one appointment in the same instant is not tested;
* the live rolled-back batch is built but has not been run on live;
* `src/components/carehome/AppointmentsTab.jsx` still reads the dead `Appointment:` task types and is left alone.
