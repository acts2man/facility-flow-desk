-- Overseer cover: when an Administrator Overseer is out, someone else can see and handle HER homes for a dated window.
-- DRAFT, pending owner approval and a separate reviewer; not live until merged. Nothing here is applied by hand.
--
-- OWNER DECISIONS (2026-12-12): Option 1 only. A window is at most 30 days and its end date is required. Only executive-tier seats can create
-- one. The out overseer's own reminders stay with her and do NOT go to the cover. public.can_see_task() (and its UTC date) is left alone.
--
-- WHAT IT DOES
--   * A new table, public.overseer_cover (covered overseer, covering person, starts_on, ends_on). No home list is copied: the homes are
--     read from the covered overseer's OWN user_facility_access rows every time, so there is nothing to clean up and nothing can outlive the dates.
--   * Expiry is a date test on every call, against the PACIFIC date (public.overseer__today()), never a job: starts_on <= today <= ends_on and
--     not cancelled, covering login active, covered login active and still holding a home_overseer role row.
--   * public.overseer__cover_homes() = the homes a COVERING ADMINISTRATOR OVERSEER works today for someone else. A covering Team Lead,
--     Home Director or executive gets NOTHING from it (they are not overseers; they already see what their seat sees, and they get the out
--     overseer's TASKS through the existing public.user_coverage table, which the setter writes in the same transaction).
--   * public.overseer__work_homes() = her own homes (overseer__my_homes(), untouched) + the homes she covers today.
--   * Five existing functions now ask overseer__work_homes() instead of overseer__my_homes(), and nothing else about them changes:
--       overseer__home_ok            the one funnel behind the walkthrough / MAR check / scorecard gates and the overseer home locks
--       overseer_can_access_resident the one question behind every resident-table policy for an overseer, including medication
--       overseer_portal_my_access    the home list her screens read
--       overseer_schedule_homes      her schedule and staff-directory scope
--       overseer_today               the Today list (live body is not the repo body: changed in place, one expression, refuses if it differs)
--   * Two executive-only functions: overseer_cover_set (dry run by default) and overseer_cover_end (dry run by default).
--
-- WHAT IT DELIBERATELY DOES NOT TOUCH
--   * NO home_overseer role row is given to anyone (public.overseer_lock_applies() fails closed on ANY such row and would lock a Team Lead,
--     Home Director or executive out of everything outside the homes).
--   * overseer__is_overseer(), overseer__my_homes(), overseer_lock_applies(), medication_access_level(), can_see_task(), user_facility_access
--     are not edited and no user_facility_access row is written. overseer__my_homes() is what the duty engine, the appointment, past-due and
--     birthday task makers call, so they keep making ONE task for the out overseer and nothing doubles.
--   * Medication: medication_access_level() is unchanged. The only medication effect is that overseer_can_access_resident() now includes the
--     covered homes for a covering Administrator Overseer: read, insert and update, never delete, exactly what the out overseer has.
--   * Not covered: the Tuesday priority ranking (overseer_tuesday_ranking) and the expected-visit-time count in walkthrough_visit still read
--     overseer__my_homes(); a covering overseer cannot open or take over a walkthrough, MAR check or scorecard the out overseer already
--     started (those rows belong to overseer_id); no screen is added (a person with the executive seat calls the two functions).
--
-- WHO CAN READ / WRITE (CLAUDE.md section 0B)
--   overseer_cover: row security ON, no anon or PUBLIC privilege, SELECT only for authenticated (an executive sees all rows; the covered and the
--   covering person see their own); no INSERT / UPDATE / DELETE policy or grant, so the two functions are the only writers. The helper functions
--   are not executable by signed-in logins (like the other overseer__ helpers); overseer_cover_set / _end are executable by authenticated but
--   refuse (42501) anyone who is not public.is_exec() (live: an active platform admin; read 2026-12-12).
--
-- ORDER: stamped later than the live ledger max read on 2026-12-12 (20261212190800). Re-read the ledger right before merging (section 0A rule 3).
-- ROLLBACK: supabase/rollbacks/20261212191000_rollback_overseer_cover.sql
-- PROOF: scripts/verify-overseer-cover-sql.sh (throwaway cluster, 27 seats, mutation checks) and supabase/tests/overseer_cover/ (rolled-back live batch).

do $pre$
declare f text;
begin
  foreach f in array array['overseer__home_ok(uuid)', 'overseer__my_homes()', 'overseer__is_overseer()', 'overseer__today()',
                           'overseer_can_access_resident(text)', 'overseer_portal_my_access()', 'overseer_today(uuid)', 'overseer_schedule_homes()',
                           'effective_actor_uuid(uuid)', 'is_exec()', 'normalize_role(text)'] loop
    if to_regprocedure('public.' || f) is null then
      raise exception 'overseer cover needs public.% first (the overseer portal migrations)', f;
    end if;
  end loop;
  if to_regclass('public.user_coverage') is null or to_regclass('public.user_profile') is null or to_regclass('public.functional_assignment') is null
     or to_regclass('public.user_facility_access') is null or to_regclass('public.facility') is null then
    raise exception 'overseer cover needs user_coverage, user_profile, functional_assignment, user_facility_access and facility';
  end if;
end $pre$;

-- ── 1. the table ──
create table if not exists public.overseer_cover (
  id               uuid primary key default gen_random_uuid(),
  covered_user_id  uuid not null references public.user_profile(id),
  covering_user_id uuid not null references public.user_profile(id),
  starts_on        date not null,
  ends_on          date not null,
  note             text,
  user_coverage_id uuid,
  created_by       uuid references public.user_profile(id),
  created_at       timestamptz not null default now(),
  cancelled_at     timestamptz,
  cancelled_by     uuid references public.user_profile(id),
  constraint overseer_cover_window_check check (ends_on >= starts_on and ends_on - starts_on <= 29),
  constraint overseer_cover_not_self_check check (covering_user_id <> covered_user_id),
  constraint overseer_cover_note_check check (note is null or char_length(note) <= 500)
);
comment on table public.overseer_cover is
  'Temporary cover for an Administrator Overseer: covering_user_id works covered_user_id''s homes (read from her own user_facility_access rows) while starts_on <= today (Pacific) <= ends_on and cancelled_at is null. At most 30 days, end date required. Written only by overseer_cover_set / overseer_cover_end.';
create index if not exists idx_overseer_cover_covering on public.overseer_cover (covering_user_id, starts_on);
create index if not exists idx_overseer_cover_covered on public.overseer_cover (covered_user_id, starts_on);

alter table public.overseer_cover enable row level security;
revoke all on public.overseer_cover from public, anon, authenticated;
grant select on public.overseer_cover to authenticated;
grant all on public.overseer_cover to service_role;

drop policy if exists overseer_cover_select on public.overseer_cover;
create policy overseer_cover_select on public.overseer_cover for select to authenticated
  using ((select public.is_exec()) or covered_user_id = (select auth.uid()) or covering_user_id = (select auth.uid()));

-- ── 2. the homes ──
-- One person's own homes: the SAME rule as overseer__my_homes() (user_facility_access by id or by e-mail, active main homes), for a named user
-- instead of auth.uid(). overseer__my_homes() is not edited; the proof checks the two give the same homes for every overseer.
create or replace function public.overseer__own_homes_of(p_user uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_profile cp
  join public.user_facility_access u
    on u.user_id = cp.id or lower(coalesce(u.user_email, '')) = lower(coalesce(cp.email, '~'))
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where cp.id = p_user
$$;

-- The homes the CALLER covers today. Only an active Administrator Overseer gets any; the window, the cancel flag, both logins' state and the
-- covered person's role row are all re-read on every call. Not transitive: it uses the covered overseer's OWN homes, never her cover.
create or replace function public.overseer__cover_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct h.id
  from public.overseer_cover c
  join public.user_profile cov on cov.id = c.covering_user_id and coalesce(cov.is_active, false)
  join public.user_profile ov on ov.id = c.covered_user_id and coalesce(ov.is_active, false)
  cross join lateral public.overseer__own_homes_of(c.covered_user_id) as h(id)
  where c.covering_user_id = auth.uid()
    and c.cancelled_at is null
    and c.starts_on <= public.overseer__today()
    and c.ends_on >= public.overseer__today()
    and public.overseer__is_overseer()
    and exists (select 1 from public.functional_assignment fa
                where lower(fa.user_email) = lower(ov.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
$$;

create or replace function public.overseer__work_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select m from public.overseer__my_homes() as m
  union
  select c from public.overseer__cover_homes() as c
$$;

revoke all on function public.overseer__own_homes_of(uuid) from public, anon, authenticated;
revoke all on function public.overseer__cover_homes() from public, anon, authenticated;
revoke all on function public.overseer__work_homes() from public, anon, authenticated;
grant execute on function public.overseer__own_homes_of(uuid), public.overseer__cover_homes(), public.overseer__work_homes() to service_role;


-- ── 4. the five existing functions: the homes she works = her own homes + the homes she covers today ──
-- Each body below is the live body (read 2026-12-12; the proof checks each md5 against live) with ONE change: public.overseer__my_homes() -> public.overseer__work_homes().
-- create or replace keeps owner and grants; they are restated so the file stands on its own and the definer-grant lint sees them.

create or replace function public.overseer__home_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_facility is not null and p_facility in (select public.overseer__work_homes())
$$;

create or replace function public.overseer_can_access_resident(p_resident text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__work_homes()))
$$;

create or replace function public.overseer_portal_my_access() returns jsonb
language plpgsql stable security definer set search_path = public as $$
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
      from public.facility f where f.id in (select public.overseer__work_homes()) and f.home_number ~ '^\d+$';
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
end $$;

create or replace function public.overseer_schedule_homes()
returns uuid[]
language sql
stable
security definer
set search_path to 'public'
as $$
  select case when public.overseer__is_overseer()
              then coalesce(array(select public.overseer__work_homes()), '{}'::uuid[])
              else '{}'::uuid[] end
$$;

-- overseer_today: the live body differs from the repo's, so it is changed IN PLACE: read the live definition, replace the one expression that
-- lists her homes, run it again. It refuses unless that expression occurs exactly once. Owner and grants are kept by create or replace.
do $today$
declare d text; v_old text := 'f.id in (select public.overseer__my_homes())'; v_new text := 'f.id in (select public.overseer__work_homes())';
begin
  d := pg_get_functiondef('public.overseer_today(uuid)'::regprocedure);
  if (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'overseer_today: expected exactly one "%" and found a different shape; nothing changed', v_old;
  end if;
  execute replace(d, v_old, v_new);
end $today$;

-- ── 5. executive-only: set and end a cover window ──
-- overseer_cover_set: dry run by default. Refuses (ok false) a bad window, a covered person who is not an active Administrator Overseer with a
-- home on file, a covering person who is not an active overseer / Team Lead / Home Director / executive (primary role = the earliest role row,
-- as overseer__role() reads it), a self-cover and an overlapping window for the same pair. A real run writes the overseer_cover row AND the
-- user_coverage row (the task queue) in one transaction, so tasks and homes follow the same dates. Nothing is reassigned.
create or replace function public.overseer_cover_set(p_covered uuid, p_covering uuid, p_starts_on date, p_ends_on date,
  p_note text default null, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.overseer__today();
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_cov record; v_ov record; v_role text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_homes jsonb; v_id uuid; v_ucid uuid;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an executive can set overseer cover.' using errcode = '42501';
  end if;
  if p_covered is null or p_covering is null then return jsonb_build_object('ok', false, 'error', 'Pick who is out and who covers.'); end if;
  if p_starts_on is null or p_ends_on is null then return jsonb_build_object('ok', false, 'error', 'A start date and an end date are both required.'); end if;
  if p_covered = p_covering then return jsonb_build_object('ok', false, 'error', 'Nobody can cover for themselves.'); end if;
  if p_starts_on < v_today then return jsonb_build_object('ok', false, 'error', 'The start date cannot be in the past.'); end if;
  if p_ends_on < p_starts_on then return jsonb_build_object('ok', false, 'error', 'The end date is before the start date.'); end if;
  if p_ends_on - p_starts_on > 29 then return jsonb_build_object('ok', false, 'error', 'A cover window can be at most 30 days.'); end if;
  if v_note is not null and char_length(v_note) > 500 then return jsonb_build_object('ok', false, 'error', 'The note is too long (500 characters at most).'); end if;

  select up.id, up.email, up.is_active into v_ov from public.user_profile up where up.id = p_covered;
  if not found or not coalesce(v_ov.is_active, false) or not exists (
       select 1 from public.functional_assignment fa
       where lower(fa.user_email) = lower(v_ov.email) and public.normalize_role(fa.assigned_role) = 'home_overseer') then
    return jsonb_build_object('ok', false, 'error', 'The person who is out must be an active Administrator Overseer.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number) order by f.home_number), '[]'::jsonb) into v_homes
    from public.facility f where f.id in (select public.overseer__own_homes_of(p_covered));
  if v_homes = '[]'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'She has no active home on file, so there is nothing to cover.');
  end if;

  select up.id, up.email, up.is_active into v_cov from public.user_profile up where up.id = p_covering;
  if not found or not coalesce(v_cov.is_active, false) then
    return jsonb_build_object('ok', false, 'error', 'The covering person must be an active login.');
  end if;
  select public.normalize_role(fa.assigned_role) into v_role from public.functional_assignment fa
    where lower(fa.user_email) = lower(v_cov.email) order by fa.created_at limit 1;
  if v_role is null or v_role not in ('home_overseer', 'compliance_manager', 'home_director', 'executive_director', 'app_manager') then
    return jsonb_build_object('ok', false, 'error', 'Cover can be another Administrator Overseer, a Team Lead, a Home Director or an executive.');
  end if;
  if exists (select 1 from public.overseer_cover c
             where c.covered_user_id = p_covered and c.covering_user_id = p_covering and c.cancelled_at is null
               and daterange(c.starts_on, c.ends_on, '[]') && daterange(p_starts_on, p_ends_on, '[]')) then
    return jsonb_build_object('ok', false, 'error', 'This pair already has a cover window that overlaps these dates.');
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'starts_on', p_starts_on, 'ends_on', p_ends_on, 'covering_role', v_role,
      'homes', v_homes, 'homes_and_residents', v_role = 'home_overseer',
      'note', 'A covering overseer works these homes; a Team Lead, Home Director or executive gets the out overseer''s tasks. Nothing was written.');
  end if;

  insert into public.user_coverage (covered_user_id, covering_user_id, starts_on, ends_on, note, created_by)
  values (p_covered, p_covering, p_starts_on, p_ends_on, coalesce('Overseer cover: ' || v_note, 'Overseer cover'), v_actor)
  returning id into v_ucid;
  insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on, note, user_coverage_id, created_by)
  values (p_covered, p_covering, p_starts_on, p_ends_on, v_note, v_ucid, v_actor)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'dry_run', false, 'id', v_id, 'user_coverage_id', v_ucid, 'starts_on', p_starts_on, 'ends_on', p_ends_on,
    'covering_role', v_role, 'homes', v_homes);
end $$;

-- overseer_cover_end: ends a window early. The overseer_cover row is marked cancelled (kept as history) and the linked task-queue window is
-- closed as of yesterday. A window that has already ended is refused.
create or replace function public.overseer_cover_end(p_cover_id uuid, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.overseer__today();
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  c public.overseer_cover;
begin
  if auth.uid() is null or not public.is_exec() then
    raise exception 'Only an executive can end overseer cover.' using errcode = '42501';
  end if;
  select * into c from public.overseer_cover where id = p_cover_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'No such cover window.'); end if;
  if c.cancelled_at is not null then return jsonb_build_object('ok', false, 'error', 'This cover window was already ended.'); end if;
  if c.ends_on < v_today then return jsonb_build_object('ok', false, 'error', 'This cover window has already run out.'); end if;
  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'id', c.id, 'note', 'The window and its task coverage would end now. Nothing was written.');
  end if;
  update public.overseer_cover set cancelled_at = now(), cancelled_by = v_actor where id = c.id;
  if c.user_coverage_id is not null then
    update public.user_coverage set starts_on = least(starts_on, v_today - 1), ends_on = v_today - 1
     where id = c.user_coverage_id and covered_user_id = c.covered_user_id and covering_user_id = c.covering_user_id;
  end if;
  return jsonb_build_object('ok', true, 'dry_run', false, 'id', c.id);
end $$;

revoke all on function public.overseer_cover_set(uuid, uuid, date, date, text, boolean) from public, anon;
revoke all on function public.overseer_cover_end(uuid, boolean) from public, anon;
grant execute on function public.overseer_cover_set(uuid, uuid, date, date, text, boolean) to authenticated, service_role;
grant execute on function public.overseer_cover_end(uuid, boolean) to authenticated, service_role;

-- the five edited functions keep their grants (create or replace); restated so the file stands on its own
revoke all on function public.overseer__home_ok(uuid) from public, anon, authenticated;
revoke all on function public.overseer_can_access_resident(text) from public, anon;
revoke all on function public.overseer_portal_my_access() from public, anon;
revoke all on function public.overseer_schedule_homes() from public, anon;
revoke all on function public.overseer_today(uuid) from public, anon;
grant execute on function public.overseer__home_ok(uuid) to service_role;
grant execute on function public.overseer_can_access_resident(text), public.overseer_portal_my_access(),
  public.overseer_schedule_homes(), public.overseer_today(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
