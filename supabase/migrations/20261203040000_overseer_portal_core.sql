-- My Homes overseer portal, Slice 1: the database half.
--
-- WHO CAN READ / WRITE WHAT (CLAUDE.md section 0B):
--   * Every new table has row security ON and NO policy and NO grant for anon or authenticated. Nothing in the
--     browser reads or writes them directly. Every read and write goes through the SECURITY DEFINER functions below,
--     each of which checks auth.uid() against the caller's role and (for an overseer) her own home-access rows.
--   * Overseer (primary functional role home_overseer): her own homes only, her own walkthroughs and tasks.
--   * Leadership (executive_director, app_manager, home_director, compliance_manager): every home, READ ONLY.
--   * Maintenance member (maintenance_group_member, active): repair tasks only (I'm on it, take over, close).
--   * Administrators (is_role_admin(): platform admin or app_manager): the Maintenance list, the settings, the
--     practice list.
--   * The private bucket walkthrough-photos: upload only into a walkthrough the caller owns (or a repair task an
--     active Maintenance member may close); read by that overseer, leadership and Maintenance members. No update or
--     delete policy.
-- HOW IT WAS TESTED: supabase/tests/overseer_portal/01_rollback_test.sql, run on the real database inside one batch that
-- always ends in RAISE EXCEPTION (nothing persists), with real roles (an overseer, a second overseer, leadership,
-- a Maintenance member, an outsider).
--
-- Practice Home is NOT a facility row: a practice walkthrough has facility_id NULL and is_practice true, never creates a
-- task, an alert or an email, and is visible only to its author.
-- The "Home administrator" routing choice is OFF (setting route_to_home_admin_enabled = false) and the database refuses it.
-- No cron job is registered here. No email is sent here.

-- ── 1. settings ─────────────────────────────────────────────────────────────
create table if not exists public.overseer_portal_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.overseer_portal_settings (key, value) values
  ('portal_opens_on', '2026-12-07'),
  ('holding_message', 'Your portal opens Monday Dec 7.'),
  ('route_to_home_admin_enabled', 'false'),
  ('urgent_email_enabled', 'false'),
  ('resident_pages_open', 'false')   -- the overseer's resident list and resident pages stay closed until an administrator turns this on, after the lock proofs pass
on conflict (key) do nothing;

-- ── 2. who is on the Maintenance list, who may practise ─────────────────────
create table if not exists public.maintenance_group_member (
  user_id uuid primary key references public.user_profile(id),
  is_primary boolean not null default false,
  active boolean not null default true,
  added_by uuid,
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists maintenance_one_active_primary
  on public.maintenance_group_member ((true)) where is_primary and active;

create table if not exists public.overseer_practice_access (
  user_id uuid primary key references public.user_profile(id),
  added_by uuid,
  added_at timestamptz not null default now()
);

create table if not exists public.task_type_setting (
  task_type text primary key,
  photo_on_close text not null default 'optional' check (photo_on_close in ('optional', 'required'))
);
insert into public.task_type_setting (task_type, photo_on_close) values ('repair', 'optional')
on conflict (task_type) do nothing;

-- ── 3. checklist items (editable text, seeded separately after the owner approves the list) ──
create table if not exists public.walkthrough_item (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  section text not null check (section in ('physical_plant', 'forms', 'resident_care', 'resident_check', 'room_sheet')),
  section_label text not null,
  sort integer not null default 0,
  label text not null,
  category text not null check (category in ('maintenance', 'medications', 'shopping', 'cleaning', 'safety', 'files', 'resident_care', 'training')),
  ask_urgent boolean not null default false,
  photo_requirement text not null default 'optional' check (photo_requirement in ('optional', 'required')),
  find_it_first boolean not null default false,
  per_resident boolean not null default false,
  looks_like text,
  check_text text,
  then_text text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── 4. walkthroughs and their answers ───────────────────────────────────────
create table if not exists public.walkthrough (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid references public.facility(id),
  is_practice boolean not null default false,
  overseer_id uuid not null references public.user_profile(id),
  client_key uuid not null,
  walkthrough_date date not null,
  week_start date not null,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'cancelled')),
  arrival_at timestamptz,
  arrival_photo_path text,
  departure_at timestamptz,
  departure_photo_path text,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  constraint walkthrough_practice_ck check ((is_practice and facility_id is null) or (not is_practice and facility_id is not null)),
  constraint walkthrough_client_key_uk unique (overseer_id, client_key)
);
create unique index if not exists walkthrough_one_per_home_week
  on public.walkthrough (overseer_id, facility_id, week_start) where not is_practice and status <> 'cancelled';

create table if not exists public.walkthrough_answer (
  id uuid primary key default gen_random_uuid(),
  walkthrough_id uuid not null references public.walkthrough(id) on delete cascade,
  item_id uuid not null references public.walkthrough_item(id),
  status text not null check (status in ('met', 'needs_attention', 'not_met', 'na')),
  note text,
  urgent boolean not null default false,
  photo_paths text[] not null default '{}',
  resident_label text,
  task_id uuid references public.task(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint walkthrough_answer_note_len check (char_length(coalesce(note, '')) <= 2000),
  constraint walkthrough_answer_label_len check (char_length(coalesce(resident_label, '')) <= 60)
);
create unique index if not exists walkthrough_answer_one
  on public.walkthrough_answer (walkthrough_id, item_id, (coalesce(lower(btrim(resident_label)), '')));

-- repair bookkeeping: "I'm on it" and the 24-hour escalation
create table if not exists public.overseer_repair_state (
  task_id uuid primary key references public.task(id) on delete cascade,
  answer_id uuid not null references public.walkthrough_answer(id),
  on_it_at timestamptz,
  on_it_by uuid,
  escalated_at timestamptz,
  closed_note text,
  closed_photo_path text
);

-- urgent notices waiting for the (sandboxed) sender. The sender is a later piece; nothing here sends mail.
create table if not exists public.overseer_urgent_outbox (
  id uuid primary key default gen_random_uuid(),
  answer_id uuid not null references public.walkthrough_answer(id),
  facility_id uuid references public.facility(id),
  recipient_user_id uuid not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  send_error text,
  unique (answer_id, recipient_user_id)
);

-- Lock every new table: row security ON, nothing for anon / PUBLIC, nothing for authenticated.
do $lock$
declare t text;
begin
  foreach t in array array['overseer_portal_settings', 'maintenance_group_member', 'overseer_practice_access',
    'task_type_setting', 'walkthrough_item', 'walkthrough', 'walkthrough_answer', 'overseer_repair_state',
    'overseer_urgent_outbox']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke all on public.%I from public', t);
    execute format('revoke all on public.%I from authenticated', t);
  end loop;
end $lock$;

-- The same lock written out table by table (the loop above does the same work; these literal lines are what the secure-by-default
-- guard reads). Every table: row security ON, no policy, no privilege for anon / PUBLIC / signed-in logins. Only functions and the service role touch them.
alter table public.overseer_portal_settings enable row level security;
revoke all on public.overseer_portal_settings from public, anon, authenticated;
alter table public.maintenance_group_member enable row level security;
revoke all on public.maintenance_group_member from public, anon, authenticated;
alter table public.overseer_practice_access enable row level security;
revoke all on public.overseer_practice_access from public, anon, authenticated;
alter table public.task_type_setting enable row level security;
revoke all on public.task_type_setting from public, anon, authenticated;
alter table public.walkthrough_item enable row level security;
revoke all on public.walkthrough_item from public, anon, authenticated;
alter table public.walkthrough enable row level security;
revoke all on public.walkthrough from public, anon, authenticated;
alter table public.walkthrough_answer enable row level security;
revoke all on public.walkthrough_answer from public, anon, authenticated;
alter table public.overseer_repair_state enable row level security;
revoke all on public.overseer_repair_state from public, anon, authenticated;
alter table public.overseer_urgent_outbox enable row level security;
revoke all on public.overseer_urgent_outbox from public, anon, authenticated;


-- ── 5. internal helpers (no grant to any client role) ───────────────────────
create or replace function public.overseer__role() returns text
language sql stable security definer set search_path = public as $$
  select public.normalize_role(fa.assigned_role)
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by fa.created_at limit 1
$$;

create or replace function public.overseer__is_leadership() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.overseer__role() in ('executive_director', 'app_manager', 'home_director', 'compliance_manager'), false)
$$;

create or replace function public.overseer__is_overseer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.overseer__role() = 'home_overseer', false)
$$;

