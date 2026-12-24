-- Level 10 Admin Overseer Playbook, made to match the CRM (owner decision 2026-12-24, "CRM side and Team Hub text").
--
-- WHAT THIS DOES
--   1. Walkthrough: eight new checks the playbook (and the 2026-12-24 review of it) asks for and the walkthrough did not have:
--      entrance and rear steps / ramps / handrails, mail, the home's toolkit, walls / paint / corner guards, door knobs,
--      sliding-door and closet tracks, bathroom grab bars and nonskid surfaces. Hint text added to the doorbell and filter items.
--      Data rows only (on conflict do nothing). No answer, walkthrough or task is touched.
--   2. The monthly overseer task (generate_overseer_filter_tasks, migration 20261216093000) becomes a "Monthly safety check":
--      same day (first business day), same homes, same key and task_type (so it can never make a second task for a month),
--      due two work days later as before. It now lists: replace the filters, test every smoke alarm, test every reset-button
--      (GFCI) outlet, check every exit chime. Only the title, description and done-when text change.
--   3. Shutoffs: table home_shutoff (where each home's water main, irrigation, gas and electrical main shutoffs are, plus one
--      photo each) and private bucket home-shutoff-photos. Read and written only through home_shutoff_read / home_shutoff_save,
--      which use maintenance_review_scope_ok() - the same people who can open the home's Home Setup tab (leadership, Maintenance,
--      and an overseer for her own homes). Nobody gains access that function does not already give.
--   4. Repair vendors: phone numbers from the playbook (CJ the bug guy, Cesar Salas) and NRN Appliance Repair added.
--   5. Team Hub: the Level 10 overseer articles that described things the CRM does differently are rewritten to match it, five
--      new articles (doorbells, mail, walls and paint, sliding doors and tracks, ramps and handrails), and a new start-here
--      index (the old index slug now holds the caregiver playbook).
-- Touches no billing, payment, payroll or resident table.

-- ── 1. walkthrough items ───────────────────────────────────────────────────────────────────────────────────────────
insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
values
  ('EF10', 'exterior_front', 'Exterior Front of home', 1092,
   'Front steps, ramp and handrails are solid: ramp does not move, no loose boards or screws, rails tight (N/A if none)',
   'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Ramp shifts or rocks when stepped on, a lifted edge or gap at the top or bottom, loose or missing screws, a wobbly rail, worn or slippery tread.',
   'Walk it and push on each rail. Look where the ramp meets the door threshold and the ground. Team Hub: Level 10 Playbook, "Ramps, steps and handrails".',
   'Loose screw you can reach: tighten it. Ramp moves, rail is loose or a board is broken: mark Needs attention (urgent if a resident uses it), block it if unsafe, photo. A task is created.', true),
  ('EF11', 'exterior_front', 'Exterior Front of home', 1093,
   'Mail is collected into the home''s mail bin, and business mail goes to the office by Friday',
   'files', false, 'optional', false, false, false, 'other',
   'Mail piled in the box or on a counter, business letters older than a week, licensing or court letters not passed on.',
   'Look at the mailbox and the mail bin. Resident mail goes to the resident unopened. Team Hub: Level 10 Playbook, "Mail".',
   'Take the business mail with you. Anything from licensing, a court, the IRS or marked urgent: photo it to leadership today.', true),
  ('RX11', 'exterior_rear', 'Rear and Side Exterior of home', 2385,
   'Back and side steps, ramps and handrails are solid (N/A if none)',
   'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Ramp shifts or rocks, lifted edge, loose screws, wobbly rail, trip hazard at a step.',
   'Walk it and push on each rail. Team Hub: Level 10 Playbook, "Ramps, steps and handrails".',
   'Loose screw you can reach: tighten it. Otherwise mark Needs attention, block it if unsafe, photo. A task is created.', true),
  ('CP04', 'compliance', 'Mandatory Compliance Postings & Sign-in sheet', 1186,
   'The home''s toolkit is here, locked away from residents, and stocked (screwdrivers, hex keys, disposal wrench, flashlight, bulbs, batteries, touch-up paint)',
   'shopping', false, 'optional', false, false, false, 'other',
   'No toolkit at the home, tools left where residents can reach them, missing bits, no spare bulbs or batteries.',
   'Open the kit. Team Hub: Level 10 Playbook, "The overseer toolkit". Every home keeps its own kit; caregivers may use it for the simple jobs listed there.',
   'Missing items: mark Needs attention and list them in the note so they are bought. Tools out where residents can reach them: lock them up now.', true),
  ('HW09', 'hallways', 'Hallway(s)', 1366,
   'Walls, door frames and outside corners are in good shape: no holes or bad scuffs, corner guards in place where walkers and wheelchairs bump',
   'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'Scuffed or chipped paint, small holes, a dented corner, a missing or loose corner guard.',
   'Look along the hallways and common areas. Team Hub: Level 10 Playbook, "Walls, touch-up paint and corner guards".',
   'Scuffs: caregivers touch up with the home''s paint. Small holes: patch and paint. Bigger damage or many corners: Needs attention with a photo. A task is created.', true),
  ('HW10', 'hallways', 'Hallway(s)', 1367,
   'Door knobs, handles and hinges are tight (check bedroom, bathroom and closet doors)',
   'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'A knob that turns loose or wobbles, a handle that spins, a door that sags or rubs.',
   'Try each door you pass. Team Hub: Level 10 Playbook, "The overseer toolkit" (how to tighten a knob).',
   'Loose screw: tighten it with the right screwdriver. Stripped, broken or a lock or exit door: Needs attention, photo. A task is created.', true),
  ('HW11', 'hallways', 'Hallway(s)', 1368,
   'Sliding glass doors and closet doors slide and close smoothly, and their tracks are clean (N/A if none)',
   'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'Dirt, hair or gravel in the track, a door that sticks, jumps off the track or will not latch.',
   'Slide each one open and shut. Team Hub: Level 10 Playbook, "Sliding doors and closet tracks".',
   'Dirty track: caregivers clean it. Door off its track, broken roller or will not lock: Needs attention, photo. A task is created.', true),
  ('BA07', 'bathrooms', 'Bathroom(s)', 2032,
   'Grab bars at toilets, tubs and showers are tight, and nonskid strips or mats are in place',
   'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'A grab bar that moves when pulled, a loose mounting plate, missing or peeling nonskid strips.',
   'Pull firmly on every grab bar. Team Hub: Level 10 Playbook, "What else to check at every RCFE".',
   'Any grab bar that moves: mark urgent and tell caregivers not to rely on it until it is fixed. Never tighten a bar into drywall alone. A task is created.', true)
