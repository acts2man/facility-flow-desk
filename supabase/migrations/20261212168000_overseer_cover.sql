-- Overseer home cover (Option 1). DRAFT, pending owner approval; not live until merged and applied by the merge deploy.
--
-- WHAT IT DOES. An executive can say "overseer B covers overseer A's homes from <start> to <end>". While that window is open, B can work
-- A's homes the way A does (read the residents, edit medications, start and submit the home visit forms, see the rooms and beds). When the
-- window closes, or B is deactivated, or B stops being an overseer, B is back to B's own homes in that same statement. Nothing runs on a
-- schedule: every check reads the Pacific calendar date at the moment of the call.
--
-- THE RULES (owner decisions 2026-12-12).
--   * New table overseer_cover: covered person, covering person, start date, end date (REQUIRED, window at most 30 calendar days counting
--     both ends), note, created_by. No list of homes is stored. The homes are the covered person's OWN user_facility_access rows, read at the
--     moment of the call (public.overseer__homes_of), so a home added to or taken off the covered overseer follows at once.
--   * Only an executive writes it: public.is_exec(), the SAME gate that already guards the Tasks "Coverage" table (user_coverage), because
--     the one function that sets up a cover also writes a user_coverage row (so the covering overseer can see the covered overseer's tasks
--     the way the Tasks page already supports). Nobody writes overseer_cover directly: it has no insert / update / delete grant or policy.
--   * public.overseer_cover_set(...) writes the overseer_cover row AND the user_coverage row in ONE transaction. public.overseer_cover_end(id)
--     ends both at once. public.overseer_cover_overview() feeds the picker (executives only).
--   * New public.overseer__cover_homes(): the homes the caller covers TODAY. It returns a home only when ALL of these hold:
--       the caller is the covering person, an active user whose primary functional role is home_overseer (overseer__is_overseer());
--       the cover row is not ended and today (Pacific) is on or between its start and end dates;
--       its paired user_coverage row still exists, names the same two people, and today is inside ITS window too (so ending or deleting the
--       Tasks coverage row also ends the home cover; that row can only ever narrow the cover, never widen it);
--       the home is an active main home on the covered person's own rows.
--   * ONLY these five functions are edited, each from its latest live body, each by one added "union select public.overseer__cover_homes()":
--       overseer__home_ok, overseer_can_access_resident, overseer_portal_my_access, overseer_today, overseer_schedule_homes.
--     The migration refuses to run if any of them no longer has the exact body that was read from live on 2026-12-12 (so it cannot silently
--     undo a change somebody else made in between).
--   * NOT touched, on purpose: overseer__my_homes (the covered overseer's own homes, and what every task generator, the duty engine, the
--     appointment / past-due / birthday tasks and their reminders read), user_facility_access (no write, no row), medication_access_level,
--     can_see_task (still compares the UTC date), overseer_can_add_object / overseer_can_read_object (care-home-files stays closed: its read
--     branch is a hard false and its add branch has no branch for that bucket), the Tasks Coverage panel's own table, task-reminder-sweep.
--     Reminders and tasks stay with the covered overseer: a cover gets NO reminder and NO reassigned task from this migration.
--   * Not in this migration: leaders submitting overseer forms (Option 2).
--
-- WHAT A COVERING OVERSEER GAINS, through the five edited functions and everything that calls them (read from live 2026-12-12):
--   residents of the covered homes (resident, assignment, notes, contacts, documents, medications and medication log, transportation,
--   lic 602 / 603 / 625 records, hold and payer reads), the home-level reads (facility, room, bed, care_home, schedule rows, the
--   facility-documents folder of that home, staff directory rows for that home), the home visit forms (walkthrough_start / submit,
--   scorecard_start / get, mar_check_*), the portal home list and the Today screen's home list. Everything else is unchanged.
--
-- ROLLBACK: supabase/rollbacks/20261212168000_rollback_overseer_cover.sql
-- PROOF: supabase/tests/overseer_cover/ (assemble.sh builds ONE rolled-back batch: baseline, this migration, every scenario, two mutations).

do $pre$
declare
  v_bad text := '';
  r record;