create or replace function public.overseer__is_member(p_uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.maintenance_group_member m
                 join public.user_profile up on up.id = m.user_id
                 where m.user_id = p_uid and m.active and coalesce(up.is_active, false))
$$;

create or replace function public.overseer__setting(p_key text) returns text
language sql stable security definer set search_path = public as $$
  select value from public.overseer_portal_settings where key = p_key
$$;

create or replace function public.overseer__today() returns date
language sql stable as $$ select (now() at time zone 'America/Los_Angeles')::date $$;

create or replace function public.overseer__portal_open() returns boolean
language sql stable security definer set search_path = public as $$
  select public.overseer__today() >= coalesce(nullif(public.overseer__setting('portal_opens_on'), '')::date, date '2099-01-01')
$$;

create or replace function public.overseer__week_start(d date) returns date
language sql immutable as $$ select d - (extract(isodow from d)::int - 1) $$;

-- Thursday of the walkthrough's week; a weekend or a day in public.holidays moves it to the previous work day.
create or replace function public.overseer__thursday(d date) returns date
language plpgsql stable security definer set search_path = public as $$
declare t date := public.overseer__week_start(d) + 3;
begin
  while extract(isodow from t) in (6, 7) or exists (select 1 from public.holidays h where h.holiday_date = t) loop
    t := t - 1;
  end loop;
  return t;