on conflict (code) do nothing;

update public.walkthrough_item
   set check_text = 'Press the button and listen inside for the chime. A battery or video doorbell (for example Ring): check the battery is charged and the chime is plugged in. Team Hub: Level 10 Playbook, "Doorbells".',
       then_text  = 'Dead battery: charge or swap it today. Still no chime, or the video doorbell is offline: Needs attention with a note. A task is created.',
       updated_at = now()
 where code = 'EF07'
   and check_text is distinct from 'Press the button and listen inside for the chime. A battery or video doorbell (for example Ring): check the battery is charged and the chime is plugged in. Team Hub: Level 10 Playbook, "Doorbells".';

update public.walkthrough_item
   set check_text = 'The CRM gives you a "Monthly safety check" task for each home on the first business day of the month. Check here that it was done. Team Hub: Level 10 Playbook, "Monthly HVAC filter check".',
       updated_at = now()
 where code = 'HW04'
   and check_text is distinct from 'The CRM gives you a "Monthly safety check" task for each home on the first business day of the month. Check here that it was done. Team Hub: Level 10 Playbook, "Monthly HVAC filter check".';

-- ── 2. monthly safety check (replaces the monthly filter task's wording; same rules, key and type) ─────────────────
create or replace function public.generate_overseer_filter_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (
  action         text,
  assignee_email text,
  home_number    text,
  title          text,
  due_date       date
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_months constant text[] := array['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                                    'September', 'October', 'November', 'December'];
  v_ac     constant text := 'Every filter is replaced, every smoke alarm and reset-button (GFCI) outlet was tested, and every exit chime sounds. '
                            || 'Anything that failed is written in a comment and reported as a maintenance request.';
  v_due    date;
  v_month  text;
  v_by     uuid;
  v_key    uuid;
  v_title  text;
  v_task   uuid;
  v_n      integer := 0;
  v_homes  integer;
  r        record;
  h        record;
begin
  if not public.recurring_task_occurs_on('monthly_first_work_day', null, null, v_today, null) then
    return query select 'not a trigger day (runs on the first business day of the month, Pacific)'::text,
                        null::text, null::text, null::text, null::date;
    return;
  end if;

  v_due   := public.add_work_days(v_today, 2);
  v_month := to_char(v_today, 'YYYY-MM');

  -- Attribution only: the earliest active app_manager, found by ROLE (same lookup as the birthday tasks).
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id)
           up.id,
           lower(up.email) as email,
           coalesce(up.exclude_from_task_assignment, false) as excluded
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'home_overseer'
     order by up.id
  loop
    v_n := v_n + 1;

    if r.excluded then
      return query select 'skipped: excluded from task assignment'::text, r.email, null::text, null::text, null::date;
      continue;
    end if;

    v_homes := 0;
    for h in
      select d.facility_id, d.home_number, d.home_name
        from public.overseer__duty_homes(r.id) d
        join public.facility f on f.id = d.facility_id
       where f.status = 'active'
         and f.facility_type = 'main'
         and d.home_number ~ '^\d+$'
         and d.home_number <> '5'
       order by d.home_number::int
    loop
      v_homes := v_homes + 1;
      v_key   := md5('overseer_filter_change:' || v_month || ':' || h.facility_id::text)::uuid;
      v_title := 'Monthly safety check - Home #' || h.home_number;

      if exists (select 1 from public.task t
                  where t.task_type = 'overseer_filter_change'
                    and t.source_entity_id = v_key
                    and t.assigned_to = r.id) then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_title, v_due;
        continue;
      end if;

      if p_dry_run then
        return query select 'would create'::text, r.email, h.home_number, v_title, v_due;
        continue;
      end if;

      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               facility_id, last_activity_at)
      values (v_title,
              'Monthly safety check for ' || v_months[extract(month from v_today)::int] || ' at Home #'
                || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '') || '.' || chr(10)
                || '1. Air filters: replace every filter in the home. Take a photo of the old and the new filter and write the date on the new one.' || chr(10)
                || '2. Smoke alarms: press TEST on every smoke alarm you can reach safely. Each one must sound.' || chr(10)
                || '3. Reset-button (GFCI) outlets in the kitchen, bathrooms, laundry, garage and outside: plug in a lamp, press TEST (the lamp goes off), press RESET (it comes back on).' || chr(10)
                || '4. Exit chimes: open each exit door and gate one at a time and make sure the chime is heard.' || chr(10)
                || 'Write anything that failed in a comment on this task and make a maintenance request for it. '
                || 'Team Hub: Level 10 Playbook ("Monthly HVAC filter check", "Smoke alarm chirps & batteries", "Kitchen and bathroom GFCIs", "Door exit alarms & chimes").',
              v_ac, v_due, 'normal', 'auto', 'overseer_filter_change',
              r.id, v_by, r.id, 'pending', 'overseer_filter_change', v_key,
              h.facility_id, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_title, v_due;
      else
        return query select 'created'::text, r.email, h.home_number, v_title, v_due;
      end if;
      v_task := null;
    end loop;

    if v_homes = 0 then
      return query select 'skipped: no homes assigned'::text, r.email, null::text, null::text, null::date;
    end if;
  end loop;

  if v_n = 0 then
    return query select 'no overseers found'::text, null::text, null::text, null::text, null::date;
  end if;
end;
$$;

revoke all on function public.generate_overseer_filter_tasks(boolean, date) from public, anon, authenticated;

-- ── 3. shutoff locations and photos (Home Setup tab) ───────────────────────────────────────────────────────────────
create table if not exists public.home_shutoff (
  facility_id uuid not null references public.facility(id) on delete cascade,
  kind        text not null check (kind in ('water_main', 'irrigation', 'gas', 'electrical_main')),
  location    text check (location is null or length(location) <= 500),
  photo_path  text check (photo_path is null or length(photo_path) <= 200),
  updated_by  uuid references public.user_profile(id),
  updated_at  timestamptz not null default now(),
  primary key (facility_id, kind)
);
comment on table public.home_shutoff is
  'Where each home''s main shutoffs are (water main, irrigation, gas, electrical main) with one photo each. Read and written only by home_shutoff_read / home_shutoff_save.';

alter table public.home_shutoff enable row level security;
revoke all on table public.home_shutoff from public, anon;
revoke all on table public.home_shutoff from authenticated;
revoke truncate, references, trigger on table public.home_shutoff from authenticated;

-- The storage policy's test: <facility_id>/<uuid>.<jpg|jpeg|png|webp>, and the caller may open that home's Home Setup tab.
create or replace function public.home_shutoff_photo_ok(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare v_fac uuid;
begin
  if auth.uid() is null then return false; end if;
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$' then
    return false;
  end if;
  v_fac := split_part(p_name, '/', 1)::uuid;
  return coalesce(public.maintenance_review_scope_ok(v_fac), false);
end $$;

revoke all on function public.home_shutoff_photo_ok(text) from public, anon;
grant execute on function public.home_shutoff_photo_ok(text) to authenticated, service_role;

create or replace function public.home_shutoff_read(p_facility_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not coalesce(public.maintenance_review_scope_ok(p_facility_id), false) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('kind', s.kind, 'location', s.location, 'photo_path', s.photo_path, 'updated_at', s.updated_at)
                     order by s.kind)
      from public.home_shutoff s
     where s.facility_id = p_facility_id), '[]'::jsonb);
