# My Homes overseer portal: build contract v1 (frozen 2026-11-30)

Purpose: lets the database, the shell, the walkthrough screens and the maintenance screens be built **at the same
time** and meet in the middle. Names, arguments and return shapes below are fixed. If one must change, change it
HERE first and tell the integrator (the main session); never invent a different name in code.

Owner decisions this rests on are in the conversation record; the ones that matter to code are repeated here.

## 0. Rules for everyone building against this

- The role string is `home_overseer`, shown on screen as **"Administrator Overseer"**. Never reuse `home_admin`.
- No person's name appears in code, tests or screens' fixed text. People come from roles, the Maintenance list
  (a database table) and the leadership roles.
- **Leadership** = primary functional role `executive_director`, `app_manager`, `home_director` or
  `compliance_manager` (shown as Team Lead). They SEE the new tabs read-only. They never get a walkthrough task.
- A **Maintenance member** is a login in `maintenance_group_member` (active). A member may act on repair tasks
  only; being a member overrides view-only for repair tasks and nothing else.
- All dates are Pacific. Never `toISOString().slice(0,10)`; use `todayLA()` from `src/lib/dateLA.js`.
- All writes go through the RPCs below. The browser never inserts into a portal table.
- Every RPC returns jsonb. A refusal is `{ "ok": false, "error": "<plain sentence>" }`. A permission failure the
  database cannot express as a sentence raises SQLSTATE 42501; clients show "You do not have access to this."
- Email stays in sandbox. Nothing in the client sends email.
- Photos are NEVER of a resident. The UI says so next to every photo button.
- The first launch routes: a maintenance finding goes to the Maintenance group ONLY when the overseer ticks
  "Forward to leadership" (section 3, "The maintenance choice"); with "I'll handle it" it stays with the overseer.
  Urgent items go to the home director and team leads whichever box is ticked. Everything else goes to the overseer
  who did the walkthrough. The "Home administrator" routing choice is HIDDEN
  everywhere (setting `route_to_home_admin_enabled`, false); the UI must not show it while false.

## 1. Settings and access

`overseer_portal_settings` (one row per key; written only by `overseer_portal_set_setting`, administrators only):

| key | value | default |
|---|---|---|
| `portal_opens_on` | date, Pacific | `2026-12-07` |
| `holding_message` | text | `Your portal opens Monday Dec 7.` |
| `route_to_home_admin_enabled` | `true`/`false` | `false` |
| `urgent_email_enabled` | `true`/`false` | `false` (sandbox) |

### `overseer_portal_my_access()` -> jsonb (no arguments; SECURITY DEFINER; reads auth.uid())

```json
{
  "ok": true,
  "is_overseer": true,
  "is_leadership": false,
  "is_maintenance_member": false,
  "is_primary": false,
  "portal_open": false,
  "portal_opens_on": "2026-12-07",
  "holding_message": "Your portal opens Monday Dec 7.",
  "practice_access": true,
  "homes": [ { "facility_id": "uuid", "home_number": "6", "name": "Legacy Senior Care III" } ],
  "settings": { "route_to_home_admin_enabled": false }
}
```

- `homes` = the caller's `user_facility_access` homes that are active care homes (type `main`). For leadership it is
  every active care home. For anyone else it is `[]`.
- `portal_open` false: an overseer may use ONLY the practice home. Real homes are refused by every RPC.
- A caller with none of overseer / leadership / maintenance member gets `{ "ok": true, "is_overseer": false, ... }`
  with all flags false and no homes.

Client hook (owned by the shell builder): `src/hooks/useOverseerAccess.js` -> `{ loading, access, error, refetch }`
where `access` is the object above or `null`. If the RPC does not exist yet (migration not merged) the hook resolves
to `access = null` and `error = "not_available"`; every screen must render a calm fallback, never crash.

Who sees the new tabs (client rule, `canSeeOverseerTabs(access)` in `src/lib/overseerAccess.js`):
`access.is_overseer || access.is_leadership || access.is_maintenance_member`.

## 2. Walkthrough items (editable text, not code)