begin
  for r in select * from (values
      ('overseer__home_ok',             '337b1c9091422201227c9788e95609ab'),
      ('overseer_can_access_resident',  '30f97486ca020213710e172240179468'),
      ('overseer_portal_my_access',     '0c41679d8eeeb8397f5dfb7bbf6a2c79'),
      ('overseer_today',                'c62fd833e93dc6eeadcd98a21245cdc1'),
      ('overseer_schedule_homes',       '4deb571573cc0772ac63b376bb3d9dec'),
      ('overseer__my_homes',            '1b7127614471948bfdc5589b9a265a5b')
    ) as t(fname, body_md5)
  loop
    if not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r.fname
                   and md5(p.prosrc) = r.body_md5) then
      v_bad := v_bad || ' ' || r.fname;
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'overseer cover: these functions changed since this migration was written (read their live body again and rebuild it):%', v_bad;
  end if;
  if to_regclass('public.user_coverage') is null or to_regclass('public.user_profile') is null
     or to_regclass('public.functional_assignment') is null or to_regclass('public.user_facility_access') is null
     or to_regclass('public.facility') is null then
    raise exception 'overseer cover needs user_coverage, user_profile, functional_assignment, user_facility_access and facility';
  end if;
  if to_regprocedure('public.is_exec()') is null or to_regprocedure('public.effective_actor_uuid(uuid)') is null
     or to_regprocedure('public.overseer__today()') is null or to_regprocedure('public.overseer__is_overseer()') is null
     or to_regprocedure('public.normalize_role(text)') is null then
    raise exception 'overseer cover needs is_exec, effective_actor_uuid, overseer__today, overseer__is_overseer and normalize_role';
  end if;
end $pre$;

-- ── 1. the table ──
create table public.overseer_cover (
  id               uuid primary key default gen_random_uuid(),
  covered_user_id  uuid not null references public.user_profile(id),
  covering_user_id uuid not null references public.user_profile(id),
  start_date       date not null,
  end_date         date not null,
  note             text,
  user_coverage_id uuid references public.user_coverage(id) on delete set null,
  created_by       uuid references public.user_profile(id),
  created_at       timestamptz not null default now(),
  ended_at         timestamptz,
  ended_by         uuid references public.user_profile(id),
  constraint overseer_cover_two_people check (covered_user_id <> covering_user_id),
  -- end date is required; the window is at most 30 calendar days counting both ends
  constraint overseer_cover_window check (end_date >= start_date and end_date <= start_date + 29),
  constraint overseer_cover_note_len check (note is null or char_length(note) <= 500)
);
comment on table public.overseer_cover is
  'Who covers which overseer''s homes, and when. Written only by overseer_cover_set / overseer_cover_end (executives). No home list is stored: the homes come from the covered person''s own user_facility_access rows at read time.';

create index overseer_cover_covering_open_idx on public.overseer_cover (covering_user_id) where ended_at is null;

alter table public.overseer_cover enable row level security;
revoke all on public.overseer_cover from public;
revoke all on public.overseer_cover from anon;
revoke all on public.overseer_cover from authenticated;
grant select on public.overseer_cover to authenticated;
grant all on public.overseer_cover to service_role;

-- Who can READ it: an executive (the picker), and the two people named on a row (their own rows only).
-- Who can WRITE it: nobody directly. There is no insert / update / delete policy or grant; the two functions below are the only writers.
create policy overseer_cover_select on public.overseer_cover
  for select to authenticated
  using ((select public.is_exec()) or covering_user_id = (select auth.uid()) or covered_user_id = (select auth.uid()));

-- ── 2. helpers (internal: executable by the function owner and service_role only, like overseer__my_homes) ──
-- The covered person's homes, asked by user id. Same query as overseer__my_homes, with the user id in place of auth.uid().
-- (overseer__my_homes itself is NOT edited; the proof checks the two give the same homes for every live overseer.)
create or replace function public.overseer__homes_of(p_user uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where p_user is not null
    and (u.user_id = p_user
         or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = p_user), '~')))
$$;
revoke all on function public.overseer__homes_of(uuid) from public;
revoke all on function public.overseer__homes_of(uuid) from anon;
revoke all on function public.overseer__homes_of(uuid) from authenticated;
grant execute on function public.overseer__homes_of(uuid) to service_role;

-- Is this user an ACTIVE login whose primary functional role is home_overseer? The twin of overseer__is_overseer() for any user id.
create or replace function public.overseer__is_overseer_user(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select public.normalize_role(fa.assigned_role) = 'home_overseer'
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = p_user and coalesce(up.is_active, false)
    order by fa.created_at limit 1), false)
