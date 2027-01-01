# Overseer cover (draft, pending owner approval and a separate reviewer; not live until merged)

Migration `supabase/migrations/20261212191000_overseer_cover.sql`, rollback `supabase/rollbacks/20261212191000_rollback_overseer_cover.sql`.
Proofs: `bash scripts/verify-overseer-cover-sql.sh [--mutants]` (throwaway Postgres, 136 checks, 21 mutants), the rolled-back live batch built by
`supabase/tests/overseer_cover/assemble_live.sh` (result in `PROOF_RESULT_live.txt`), pin test `src/lib/__tests__/overseerCover.test.js`.

## What it does
When an Administrator Overseer is out, an executive sets a dated window (`overseer_cover_set`, end date required, at most 30 days, dry run by default).
- **Covering overseer:** works the out overseer's homes (walkthrough, MAR check, scorecard gates, resident and medication rows, schedule, Today) for
  the window. Same medication rights the out overseer has: read, insert, update, never delete.
- **Team Lead, Home Director, executive:** get the out overseer's TASKS only (through the existing `user_coverage` table, written in the same
  transaction). They are not overseers and cannot submit the weekly forms (that would be a much larger change, "Option 2", not built).
- **Expiry:** a Pacific date test (`overseer__today()`) on every call. No cron job, no copied home list, no home_overseer role row given to anyone.
- **Who can set / end it:** `public.is_exec()` (an active platform admin). Everyone else: 42501, dry run included.

## How
`overseer__work_homes()` = `overseer__my_homes()` (untouched) + `overseer__cover_homes()`. Five functions now ask `work_homes`:
`overseer__home_ok`, `overseer_can_access_resident`, `overseer_portal_my_access`, `overseer_schedule_homes`, `overseer_today` (live body differs from the
repo body, so it is changed in place and refuses unless the one expression occurs exactly once).

## Not changed (decisions)
`overseer__is_overseer()`, `overseer__my_homes()`, `overseer_lock_applies()`, `medication_access_level()`, `can_see_task()` (its UTC `current_date` stays),
`user_facility_access`. The out overseer's own reminders stay with her: the duty engine, appointment, past-due and birthday task makers still call
`overseer__my_homes()`, so nothing doubles.