### `walkthrough_items_list()` -> jsonb `{ ok, items: [...] }`

```json
{ "id": "uuid", "code": "P21", "section": "physical_plant", "section_label": "Physical Plant", "sort": 210,
  "label": "Hot water temperature between 105-120 degrees",
  "category": "maintenance",
  "ask_urgent": true,
  "photo_requirement": "optional",
  "find_it_first": false,
  "per_resident": false,
  "looks_like": "...", "check_text": "...", "then_text": "..." }
```

- `category` is one of: `maintenance`, `medications`, `shopping`, `cleaning`, `safety`, `files`, `resident_care`,
  `training`.
- `section` is one of: `physical_plant`, `forms`, `resident_care`, `resident_check`, `room_sheet`.
- `per_resident` true = the answer carries a typed `resident_label` (a first name or room label chosen by the
  overseer; the UI warns: "No full names. Use first name or room.").
- `photo_requirement` is `optional`, `required` or `required_if_problem` (the third value added 2026-12-11, owner
  rule: some items need a photo always, some only when the answer is a problem, some never).
  * `optional` - a photo is never needed.
  * `required` - a photo is needed on every answer except `na`. The screen agrees with the server on N/A (owner decision
    2026-12-11: N/A with no photo is allowed); an item not yet answered still shows its photo as owed.
  * `required_if_problem` - a photo is needed only while the answer is `needs_attention` or `not_met`; `met` and
    `na` are exempt, and changing a problem answer to `met` lifts the requirement (photos already taken are kept).
  The UI must honour all three, and the camera button must read "Take photo (required)" only while a photo is
  actually needed for the answer on screen, otherwise "Take photo (optional)". `walkthrough_submit` enforces the
  same rule server-side. Which items carry which value is a data decision (see the item-values migration).
- Status labels on screen: **Met / Needs attention / Not met** (plus **N/A**). Stored values: `met`,
  `needs_attention`, `not_met`, `na`.

## 3. Walkthrough lifecycle

All take `p_` arguments; all return jsonb with `ok`.

| RPC | Arguments | Returns |
|---|---|---|
| `walkthrough_start` | `p_facility_id uuid` (NULL = practice), `p_walkthrough_date date`, `p_client_key uuid` | `{ok, walkthrough:{id,status,facility_id,is_practice,week_start,walkthrough_date,arrival_at,departure_at,due_date}}` |
| `walkthrough_stamp_arrival` | `p_walkthrough_id uuid`, `p_photo_path text` | `{ok, arrival_at}` (**server clock**) |
| `walkthrough_stamp_departure` | `p_walkthrough_id uuid`, `p_photo_path text` | `{ok, departure_at}` (**server clock**) |
| `walkthrough_save_answers` | `p_walkthrough_id uuid`, `p_answers jsonb` | `{ok, saved:int}` |
| `walkthrough_get` | `p_walkthrough_id uuid` | `{ok, walkthrough:{...}, answers:[...]}` |
| `walkthrough_submit` | `p_walkthrough_id uuid` | `{ok, already_submitted:bool, tasks_created:int, urgent_alerts:int, tasks:[...]}` |
| `walkthrough_list_for_home` | `p_facility_id uuid`, `p_limit int default 20` | `{ok, walkthroughs:[{id,week_start,walkthrough_date,status,is_practice,counts:{met,needs_attention,not_met}}]}` |

- `p_client_key` makes start idempotent: the same key returns the same walkthrough. Submit is idempotent: a second
  call returns `already_submitted: true` and creates nothing new.
- `p_answers` is an array: `{ "item_id": "uuid", "status": "met|needs_attention|not_met|na", "note": "text",
  "urgent": false, "photo_paths": ["<walkthrough_id>/<uuid>.jpg"], "resident_label": "text|null" }`.
  A partial array merges by `item_id`. A maintenance answer may also carry `"maintenance_route": "self|refer"` (below).
- Arrival and departure times come ONLY from the server. The client sends a photo path, never a time.
- Practice (`p_facility_id` NULL): same RPCs; the rows carry `is_practice = true`; submit creates practice tasks
  visible only to the caller and sends nothing to anyone.