$$;
revoke all on function public.overseer__is_overseer_user(uuid) from public;
revoke all on function public.overseer__is_overseer_user(uuid) from anon;
revoke all on function public.overseer__is_overseer_user(uuid) from authenticated;
grant execute on function public.overseer__is_overseer_user(uuid) to service_role;

-- The homes the CALLER covers today. Reads auth.uid() only: a caller cannot ask about anyone else.
create or replace function public.overseer__cover_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct t.home_id
  from public.overseer_cover c
  join public.user_coverage uc on uc.id = c.user_coverage_id
       and uc.covered_user_id = c.covered_user_id
       and uc.covering_user_id = c.covering_user_id
  cross join lateral public.overseer__homes_of(c.covered_user_id) as t(home_id)
  where c.covering_user_id = auth.uid()
    and c.ended_at is null
    and public.overseer__today() between c.start_date and c.end_date
    and public.overseer__today() >= uc.starts_on
    and (uc.ends_on is null or public.overseer__today() <= uc.ends_on)
    and public.overseer__is_overseer()
$$;
revoke all on function public.overseer__cover_homes() from public;
revoke all on function public.overseer__cover_homes() from anon;
revoke all on function public.overseer__cover_homes() from authenticated;
grant execute on function public.overseer__cover_homes() to service_role;

-- ── 3. the five edited functions (each body = the live body, plus one "union select public.overseer__cover_homes()") ──
create or replace function public.overseer__home_ok(p_facility uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select p_facility is not null and p_facility in (select public.overseer__my_homes() union select public.overseer__cover_homes())
$function$;

create or replace function public.overseer_can_access_resident(p_resident text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__my_homes() union select public.overseer__cover_homes()))
$function$;

create or replace function public.overseer_schedule_homes()
 returns uuid[]
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case when public.overseer__is_overseer()
              then coalesce(array(select public.overseer__my_homes() union select public.overseer__cover_homes()), '{}'::uuid[])
              else '{}'::uuid[] end
$function$;

create or replace function public.overseer_portal_my_access()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid(); v_over boolean; v_lead boolean; v_member boolean; v_primary boolean; v_homes jsonb;
begin
  if v_uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  v_over := public.overseer__is_overseer();
  v_lead := public.overseer__is_leadership();
  select true, coalesce(bool_or(m.is_primary), false) into v_member, v_primary
    from public.maintenance_group_member m where m.user_id = v_uid and m.active having count(*) > 0;
  v_member := coalesce(v_member, false); v_primary := coalesce(v_primary, false);
  if v_lead then
    select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
      'name', regexp_replace(f.name, '^#\d+\s*', '')) order by f.home_number::int), '[]'::jsonb) into v_homes
      from public.facility f where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$';
  elsif v_over then
    select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
      'name', regexp_replace(f.name, '^#\d+\s*', '')) order by f.home_number::int), '[]'::jsonb) into v_homes
      from public.facility f where f.id in (select public.overseer__my_homes() union select public.overseer__cover_homes()) and f.home_number ~ '^\d+$';
  else
    v_homes := '[]'::jsonb;
  end if;
  return jsonb_build_object('ok', true, 'is_overseer', v_over, 'is_leadership', v_lead,
    'is_maintenance_member', v_member, 'is_primary', v_primary,
    'portal_open', public.overseer__portal_open(),
    'portal_opens_on', public.overseer__setting('portal_opens_on'),
    'holding_message', public.overseer__setting('holding_message'),
    'practice_access', v_over and public.overseer__practice_ok(),
    'resident_pages_open', coalesce(public.overseer__setting('resident_pages_open'), 'false') = 'true',
    'homes', v_homes,
    'settings', jsonb_build_object('route_to_home_admin_enabled', coalesce(public.overseer__setting('route_to_home_admin_enabled'), 'false') = 'true'));
end $function$;