end $$;

create or replace function public.overseer__my_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where u.user_id = auth.uid()
     or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~'))
$$;

create or replace function public.overseer__home_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_facility is not null and p_facility in (select public.overseer__my_homes())
$$;

create or replace function public.overseer__practice_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.overseer_practice_access where user_id = auth.uid())
$$;

create or replace function public.overseer__photo_ok(p_path text, p_id uuid) returns boolean
language sql immutable as $$
  select p_path ~ ('^' || p_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
$$;

-- who becomes owner of a repair: the active Primary; if there is none, the oldest active executive director
create or replace function public.overseer__repair_owner() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select m.user_id from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
      where m.is_primary and m.active and coalesce(up.is_active, false) limit 1),
    (select up.id from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
      where fa.assigned_role = 'executive_director' and coalesce(up.is_active, false) order by up.created_at limit 1))
$$;

create or replace function public.overseer__wt_json(w public.walkthrough) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', w.id, 'status', w.status, 'facility_id', w.facility_id, 'is_practice', w.is_practice,
    'week_start', w.week_start, 'walkthrough_date', w.walkthrough_date, 'arrival_at', w.arrival_at,
    'departure_at', w.departure_at, 'due_date', public.overseer__thursday(w.walkthrough_date))
$$;

-- ── 6. settings and lists the administrators edit ───────────────────────────
create or replace function public.overseer_portal_set_setting(p_key text, p_value text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if p_key not in ('portal_opens_on', 'holding_message', 'route_to_home_admin_enabled', 'urgent_email_enabled', 'resident_pages_open') then
    return jsonb_build_object('ok', false, 'error', 'Unknown setting.');
  end if;
  if p_key in ('route_to_home_admin_enabled', 'urgent_email_enabled', 'resident_pages_open') and p_value not in ('true', 'false') then
    return jsonb_build_object('ok', false, 'error', 'That setting must be true or false.');
  end if;
  if p_key = 'portal_opens_on' and p_value !~ '^\d{4}-\d{2}-\d{2}$' then
    return jsonb_build_object('ok', false, 'error', 'Use a date like 2026-12-07.');
  end if;
  update public.overseer_portal_settings set value = p_value, updated_at = now(), updated_by = auth.uid() where key = p_key;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.overseer_practice_access_set(p_user_id uuid, p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if p_on then
    insert into public.overseer_practice_access (user_id, added_by) values (p_user_id, auth.uid()) on conflict (user_id) do nothing;
  else
    delete from public.overseer_practice_access where user_id = p_user_id;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ── 7. what the caller may see ──────────────────────────────────────────────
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
      from public.facility f where f.id in (select public.overseer__my_homes()) and f.home_number ~ '^\d+$';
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

create or replace function public.walkthrough_items_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_overseer() or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'section', i.section, 'section_label', i.section_label,
      'sort', i.sort, 'label', i.label, 'category', i.category, 'ask_urgent', i.ask_urgent,
      'photo_requirement', i.photo_requirement, 'find_it_first', i.find_it_first, 'per_resident', i.per_resident,
      'looks_like', i.looks_like, 'check_text', i.check_text, 'then_text', i.then_text) order by i.sort, i.code)
    from public.walkthrough_item i where i.active), '[]'::jsonb));
end $$;

-- ── 8. the walkthrough, step by step ────────────────────────────────────────
create or replace function public.walkthrough_start(p_facility_id uuid, p_walkthrough_date date, p_client_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_date date := coalesce(p_walkthrough_date, public.overseer__today()); w public.walkthrough;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_client_key is null then return jsonb_build_object('ok', false, 'error', 'Missing request key.'); end if;
  select * into w from public.walkthrough where overseer_id = v_uid and client_key = p_client_key;
  if found then return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w)); end if;
  if v_date > public.overseer__today() then return jsonb_build_object('ok', false, 'error', 'The date cannot be in the future.'); end if;
  if v_date < public.overseer__today() - 14 then return jsonb_build_object('ok', false, 'error', 'That date is more than 14 days ago.'); end if;
  if p_facility_id is null then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  else
    -- Drafts on a real home are allowed before the portal opens; only Submit waits (see walkthrough_submit).
    if not public.overseer__home_ok(p_facility_id) then raise exception 'This home is not assigned to you.' using errcode = '42501'; end if;
    select * into w from public.walkthrough
      where overseer_id = v_uid and facility_id = p_facility_id and week_start = public.overseer__week_start(v_date) and status <> 'cancelled';
    if found then return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w)); end if;
  end if;
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
  values (p_facility_id, p_facility_id is null, v_uid, p_client_key, v_date, public.overseer__week_start(v_date))
  on conflict (overseer_id, client_key) do nothing
  returning * into w;
  if w.id is null then select * into w from public.walkthrough where overseer_id = v_uid and client_key = p_client_key; end if;
  return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w));
