# Guided visit (Administrator Overseer)

> **Draft; not live until merged, and OFF until the owner flips the switch.** This is the front-end half. The database half (visits, the five
> steps' tip texts, the over-time reason, pause and stop) is already live: migrations `20261203183000_walkthrough_visit.sql` and
> `20261207043500_walkthrough_pause_stop.sql`. **This change adds no migration, touches no protected file and no money, billing, payer or payout object.**
> It rebuilds the screen from unmerged PR #1386 on top of current `main` (the old branch was a stale base and is untouched).

## What an overseer sees

| Switch `page_open.visit_guide` | What opens when she starts a walkthrough |
|---|---|
| `"false"` (shipped), missing, unreadable, malformed, or she is not an overseer | Today's plain checklist (`WalkthroughForm`), byte for byte. A test compares the markup. |
| `"true"` (or boolean `true`) | The guided visit. |

`WalkthroughEntry` makes the choice **once per mount**, so flipping the switch never swaps the screen under someone part-way through. It reads the
switch through `overseer_rules_public()` (the way every other page switch is read) and fails closed. If the two reads have not answered after
4 seconds (`ENTRY_WAIT_MS`) she gets the plain checklist for the rest of the visit.

**The guided screen's code is downloaded on demand**, so it can be slow or fail even after the switch says "guided". Every such case ends on the
plain checklist, never a spinner or the app-wide error page: the code has not arrived after 8 seconds (`GUIDED_LOAD_MS`; twice the read wait, enough
for a slow phone connection, short enough that she is not left waiting), the download fails, or the guided screen crashes after it showed. The plain
checklist reads the same on-phone draft the guided screen writes, so answers and photos already entered are kept. A download that finishes after the
8 seconds is ignored; once the guided screen is on screen the limit no longer applies.

## The guided visit

* **One clock** from the arrival photo to the departure photo, counting **active** time: the database's `elapsed_microseconds` (a stop taken out in
  full, an excused pause of up to 60 minutes taken out) extended forward by the server-corrected device clock. Allowed time and grace come from
  `visit_get` (360 minutes divided by her number of homes counted as at least 3, so 120 for three or fewer and 90 for four; never more than 2 hours,
  migration `20261218171500`); nothing is calculated here for a real visit.