### The maintenance choice (migration 20261204012000)

On a **maintenance** item answered **Needs attention** or **Not met** the overseer picks one of two tick boxes. Neither
is preselected.

| Box | Stored in `walkthrough_answer.maintenance_route` | What Submit does |
|---|---|---|
| "I'll handle it" | `self` | Task is the overseer's only. No `overseer_repair_state` row, no Maintenance-group alert or notice. |
| "Forward to leadership" | `refer` | Task goes to `overseer__repair_owner()` (the Maintenance Primary) with the repair row, the Maintenance alert and notice, as before. |

- `walkthrough_save_answers` accepts only `self` or `refer` (anything else: `{ok:false}`) and keeps the value ONLY on a
  maintenance item answered Needs attention or Not met; on anything else it stores nothing, so flipping back to Met
  clears it. Drafts save with no pick. `walkthrough_get` returns `maintenance_route` on each answer.
- `walkthrough_submit` **refuses** while any such finding has no pick: `{ok:false, error:"Choose \"I'll handle it\" or
  \"Forward to leadership\" on each maintenance item ... Still missing: <labels>"}`. The screen blocks Submit the same way.
- Safety net: a maintenance finding that reaches the task loop with no pick is assigned to the overseer, never to
  leadership; its description and `task_event` read "Decide: handle it yourself or forward it to leadership."
- Urgent items create the same `walkthrough_urgent` alert for the home director and team leads with either box. When the
  task becomes `approved` (the overseer's Mark done, or a Maintenance member's Close) trigger
  `trg_task_walkthrough_item_clear_urgent_alert` resolves that alert (`resolved_by = 'walkthrough_task_closed'`).
- Not built: moving a task to leadership AFTER it was created.

Due date of every task from a walkthrough = the Thursday of the walkthrough's week (Pacific; if that Thursday is in
`public.holidays`, the previous work day).

## 4. Tasks and "Today"

Tasks are normal rows in `task` (`task_type = 'walkthrough_item'`), created only by `walkthrough_submit`.
`facility_id` set, `priority` is `high` (urgent item) or `normal`. The task is NOT linked to its answer through
`task.source_entity_*` (`walkthrough_submit` leaves those empty); the link runs the other way, `walkthrough_answer.task_id`
= the task id. Anything that needs the answer behind a task (for example the urgent-alert clearing trigger) joins on
that column. Overseer-owned categories are assigned to the walkthrough's overseer. A `maintenance` item goes
to the Maintenance Primary only when the overseer picked "Forward to leadership" (`maintenance_route = 'refer'`);
"I'll handle it" (or, as a safety net, no pick) keeps it with the overseer.

### `overseer_today(p_facility_id uuid default null)` -> jsonb

```json
{ "ok": true, "today": "2026-12-07", "portal_open": true,
  "homes": [ { "facility_id": "uuid", "home_number": "6", "name": "...",
     "walkthrough": { "id": "uuid|null", "status": "none|draft|submitted", "week_start": "2026-12-07" },
     "open_tasks": 3, "overdue_tasks": 0 } ],
  "tasks": [ { "id": "uuid", "title": "...", "category": "shopping", "due_date": "2026-12-10",
     "urgent": false, "status": "pending", "facility_id": "uuid", "home_number": "6", "is_practice": false } ] }
```

- Scoped to the caller's own homes. Leadership gets every home, read-only.
- Weekly rhythm tasks (Mon walkthrough, Tue MAR, Wed, Thu, Fri) are Slice 2 generator output and appear here as tasks
  with `category = 'rhythm'`. Slice 1 only has to render whatever is returned.
- "Completed repairs" is Slice 2; do not build it.

## 5. Maintenance group