end $$;

create or replace function public.walkthrough_stamp_arrival(p_walkthrough_id uuid, p_photo_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if not public.overseer__photo_ok(p_photo_path, w.id) then return jsonb_build_object('ok', false, 'error', 'The arrival photo is missing or not valid.'); end if;
  if w.arrival_at is null then
    update public.walkthrough set arrival_at = now(), arrival_photo_path = p_photo_path where id = w.id returning * into w;
  end if;
  return jsonb_build_object('ok', true, 'arrival_at', w.arrival_at);
end $$;

create or replace function public.walkthrough_stamp_departure(p_walkthrough_id uuid, p_photo_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if w.arrival_at is null then return jsonb_build_object('ok', false, 'error', 'Record your arrival photo first.'); end if;
  if not public.overseer__photo_ok(p_photo_path, w.id) then return jsonb_build_object('ok', false, 'error', 'The departure photo is missing or not valid.'); end if;
  if w.departure_at is null then
    update public.walkthrough set departure_at = now(), departure_photo_path = p_photo_path where id = w.id returning * into w;
  end if;
  return jsonb_build_object('ok', true, 'departure_at', w.departure_at);
end $$;

create or replace function public.walkthrough_save_answers(p_walkthrough_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; a jsonb; v_item uuid; v_status text; v_paths text[]; v_n int := 0; p text;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if jsonb_typeof(p_answers) is distinct from 'array' then return jsonb_build_object('ok', false, 'error', 'Answers must be a list.'); end if;
  for a in select * from jsonb_array_elements(p_answers) loop
    v_item := nullif(a->>'item_id', '')::uuid;
    v_status := a->>'status';
    if v_item is null or not exists (select 1 from public.walkthrough_item where id = v_item and active) then
      return jsonb_build_object('ok', false, 'error', 'An answer points at an item that does not exist.');
    end if;
    if v_status not in ('met', 'needs_attention', 'not_met', 'na') then
      return jsonb_build_object('ok', false, 'error', 'Pick Met, Needs attention, Not met or N/A.');
    end if;
    select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(a->'photo_paths', '[]'::jsonb)) x;
    foreach p in array v_paths loop
      if not public.overseer__photo_ok(p, w.id) then return jsonb_build_object('ok', false, 'error', 'A photo path is not valid.'); end if;
    end loop;
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, note, urgent, photo_paths, resident_label)
    values (w.id, v_item, v_status, nullif(btrim(a->>'note'), ''), coalesce((a->>'urgent')::boolean, false), v_paths,
            nullif(btrim(a->>'resident_label'), ''))
    on conflict (walkthrough_id, item_id, (coalesce(lower(btrim(resident_label)), ''))) do update
      set status = excluded.status, note = excluded.note, urgent = excluded.urgent, photo_paths = excluded.photo_paths, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_n);
end $$;

create or replace function public.walkthrough_get(p_walkthrough_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id;
  if not found or not (w.overseer_id = auth.uid() or (public.overseer__is_leadership() and not w.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w), 'answers', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'item_id', a.item_id, 'code', i.code, 'label', i.label, 'status', a.status,
      'note', a.note, 'urgent', a.urgent, 'photo_paths', a.photo_paths, 'resident_label', a.resident_label, 'task_id', a.task_id) order by i.sort, i.code)
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id), '[]'::jsonb));
end $$;

create or replace function public.walkthrough_list_for_home(p_facility_id uuid, p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_facility_id is null then
    if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not (public.overseer__home_ok(p_facility_id) or public.overseer__is_leadership()) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'walkthroughs', coalesce((
    select jsonb_agg(x order by x->>'walkthrough_date' desc) from (
      select jsonb_build_object('id', w.id, 'week_start', w.week_start, 'walkthrough_date', w.walkthrough_date, 'status', w.status,
        'is_practice', w.is_practice, 'counts', jsonb_build_object(
          'met', count(*) filter (where a.status = 'met'), 'needs_attention', count(*) filter (where a.status = 'needs_attention'),
          'not_met', count(*) filter (where a.status = 'not_met'))) x
      from public.walkthrough w left join public.walkthrough_answer a on a.walkthrough_id = w.id
      where w.status <> 'cancelled'
        and ((p_facility_id is null and w.is_practice and w.overseer_id = auth.uid())
          or (p_facility_id is not null and w.facility_id = p_facility_id and not w.is_practice
              and (public.overseer__is_leadership() or w.overseer_id = auth.uid())))
      group by w.id order by w.walkthrough_date desc limit greatest(least(coalesce(p_limit, 20), 100), 1)) s), '[]'::jsonb));
end $$;

