# Walkthrough visit: pause and stop (database part)

**Status: DRAFT, pending owner approval. Not live until merged and the migration is applied. Depends on PR #1422, which is now merged and live** (it calls
`public.task_extension_approvers()`, which #1422's migration `20261207002800` creates; the live proof batch asserts that function exists, check A1).

Migration `supabase/migrations/20261207043500_walkthrough_pause_stop.sql`, rollback
`supabase/rollbacks/20261207043500_rollback_walkthrough_pause_stop.sql` (outside `supabase/migrations` on purpose), proofs below.
No screens: the screen wrappers are a separate PR. **`page_open.visit_guide` stays `"false"` and nothing here turns it on**; both new
functions refuse (`not_available`) while it is false, and the migration never writes `overseer_rule`.

## Owner decisions (2026-12-07)

| Decision | Rule |
|---|---|
| Pause allowance | At most **60 minutes of excused pause per visit**. Pause time beyond 60 counts as active time again. |
| One stop | One **stop** per walkthrough. The 60-minute pause allowance is one pool across all sittings. |
| Admin cancel | Cancelling a stopped walkthrough closes its make-up task (cancelled, with a note). |
| Reason | Code + **20 to 500 trimmed characters** + a junk check (one repeated character, or fewer than 4 distinct characters), in ONE shared helper. |

## Time rule

`active = wall - stopped (in full) - least(pause total, 60 min)`. "Over" is judged on active time:
`active x home_count > (360 + grace x home_count) minutes`. Edge cases (one home, grace 5, limit 365 active minutes; all proven):

| Case | Excused | Active | Over? |
|---|---|---|---|
| one pause of exactly 60 min, wall 425 | 60 | 365 | no |
| one pause of 61 min, wall 426 | 60 | 366 | **yes** (uncapped it would be 365) |
| two pauses 40 + 35 = 75, wall 425 / 426 | 60 | 365 / 366 | no / yes |
| 60 min + 1 microsecond / - 1 microsecond | exactly 3,600,000,000 / 3,599,999,999 us | | |
| stop of 180, wall 545 / 546 | 0 (stop is taken out in full) | 365 / 366 | no / yes |
| a pause across two sittings (stop in between) | the pause pool is shared: it is 60 minutes in total | | |

A pause is still allowed after the 60 minutes are spent (it just counts as active time). "Late check-out" is judged against the start of
the CURRENT sitting (the arrival, or the resume of the stop).

## Objects

- **`walkthrough_visit_interruption`**: one row per pause or stop. RLS on, **no policy, no grant to anon or authenticated**. Partial unique
  indexes: one open interruption per visit, one stop per walkthrough. Photo-or-skip-reason evidence at start and at end. A BEFORE trigger
  stamps `started_at` / `ended_at` and the actor from the server (the client cannot choose them); an ended row cannot be edited.
  Attribution is `effective_actor_uuid(auth.uid())`; authorisation always uses the real `auth.uid()`.
- **`visit_interrupt(walkthrough, kind, reason_code, reason_text, photo, skip_reason)`** and **`visit_resume(walkthrough, photo, skip_reason)`**.
  Only the walkthrough's own overseer (42501 otherwise: not leadership, not Nina, not another overseer). Practice walkthroughs: no-op that says
  so. Refused when the visit's `enforce` snapshot is false or the switch is false. Asking again with the same words is a replay and writes nothing.
- Shared helpers: `walkthrough_visit__reason_codes / reason_problem / reason_message / evidence_ok / pause_cap_us`, `walkthrough_visit__time`,
  `__sitting_start`, `walkthrough_interruption__blocks` (switch on AND an open interruption on an enforced visit). None is executable by
  anon or authenticated.
- New `walkthrough_visit` columns `wall_microseconds`, `excused_pause_microseconds`, `stopped_microseconds`, and CHECK
  `walkthrough_visit_reason_rule_ck` (the same reason rule on the stored over-time reason).

## What changes in existing functions (exactly)

| Function | Change |
|---|---|
| `walkthrough_visit__json` | time comes from `walkthrough_visit__time`; adds `wall_microseconds`, `excused_pause_microseconds`, `stopped_microseconds`, `pause_allowance_left_microseconds`, `interruption`, `stop_used`; `no_checkout` is judged against the current sitting and is false while an interruption is open. |
| `walkthrough_visit__on_departure` | refuses (55000, hint `visit_interrupted`) while a pause/stop is open; elapsed = active time; late check-out judged against the sitting start; the over-time reason goes through the shared helper (message now says "...You are over your allowed time."); stores the three new time columns. |
| `visit_step_mark` | returns `{ok:false, code:'interrupted'}` while a pause/stop is open. One code for both (the screen branches on it); the sentence differs: pause = "Your walkthrough is paused. Resume it first."; stop = "You stopped this visit. Finish it from your make-up task." |
| `visit_set_over_reason` | uses the shared helper and trims the text. **Behaviour change when the switch is turned on: a reason TEXT is now required for every reason code (20 to 500 characters), not only for "other".** |

