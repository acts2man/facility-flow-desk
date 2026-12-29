-- Monthly filter check, and smoke alarms / GFCI outlets / exit chimes on the weekly walkthrough (owner request 2026-12-29).
--
-- WHAT THIS DOES
--   1. The monthly overseer task (generate_overseer_filter_tasks, task_type overseer_filter_change, migration 20261226214700)
--      covers FILTERS ONLY again: "Monthly filter check - Home #N". Same day (first business day), same homes, same key and
--      task_type (a month can never get a second task), due two work days later. The overseer closes it with one of two buttons
--      on the Tasks page: "Filters replaced" or "Not needed this month" (the choice is written to the task's review_note).
--      Only the title, description and done-when text change. Tasks already created keep their text.
--   2. Smoke alarms and exit chimes were already weekly walkthrough questions (every bedroom, living room, hallway P33, exits).
--      The reset-button (GFCI) outlet test was NOT on the walkthrough, so it is added: KD05 (kitchen) now says to press
--      TEST / RESET, new BA08 (bathrooms) and new RX12 (laundry, garage and outside). Data rows only; no answer is touched.
--   3. HW04 (filters) now asks "checked this month" instead of "changed".
--   4. Team Hub: the Level 10 articles that said the monthly task covers smoke alarms, GFCIs and chimes now say the walkthrough
--      does. Exact-sentence replacements only; an article whose text was edited since is left alone.
-- Touches no billing, payment, payroll or resident table.

-- walkthrough_item / kb_article / the generator are read all day: fail fast instead of queueing behind a lock during the deploy.
set local lock_timeout = '3s';

-- ── 1. monthly filter check ────────────────────────────────────────────────────────────────────────────────────────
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
  v_ac     constant text := 'Every filter was checked. Press "Filters replaced" if you changed any (add before and after photos), '
                            || 'or "Not needed this month" if they were all still clean.';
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
      v_title := 'Monthly filter check - Home #' || h.home_number;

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
              'Monthly filter check for ' || v_months[extract(month from v_today)::int] || ' at Home #'
                || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '') || '.' || chr(10)
                || 'Look at every air filter in the home.' || chr(10)
                || '- Dirty: replace it. Take a photo of the old and the new filter, write the date on the new one, then press "Filters replaced".' || chr(10)
                || '- All still clean: press "Not needed this month".' || chr(10)
                || 'Smoke alarms, reset-button (GFCI) outlets and exit chimes are checked on the weekly walkthrough, not here. '
                || 'Team Hub: Level 10 Playbook, "Monthly HVAC filter check".',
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

-- ── 2. GFCI test on the weekly walkthrough ─────────────────────────────────────────────────────────────────────────
update public.walkthrough_item
   set label      = 'Electrical outlets work and have cover plates, and the reset-button (GFCI) outlets trip and reset',
       check_text = 'Plug in a lamp at each GFCI outlet (the ones with TEST and RESET buttons): press TEST (the lamp goes off), then RESET (it comes back on). Team Hub: Level 10 Playbook, "Kitchen and bathroom GFCIs".',
       then_text  = 'A GFCI that will not trip or will not reset, a warm or scorched outlet, or a missing cover plate: Needs attention with a photo, and stop using that outlet. A task is created.',
       updated_at = now()
 where code = 'KD05'
   and label is distinct from 'Electrical outlets work and have cover plates, and the reset-button (GFCI) outlets trip and reset';

insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
values
  ('BA08', 'bathrooms', 'Bathroom(s)', 2033,
   'Reset-button (GFCI) outlets in the bathrooms trip and reset (N/A if none)',
   'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Pressing TEST does not cut the power, RESET will not stay in, the outlet is warm, cracked or wet.',
   'Plug in a lamp: press TEST (the lamp goes off), then RESET (it comes back on). Team Hub: Level 10 Playbook, "Kitchen and bathroom GFCIs".',
   'Fails, warm, scorched or wet: stop using that outlet, mark Needs attention (urgent if it is the only bathroom outlet residents use) with a photo. A task is created.', true),
  ('RX12', 'exterior_rear', 'Rear and Side Exterior of home', 2387,
   'Reset-button (GFCI) outlets in the laundry, garage and outside trip and reset (N/A if none)',
   'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Pressing TEST does not cut the power, RESET will not stay in, an outside outlet with no cover, an outlet that is warm, cracked or wet.',
   'Plug in a lamp: press TEST (the lamp goes off), then RESET (it comes back on). Team Hub: Level 10 Playbook, "Kitchen and bathroom GFCIs".',
   'Fails, warm, scorched or wet: stop using that outlet, mark Needs attention with a photo. A task is created.', true)
on conflict (code) do nothing;

-- ── 3. filters walkthrough item ────────────────────────────────────────────────────────────────────────────────────
update public.walkthrough_item
   set label      = 'Air filters checked this month: replaced, or still clean (note how many filters the home has)',
       check_text = 'The CRM gives you a "Monthly filter check" task for each home on the first business day of the month. Check here that it was closed as Filters replaced or Not needed this month. Team Hub: Level 10 Playbook, "Monthly HVAC filter check".',
       updated_at = now()
 where code = 'HW04'
   and label is distinct from 'Air filters checked this month: replaced, or still clean (note how many filters the home has)';