-- ── 9. submit: one task per finding, routed, urgent alerts, no duplicates ───
create or replace function public.walkthrough_submit(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  w public.walkthrough; r record; v_due date; v_owner uuid; v_repair_owner uuid; v_task uuid; v_title text; v_desc text;
  v_assignee uuid; v_home text; v_n int := 0; v_urgent int := 0; v_tasks jsonb := '[]'::jsonb; v_warn boolean := false;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); rec uuid;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status = 'submitted' then
    return jsonb_build_object('ok', true, 'already_submitted', true, 'tasks_created', 0, 'urgent_alerts', 0,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('task_id', a.task_id, 'label', i.label, 'category', i.category))
         from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id and a.task_id is not null), '[]'::jsonb));
  end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough was cancelled.'); end if;
  if w.arrival_at is null or w.departure_at is null then
    return jsonb_build_object('ok', false, 'error', 'Record your arrival and departure photos before submitting.');
  end if;
  if not exists (select 1 from public.walkthrough_answer where walkthrough_id = w.id) then
    return jsonb_build_object('ok', false, 'error', 'Answer at least one item before submitting.');
  end if;
  if exists (select 1 from public.walkthrough_answer where walkthrough_id = w.id and urgent and status not in ('needs_attention', 'not_met')) then
    return jsonb_build_object('ok', false, 'error', 'An urgent item must be marked Needs attention or Not met.');
  end if;
  if exists (select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
             where a.walkthrough_id = w.id and i.photo_requirement = 'required' and a.status <> 'na' and cardinality(a.photo_paths) = 0) then
    return jsonb_build_object('ok', false, 'error', 'A photo is required on one of the items you answered.');
  end if;

  if w.is_practice then
    update public.walkthrough set status = 'submitted', submitted_at = now() where id = w.id;
    return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', 0, 'urgent_alerts', 0, 'practice', true,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('label', i.label, 'category', i.category, 'urgent', a.urgent))
         from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
         where a.walkthrough_id = w.id and a.status in ('needs_attention', 'not_met')), '[]'::jsonb));
  end if;

  if not public.overseer__home_ok(w.facility_id) then raise exception 'This home is not assigned to you.' using errcode = '42501'; end if;
  if not public.overseer__portal_open() then
    return jsonb_build_object('ok', false, 'error', 'Submit opens ' || to_char(public.overseer__setting('portal_opens_on')::date, 'FMDay Mon FMDD') || '. Your answers are saved as a draft.');
  end if;
  v_due := public.overseer__thursday(w.walkthrough_date);
  v_repair_owner := public.overseer__repair_owner();
  select f.home_number into v_home from public.facility f where f.id = w.facility_id;

  for r in
    select a.id answer_id, a.status, a.note, a.urgent, a.resident_label, i.label, i.category, i.find_it_first
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
    where a.walkthrough_id = w.id and a.status in ('needs_attention', 'not_met') and a.task_id is null
    order by i.sort, i.code, a.id
  loop
    v_assignee := case when r.category = 'maintenance' then v_repair_owner else w.overseer_id end;
    v_title := case when r.find_it_first and r.category = 'shopping' then 'Find it: ' || r.label else r.label end;
    v_desc := 'Home #' || coalesce(v_home, '?') || ' walkthrough, ' || to_char(w.walkthrough_date, 'Mon DD')
      || case when r.resident_label is not null then E'\nFor: ' || r.resident_label else '' end
      || case when r.note is not null then E'\n' || r.note else '' end
      || case when r.urgent then E'\nMARKED UNSAFE RIGHT NOW.' else '' end;
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('walkthrough_item', v_title, v_desc,
            case when r.category = 'maintenance' then 'The repair is finished. Add a note, and a photo of the finished fix if you can.'
                 else 'The item is resolved. Add a short note when you close it.' end,
            v_due, v_assignee, v_actor, case when r.urgent then 'high' else 'normal' end, 'auto', 'pending', w.facility_id)
    returning id into v_task;
    update public.walkthrough_answer set task_id = v_task where id = r.answer_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'From the weekly walkthrough' || case when v_assignee is null then ' (no owner found)' else '' end);
    if r.category = 'maintenance' then
      insert into public.overseer_repair_state (task_id, answer_id) values (v_task, r.answer_id);
    end if;
    if v_assignee is null then v_warn := true; end if;
    v_n := v_n + 1;
    v_tasks := v_tasks || jsonb_build_object('task_id', v_task, 'label', r.label, 'category', r.category, 'urgent', r.urgent, 'due_date', v_due, 'assigned_to', v_assignee);

    if r.urgent then
      v_urgent := v_urgent + 1;
      -- one alert for the home director and the team leads (visible in their Alert Center)
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at,
        context_key, title, description, source_entity_type, source_entity_id)
      values ('walkthrough_urgent', 'walkthrough', 'critical', 'home_director', array['home_director', 'compliance_manager'], w.facility_id, now(),
        'walkthrough_urgent:' || r.answer_id, 'Urgent at home #' || coalesce(v_home, '?') || ': ' || r.label,
        'Marked unsafe right now during the weekly walkthrough. Open the home page, Today tab.', 'walkthrough_answer', r.answer_id::text)
      on conflict (context_key) where resolved_at is null do nothing;
      -- repairs also alert each Maintenance member who is not already covered by the role alert
      if r.category = 'maintenance' then
        insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, triggered_at,
          context_key, title, description, source_entity_type, source_entity_id)
        select 'walkthrough_urgent', 'walkthrough', 'critical', m.user_id::text, w.facility_id, now(),
          'walkthrough_urgent:' || r.answer_id || ':' || m.user_id, 'Urgent repair at home #' || coalesce(v_home, '?') || ': ' || r.label,
          'Marked unsafe right now during the weekly walkthrough. Open the home page, Today tab.', 'walkthrough_answer', r.answer_id::text
        from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
        where m.active and coalesce(up.is_active, false)
          and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and fa.assigned_role in ('home_director', 'compliance_manager'))
        on conflict (context_key) where resolved_at is null do nothing;
      end if;
      -- one waiting notice per person (a team lead who is also the Primary gets ONE), for the sandboxed sender to pick up
      for rec in
        select up.id from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where fa.assigned_role in ('home_director', 'compliance_manager') and coalesce(up.is_active, false)
        union
        select m.user_id from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
         where r.category = 'maintenance' and m.active and coalesce(up.is_active, false)
      loop
        insert into public.overseer_urgent_outbox (answer_id, facility_id, recipient_user_id, subject, body)
        values (r.answer_id, w.facility_id, rec, 'Urgent at home #' || coalesce(v_home, '?') || ': ' || r.label,
                'A walkthrough item was marked unsafe right now at home #' || coalesce(v_home, '?') || ': ' || r.label || '. Open the CRM, the home page, Today tab.')
        on conflict (answer_id, recipient_user_id) do nothing;
      end loop;
    end if;
  end loop;

  update public.walkthrough set status = 'submitted', submitted_at = now() where id = w.id;
  return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', v_n, 'urgent_alerts', v_urgent,
    'routing_warning', v_warn, 'tasks', v_tasks);