create or replace function public.overseer_today(p_facility_id uuid DEFAULT NULL::uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare v_over boolean := public.overseer__is_overseer(); v_lead boolean := public.overseer__is_leadership(); v_today date := public.overseer__today();
        v_ws date := public.overseer__week_start(public.overseer__today()); v_open boolean := public.overseer__portal_open();
begin
  if not (v_over or v_lead) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_facility_id is not null and not (v_lead or public.overseer__home_ok(p_facility_id)) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  if v_over and not v_open then
    return jsonb_build_object('ok', true, 'today', v_today, 'portal_open', false, 'homes', '[]'::jsonb,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('title', i.label, 'category', i.category, 'urgent', a.urgent, 'is_practice', true, 'status', 'practice'))
         from public.walkthrough w join public.walkthrough_answer a on a.walkthrough_id = w.id join public.walkthrough_item i on i.id = a.item_id
         where w.overseer_id = auth.uid() and w.is_practice and w.status = 'submitted' and a.status in ('needs_attention', 'not_met')), '[]'::jsonb));
  end if;
  return jsonb_build_object('ok', true, 'today', v_today, 'portal_open', v_open,
    'homes', coalesce((
      select jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number, 'name', regexp_replace(f.name, '^#\d+\s*', ''),
        'walkthrough', coalesce((select jsonb_build_object('id', w.id, 'status', w.status, 'week_start', w.week_start)
            from public.walkthrough w where w.facility_id = f.id and w.week_start = v_ws and w.status <> 'cancelled'
              and (v_lead or w.overseer_id = auth.uid()) order by w.created_at desc limit 1),
          jsonb_build_object('id', null, 'status', 'none', 'week_start', v_ws)),
        'open_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
            and t.status in ('pending', 'rework', 'submitted') and (v_lead or t.assigned_to = auth.uid())),
        'overdue_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
            and t.status in ('pending', 'rework') and t.due_date < v_today and (v_lead or t.assigned_to = auth.uid())))
        order by f.home_number::int)
      from public.facility f
      where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
        and (p_facility_id is null or f.id = p_facility_id)
        and (v_lead or f.id in (select public.overseer__my_homes() union select public.overseer__cover_homes()))), '[]'::jsonb),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'category', i.category, 'due_date', t.due_date,
        'urgent', coalesce(a.urgent, false), 'status', t.status, 'facility_id', t.facility_id, 'home_number', f.home_number, 'is_practice', false)
        order by t.due_date, t.created_at)
      from public.task t
      join public.walkthrough_answer a on a.task_id = t.id
      join public.walkthrough_item i on i.id = a.item_id
      join public.facility f on f.id = t.facility_id
      where t.task_type = 'walkthrough_item' and t.status in ('pending', 'rework', 'submitted')
        and (p_facility_id is null or t.facility_id = p_facility_id)
        and (v_lead or t.assigned_to = auth.uid())), '[]'::jsonb));
end $function$;

-- The five already have no PUBLIC / anon grant on live (read 2026-12-12: owner, service_role and, for four of them, authenticated). CREATE OR
-- REPLACE keeps every grant as it is; these lines only state that, for the definer-grants check, and change nothing.
revoke all on function public.overseer__home_ok(uuid) from public;
revoke all on function public.overseer__home_ok(uuid) from anon;
revoke all on function public.overseer_can_access_resident(text) from public;
revoke all on function public.overseer_can_access_resident(text) from anon;
revoke all on function public.overseer_schedule_homes() from public;
revoke all on function public.overseer_schedule_homes() from anon;
revoke all on function public.overseer_portal_my_access() from public;
revoke all on function public.overseer_portal_my_access() from anon;
revoke all on function public.overseer_today(uuid) from public;
revoke all on function public.overseer_today(uuid) from anon;

