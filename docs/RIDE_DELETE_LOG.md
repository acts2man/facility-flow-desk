# Ride delete log and the "Delete this ride?" confirm

Draft, pending owner approval. Not live until merged and the migration is applied by the merge deploy.

Files: migration `supabase/migrations/20261212190700_ride_delete_log.sql`, rollback
`supabase/rollbacks/20261212190700_rollback_ride_delete_log.sql`, rolled-back live proof
`supabase/tests/ride_delete_log/` (`bash assemble.sh` builds the one batch; it always ends in RAISE EXCEPTION), tests
`src/lib/__tests__/rideDeleteConfirm.test.js` and `src/components/residents/__tests__/deleteRideConfirm.dom.test.jsx`.

## What it does

- **Confirm.** The trash icon on a ride (PCP & Transportation tab, which the Administrator Overseer's resident view also uses) no longer
  deletes. It opens "Delete this ride?" naming the resident, the date and the time. Only "Delete ride" deletes, once. "Keep ride", Escape
  and a tap outside close it and delete nothing. Focus starts on "Keep ride". A ride with a PNI charge says the charge goes with it (this
  replaces the old browser `window.confirm`). The dialog says nothing about the log, because the migration deploys separately and can land after the screen.
- **Log.** `public.resident_transportation_delete_log` gets one row per deleted ride: when, who, which ride (id, date, time, status), which
  home (id and label), which resident (id and name). Written by an AFTER DELETE row trigger, so a delete the database refuses (for example a
  ride whose driver payout is already recorded) logs nothing. A delete with no signed-in login is logged as `System`. "Who" uses
  `effective_actor_uuid(auth.uid())`, so the Executive Director seat's name is written for the owner login.
- **Stored on purpose:** ids, resident name, home label, date, time, status. Not purpose, destination, notes or PCP note.

## What it does NOT do

- **Nobody's ability to delete changes.** No policy, grant or trigger on `resident_transportation` is edited; one trigger is added. The
  delete policies are still `resident_transportation_delete_resident_seat` (`can_open_resident_records()`) and
  `resident_transportation_overseer_delete` (`overseer_can_access_resident()`), with the restrictive `resident_transportation_overseer_home_lock`.
- **Task behaviour is unchanged.** `trg_appointment_overseer_tasks` and `appointment_task_sync` are not edited (the proof compares their
  text before and after).
- **The delete is not blocked at the database.** The confirm is a screen rule. A direct API delete skips it, and is still logged.

## Who can read and write the log

- **Read:** primary functional role `executive_director` or `app_manager`, through `can_view_resident_transportation_delete_log()` (a wrapper
  around `batch_c_seat`, which signed-in users cannot execute, so a policy cannot call it directly). Everyone else, an overseer included, reads zero rows.
- **Write:** nobody signed in. No insert, update or delete policy or grant for anon or authenticated; only the SECURITY DEFINER trigger
  function writes. UPDATE and DELETE of a log row are also refused by trigger for everyone, the table owner included. TRUNCATE is not
  blocked for the table owner or service_role (the reviewer saw it succeed); no signed-in login can run it.
- There is **no screen** for the log yet. Executives can read it through the database only.

## Fail closed, deliberately

The log insert is not wrapped in an exception handler. If the database cannot write the log row, the delete fails with it. Every column but
four is nullable and there is no foreign key, so an ordinary delete cannot fail on the log. This is the opposite of the task trigger, which
swallows its own faults so an appointment save never fails. If you would rather a log fault never stop a delete, that is a one-line change
(wrap the insert in an exception block and raise a WARNING), at the price of an unlogged delete.

## What deleting a ride does to its two tasks (measured on live, 2026-12-12, rolled back)

`trg_appointment_overseer_tasks` is AFTER INSERT / UPDATE / DELETE. On delete the ride is already gone, so `appointment_task_sync` finds no
appointment, takes the "removed" branch and closes **both open tasks** (`pending`, `rework`, `submitted`) as `cancelled`, review note
"Closed automatically: the appointment was removed.", with one `task_event` each (`actor_id` null). No task is deleted.

Measured with the switch `appointment_tasks_enabled` on:

| Case | Result |
|---|---|
| Overseer deletes her ride | 1 row deleted; both tasks `cancelled` |
| Executive seat deletes | 1 row deleted; both tasks `cancelled` |
| Day-before task already `approved`, then delete | day-before stays `approved`; day-after `cancelled` |
| **Switch turned OFF after the tasks exist, then delete** | **both tasks stay `pending` (orphans)** |

**The one orphan path found:** `appointment_task_sync` returns before reading anything while the switch is off, so a ride deleted in that
window leaves its two open tasks pointing at a ride that no longer exists, and nothing closes them later. The trigger also swallows any
fault in the sync (WARNING only), so a fault would leave them the same way (no such fault was produced).
On 2026-12-12 there were 0 appointment tasks at all, so nothing is orphaned today.

**Smallest fix, NOT built (the owner asked for task behaviour to stay as it is):** in `appointment_task_sync`, move the "appointment is gone"
close-out above the switch check, so a delete always closes its own open tasks whatever the switch says. Creating tasks stays behind the
switch. One reordered block plus a rolled-back test for the switch-off case.