end $$;

-- ── 10. the Today view ──────────────────────────────────────────────────────
create or replace function public.overseer_today(p_facility_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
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
        and (v_lead or f.id in (select public.overseer__my_homes()))), '[]'::jsonb),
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
end $$;

-- ── 11. the Maintenance group ───────────────────────────────────────────────
create or replace function public.maintenance_members_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'members', coalesce((
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')),
      'email', up.email, 'is_primary', m.is_primary, 'active', m.active) order by m.is_primary desc, up.first_name)
    from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id), '[]'::jsonb));
end $$;

create or replace function public.maintenance_member_add(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if not exists (select 1 from public.user_profile where id = p_user_id and coalesce(is_active, false)) then
    return jsonb_build_object('ok', false, 'error', 'That login is not active.');
  end if;
  insert into public.maintenance_group_member (user_id, added_by) values (p_user_id, auth.uid())
  on conflict (user_id) do update set active = true, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_member_set_primary(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if not exists (select 1 from public.maintenance_group_member where user_id = p_user_id and active) then
    return jsonb_build_object('ok', false, 'error', 'Add this person to the Maintenance group first.');
  end if;
  update public.maintenance_group_member set is_primary = false, updated_at = now() where is_primary and user_id <> p_user_id;
  update public.maintenance_group_member set is_primary = true, updated_at = now() where user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_member_remove(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if exists (select 1 from public.maintenance_group_member where user_id = p_user_id and active and is_primary) then
    return jsonb_build_object('ok', false, 'error', 'This person is the Primary. Make someone else the Primary first, then remove them.');
  end if;
  if (select count(*) from public.maintenance_group_member where active and user_id <> p_user_id) < 1 then
    return jsonb_build_object('ok', false, 'error', 'The Maintenance group needs at least one active member.');
  end if;
  update public.maintenance_group_member set active = false, updated_at = now() where user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_repair_list(p_status text default 'open') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed', 'all') then return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.'); end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'facility_id', t.facility_id, 'home_number', f.home_number,
      'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item_label', i.label, 'note', a.note, 'due_date', t.due_date,
      'urgent', a.urgent, 'status', t.status, 'assigned_to', t.assigned_to,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at, 'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end, 'created_at', t.created_at)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    join public.facility f on f.id = t.facility_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    where (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;

create or replace function public.maintenance_mark_on_it(p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.overseer_repair_state;
begin
  if not public.overseer__is_member() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into s from public.overseer_repair_state where task_id = p_task_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if s.on_it_at is null then
    update public.overseer_repair_state set on_it_at = now(), on_it_by = auth.uid() where task_id = p_task_id returning * into s;
    insert into public.task_event (task_id, event, actor_id, detail) values (p_task_id, 'on_it', public.effective_actor_uuid(auth.uid()), 'Marked I''m on it');
  end if;
  return jsonb_build_object('ok', true, 'on_it_at', s.on_it_at);
end $$;

create or replace function public.maintenance_take_over(p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task;
begin
  if not public.overseer__is_member() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  update public.task set assigned_to = auth.uid(), updated_at = now() where id = p_task_id;
  insert into public.task_event (task_id, event, actor_id, detail) values (p_task_id, 'taken_over', public.effective_actor_uuid(auth.uid()), 'A Maintenance member took this over');
  return jsonb_build_object('ok', true, 'assigned_to', auth.uid());
end $$;

create or replace function public.maintenance_close_photo_setting() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_member() or public.overseer__is_leadership()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'setting', coalesce((select photo_on_close from public.task_type_setting where task_type = 'repair'), 'optional'));
end $$;

create or replace function public.maintenance_close(p_task_id uuid, p_note text, p_photo_path text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_setting text;
begin
  if not public.overseer__is_member() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  select photo_on_close into v_setting from public.task_type_setting where task_type = 'repair';
  if coalesce(v_setting, 'optional') = 'required' and p_photo_path is null then
    return jsonb_build_object('ok', false, 'error', 'A photo of the finished fix is required.');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, p_task_id) then
    return jsonb_build_object('ok', false, 'error', 'The photo is not valid.');
  end if;
  update public.task set status = 'approved', review_note = nullif(btrim(p_note), ''), reviewed_at = now(), updated_at = now() where id = p_task_id;
  update public.overseer_repair_state set closed_note = nullif(btrim(p_note), ''), closed_photo_path = p_photo_path where task_id = p_task_id;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'closed', t.status, 'approved', public.effective_actor_uuid(auth.uid()), 'Closed by a Maintenance member');
  return jsonb_build_object('ok', true);
end $$;

-- 24 hours with no "I'm on it": tell the other members and the home director. Idempotent. Not scheduled here.
create or replace function public.overseer_repair_escalation_sweep(p_dry_run boolean default true, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; v_n int := 0; v_home text; v_label text;
begin
  -- current_user inside a SECURITY DEFINER function is the function OWNER, never 'authenticated', so a check on it can never fire.
  -- Use the caller's own login instead: any signed-in login (auth.uid() is not null) must be an administrator. The scheduler and the
  -- service role carry no login, so they pass. This function is also NOT granted to signed-in logins at all (see the grants block).
  if auth.uid() is not null and not public.is_role_admin() then
    raise exception 'Only an administrator can run this.' using errcode = '42501';
  end if;
  for r in
    select s.task_id, s.answer_id, t.assigned_to, t.facility_id, i.label
    from public.overseer_repair_state s join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id join public.walkthrough_item i on i.id = a.item_id
    where s.on_it_at is null and s.escalated_at is null and t.status in ('pending', 'rework') and t.created_at <= p_now - interval '24 hours'
    order by t.created_at
  loop
    v_n := v_n + 1;
    if not p_dry_run then
      select f.home_number into v_home from public.facility f where f.id = r.facility_id;
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at, context_key, title, description, source_entity_type, source_entity_id)
      values ('walkthrough_repair_unacknowledged', 'walkthrough', 'warning', 'home_director', array['home_director'], r.facility_id, p_now,
        'walkthrough_repair_unack:' || r.task_id, 'Repair not acknowledged at home #' || coalesce(v_home, '?') || ': ' || r.label,
        'Nobody has marked I''m on it within 24 hours.', 'task', r.task_id::text)
      on conflict (context_key) where resolved_at is null do nothing;
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, triggered_at, context_key, title, description, source_entity_type, source_entity_id)
      select 'walkthrough_repair_unacknowledged', 'walkthrough', 'warning', m.user_id::text, r.facility_id, p_now,
        'walkthrough_repair_unack:' || r.task_id || ':' || m.user_id, 'Repair not acknowledged at home #' || coalesce(v_home, '?') || ': ' || r.label,
        'The Primary has not marked I''m on it within 24 hours.', 'task', r.task_id::text
      from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
      where m.active and coalesce(up.is_active, false) and m.user_id is distinct from r.assigned_to
      on conflict (context_key) where resolved_at is null do nothing;
      update public.overseer_repair_state set escalated_at = p_now where task_id = r.task_id;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'dry_run', p_dry_run, 'repairs_escalated', v_n);