| RPC | Arguments | Returns |
|---|---|---|
| `maintenance_members_list` | none | `{ok, members:[{user_id,name,email,is_primary,active}]}` (leadership + members only) |
| `maintenance_member_add` | `p_user_id uuid` | `{ok}` (administrators only) |
| `maintenance_member_set_primary` | `p_user_id uuid` | `{ok}` (exactly one primary) |
| `maintenance_member_remove` | `p_user_id uuid` | `{ok}` |
| `maintenance_repair_list` | `p_status text default 'open'` | `{ok, repairs:[{task_id,facility_id,home_number,home_name,item_label,note,due_date,urgent,assigned_to,assigned_name,on_it_at,on_it_by_name,photo_count,created_at}]}` |
| `maintenance_mark_on_it` | `p_task_id uuid` | `{ok, on_it_at}` |
| `maintenance_take_over` | `p_task_id uuid` | `{ok, assigned_to}` |
| `maintenance_close` | `p_task_id uuid, p_note text, p_photo_path text default null` | `{ok}` or `{ok:false,error}` when the photo setting is `required` and none given |

- Leadership sees repairs read-only (no buttons). Members see "I'm on it", "Take over" and "Close".
- If the Primary has not marked "I'm on it" within 24 hours, the database alerts the other members and the home
  director. The client only displays `on_it_at`.
- Photo on close is controlled by `task_type_setting` (`repair` -> `optional` | `required`), read through
  `overseer_portal_my_access().settings` is NOT used for it; use `maintenance_close_photo_setting()` -> `{ok, setting}`.
- The member list screen is reached from the leadership/administrator area of the home page's Today tab as a
  "Maintenance group" panel; it is not a standalone page.

## 6. Photos

- Private bucket `walkthrough-photos`. Object path: `<walkthrough_id>/<random-uuid>.jpg`.
- Client uploads with the normal storage client; the storage policy allows an upload only into a walkthrough the
  caller owns and only to images (jpeg/webp/png) under 1 MB.
- The client shrinks every photo to about 200 KB before upload (long edge about 1600 px, JPEG quality stepped from 0.85
  down to 0.50), and keeps thermometer displays and printed receipt or tag text readable. Shrink logic lives in
  `src/lib/photoShrink.js` (owned by the walkthrough builder) with a test.
- If that is still over the bucket's 1 MB (the bucket limit is NOT changed), the client walks a fallback ladder from the
  original picture: 1200 px at quality 0.80 / 0.65 / 0.50, 900 px at 0.80 / 0.65 / 0.50 / 0.40, then 700 px at 0.65 / 0.50 /
  0.40 / 0.35 (the smallest and lowest), and uploads the first result under 1 MB. A photo that fits at the normal pass is
  encoded exactly as before.
- A photo that still cannot get under 1 MB, or cannot be read, is never "retried" (the same file would fail again):
  `uploadWalkthroughPhoto` answers `{ok:false, error, needsNewPhoto:true}` and `PhotoCapture` shows the plain message, a
  "Take or choose another photo" button (a file input without `capture`, so the phone offers camera and library) and Remove.
  The blocker beside Submit then reads "This item needs a photo ... if the last photo showed an error, tap Take or choose
  another photo". A network failure keeps Retry / Remove as before.
- To show a photo: `walkthrough_photo_url(p_path text)` -> `{ok, url, expires_in}` (signed, short-lived).

## 7. File ownership (so builders do not collide)

| Builder | May create or edit |
|---|---|
| Shell | `src/lib/permissions.js`, `src/lib/myHomesNav.js`, `src/pages/AdminUsers.jsx`, `src/pages/Dashboard.jsx`, `src/pages/CareHomeDetail.jsx`, `src/components/dashboard/OverseerDashboard.jsx`, `src/hooks/useOverseerAccess.js`, `src/lib/overseerAccess.js`, their tests |
| Walkthrough | `src/lib/overseerPortalApi.js`, `src/lib/photoShrink.js`, `src/components/overseer/OverseerHomeTabs.jsx`, `OverseerToday.jsx`, `WalkthroughForm.jsx`, `WalkthroughItemRow.jsx`, `PhotoCapture.jsx`, `PracticeBanner.jsx`, their tests |
| Maintenance | `src/lib/overseerMaintenanceApi.js`, `src/components/overseer/MaintenanceGroupSettings.jsx`, `RepairQueue.jsx`, their tests |
| Integrator (main session) | everything under `supabase/`, this file, `docs/`, commits, pushes |