Their grants are restated (revoke PUBLIC/anon, grant authenticated; `walkthrough_visit__json` has no client grant) so the definer-grant lint passes.
Also new: trigger `trg_walkthrough_answer_interruption_guard` (answers refused while interrupted), `walkthrough_visit__time` used by both the screen JSON and check-out.

## A stop: make-up task and alerts

- A stop leaves the visit open and creates ONE task `walkthrough_makeup` ("Finish the stopped walkthrough at home #N"): assigned to the overseer,
  source `auto`, due `add_work_days(today Pacific, 1)`, no reviewer, **no reason text anywhere in it**.
- Its own guard (`task_walkthrough_makeup_guard`): signed-in users cannot INSERT or DELETE one, or change its due date, assignee, status,
  reviewer, type or title. It closes by itself when the walkthrough is submitted (approved, note "Closed automatically - the walkthrough was
  submitted.") and on admin cancel (cancelled, note "...cancelled by an administrator."); one `task_event` each, and its alerts resolve.
- **Alerts (`system_alert`, type `walkthrough_stopped`):** one per person, `promotable = false`, no reason text or code, deterministic
  `context_key walkthrough_stop_<interruption>_<user>`. **Recipients are exactly what PR #1422's `public.task_extension_approvers(task)` returns:**
  Team Lead(s) (`compliance_manager`; those whose `care_home_id` is the task's home win, otherwise every active Team Lead), Home Director(s)
  (`home_director`) and the `operations` holder; inactive and `exclude_from_task_assignment` logins and the overseer herself are skipped. It does
  NOT include executives by rank (that is `task_extension_deciders`, not used here). The function is reused, not copied.

## Who can read and write

| Object | Read | Write |
|---|---|---|
| `walkthrough_visit_interruption` | nobody directly (no policy, no grant); through `visit_get` JSON only the overseer who owns the visit | only `visit_interrupt` / `visit_resume` (definer, owner check) |
| `visit_interrupt` / `visit_resume` | authenticated; anon/PUBLIC refused | owner only |
| make-up task | whoever can see tasks today; the overseer sees her own | the functions only; signed-in users refused (guard) |
| `walkthrough_stopped` alerts | `system_alert` is readable by every signed-in login, so they carry no reason text or name | the functions only |

## Money

Nothing here reads or writes a billing, payment, payout, vendor or bank object (static check in the verify script; before/after count and row
hash of the money tables in the live batch).

## Proofs

- `bash scripts/verify-walkthrough-interruption-sql.sh`: throwaway PostgreSQL, real roles; builds the prerequisite chain, applies #1422's
  migration, then this one twice; one check per rule; rollback test on a copy (restored bodies byte-equal the originals); static checks.
- `bash scripts/verify-walkthrough-interruption-mutations.sh`: 70 single-rule mutations of the migration; each must fail the proof (or be
  classified equivalent-by-design).
- `supabase/tests/walkthrough_interruption/assemble_proof.sh`: builds the ONE rolled-back batch for live (it ends in RAISE EXCEPTION). **Built, not
  run by the author.** `rehearse_live_batch.sh` runs that same batch on a throwaway cluster with a fixture shaped like the live cast. The batch does NOT paste or re-apply #1422 (it is deployed); A1 asserts it is present and A4 asserts this PR's objects are absent. E17b sends a NON-empty answer while paused and requires the guard's refusal (55000, `visit_interrupted`); E20b proves the same payload saves after resume.

## Merge order and ledger

Stamp `20261207043500` is later than the live ledger max read on 2026-12-07 (`20261204018000`). It needs #1422 (`20261207002800`), now live; re-read
the ledger max right before merging (section 0A rule 3; live was `20261207034443` when last read, and #1422's own stamp is lower than that).

## Not built / open

- Screens (separate PR). No e-mail is sent. **Only the step refusal has a stop-specific sentence.** While a STOP is open, three other refusals still use pause wording and say "Resume": saving an answer (trigger, "Your walkthrough is paused. Resume it before you answer."), checking out ("Resume your walkthrough before you check out."), and a second interruption ("Your walkthrough is stopped. Resume it first."). Not changed; owner decision.
- An overseer with `exclude_from_task_assignment` (the test login) still gets the make-up task: the flag only removes people from RECEIVING alerts.