-- ── 4. the three functions an executive uses (the picker) ──
-- Set up a cover: the overseer_cover row AND its paired user_coverage row, in this one call (one transaction).
create or replace function public.overseer_cover_set(p_covered uuid, p_covering uuid, p_start date, p_end date, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.overseer__today();
  v_note  text := nullif(btrim(p_note), '');
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_uc    uuid;
  v_id    uuid;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an administrator can set up home cover.' using errcode = '42501';
  end if;
  if p_covered is null or p_covering is null or p_start is null or p_end is null then
    raise exception 'Pick both overseers and both dates.' using errcode = '22023';
  end if;
  if p_covered = p_covering then
    raise exception 'Pick two different people.' using errcode = '22023';
  end if;
  if not public.overseer__is_overseer_user(p_covered) or not public.overseer__is_overseer_user(p_covering) then
    raise exception 'Both people must be active home overseers.' using errcode = '22023';
  end if;
  if p_start < v_today then
    raise exception 'Cover cannot start in the past. Pick today or a later day.' using errcode = '22023';
  end if;
  if p_end < p_start then
    raise exception 'The end date cannot be before the start date.' using errcode = '22023';
  end if;
  if p_end > p_start + 29 then
    raise exception 'Cover can last 30 days at most. Pick an earlier end date.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note is too long (500 letters at most).' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('overseer_cover:' || p_covered::text));
  if exists (select 1 from public.overseer_cover c
             where c.covered_user_id = p_covered and c.covering_user_id = p_covering and c.ended_at is null
               and c.start_date <= p_end and c.end_date >= p_start) then
    raise exception 'This cover is already set up for these two people on those dates.' using errcode = '22023';
  end if;
  insert into public.user_coverage (covered_user_id, covering_user_id, starts_on, ends_on, note, created_by)
    values (p_covered, p_covering, p_start, p_end, v_note, v_actor)
    returning id into v_uc;
  insert into public.overseer_cover (covered_user_id, covering_user_id, start_date, end_date, note, user_coverage_id, created_by)
    values (p_covered, p_covering, p_start, p_end, v_note, v_uc, v_actor)
    returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'user_coverage_id', v_uc, 'covered_user_id', p_covered,
                            'covering_user_id', p_covering, 'start_date', p_start, 'end_date', p_end);
end $$;
revoke all on function public.overseer_cover_set(uuid, uuid, date, date, text) from public;
revoke all on function public.overseer_cover_set(uuid, uuid, date, date, text) from anon;
grant execute on function public.overseer_cover_set(uuid, uuid, date, date, text) to authenticated, service_role;

-- End a cover now. The home access stops in this statement; the paired Tasks coverage row ends yesterday (or is removed if it had not
-- started before today, because a window cannot end before it starts). The overseer_cover row stays as the record.
create or replace function public.overseer_cover_end(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.overseer__today();
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  c public.overseer_cover%rowtype;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an administrator can end home cover.' using errcode = '42501';
  end if;
  select * into c from public.overseer_cover where id = p_id and ended_at is null for update;
  if not found then
    raise exception 'That cover was not found, or it has already ended.' using errcode = '22023';
  end if;
  update public.overseer_cover set ended_at = now(), ended_by = v_actor where id = c.id;
  if c.user_coverage_id is not null then
    if exists (select 1 from public.user_coverage u where u.id = c.user_coverage_id and u.starts_on < v_today) then
      update public.user_coverage set ends_on = v_today - 1
       where id = c.user_coverage_id and (ends_on is null or ends_on > v_today - 1);
    else
      delete from public.user_coverage where id = c.user_coverage_id;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'id', c.id);
end $$;
revoke all on function public.overseer_cover_end(uuid) from public;
revoke all on function public.overseer_cover_end(uuid) from anon;
grant execute on function public.overseer_cover_end(uuid) to authenticated, service_role;

-- The picker's one read: the overseers an executive can choose (with their home numbers) and the covers that are open or still to come.
create or replace function public.overseer_cover_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today date := public.overseer__today();
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an administrator can see home cover.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'today', v_today,
    'overseers', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', up.id, 'homes', coalesce((
          select jsonb_agg(f.home_number order by f.home_number::int)
          from public.facility f where f.id in (select public.overseer__homes_of(up.id)) and f.home_number ~ '^\d+$'), '[]'::jsonb)))
      from public.user_profile up where public.overseer__is_overseer_user(up.id)), '[]'::jsonb),
    'covers', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'covered_user_id', c.covered_user_id, 'covering_user_id', c.covering_user_id,
          'start_date', c.start_date, 'end_date', c.end_date, 'note', c.note, 'user_coverage_id', c.user_coverage_id,
          'status', case when v_today < c.start_date then 'upcoming' else 'active' end)
        order by c.start_date, c.created_at)
      from public.overseer_cover c where c.ended_at is null and c.end_date >= v_today), '[]'::jsonb));
end $$;
revoke all on function public.overseer_cover_overview() from public;
revoke all on function public.overseer_cover_overview() from anon;
grant execute on function public.overseer_cover_overview() to authenticated, service_role;
