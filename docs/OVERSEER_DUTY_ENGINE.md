# Overseer duty reminders and late alerts

> **DRAFT. Pending owner approval. Not live until the migration is merged AND the owner turns it on.**
> Migration `20261207051500_overseer_duty_engine.sql`, rollback `supabase/rollbacks/20261207051500_rollback_overseer_duty_engine.sql`.
> Twin test `src/lib/__tests__/overseerDutyEngine.test.js`.

## What it does

`public.overseer_duty_engine(p_dry_run boolean default true, p_today date default null)` runs once a day, on work days, at the hour
stored in `overseer_rule.late_alert_hour` (Pacific). For each **active overseer**, each of **her homes** and each **duty**
(walkthrough, MAR check, scorecard; verify is listed but not built), and **only when that duty is not submitted**, it makes up to three
in-app alerts:

| Level | When | Goes to |
|---|---|---|
| `reminder` | on the due day | the overseer herself |
| `day1` | `day1` work days after the due day | everyone holding the `late_alert.day1_role` role (today: Team Lead, `compliance_manager`) |
| `day2` | `day2` work days after the due day | everyone holding `late_alert.day2_role` (today: Home Director, `home_director`) |

A **dry run is the default** and returns one row per alert it would create (`o_action` = `would create`, `skipped: already created`, or an
explanation row). A real run (`p_dry_run => false`) while the switch is OFF writes nothing and says so.

## It reads its settings; nothing is typed in

Everything below comes from `public.overseer_rule` at run time (read 2026-12-07 on live; a value may change without a deploy):

- `rhythm.walkthrough`, `rhythm.mar_check`, `rhythm.scorecard` - due weekday, holiday shift (`next` / `previous`), late days 1 and 2.
  `rhythm.verify` is read but the duty is not built (below).
- `late_alert` - `day1_role` / `day2_role`, their labels, `scopes`.
- `late_alert_hour` - the Pacific hour the job acts on.
- Start weeks (owner decision 2026-12-07): **walkthrough** alerts use `walkthrough_late_start_week`; **MAR check reminders** use
  `mar_check_first_week`; **MAR check late alerts and every scorecard alert** use `late_flags_start_week`. A start week is compared with the
  Monday of the week that holds the due date.
- Holidays: the existing `recurring_task_shift()` / `is_work_day()` / `add_work_days()` over the `holidays` table. The engine defines no
  second copy of a date rule.

A malformed or missing rule makes that duty produce an explanation row and nothing else; it never falls back to a typed-in day or role.

## Who is excluded

The test login (compared by **md5 only**; the address is not stored in the repository), home `5`, any home whose name contains
"practice", homes with no home number, inactive homes, non-`main` homes (bed lease, room and board), inactive overseers, and
logins with `exclude_from_task_assignment`.

## What it writes

- **Only `system_alert`**, plus the one `overseer_rule` row that is the switch.
- `alert_domain 'overseer_duty'`, types `overseer_duty_reminder` / `overseer_duty_late_day1` / `overseer_duty_late_day2`,
  `promotable = false`, no `task_id`.
- **Context key** `overseer_duty:<level>:<duty>:<week>:<home id>:<overseer id>`. A key that already exists, open **or resolved**, is never
  created again, so a replay writes nothing and a resolved alert does not come back.
- **No reason text and no answers** are copied into an alert; it names the duty, the home and the overseer.
- Role alerts carry `assigned_role` + `notify_roles`, so they are visible to **every** holder of that role, not to one person.
- It closes **its own** open alerts (right domain, right types, written by this function, well-formed source id) as soon as the duty is
  submitted. It closes nothing else.
- It touches **no** billing table. The rolled-back live batch counts and hashes twelve money tables before and after
  (`accounting_invoice`, `accounting_payment`, `billing_profile`, `payer_alias`, `invoice_line_item`, `collection_case`,
  `collection_effort`, `intercompany_transfer`, `check_register`, `contractor_payment`, `billing_audit_log`, `payment_allocation`).

## Could any existing job email these alerts?

Read from live and the repo on 2026-12-07 (no job was run):

- `send-alert-task-emails` mails only alerts that have a `task_id`; these have none.
- `task-reminder-sweep` reads `task` rows only.
- Cron job 37 calls `promote_alerts_to_tasks(false)` with a default allow-list of six alert types, none of which is an engine type.
  **Caveat:** the live `promote_alerts_to_tasks` does not read `promotable`; the allow-list is the only barrier. Calling it with
  `p_alert_types => null` would be dangerous for any alert, these included. `promotable = false` is still set so the intent is recorded.

## Switch and job (both OFF)

- Switch: `overseer_rule` key `duty_alerts_enabled`, seeded `false`, `on conflict do nothing` (re-applying never turns it back off or on).
- Job: `overseer-duty-engine-daily`, schedule `0 * * * *` (hourly; the command runs the engine only when the Pacific hour equals
  `late_alert_hour`), **registered INACTIVE** like the other overseer jobs. Re-applying the migration never changes an existing job.
- To turn on, **only after a dry run and the owner's explicit go**, both steps:
  1. `update public.overseer_rule set value = 'true'::jsonb where key = 'duty_alerts_enabled';`
  2. `select cron.alter_job((select jobid from cron.job where jobname = 'overseer-duty-engine-daily'), active := true);`
- **First turn-on catches up:** late alerts for any duty whose week is within the one-week catch-up window and past its late day are
  created the first time it runs, because a key that does not exist yet is created. Run the dry run the same day you switch it on.
  A reminder fires only on its due day.

## Decisions for the owner

1. **Verify duty.** `rhythm.verify` exists but no table records a verify submission, so the engine prints
   `skipped: verify is not built` and creates nothing. The question was skipped on 2026-12-07; this is a no-op until decided.
2. **Walkthrough due day.** The reminder uses the rhythm weekday (Monday), not the Thursday submission deadline.
3. **Scorecard** counts as submitted only when all three kinds (resident, facility, staff) are submitted.
4. **Role alerts reach every holder** of the role, not one named person per home.
5. **Hard-coded in the function:** home `5` exclusion, the one-week catch-up window, and the test-login hash.

## Proof

Run by `TEST_LOGIN_EMAIL=<the test login> bash scripts/verify-overseer-duty-engine-sql.sh` (throwaway Postgres, real roles):

- behaviour checks over 17 areas (switch, due days, day 1 / 2, catch-up, start weeks, holidays, submitted suppression, real-run shape and
  replay, auto-resolve with decoys, weekends, roles and warnings, rules read, malformed and missing rules, exclusions, claim restore,
  money-table hash, privileges as anon / authenticated / service_role, the job);
- the read-only live query (`supabase/tests/overseer_duty_engine/20_live_dry_run_port.sql`) compared with the engine, row for row;
- the assembled rolled-back live batch run locally, the migration applied twice, re-apply over an owner-activated job, rollback and
  re-apply.

`scripts/mutate-overseer-duty-engine-sql.sh` makes 96 deliberate mutations of the migration; each must make the proof fail. One is a
deliberate control (no advisory lock needed) and survives by design: **concurrency is not tested**.

`supabase/tests/overseer_duty_engine/assemble_live.sh` builds the one-transaction batch that ends in `RAISE EXCEPTION`, so nothing can
persist. **It has been built, not run on live.** Known caveat: it advances `cron.jobid_seq` by one, which a rollback does not undo.

## Not covered

Real pg_cron firing at `late_alert_hour`; concurrent runs; the rolled-back batch on live data; dates with invalid rule values (the
standalone dry-run query assumes valid start-week gates).