Nobody edits another builder's file. If you need a change there, say so in your report.

## 8. Practice Home (virtual) and tab ids

- Practice Home is NOT a facility row. It appears in "My Homes" only when `access.practice_access` is true, linking to
  `/care-home?practice=1`. On that route the page shows a fixed banner "PRACTICE HOME - nothing here is real and
  nothing is sent to anyone" and only the two overseer tabs. Walkthrough RPCs are called with `p_facility_id = null`.
- Before `portal_open`, an overseer's real homes show "This portal opens on <portal_opens_on>." and only Practice Home
  works. After `portal_open`, real homes work and Practice Home stays available.
- New home-page tab ids are `overseer-today` ("Today") and `overseer-walkthrough` ("Walkthrough"). The legacy tab id
  `walkthrough` ("Weekly Walkthrough") stays for every role EXCEPT `home_overseer`, for whom it is hidden.
- `OverseerHomeTabs` props: `{ facilityId: string|null, isPractice: boolean, careHome?: object, tab: "today"|"walkthrough" }`.
  The shell mounts it for those two tab ids. `OverseerToday` props: `{ facilityId: string|null, isPractice: boolean }`.
- The shell builds the dashboard page `OverseerDashboard` that shows the holding message while `!portal_open`, and
  `<OverseerToday facilityId={null} isPractice={false} />` (all homes) once open.
- Maintenance panels: `RepairQueue` props `{ canAct: boolean }`; `MaintenanceGroupSettings` props `{ canEdit: boolean }`.
  The shell mounts `RepairQueue` for Maintenance members and leadership on the Today tab area of the dashboard, and
  `MaintenanceGroupSettings` for leadership/administrators only.

## 9. Clarifications from the maintenance builder (v1.1)

- `maintenance_close_photo_setting()` returns `{ok:true, setting:"optional"|"required"}`. On failure the client treats it as
  optional, but the DATABASE still refuses a close that needs a photo.
- `maintenance_repair_list(p_status)` accepts `'open'`, `'closed'` and `'all'`.
- `maintenance_member_remove` is enforced in the database: removing the Primary, or the last active member, is refused with
  `{ok:false, error:"This person is the Primary. Make someone else the Primary first, then remove them."}`.
- Closing photos upload to the same private bucket under `<task_id>/<uuid>.jpg`. The storage policy therefore allows an
  upload when the first folder is EITHER a walkthrough the caller owns OR the id of a walkthrough_item repair task the
  caller is allowed to close (an active Maintenance member). Files over 1 MB are refused.
- Practice repairs (`is_practice`) never reach the Maintenance list.

## 10. Clarifications from the walkthrough builder (v1.2)

- Photo paths everywhere (`photo_paths`, the arrival and departure stamps, `walkthrough_photo_url`) are the BARE object
  path `<walkthrough_id>/<uuid>.jpg`, WITHOUT the bucket name. The database validates that the first folder is a
  walkthrough the caller owns (or a repair task, see section 9).
- `walkthrough_photo_url(p_path)` is called once per thumbnail; it must be cheap and must refuse paths the caller may not
  read. Reading is allowed for the walkthrough's overseer, leadership, and (for repair photos) Maintenance members.
- With no homes returned and practice on, the client shows a placeholder "Practice Home" card with a start button.
- `OverseerHomeTabs` renders the practice banner itself on the two overseer tabs; the shell must not add a second one.
- The draft answers live in the browser (localStorage) until submit; the server holds saved answers via
  `walkthrough_save_answers`. A page reload keeps the server copy, not the local draft.

## 11. Existing home-page tabs for overseers (integrator decision, secure by default)

For the first release an Administrator Overseer sees ONLY the two new tabs (`overseer-today`, `overseer-walkthrough`).
The existing tabs the owner asked for (Overview, Residents, Schedule, Daily Operations, Photos & Activities, To-Do,
Training, Checklist) are listed in `OVERSEER_EXISTING_TABS_PENDING_REVIEW` and are moved into the open list one at a
time after each is traced for pay, dollar amounts and edit/delete controls.