end $$;

create or replace function public.home_shutoff_save(p_facility_id uuid, p_kind text, p_location text, p_photo_path text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loc  text := nullif(btrim(coalesce(p_location, '')), '');
  v_path text := nullif(btrim(coalesce(p_photo_path, '')), '');
begin
  if auth.uid() is null or not coalesce(public.maintenance_review_scope_ok(p_facility_id), false) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('water_main', 'irrigation', 'gas', 'electrical_main') then
    return jsonb_build_object('ok', false, 'error', 'Unknown shutoff.');
  end if;
  if v_loc is not null and length(v_loc) > 500 then
    return jsonb_build_object('ok', false, 'error', 'Keep the location under 500 characters.');
  end if;
  -- A photo must sit in this home's own folder of the private bucket.
  if v_path is not null and not (split_part(v_path, '/', 1) = p_facility_id::text and public.home_shutoff_photo_ok(v_path)) then
    return jsonb_build_object('ok', false, 'error', 'That photo does not belong to this home.');
  end if;
  insert into public.home_shutoff (facility_id, kind, location, photo_path, updated_by, updated_at)
  values (p_facility_id, p_kind, v_loc, v_path, auth.uid(), now())
  on conflict (facility_id, kind) do update
     set location = excluded.location, photo_path = excluded.photo_path,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_shutoff_read(uuid) from public, anon;
revoke all on function public.home_shutoff_save(uuid, text, text, text) from public, anon;
grant execute on function public.home_shutoff_read(uuid) to authenticated, service_role;
grant execute on function public.home_shutoff_save(uuid, text, text, text) to authenticated, service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('home-shutoff-photos', 'home-shutoff-photos', false, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "home_shutoff_photos_select" on storage.objects;
create policy "home_shutoff_photos_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'home-shutoff-photos' and public.home_shutoff_photo_ok(name));

drop policy if exists "home_shutoff_photos_insert" on storage.objects;
create policy "home_shutoff_photos_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'home-shutoff-photos' and public.home_shutoff_photo_ok(name));

-- ── 4. repair vendors ──────────────────────────────────────────────────────────────────────────────────────────────
update public.maintenance_vendor set contact_phone = '916-215-2078', updated_at = now()
 where name = 'CJ the bug guy' and contact_phone is null;
update public.maintenance_vendor set contact_phone = '279-444-6607', updated_at = now()
 where name = 'Cesar Salas' and contact_phone is null;
insert into public.maintenance_vendor (name, specialty, payment_note, contact_phone, sort_order)
select 'NRN Appliance Repair', 'Appliance repair', null, '916-533-6059', 45
 where not exists (select 1 from public.maintenance_vendor v where lower(v.name) = lower('NRN Appliance Repair'));

-- ── 5. Team Hub ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Rewritten articles: only when the text differs, so a re-run changes nothing and does not bump the version.
update public.kb_article a
   set body_markdown = l.body, version = a.version + 1, updated_at = now()
  from (values
('level-10-03-respond-according-to-risk', null, $md$# Respond according to risk

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 3.

Never let a task sit because approval or a vendor is pending. Immediate safety action is separate from authorization to spend.

**How this shows in the CRM.** The walkthrough has one "Urgent" tick, not three levels. P1 and P2 items are marked Urgent; P3 items are not. For P1, also call leadership right away: a tick alone is not a phone call.

P1 | IMMEDIATE / TODAY (mark Urgent and call leadership) Active flooding, sewage backup or no safe toilet/drain, dangerous electrical symptoms, no power, unsafe temperatures, fire/CO/gas, lack of hot water, unsafe exits or critical equipment failure. Protect residents now, arrange same-day qualified response and alternative care/utility support. Call 911 for immediate danger.

P2 | SAME DAY PLAN / PROMPT RESOLUTION (mark Urgent) Washer/dryer outage with no safe linen alternative, refrigerator/food-temperature problem, pest activity, loose dining chair or broken bed, loose grab bar or ramp, leaking fixture after water is isolated, blocked accessibility route. Remove unsafe item immediately; establish a working backup, notify leadership as needed and document a same-day owner and ETA. Escalate to P1 if no safe alternative.

P3 | ROUTINE / 7-DAY FOLLOW-UP (no Urgent tick) Minor furniture replacements with adequate substitutes, drippy but contained and safe faucet, scuffed walls, small nonhazardous paint chips, décor, routine maintenance. Schedule, track and confirm; never allow an unresolved safety issue to remain routine.

What a good CRM report looks like Home 14 | Laundry | Dryer tumbles but no heat; lint screen cleared, cycle set to timed dry, visible hose is kinked. Stopped use; arranged clean linen through backup home today. Photo attached. Appliance vendor requested; owner and ETA pending.

Escalate the impact, not just the item If a resident cannot use the bathroom, access a safe bed or get required care, the issue is urgent even if the repair normally seems minor. Keep leadership updated until safe conditions are restored.
$md$),
('level-10-05-the-overseer-toolkit', null, $md$# The overseer toolkit

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 5.

SSC provides a basic toolkit so routine loose or broken hardware does not automatically become a maintenance call. **Every home keeps its own kit** (it is not rented or shared between homes), stored locked in a labeled bin away from residents. Caregivers may use it for the simple jobs on this page (tighten a knob or cabinet handle, change a bulb, plunge a toilet, touch up a scuff). "We had no tools" is never a reason to leave one of these undone: the walkthrough checks the kit every week, and anything missing is listed there so it gets bought.

Standard supply list / leadership provides Phillips #1 and #2 and flathead screwdrivers, hammer, tape measure, adjustable crescent wrench, metric and SAE Allen/hex keys for furniture, compatible 1/4-inch disposal wrench, pliers, flashlight, spare batteries and light bulbs. Utility knife/razor blade with guarded blade (keep locked away; trained staff only), small assortment of matching furniture fasteners and screws, spare manufacturer-compatible knobs/handles, nonconductive replacement wallplates (matching outlet/switch type), felt furniture pads, spare door stops, gloves and safety glasses. Toilet flange plunger, bucket, towels, appliance thermometer and cleaning supplies. **Also:** a small labeled can of the home's wall paint with a small brush or roller, a tub of spackle and a putty knife, and spare corner guards. Replenish from approved supplies; do not use improvised fasteners.

Light bulbs / handle it yourself For a normal accessible light bulb: switch OFF, let cool, use stable approved step stool if trained, install correct compatible bulb within fixture rating and test. Never climb on furniture or touch a damaged socket. If still dark, isolate and escalate.

Loose door knobs and handles

1. Find the screws: most interior knobs have two screws on the inside plate; some have a small set screw under the knob neck. Tighten gently with the correct driver, a little on each side in turn, so the knob stays centered. Do not modify lock functions or remove exit/fire door hardware.

2. For cabinet handles, tighten the matching screw from inside; support a loose hinge while tightening. For a toilet seat, tighten its mounting hardware evenly. Do not force stripped or cracked parts.

3. Test the door: it opens, latches and the privacy lock releases from outside. If a screw spins without tightening (stripped), the knob is cracked, or it is a lock or exit door, make a maintenance request.

Cracked switch or outlet cover / plate only

1. If damaged plate exposes conductors, outlet is loose, warm, wet, cracked or scorched, stop using it; protect residents and notify leadership/qualified electrician immediately. Never touch wiring or internal components.

2. Only trained authorized staff may replace a simple cover on an intact device, with the circuit off at the breaker and checked with a tester. Choose a matching plate, snug the screws without overtightening, restore power. No receptacle, switch or wiring repair.
$md$),
('level-10-08-monthly-hvac-filter-check', null, $md$# Monthly HVAC filter check

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 8.

REQUIRED PREVENTIVE MAINTENANCE. Every overseer personally owns the monthly filter change for each assigned home. A dirty filter restricts airflow and can strain equipment, increase costs, cause icing and contribute to early system failure.

**The CRM does the reminder for you.** On the first business day of every month the CRM gives you one **"Monthly safety check - Home #N"** task for each of your homes, due two work days later. You do not need to set up your own reminder. The task covers four things: replace the filters, test the smoke alarms, test the reset-button (GFCI) outlets, and check the exit chimes. It is one task per home, so list each unit's filters in your comment if the home has more than one.

Know the difference CLEAN / INTACT: little visible dust. DIRTY / REPLACE: loaded, darkened pleats.

Do it yourself / standard accessible filter

1. Set HVAC to OFF at the thermostat and wait for the fan to stop. Find each filter at a return-air grille or accessible air-handler filter slot. No roof/attic access, electrical/mechanical covers or unsafe ladders.

2. Open the normal access grille, remove the filter and photograph it. Read the actual size, thickness and rating printed on the frame; use the same size. Write the date on the new filter.

3. Slide the new filter fully into place with the airflow arrow pointing toward the blower/air handler. Close the grille firmly and restore normal settings. Never run the system without a filter. Confirm airflow and safe room temperature.

Record it In a comment on the safety check task: each filter's location and size, its condition, and that the new one is in. Add the before and after photos. Mark the task done. Keep spare filters of the right size at the home. Check more often in heavy use or smoke; do not wait a month if airflow is poor. The weekly walkthrough also asks whether the filters were changed this month. Escalate inaccessible or unusual equipment.
$md$),
('level-10-10-know-the-main-shutoffs', null, $md$# Know the main shutoffs

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 10.

Identify and label each home's domestic water shutoff, separate irrigation shutoff, gas shutoff and electrical main disconnect before an emergency.

**Where to record it in the CRM.** Open the home's page, **Home Setup** tab, **Shutoffs**. For each one, type exactly where it is (for example "left side of garage, behind the water heater") and add one photo. Save. Leadership, Maintenance and the home's overseer can all see it, so anyone covering the home can find it fast.

Your shutoff may be outside at the water supply entrance or inside a garage/utility room.

Domestic water / when a pipe breaks

1. If water is spreading, keep residents away; prevent slips. Where safe, stop flow at the fixture first. For uncontrollable leaks, close the identified customer-side domestic main. Gate/wheel: turn clockwise gently until closed. Ball/lever: rotate 90° so the handle is across the pipe. Never force a stuck valve or operate a utility-owned meter valve.

2. Verify flow stopped; call leadership/plumber immediately and arrange drinking water, sanitation, heat/hot water alternatives and safe resident care. Do not shut off or impair the building fire-sprinkler supply; never guess which valve is which.

Gas Know where the gas meter shutoff is, but do not turn it off yourself unless you smell gas and the fire department or PG&E tells you to; once off, only PG&E may turn it back on. If you smell gas, get everyone out and call 911 from outside.

Electrical main / know where it is

In an electrical emergency, evacuate/call 911 when needed. Only trained staff may operate the identified, intact MAIN disconnect from a dry, safe approach, under the site emergency procedure. Move the labeled handle to OFF; never pull the meter or remove a panel cover. If wet, damaged, smoking, sparking or unsafe, stay clear and call the utility/fire service. Arrange emergency lighting, medical equipment power and phone backup; electrician/leadership controls safe reenergizing.
$md$),
('level-10-13-kitchen-and-bathroom-gfcis', null, $md$# Kitchen and bathroom GFCIs

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 13.

A dead outlet in a kitchen, bathroom, garage or outside area may be a tripped ground-fault circuit interrupter (GFCI, the outlet with TEST and RESET buttons), not a bad breaker or appliance. Staff may reset an intact unit once when safe.

Troubleshoot a dead outlet

1. Make sure the area is dry, the outlet and plug are intact, and there is no burning smell, scorch marks, shocks or other hazards. Unplug affected devices if safe. A GFCI may protect other outlets downstream; look for a nearby outlet with TEST and RESET buttons, including in other rooms.

2. Press RESET firmly once with dry hands. Check with a known working lamp. If it trips again, will not reset or shows an error light, stop using the outlet and make a maintenance request.

Monthly test (part of your "Monthly safety check" task) With a lamp plugged in, press TEST: the lamp should go off. Press RESET: it should come back on. Do this for every GFCI in the kitchen, bathrooms, laundry, garage and outside. Coordinate first if medical equipment is plugged in. Write any that failed in a comment on the safety check task and make a maintenance request.

Never bypass protection Do not tape buttons, use adapters to bypass GFCI protection, remove covers, open devices, or keep resetting a trip. If water is present around electrical equipment, stay clear and use emergency procedures.
$md$),
('level-10-14-smoke-alarm-chirps-batteries', null, $md$# Smoke alarm chirps & batteries

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 14.

Smoke alarms are life-safety equipment. Staff own routine approved battery replacement and testing; an unresolved alarm fault is urgent.

Chirp versus actual alarm A brief intermittent chirp may mean a low battery, a fault, or end of service life. Never assume a sustained or repeated alarm is just a battery. If smoke, fire, CO alarm, or the cause is uncertain, follow the emergency plan, evacuate as needed and call 911 from safety. Find the exact device chirping and read its make, model and date label. A hardwired/monitored fire alarm or sealed battery device needs the fire-alarm service. Never disconnect or silence protections.

Replace the battery and test

1. Use a safe step stool only if trained; follow the device manual. Use fresh manufacturer-approved 9V, AA or other specified batteries from approved supplies or Amazon. Keep spare stock at the home.

2. Open only the normal battery compartment. Match + to + and – to – (9V snap: small terminal positive, large negative); never force it. Close the compartment fully.

3. Tell others before testing; press TEST and confirm it sounds. If it still chirps after a correct fresh battery, check its expiry date; arrange qualified support, never leave it removed.

Routine schedule and where it is recorded The weekly walkthrough asks whether each bedroom's and living room's smoke alarm works. The monthly test of every alarm is step 2 of your **"Monthly safety check"** task: write any alarm that failed in a comment and make a maintenance request. Replace ordinary 9V/backup batteries at least once a year. Replace expired alarms per the manufacturer and fire plan; never alter an interconnected or monitored system without authorized service.
$md$),
('level-10-15-door-exit-alarms-chimes', null, $md$# Door exit alarms & chimes

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 15.

Company standard: every exterior exit door has a functioning staff alert at all times. Test required accessible gates as well. Never disable an alert because it is annoying.

Regulation and company practice 22 CCR §87705(d) requires an audible alert or another staff-alert feature for exterior exits and perimeter fence gates accessible to residents who may be at risk of elopement. SSC applies a broader all-exit-door standard. An alert is not a lock, restraint, or substitute for staff supervision.

Who checks, and how often

- **Caregivers, every day:** open each exit door and gate once and listen for the chime. Any that is silent is reported to the overseer the same day. (This daily check is not recorded in the CRM.)
- **Overseer, every week:** the walkthrough asks about the chime at each exit (door chimes, every bedroom exit, kitchen exit, garage door).
- **Overseer, every month:** step 4 of the "Monthly safety check" task.

1. Open and close one exit at a time while another staff member confirms the sound is heard in the staff area. Check placement, battery, alignment and secure mounting.

2. For assessed elopement risk, use the approved loud ALARM mode if suitable for the resident's care plan; otherwise use CHIME mode, never OFF. If a loud alarm is unsafe or distressing, notify leadership to arrange an alternative.

3. When weak or silent, install the exact approved battery or replace a simple battery-operated unit from approved stock, including Amazon. Fit the magnet per the instructions, with the specified gap. Do not tamper with monitored systems or fire-rated hardware.

4. Test right after replacement. Any missing, defective or unheard alert gets immediate staffing precautions and a leadership call until restored, and it is marked Needs attention on the walkthrough.

Keep residents safe Do not lock or block exits, interfere with emergency egress, or rely on alarms alone. Keep batteries and small parts away from residents.
$md$),
('level-10-16-laundry-kitchen-appliances', null, $md$# Laundry & kitchen appliances

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 16.

Diagnose the symptom first. Request leadership approval before calling the approved appliance repair or replacement vendor. Verify invoices and warranty.

Washer / dryer Dryer: identify no power, no spin, no heat, shutoff or long dry time. Confirm correct cycle, clean the lint filter before/after EVERY load, check the visible vent for crushing/kinks and make sure the outside flap opens if safely reachable. Post a visible "Clean lint filter every load" sign. Never run the dryer without the filter or with a burning odor, blocked vent or overheating. Washer: check settings, load balance, closed door/lid, power/water supply, error code and whether it fills, spins or drains. If leaking, stop and isolate water when safe. If there is no laundry backup, arrange clean linen through another home or approved laundry service today.

90-DAY WARRANTY CHECK / ALL APPLIANCES Before asking for service or a replacement, find out whether the appliance was bought or replaced in the last 90 days. **Appliance purchases and repairs are recorded on the home's Maintenance Log, which leadership and accounting can open (overseers cannot).** In your maintenance request, write the make, model, and roughly when it was bought, and ask leadership to check the Maintenance Log for the receipt and warranty. If it may be covered, leadership contacts the supplying vendor for warranty service; do not pay for a duplicate repair or replacement.

Refrigerator / freezer: overseers can safely defrost

1. Check actual temperatures with a thermometer: refrigerator at or below 40°F, freezer at or below 0°F. Check door seal, settings, power, and interior air vents; photograph ice buildup.

2. Move food to a working cold appliance or cooler; protect resident food and any medication per approved procedures. Unplug/turn off per the manual, with towels and a drip pan; let ice thaw naturally.

3. Use only a plastic/wood scraper if the manual allows; never knives, sharp metal, hair dryer, boiling water or force. Clean and dry, restore power, wait for the correct temperature before returning food.

4. If not cooling, frost quickly returns, or error/odor/damage persists, make a maintenance request. During an outage follow food-safety guidance; discard unsafe perishables and never taste-test them.
$md$),
('level-10-30-what-else-to-check-at-every-rcfe', null, $md$# What else to check at every RCFE

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 30.

Use these items at every home, based on actual license, fire clearance and resident needs. Escalate safety issues immediately. Most of them are already questions on your weekly walkthrough; the monthly items are on your "Monthly safety check" task.

Bedrooms, common areas & accessibility Count usable beds, resident chairs, nightstands, reading lights, drawer space and closets per resident; clean linen and extra sets. Inspect bed frames, chair legs, tall furniture anchors, cords, flooring and mobility paths. Dining seating and tableware for every resident; adaptive utensils as needed (Title 22 §87555(b)(33)–(34)). Living/activity areas comfortable, safe lighting and resident access. Doors, exits, hallways, walkways and stairs unobstructed; no blocked egress. Walls and corners in good repair, door knobs tight, sliding and closet doors run smoothly. Smoke/CO/fire equipment, audible exit alerts and emergency lighting tested as planned; caregivers check each exit chime daily.

Bathroom, kitchen, laundry & property Resident hot water 105–120°F; grab bars at toilets, tubs and showers tight, nonskid bath surfaces, toilet paper/soap, leaks and working drains. Cleaning supplies locked away from residents. [§87303(e), §87307(a)] Kitchen: refrigerator/freezer temperatures, safe storage/sanitation, working appliances, enough plates/cups/utensils, clean counters, no pest evidence, no sharp tools or chemicals accessible. Laundry: clean and soiled linen kept apart, lint screen and sign, visible vent, backups. HVAC filters monthly with photos, thermostat, resident comfort, GFCIs tested monthly, emergency lights. Working telephone and internet or backup. Exterior: trip hazards, drainage, roof/water damage signs, steps, ramps and handrails solid, gates, outdoor furniture, pest entry, working doorbell. Mail collected and business mail to the office weekly. Shutoff locations and photos on the home's Home Setup tab.

Toolkit / keep secure Every home has its own locked kit (see "The overseer toolkit"): hex keys, disposal wrench, flashlight, plunger, gloves, bucket, tape measure, appliance thermometer, spare batteries and bulbs, touch-up paint, printed emergency contacts. No tools or cleaners accessible to residents.
$md$),
('level-10-31-approved-vendor-directory', null, $md$# Approved vendor directory

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 31.

Approved businesses may be contacted after leadership verifies the diagnosis and authorizes the service. Urgent resident safety issues are reported immediately; do not delay emergency response.

Approved vendors (the names are as they appear in the CRM's "Who's fixing this?" list)

Appliance repair | **NRN Appliance Repair** 916-533-6059. Confirm symptom, model, age, warranty and photos; arrange service after approval.

Appliance replacement (and repair) | **Cesar Salas** (Caesar's Appliances) 279-444-6607. Paid by check only. Confirm repair vs. replacement, the 90-day warranty, model, delivery and removal after approval.

Pest control | **CJ the bug guy** (CJ Pest Exterminator) 916-215-2078, or **Tru Solution Pest Control**. Both paid by Zelle. For roaches and bed bugs escalate promptly; confirm leadership approval, a resident-safe treatment plan and follow-up. Staff continue prevention and monitoring.

General repairs | **Jose Resendiz**. Paid by Zelle from the SSC Main account only.

Before and after a vendor call Record the issue, photos, priority, safe steps tried and the solution you want in the CRM. Get leadership's go-ahead; the work order is made in the CRM ("Make work order", then Share PDF) and sent to the vendor by text or email, not as a verbal request alone. After service: check the outcome, enter the cost per home, send the bill to accounting ("Send to accounting") and close with a final photo. Keep leadership informed if the issue continues.
$md$)) as l(slug, title, body)
 where a.slug = l.slug
   and a.body_markdown is distinct from l.body;

-- New articles (leadership's additions, 2026-12-24) and a start-here index for the overseer playbook.
insert into public.kb_article (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, x.title, x.slug, x.body,
       array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], x.pinned, false, 'published'
  from public.kb_category c
  cross join (values
('Maintenance & Decorating: Doorbells', 'level-10-35-doorbells', false, $md$# Doorbells

Level 10 Admin Overseer Playbook, added page.

A working doorbell matters: family, doctors, deliveries and licensing must be able to get the caregivers' attention. The walkthrough checks it every week (Exterior Front: "Working doorbell at the front door").

Check it Press the button and listen inside for the chime. Make sure it can be heard where caregivers usually are.

Wired doorbell (a button and a chime box on the wall)

1. Press firmly; some buttons stick. If the button is cracked or loose, make a maintenance request.

2. If nothing sounds, check the chime box is not unplugged or switched off (some have a plug-in transformer). Do not open the chime or touch wiring.

Battery or video doorbell (for example Amazon Ring)

1. Most run on a rechargeable battery. A dead battery is the usual reason it stops. Charge it (or swap in the spare, if the home has one) and put it back.

2. The indoor chime for these is often a small unit plugged into an outlet: make sure it is plugged in and the volume is up.

3. If it still does not ring, or it is offline after a Wi-Fi change, the doorbell's app account needs checking. Leadership holds the account; make a maintenance request saying what you checked. Never post the account login in the CRM or in a note.

Until it works Put a clear "Please knock" sign by the door and tell the caregivers to listen for knocking.
$md$),
('Maintenance & Decorating: Mail', 'level-10-36-mail', false, $md$# Mail

Level 10 Admin Overseer Playbook, added page.

Mail that sits at a home gets missed: bills, licensing letters, insurance and resident paperwork. Every home follows the same routine.

Every day (caregivers) Bring the mail in. Put it in the home's labeled mail bin or box, kept in the caregiver area, not on counters.

Resident mail A resident's mail belongs to the resident. Give it to them unopened, or set it aside for their responsible party if that is their wish. Never open a resident's mail.

Every week, by Friday at the latest (overseer) Take all business mail (anything for the home, the company, the facility license or a caregiver's employer) to the office and hand it to admin. The walkthrough asks about it each week (Exterior Front: mail).

Same day, do not wait for Friday Anything from Community Care Licensing (CCLD), a court, the IRS or the state tax board, an insurance company about a claim, or marked urgent or "time sensitive": take a clear photo of it and send it to leadership that day, then bring the paper in.

Packages Supplies ordered for the home are opened and put away the day they arrive. A package for a resident goes to the resident.
$md$),
('Maintenance & Decorating: Walls, touch-up paint and corner guards', 'level-10-37-walls-touch-up-paint-corner-guards', false, $md$# Walls, touch-up paint and corner guards

Level 10 Admin Overseer Playbook, added page.

Walkers, wheelchairs and furniture scuff walls and chip corners. Small marks are fixed at the home, quickly, before they make the home look neglected. The walkthrough checks walls and corners in the hallways and common areas every week.

What each home keeps A small can of its own wall paint with the color name and finish written on the lid, a small brush or mini roller, a tub of spackle, a putty knife, fine sandpaper and spare corner guards. These live in the home's toolkit. If the color is unknown, leadership finds it (or a paint store matches a chip) before anyone paints.

Scuffs and marks (caregivers can do this) Try a damp cloth or a magic eraser first, gently. If the mark stays, dab on a little paint with the brush, feathering the edges. Keep residents away until it is dry.

Small holes (nail or anchor size; overseer) Fill with spackle, let it dry, sand smooth, wipe the dust, then paint. Anything bigger than a coin, cracks, water stains or soft drywall: take a photo and make a maintenance request.

Corner guards Outside wall corners that walkers or wheelchairs keep hitting get a corner guard (clear or matching peel-and-stick, or screw-on). Clean the corner, press it on straight, and check it is firm. If one comes loose, replace it. List what you need in the walkthrough shopping note.

Do not Paint over mold, water damage or peeling lead-era paint; that is a maintenance request.
$md$),
('Maintenance & Decorating: Sliding doors and closet tracks', 'level-10-38-sliding-doors-closet-tracks', false, $md$# Sliding doors and closet tracks

Level 10 Admin Overseer Playbook, added page.

Dirty tracks make sliding glass doors and closet doors stick, jump the track or fail to latch. A sliding glass door is often an exit, so it must open easily and its chime must work. The walkthrough checks them every week (Hallways: sliding and closet doors).

Clean a sliding glass door track (caregivers can do this)

1. Open the door fully. Vacuum the track with the crevice tool.

2. Loosen packed dirt with an old toothbrush, then wipe with a damp cloth and mild cleaner. Dry it.

3. Wipe the rubber seals. Optional: a light spray of silicone lubricant on the track (not oil or grease, which hold dirt). Slide the door several times.

Closet doors

- Sliding (bypass) closet doors: vacuum the bottom guide and top track; check the door sits in the floor guide.
- Folding (bifold) doors: if one has popped out of its top track, lift it back into the track and check the pivot at the bottom is seated. A loose knob gets tightened (see "The overseer toolkit").

Make a maintenance request when A door will not stay on its track, a roller is broken, the glass door is hard to open, it will not lock, or the glass is cracked. If it is an exit and hard to open, mark it urgent and tell leadership the same day.
$md$),
('Maintenance & Decorating: Ramps, steps and handrails', 'level-10-39-ramps-steps-handrails', false, $md$# Ramps, steps and handrails

Level 10 Admin Overseer Playbook, added page.

Residents use ramps, steps and rails every day, often with walkers or wheelchairs. A loose ramp or rail is a fall waiting to happen. The walkthrough checks the front, back and side every week.

Check it Walk the ramp and steps. Push and pull firmly on each handrail. Look where the ramp meets the door threshold and the ground: no lifted edge, gap or lip. Look for loose or missing screws, broken or soft boards, worn or slippery surfaces, and anything left on the path.

What you can do

1. A loose screw you can reach on a rail bracket or ramp edge: tighten it with the right driver.

2. A slippery surface: clean it; add non-slip tread tape from approved supplies if needed.

3. Clear anything on the path (hoses, pots, mats that slide).

Secure a portable or threshold ramp Many homes use a portable or threshold ramp at a door. It must not slide or rock: it sits flat, fully on the threshold and the ground, with its rubber feet or lip in place. If it shifts when someone steps on it, stop using it and make an urgent maintenance request; do not wedge it with boards or bricks.

Make a maintenance request when A ramp moves, a rail is loose at its anchor, a board is broken or soft, a step is uneven, or anything needs building or rebuilding. Mark it urgent if a resident uses it, block it if it is unsafe, and tell the caregivers which way to go instead. Never remove or shorten a rail.
$md$),
('Level 10 Admin Overseer Playbook: start here (index)', 'level-10-overseer-playbook-index', true, $md$# Level 10 Admin Overseer Playbook

Sacramento Senior Care's standard operating procedure for every admin overseer: maintenance and purchasing, pest control, decorating, and the safety, utilities and technology update. Own your homes from start to finish: handle every safe, routine task within your ability and authority before asking maintenance, and document what you resolved. Leadership is for approvals, hazards, specialist work and resources.

## What the CRM does for you

- **Weekly walkthrough:** most checks in this playbook are questions on it (doorbell, chimes, smoke alarms, filters, grab bars, ramps, walls, door knobs, tracks, toolkit, mail).
- **Monthly safety check task** (first business day of the month, one per home): filters, smoke alarm test, GFCI outlet test, exit chimes.
- **Home Setup tab > Shutoffs:** where each shutoff is, with a photo.
- **"Who's fixing this?"** on every repair, with the approved vendors listed by name.

## Topics (each has its own article in this category)

Maintenance & purchasing · Use the CRM the right way · Respond according to risk · Chairs & garbage disposals · The overseer toolkit · Drawer knobs & pulls · Thermostat and HVAC · Monthly HVAC filter check · Toilets, drains & leaks · Know the main shutoffs · Irrigation & landscape watering · Power & outage response · Kitchen and bathroom GFCIs · Smoke alarm chirps & batteries · Door exit alarms & chimes · Laundry & kitchen appliances · Connect & troubleshoot Wi-Fi · Printer & telephone troubleshooting · Roaches and ants · Mice and rodent activity · Bed bugs / immediate action · Find the evidence early · Spiders & daily follow-through · Find the right piece, not any piece · Furniture & room standards · Document the transaction · Every resident's bedroom · A staged, welcoming bedroom · Room layout, artwork & bedding · What else to check at every RCFE · Approved vendor directory · Doorbells · Mail · Walls, touch-up paint and corner guards · Sliding doors and closet tracks · Ramps, steps and handrails · References
$md$)
  ) as x(title, slug, pinned, body)
 where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

notify pgrst, 'reload schema';
