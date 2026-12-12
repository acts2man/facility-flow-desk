# Friday scorecard go-live (draft, 2026-12-12)

Nothing here is switched on. This PR only changes two screens and adds a rolled-back proof.

## What the PR changes
- **Overseer Scorecard page:** two buttons, "This week" and "Last week, late". The week of 2026-12-07 was due Friday 12-11 and missed; after Monday 12-14 it can only be reached with "Last week". Each kind (resident / facility / staff) remounts per week.
- **Leadership Scorecards tab on a care home:** home 5 is now shown (it was hidden). The all-homes reports still skip home 5.
- **Proof:** `supabase/tests/scorecard_go_live/01_rolled_back_dry_run.sql`.
- No migration, no rollback file, no edge function, no scoring change.

## How the scorecard works (read from the live database)
- Start / save / submit: overseers only, only on their own scorecard, only for a home they hold. Week must start on a Monday. Due Friday (12-11 for the week of 12-07).
- Prefill: "Based on Monday's answers" comes from that week's submitted walkthrough.
- Reads: any overseer holding the home; leadership (executive director, app manager, home director, team lead) for all homes. Leadership cannot write.
- Late days only count from `late_flags_start_week` (2026-12-14), so the week of 12-07 is never marked late.

## Switch statements (run only when Troy says go)
Value types match the live rows today.

| Switch | ON | OFF |
|---|---|---|
| (a) page_open.scorecard (jsonb string) | `update public.overseer_rule set value = '"true"'::jsonb, updated_at = now() where key = 'page_open.scorecard';` | `update public.overseer_rule set value = '"false"'::jsonb, updated_at = now() where key = 'page_open.scorecard';` |
| (b) duty_alerts_enabled (jsonb boolean) | `update public.overseer_rule set value = 'true'::jsonb, updated_at = now() where key = 'duty_alerts_enabled';` | `update public.overseer_rule set value = 'false'::jsonb, updated_at = now() where key = 'duty_alerts_enabled';` |
| (c) cron job 79 | `select cron.alter_job(79, active := true);` | `select cron.alter_job(79, active := false);` |

Do not touch `email_test_mode`.

## (b) also turns on walkthrough and MAR-check rows
The engine does one pass for all three duties. With (b) on and nothing submitted, for each of the four overseers' homes (Diana 4/18/21/22, Lyenna 9/12/13/17, Jackee 14/19/31, Kristine 16/28/29 = 14 homes):

| Duty | Reminder (overseer) | Day 1 (Team Lead) | Day 2 (Home Director) |
|---|---|---|---|
| Walkthrough | Mon 12-14 | Tue 12-15 | Wed 12-16 |
| MAR check | Wed 12-16 | Thu 12-17 | Fri 12-18 |
| Scorecard | Fri 12-18 | Mon 12-21 | Tue 12-22 |

Nothing is created for the missed week of 12-07. Never home 5, never a home with no active overseer (2, 6, 7, 8, 10, 11, 15, 20, 23, 24, 25, 26, 27, 30).

## Email
Read from live: engine alerts are `system_alert` rows only; `promote_alerts_to_tasks` (cron 37) does not list them, `system_alert` has no trigger, and nothing in the `public` schema reads `email_test_mode`. Recipients see them in the in-app Alert Center. NOT checked: the deployed edge function bodies (hand-deployed). `email_test_mode` is true and is not changed.

## Known gaps
- `page_open.scorecard` is a screen gate only: the server does not check it, so an active overseer calling the RPC directly can already start and submit (reviewer read this live).
- The duty engine does not read `page_open.scorecard`: with (b) and (c) on and (a) off, overseers would get a scorecard reminder on Fri 12-18 for a closed screen. Turn (a) on first.
- Alerts for the engine's scorecard duty count a home as done only when all three kinds (resident, facility, staff) are submitted.
- 11 of the 14 homes have no submitted MAR check for the week of 12-07; that week is not chased by design (`late_flags_start_week` 12-14).
- `scorecard_start` appears to accept any Monday, past or future (INFERRED from function source; not run).
- Leadership also sees unfinished drafts.
- A second overseer on a shared home cannot continue the first one's card on screen. The four active overseers have separate homes today.
- No real phone or browser run; no real cron firing at 9am; no concurrency test.