## Known limits
- No screen: an executive calls the two RPCs.
- `overseer_tuesday_ranking`, the expected-visit-time count in `walkthrough_visit`, and `overseer_my_reports` (#1483) still read `overseer__my_homes()`.
- A covering overseer cannot take over a walkthrough / MAR check / scorecard the out overseer already started (one row per home and week, owned by `overseer_id`).
- Anything that asks `overseer__home_ok()` also widens, e.g. `maintenance_review_scope_ok()` (20261212190600): the covering overseer passes it for the covered homes.
- The linked `user_coverage` row can be edited or deleted separately in the Tasks Coverage tab, so the task window and the home window can disagree.
- `can_see_task()` compares with the UTC date: the task side can start or end up to a day early around 4-5 pm Pacific.
- The covered login must be active and still hold a `home_overseer` role row, or the cover gives nothing (fail closed).

## Training: live read-only walkthrough view (added 2026-12-29, migration `20261230071500_walkthrough_training_view.sql`)
A cover window whose note is exactly `Training pair` is a training window (generated column `overseer_cover.training`; only the executive-only `overseer_cover_set` writes the table). While one is active (Pacific date in window, not cancelled, trainer login active) the TRAINER (covering person) can call `walkthrough_training_view(trainee_id)`: the trainee's non-practice walkthroughs for the current week with answers, notes and photo paths, read only, plus a storage SELECT policy `walkthrough_photos_training_select` for those photos. Anyone else, an expired or ended window, a plain vacation cover, and anon are refused (42501 / no EXECUTE). It writes nothing and never touches the trainee's stamps, ownership or location checks. Screen: "Training" section on the overseer Today tab (desktop and phone), refreshing one small read every 15 seconds only while open and the tab is visible. Answers already autosave to the database as the trainee works. The home cover itself (residents, medications) is NOT view only: owner decision 2026-12-29, a trainee may make changes. Proof: `bash supabase/tests/walkthrough_training_view/proof.sh` (throwaway PG, stub tables, 16 checks; not the real schema).

## Training pair screen (added 2026-12-29)
User Access Control (Admin Users) has an "Overseer training pair" card, shown only to `is_exec()` seats (platform admin). It calls the same two RPCs: trainer = the covered overseer, trainee = the covering login, so the trainee sees the trainer's homes, residents, schedule and Today list while reminders and weekly duties stay with the trainer (nothing doubles). Preview (dry run) first, then Turn on; "End now" calls `overseer_cover_end`. No migration, no new access rule. The trainee needs an active login with an overseer, Team Lead, Home Director or executive role; it does not create logins.

## Training pairs may run up to 120 days (added 2026-12-29, migration `20261230073500_training_pair_120_days.sql`)
A window whose note is exactly `Training pair` may be up to 120 days (table CHECK `overseer_cover_window_check` now allows `ends_on - starts_on <= 119` when `training`; the same test in `overseer_cover_set`). Every other cover window stays at 30 days. Nothing else changed (same body, grants, search_path). To change the dates of a running pair, End now and turn it on again (an ended window is not an overlap). Rollback: `supabase/rollbacks/20261230073500_rollback_training_pair_120_days.sql`. Proof: `bash supabase/tests/training_pair_120_days/proof.sh` (throwaway PG, stub dependencies, 10 checks).

## Training pair that shares work (added 2027-01-01, migration `20270105030000_training_pair_shared_work.sql`)
Owner request: the trainer is training, but both people need full function at the pair's homes. `overseer_cover.shared_work` (training windows only, CHECK) turns it on per window; an executive flips it with "Share work" on the training card (`overseer_cover_set_shared`, `is_exec()`, dry run by default). One existing window was turned on by the migration. Every ordinary cover window and every other training window is unchanged.
- **Who / where / when:** `overseer_pair_partner()` and `overseer_pair_ok(partner, home)`: the two people of the window, the covered person's current homes only, while the window is in date and not ended. It stops by itself.
- **Tasks:** both see and complete each other's tasks (a second `user_coverage` row, linked as `reverse_user_coverage_id`), including walkthrough, MAR check and repair-proof tasks. The person who did it is the one recorded; the task stays assigned to its owner. The partner can't change due dates.
- **Watching:** the covered person can also open the other's walkthroughs at the pair's homes, read only.
- **Unfinished forms:** `overseer_pair_forms()` lists them under Training on Today; "Finish this one" calls `overseer_form_take_over()`, which makes the caller the form's one owner. Saves from the other person are refused from that moment, so nobody overwrites anybody, and either can take it back the same way. Each hand-over is a row in `overseer_form_handoff` (no client grant) with the answers as they stood, so who answered what stays known. A trigger stops the previous holder starting a blank duplicate for the same home and week. A phone holding answers older than the last hand-over drops them instead of sending them (`overseer_form_last_handoff`).
- **Still one responsible overseer per home:** `overseer__my_homes()`, `overseer__current_homes()`, `overseer__duty_homes()` and the reminder engines are untouched, so nothing doubles.
- **Limits:** only one person types in a form at a time. A finished form is credited to whoever finished it, also after the window ends; visit minutes stay with whoever started the visit. The Tuesday ranking and the Today status also count a walkthrough the partner SUBMITTED this week (migration `20270105040000`), so neither does a finished home again; one the partner only started shows under Training, not in the home's status.
- **Proof:** `bash supabase/tests/training_pair_shared_work/proof.sh` (throwaway PG16, the repository's real function bodies on reduced tables, real anon / authenticated roles, both logins, a stranger, a second unflagged pair, rollback). Rollback: `supabase/rollbacks/20270105030000_rollback_training_pair_shared_work.sql`.