* **Visit plan, then straight through (owner decision 2026-12-18).** "Start visit" on a new visit opens a **visit plan pop-up** before anything starts
  (`VisitPlanDialog`, `visitPlan()` / `durationLabel()` in `visitLogic.js`): her allowed time ("You have 1 hour 30 minutes from your arrival photo to
  your departure photo") and the five parts of a good visit (Greeting, Walkthrough, Caregiver huddle, Encourage and train, Write it down and send),
  each with its guide minutes (10 / 45 / 30 / 20 / 15 for 120, 8 / 34 / 22 / 15 / 11 for 90) and one plain line. "Start my visit" starts the
  walkthrough (the clock still starts at the arrival photo); "Not yet" closes it. After the arrival she is **straight on the section map**; its Finish
  takes her to check-out. There are no "Next step" screens and no step pills; "Visit plan" reopens the pop-up (Close only). **No step time is stored
  any more** (`visit_step_mark` / `visit_steps_get` are no longer called; the functions and table stay). The draft remembers check-out (`atCheckout`)
  so a reload returns there.
* **Over the allowed time** (the server says so, past the grace): a reason from the list **and** a typed explanation (20 to 500 characters, not repeated
  characters) are both required, stored with `visit_set_over_reason` **before** the departure photo. Every reason needs text now (the database rule
  since `20261207043500`), not only "Other".
* **Pause or stop.** A pause is free up to 60 minutes (past that it counts again). A stop takes its time out in full and creates a make-up task for the
  next business day (database side); one stop per walkthrough. Both need a reason (list + typed text) and evidence: a photo at the front door or
  outside, **or** a typed "why no photo" of 10 or more characters. Resuming needs evidence too. While paused or stopped the checklist is out of reach
  and the database refuses answer saves, so the waiting answers are sent first.
* **Same draft as the plain checklist.** The guided visit reads and writes the one on-phone draft per person + home + week (`overseerWalkthroughLogic`:
  request key, walkthrough id, answers, arrival and departure photos; it adds whether she was on check-out and the typed over-time reason).

### The switch flips while someone is mid-walkthrough

| Where she is | What happens |
|---|---|
| Plain draft started, **no arrival photo yet** | The draft is kept. The next time she opens the walkthrough she gets the guided visit and it picks up the same draft (answers included). |
| Arrival photo stamped **before** the switch was on (the visit's `enforce` is false) or no visit row exists | That visit is untimed. The guided visit **hands over to the plain checklist** with her answers and photos carried over. |
| Arrival photo stamped **after** the switch was on | Guided. A reload resumes on the map (or check-out if she was there), the open pause or stop, and the database's clock. |
| Switch turned **off** after a guided arrival | The screen she is on stays guided. The next open uses the plain form; the visit is still timed (its `enforce` was stored at arrival), and the plain form already asks the over-time reason at departure. |

### Practice

**Every active overseer has Practice Home** (migration `20261218171500` added an `overseer_practice_access` row for each active `home_overseer`,
by role; `overseer_practice_access_set(user_id, false)` removes one). A practice walkthrough creates no task, alert or report row.
Practice uses the real stamp panel and the real practice walkthrough. **Pause and stop are simulated on the screen only**: nothing is sent or stored,
no photo or "why no photo" is asked for, and no make-up task is made. The over-time reason is still asked (to practise it) and
`visit_set_over_reason` answers a no-op for a practice walkthrough.

## Known limits (accepted by the owner, 2026-12-08)

* **A stop continued on a different phone.** The draft lives on the phone. If she stops on Friday, loses the draft (another phone, cleared storage)
  and starts again in a **new week**, the walkthrough (one per person + home + week) can be created a second time. The same phone is fine: the request
  key and the 3-week draft lookup find the same walkthrough. A person cannot be stopped twice (one stop per walkthrough).
* **Step tasks are not part of this change.** The five steps are timed checkpoints only (`visit_step_mark`); nothing opens or closes a task. Tasks per
  step are a **follow-up PR with a migration** (the old #1386 dormant code was removed on purpose).
* **A step's "on this step" time** is plain elapsed time and also counts pause time; it is a guide, not a rule. The visit clock is the one that
  takes pauses and stops out.
* **Switching is global.** The switch applies to every overseer at once. To try it, flip it on a day when nobody has a Monday visit and run Practice
  first.

## Turning it on (the owner, by hand)

Not part of the merge. Two files, both outside `supabase/migrations`, so merging runs neither:

1. `supabase/tests/guided_visit/01_switch_dry_run.sql` - one `DO` block that **always ends in `RAISE EXCEPTION`** (rolled back). It names the row it would
   change and prints `before="false" after="true" rows=1 value_ok=true enforce_now=true others_unchanged=true`.
2. After the owner says "commit": `supabase/tests/guided_visit/02_switch_commit.sql`, a single statement that changes **one row**:
   `public.overseer_rule`, key `page_open.visit_guide`, `"false"` -> `"true"`. To turn it off again run the same statement with `'"false"'::jsonb`.

`src/lib/__tests__/guidedVisitSwitch.test.js` fails if any migration or screen code writes that switch, or if the commit file stops being exactly that one statement.

## Files

`src/components/overseer/WalkthroughEntry.jsx` (the choice), `src/components/overseer/visit/*` (the screen and its parts), `src/lib/visitLogic.js`
(pure rules), `src/lib/visitApi.js` (the one seam over the six database calls). Edited: the three mount points (`OverseerHomeTabs`, `OverseerToday`,
`MobileOverseerToday`) now open `WalkthroughEntry`; `overseerOverReason.js` / `OverReasonPanel.jsx` (the shared reason rule gained the database's
repeated-characters check and optional wording props); `useOverseerRules` also returns `loading`. `WalkthroughForm` itself is not edited.