-- ── 4. Team Hub wording ────────────────────────────────────────────────────────────────────────────────────────────
do $kb$
declare r record;
begin
  for r in
    select * from (values
  ($t$level-10-08-monthly-hvac-filter-check$t$, $t$**The CRM does the reminder for you.** On the first business day of every month the CRM gives you one **"Monthly safety check - Home #N"** task for each of your homes, due two work days later. You do not need to set up your own reminder. The task covers four things: replace the filters, test the smoke alarms, test the reset-button (GFCI) outlets, and check the exit chimes. It is one task per home, so list each unit's filters in your comment if the home has more than one.$t$, $t$**The CRM does the reminder for you.** On the first business day of every month the CRM gives you one **"Monthly filter check - Home #N"** task for each of your homes, due two work days later. You do not need to set up your own reminder. Filters do not always need changing: if any were dirty and you replaced them, press **Filters replaced**; if they were all still clean, press **Not needed this month**. It is one task per home, so list each unit's filters in your comment if the home has more than one. Smoke alarms, reset-button (GFCI) outlets and exit chimes are checked on the weekly walkthrough instead.$t$),
  ($t$level-10-08-monthly-hvac-filter-check$t$, $t$Record it In a comment on the safety check task: each filter's location and size, its condition, and that the new one is in. Add the before and after photos. Mark the task done.$t$, $t$Record it In a comment on the filter check task: each filter's location and size, its condition, and whether you replaced it. If you replaced any, add the before and after photos and press Filters replaced; otherwise press Not needed this month.$t$),
  ($t$level-10-08-monthly-hvac-filter-check$t$, $t$The weekly walkthrough also asks whether the filters were changed this month.$t$, $t$The weekly walkthrough also asks whether the filters were checked this month.$t$),
  ($t$level-10-13-kitchen-and-bathroom-gfcis$t$, $t$Monthly test (part of your "Monthly safety check" task) With a lamp plugged in, press TEST: the lamp should go off. Press RESET: it should come back on. Do this for every GFCI in the kitchen, bathrooms, laundry, garage and outside. Coordinate first if medical equipment is plugged in. Write any that failed in a comment on the safety check task and make a maintenance request.$t$, $t$Weekly test (on your walkthrough) With a lamp plugged in, press TEST: the lamp should go off. Press RESET: it should come back on. The walkthrough asks about the GFCIs in the kitchen, the bathrooms, and the laundry, garage and outside. Coordinate first if medical equipment is plugged in. Mark any that failed as Needs attention on the walkthrough; a repair task is created.$t$),
  ($t$level-10-14-smoke-alarm-chirps-batteries$t$, $t$Routine schedule and where it is recorded The weekly walkthrough asks whether each bedroom's and living room's smoke alarm works. The monthly test of every alarm is step 2 of your **"Monthly safety check"** task: write any alarm that failed in a comment and make a maintenance request.$t$, $t$Routine schedule and where it is recorded The weekly walkthrough asks whether each bedroom's, living room's and hallway's smoke alarm works: press TEST on each one you can reach safely. Mark any alarm that failed as Needs attention on the walkthrough; a repair task is created.$t$),
  ($t$level-10-15-door-exit-alarms-chimes$t$, $t$- **Overseer, every month:** step 4 of the "Monthly safety check" task.
$t$, $t$$t$),
  ($t$level-10-30-what-else-to-check-at-every-rcfe$t$, $t$Most of them are already questions on your weekly walkthrough; the monthly items are on your "Monthly safety check" task.$t$, $t$Most of them are already questions on your weekly walkthrough; the filters are on your "Monthly filter check" task.$t$),
  ($t$level-10-overseer-playbook-index$t$, $t$- **Monthly safety check task** (first business day of the month, one per home): filters, smoke alarm test, GFCI outlet test, exit chimes.$t$, $t$- **Monthly filter check task** (first business day of the month, one per home): filters replaced, or not needed this month. Smoke alarms, GFCI outlets and exit chimes are on the weekly walkthrough.$t$)
    ) as v(slug, old_text, new_text)
  loop
    update public.kb_article a
       set body_markdown = replace(a.body_markdown, r.old_text, r.new_text),
           version = a.version + 1,
           updated_at = now()
     where a.slug = r.slug
       and position(r.old_text in a.body_markdown) > 0;
  end loop;
end
$kb$;

-- ── 5. check ───────────────────────────────────────────────────────────────────────────────────────────────────────
do $chk$
begin
  if (select count(*) from public.walkthrough_item where code in ('KD05', 'BA08', 'RX12', 'HW04') and active) <> 4 then
    raise exception 'monthly filter check migration: expected 4 active walkthrough items';
  end if;
end
$chk$;