end $$;

-- ── 12. "find it" that was not found becomes a shopping task; the Home administrator choice stays refused ──
create or replace function public.overseer_find_it_not_found(p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task;
begin
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item' and assigned_to = auth.uid()
     and title like 'Find it: %' for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That task was not found.'); end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That task is already closed.'); end if;
  update public.task set title = 'Buy: ' || substr(t.title, 10), updated_at = now() where id = p_task_id;
  insert into public.task_event (task_id, event, actor_id, detail) values (p_task_id, 'not_found', public.effective_actor_uuid(auth.uid()), 'Not found, so it needs to be bought');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.overseer_route_repair_to_home_admin(p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not (public.overseer__is_member() or public.overseer__is_leadership()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if coalesce(public.overseer__setting('route_to_home_admin_enabled'), 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'Routing a repair to the home administrator is not turned on.');
  end if;
  return jsonb_build_object('ok', false, 'error', 'Routing to the home administrator is not built yet.');
end $$;

-- ── 13. task guard: walkthrough tasks are created by the walkthrough only, and are view-only for everyone else ──
create or replace function public.task_walkthrough_item_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'walkthrough_item' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'walkthrough_item' then return old; end if;
  else
    if old.task_type is distinct from 'walkthrough_item' and new.task_type is distinct from 'walkthrough_item' then return new; end if;
  end if;
  -- the walkthrough functions run as the owner; so do the scheduled jobs and service role
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.facility_id is distinct from old.facility_id
     or new.due_date is distinct from old.due_date or new.assigned_to is distinct from old.assigned_to
     or new.reviewer_id is distinct from old.reviewer_id or new.title is distinct from old.title
     or new.source_entity_id is distinct from old.source_entity_id or new.priority is distinct from old.priority then
    raise exception 'The owner, due date and details of a walkthrough task cannot be changed here.' using errcode = '42501';
  end if;
  if auth.uid() is distinct from old.assigned_to then
    raise exception 'You can see this task but not change it.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_task_walkthrough_item_guard on public.task;
create trigger trg_task_walkthrough_item_guard
  before insert or update or delete on public.task
  for each row execute function public.task_walkthrough_item_guard();

-- ── 14. the private photo bucket ────────────────────────────────────────────
create or replace function public.overseer_can_upload_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$' then return false; end if;
  return exists (select 1 from public.walkthrough w where w.id = v_id and w.overseer_id = auth.uid() and w.status = 'draft')
      or (public.overseer__is_member() and exists (select 1 from public.overseer_repair_state s where s.task_id = v_id));
end $$;

create or replace function public.overseer_can_read_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  return exists (select 1 from public.walkthrough w where w.id = v_id and (
            w.overseer_id = auth.uid()
            or (not w.is_practice and public.overseer__is_leadership())
            or (not w.is_practice and public.overseer__is_member() and exists (
                  select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
                  where a.walkthrough_id = w.id and i.category = 'maintenance'))))
      or ((public.overseer__is_member() or public.overseer__is_leadership())
          and exists (select 1 from public.overseer_repair_state s where s.task_id = v_id));
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('walkthrough-photos', 'walkthrough-photos', false, 1048576, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "walkthrough_photos_select" on storage.objects;
create policy "walkthrough_photos_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'walkthrough-photos' and public.overseer_can_read_photo(name));

drop policy if exists "walkthrough_photos_insert" on storage.objects;
create policy "walkthrough_photos_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'walkthrough-photos' and public.overseer_can_upload_photo(name));

-- ── 15. grants: nothing for PUBLIC or anon; clients get only the functions they call ──
do $grants$
declare
  r record;
  v_client text[] := array[
    'overseer_portal_my_access', 'overseer_portal_set_setting', 'overseer_practice_access_set', 'walkthrough_items_list',
    'walkthrough_start', 'walkthrough_stamp_arrival', 'walkthrough_stamp_departure', 'walkthrough_save_answers',
    'walkthrough_get', 'walkthrough_list_for_home', 'walkthrough_submit', 'overseer_today', 'maintenance_members_list',
    'maintenance_member_add', 'maintenance_member_set_primary', 'maintenance_member_remove', 'maintenance_repair_list',
    'maintenance_mark_on_it', 'maintenance_take_over', 'maintenance_close_photo_setting', 'maintenance_close',
    'overseer_find_it_not_found', 'overseer_route_repair_to_home_admin', 'overseer_can_upload_photo', 'overseer_can_read_photo'];
  v_internal text[] := array[
    'overseer_repair_escalation_sweep',
    'overseer__role', 'overseer__is_leadership', 'overseer__is_overseer', 'overseer__is_member', 'overseer__setting',
    'overseer__today', 'overseer__portal_open', 'overseer__week_start', 'overseer__thursday', 'overseer__my_homes',
    'overseer__home_ok', 'overseer__practice_ok', 'overseer__photo_ok', 'overseer__repair_owner', 'overseer__wt_json',
    'task_walkthrough_item_guard'];
begin
  for r in select p.oid::regprocedure::text as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = any(v_client || v_internal)
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    if r.proname = any(v_client) then
      execute format('grant execute on function %s to authenticated', r.sig);
    else
      execute format('revoke all on function %s from authenticated', r.sig);
    end if;
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $grants$;

notify pgrst, 'reload schema';
