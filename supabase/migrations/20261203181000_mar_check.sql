-- Overseer portal, Slice 2, stream S7: MAR check (database).
--
-- WHAT IT IS: once a week the overseer goes through every active resident of a home, taps Yes / Needs attention / No for each resident, and
-- for a resident who is not Yes ticks WHICH of the 11 checks is the problem. Paper is still the MAR record. This check does not read or write
-- any medication table, and it does not feed the Staff 4 scorecard.
--
-- ADDS: tables mar_check_item (the 11 checks), mar_check, mar_check_resident (the roster snapshot, one row per resident), mar_check_issue
--       (one row per ticked problem); functions mar_check_items_list, mar_check_start, mar_check_save, mar_check_submit, mar_check_get,
--       mar_check_home_residents; internal helpers (no client grant); a NEW task guard function and trigger for task type 'mar_check_item'.
-- DOES NOT TOUCH: any Slice 1 function, table or trigger (task_walkthrough_item_guard and its trigger are as they were).
-- NEEDS FIRST (earlier in the apply order): the Slice 1 portal objects, and the overseer_rule table with the rules
--   rhythm.mar_check (window_start_weekday) and mar_check_first_week.
--
-- WHO CAN DO WHAT (real roles, checked by the real auth.uid()):
--   start / save / submit : an Administrator Overseer, on a home assigned to her (or her own Practice check). Anyone else: 42501.
--   get                    : the overseer who owns the check; leadership may read any REAL-home check (read only, never write).
--   items list             : overseers and leadership.
--   Tables: row security ON, no policy, no privilege for anon, PUBLIC or signed-in logins. Only these functions reach them.
--
-- WINDOW (accepted addendum M2): start or save from the rhythm.mar_check window_start_weekday through the end of that week
--   (Sunday). Outside it: code window_closed. A week_start earlier than the rule mar_check_first_week: window_closed.
--   A week_start that is not a Monday: wrong_week.
--   PRACTICE IS EXEMPT from the window and from mar_check_first_week (owner decision): a Practice check can be started and saved
--   at any time, before the first allowed week included. It still needs a Monday week_start (wrong_week). A real home is gated as above.
-- ROSTER (owner decision 2026-12-03): the residents come from the CRM (active resident, active assignment in THIS home), copied into
--   mar_check_resident when the check starts and topped up on every start, save and submit. A resident who moves in is added and then needs an
--   answer. A resident who leaves is marked left_at and is no longer required; if the resident was already answered, the answer and its tasks stay.
--   After submit the check is final. Practice uses three fixed sample residents. The resident name is a copy taken by the database.
-- ANSWERS: a resident is met (Yes), needs_attention or not_met (No). A flagged resident must carry at least one problem (checked at submit, so a
--   draft can be saved first); a Yes resident carries none. The resident's stored answer is the WORST result: an urgent supply problem forces not_met.
-- PROBLEMS (mar_check_issue): checks 1 to 4 and 6 to 11 are ticked, one issue each, no medication. Check 5 'Days of supply left' is typed per
--   medication: a whole number of days, one issue per medication. 15 or more days is not a problem and is refused as one.
-- DAYS LIMITS live in ONE function, overseer__mc_days_limits(): 15 or more = met; 8 to 14 = needs_attention; 7 or fewer = not_met AND urgent.
--   To move a limit, edit that one function (and DAYS_MET_AT / DAYS_URGENT_MAX in marCheckLogic.js).
-- TASKS (addendum M1, changed by the owner 2026-12-03): mar_check_submit makes ONE task of type 'mar_check_item' per issue, assigned to the
--   overseer, due the SAME DAY the check is submitted (overseer__today(), Pacific; the contract said overseer__thursday(week_start)), source
--   'auto', priority high when urgent. Practice makes none. A second submit makes none. The task TITLE names only the check; the DESCRIPTION
--   names the resident (and the medication, for supply). task-reminder-sweep builds its emails from the title and acceptance criteria only.
-- ALERT: an urgent supply problem writes ONE critical system_alert per check for the home director and team leads: counts and the home only,
--   no resident or medication name. No outbox row, no email.
-- PROOF: supabase/tests/mar_check/ (rolled back). ROLLBACK: supabase/rollbacks/ (file named for this migration's stamp).

-- ── 1. tables ───────────────────────────────────────────────────────────────
create table if not exists public.mar_check_item (
  code text primary key,
  sort integer not null,
  question_text text not null,
  answer_kind text not null default 'choice' check (answer_kind in ('choice', 'days')),
  active boolean not null default true
);

create table if not exists public.mar_check (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid references public.facility(id),
  is_practice boolean not null default false,
  overseer_id uuid not null,
  client_key uuid not null,
  week_start date not null,
  due_date date,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'cancelled')),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mar_check_week_monday_ck check (extract(isodow from week_start) = 1),
  constraint mar_check_practice_ck check ((is_practice and facility_id is null) or (not is_practice and facility_id is not null)),
  unique (overseer_id, client_key)
);
create unique index if not exists mar_check_one_per_home_week
  on public.mar_check (overseer_id, facility_id, week_start) where not is_practice and status <> 'cancelled';

-- The roster snapshot: one row per resident of the home for this check. resident_name is a copy taken by the database (never typed by the browser).
-- status is the resident's own answer (NULL until answered); left_at is set when the resident is no longer active in this home.
create table if not exists public.mar_check_resident (
  id uuid primary key default gen_random_uuid(),
  mar_check_id uuid not null references public.mar_check(id) on delete cascade,
  resident_id uuid not null,
  resident_name text not null,
  status text check (status in ('met', 'needs_attention', 'not_met')),
  note text,
  left_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mar_check_resident_name_ck check (char_length(btrim(resident_name)) >= 1),
  constraint mar_check_resident_note_ck check (char_length(coalesce(note, '')) <= 2000),
  unique (mar_check_id, resident_id)
);

-- One row per ticked problem. Check 5 carries a medication and its days left; every other check carries neither.
create table if not exists public.mar_check_issue (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  mar_check_id uuid not null,
  resident_id uuid not null,
  item_code text not null references public.mar_check_item(code),
  medication_name text,
  days_left integer,
  note text,
  status text not null check (status in ('needs_attention', 'not_met')),
  urgent boolean not null default false,
  task_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mar_check_issue_resident_fk foreign key (mar_check_id, resident_id)
    references public.mar_check_resident (mar_check_id, resident_id) on delete cascade,
  constraint mar_check_issue_med_ck check (medication_name is null or char_length(btrim(medication_name)) between 1 and 100),
  constraint mar_check_issue_note_ck check (char_length(coalesce(note, '')) <= 300),
  constraint mar_check_issue_days_ck check (days_left is null or days_left between 0 and 3650),
  constraint mar_check_issue_urgent_ck check (not urgent or status = 'not_met')
);
create unique index if not exists mar_check_issue_no_duplicate
  on public.mar_check_issue (mar_check_id, resident_id, item_code, coalesce(lower(btrim(medication_name)), ''));

-- A 15 to 21 day supply is NOT a problem: it is a notice ("will run low before next week's check"). It lives in its own table, so no issue count,
-- no home ranking and no scorecard can include it. The overseer may ask to "Order it now": that makes one task due the Thursday of the check week.
create table if not exists public.mar_check_notice (
  id uuid primary key default gen_random_uuid(),
  mar_check_id uuid not null,
  resident_id uuid not null,
  medication_name text not null,
  days_left integer not null,
  order_requested boolean not null default false,
  task_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mar_check_notice_resident_fk foreign key (mar_check_id, resident_id)
    references public.mar_check_resident (mar_check_id, resident_id) on delete cascade,
  constraint mar_check_notice_med_ck check (char_length(btrim(medication_name)) between 1 and 100),
  constraint mar_check_notice_days_ck check (days_left between 0 and 3650)
);
create unique index if not exists mar_check_notice_no_duplicate
  on public.mar_check_notice (mar_check_id, resident_id, lower(btrim(medication_name)));
alter table public.mar_check_notice enable row level security;
revoke all on public.mar_check_notice from public, anon, authenticated;

-- Lock every new table: row security ON, no policy, nothing for anon / PUBLIC / signed-in logins. Only the functions below reach them.
alter table public.mar_check_item enable row level security;
revoke all on public.mar_check_item from public, anon, authenticated;
alter table public.mar_check enable row level security;
revoke all on public.mar_check from public, anon, authenticated;
alter table public.mar_check_resident enable row level security;
revoke all on public.mar_check_resident from public, anon, authenticated;
alter table public.mar_check_issue enable row level security;
revoke all on public.mar_check_issue from public, anon, authenticated;

-- ── 2. the 11 checks (the owner's wording, stored exactly as written) ──────
insert into public.mar_check_item (code, sort, question_text, answer_kind) values
  ('MAR1', 1, 'What is on site matches the medication list', 'choice'),
  ('MAR2', 2, 'The quantity left matches the dosage that should remain', 'choice'),
  ('MAR3', 3, 'Nothing is expired', 'choice'),
  ('MAR4', 4, 'Old prescriptions are disposed of', 'choice'),
  ('MAR5', 5, 'Days of supply left', 'days'),
  ('MAR6', 6, 'MAR is signed and live', 'choice'),
  ('MAR7', 7, 'PRN log is filled out completely', 'choice'),
  ('MAR8', 8, 'Refrigerated meds are locked properly', 'choice'),
  ('MAR9', 9, 'Medication list is updated, including OTC', 'choice'),
  ('MAR10', 10, 'Equipment orders are on file (bed, wheelchair, walker, etc.)', 'choice'),
  ('MAR11', 11, 'Centrally stored record (LIC 622) is filled out correctly, with start dates', 'choice')
on conflict (code) do nothing;

-- ── 3. internal helpers (no grant to any client role) ───────────────────────
-- Returns NULL when the week is open for this check, else the refusal as jsonb {ok:false, code, error}.
-- p_practice = true: only the Monday rule applies (Practice is exempt from the window and the first-week rule).
create or replace function public.overseer__mar_check_gate(p_week date, p_practice boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_wsw integer; v_first date; v_today date := public.overseer__today(); v_open date;
begin
  if p_week is null or extract(isodow from p_week) <> 1 then
    return jsonb_build_object('ok', false, 'code', 'wrong_week', 'error', 'The week must start on a Monday.');
  end if;
  if p_practice then return null; end if;
  select nullif(r.value ->> 'window_start_weekday', '')::integer into v_wsw from public.overseer_rule r where r.key = 'rhythm.mar_check';
  v_wsw := coalesce(v_wsw, 2);
  if v_wsw not between 1 and 7 then v_wsw := 2; end if;
  select nullif(r.value #>> '{}', '')::date into v_first from public.overseer_rule r where r.key = 'mar_check_first_week';
  if v_first is null then
    return jsonb_build_object('ok', false, 'code', 'window_closed', 'error', 'The MAR check has not started yet.');
  end if;
  if p_week < v_first then
    return jsonb_build_object('ok', false, 'code', 'window_closed',
      'error', 'The MAR check starts the week of ' || to_char(v_first, 'FMMon FMDD') || '.');
  end if;
  v_open := p_week + (v_wsw - 1);
  if v_today < v_open then
    return jsonb_build_object('ok', false, 'code', 'window_closed',
      'error', 'This week''s MAR check opens on ' || to_char(v_open, 'FMDay, FMMon FMDD') || '.');
  end if;
  if v_today > p_week + 6 then
    return jsonb_build_object('ok', false, 'code', 'window_closed', 'error', 'The window for this week''s MAR check has closed.');
  end if;
  return null;
end $$;

-- Reads the 'days' value of one answer entry. Returns NULL for anything that is not a whole number from 0 to 3650:
-- blank, null, text with letters or a decimal point, a negative, a boolean, a list. A JSON number or a string of digits is accepted.
create or replace function public.overseer__mc_parse_days(a jsonb) returns integer
language plpgsql immutable set search_path = public as $$
declare v jsonb := a -> 'days'; t text;
begin
  if v is null or jsonb_typeof(v) not in ('number', 'string') then return null; end if;
  t := btrim(v #>> '{}');
  if t !~ '^[0-9]{1,4}$' then return null; end if;
  if t::integer > 3650 then return null; end if;
  return t::integer;
end $$;

-- THE ONE PLACE the days-of-supply limits live: met_at or more = met; above urgent_max = needs_attention; urgent_max or fewer = not_met AND urgent.
create or replace function public.overseer__mc_days_limits(out met_at integer, out urgent_max integer) returns record
language sql immutable set search_path = public as $$ select 15, 7 $$;

create or replace function public.overseer__mc_days_status(p_days integer) returns text
language sql immutable set search_path = public as $$
  select case when p_days >= l.met_at then 'met' when p_days > l.urgent_max then 'needs_attention' else 'not_met' end
  from public.overseer__mc_days_limits() l
$$;

create or replace function public.overseer__mc_days_urgent(p_days integer) returns boolean
language sql immutable set search_path = public as $$
  select p_days <= l.urgent_max from public.overseer__mc_days_limits() l
$$;

-- Three fixed sample residents for Practice (a Practice home has no real residents).
create or replace function public.overseer__mc_practice_residents() returns table (id uuid, name text)
language sql immutable set search_path = public as $$
  select * from (values
    ('00000000-0000-4000-8000-0000000000a1'::uuid, 'Sample Resident One'),
    ('00000000-0000-4000-8000-0000000000a2'::uuid, 'Sample Resident Two'),
    ('00000000-0000-4000-8000-0000000000a3'::uuid, 'Sample Resident Three')) v(id, name)
$$;

-- The CRM roster of one home: active, not deleted, with an active assignment (assignment -> bed -> room) in that home.
create or replace function public.overseer__mc_home_roster(p_facility uuid) returns table (id uuid, name text)
language sql stable security definer set search_path = public as $$
  select r.id, coalesce(nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), ''), 'Unnamed resident')
  from public.resident r
  where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
    and exists (select 1 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
                 where a.resident_id = r.id and a.status = 'active' and rm.facility_id = p_facility)
$$;

-- Keeps the roster snapshot of a DRAFT check in step with the CRM: adds arrivals, marks leavers, un-marks a returner. Practice: the three samples.
create or replace function public.overseer__mc_sync_roster(c public.mar_check) returns void
language plpgsql security definer set search_path = public as $$
begin
  if c.status <> 'draft' then return; end if;
  if c.is_practice then
    insert into public.mar_check_resident (mar_check_id, resident_id, resident_name)
      select c.id, s.id, s.name from public.overseer__mc_practice_residents() s
      on conflict (mar_check_id, resident_id) do nothing;
    return;
  end if;
  insert into public.mar_check_resident (mar_check_id, resident_id, resident_name)
    select c.id, h.id, h.name from public.overseer__mc_home_roster(c.facility_id) h
    on conflict (mar_check_id, resident_id) do update set left_at = null, updated_at = now()
      where public.mar_check_resident.left_at is not null;
  update public.mar_check_resident m set left_at = now(), updated_at = now()
   where m.mar_check_id = c.id and m.left_at is null
     and not exists (select 1 from public.overseer__mc_home_roster(c.facility_id) h where h.id = m.resident_id);
end $$;

create or replace function public.overseer__mc_json(c public.mar_check) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'status', c.status, 'facility_id', c.facility_id, 'is_practice', c.is_practice,
    'week_start', c.week_start, 'due_date', c.due_date, 'submitted_at', c.submitted_at)
$$;

-- Hospital hold: the rule the CRM already uses (v_active_resident_holds, Occupancy, ResidentSnapshot): an event with status 'active', any reason.
create or replace function public.overseer__mc_on_hold(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.resident_hold_event h where h.resident_id = p_resident and h.status = 'active')
$$;

-- The largest supply that still shows the notice (22 or more days: nothing). The one named place; the notice starts where a problem ends (met_at).
create or replace function public.overseer__mc_notice_max() returns integer
language sql immutable set search_path = public as $$ select 21 $$;

-- "Order it now" is due the Thursday of the check week, or today when the check is done after that Thursday (a Friday check): never a date already past.
create or replace function public.overseer__mc_order_due(p_week_start date, p_today date) returns date
language sql stable security definer set search_path = public as $$
  select greatest(public.overseer__thursday(p_week_start), p_today)
$$;

-- The two checks that do not apply to a resident on hold (MAR is signed and live; PRN log).
create or replace function public.overseer__mc_hold_na_codes() returns text[]
language sql immutable set search_path = public as $$ select array['MAR6', 'MAR7'] $$;

create or replace function public.overseer__mc_residents_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('resident_id', m.resident_id, 'resident_name', m.resident_name, 'status', m.status,
    'note', m.note, 'left', m.left_at is not null,
    'on_hold', (m.left_at is null and public.overseer__mc_on_hold(m.resident_id)),
    'na_codes', case when m.left_at is null and public.overseer__mc_on_hold(m.resident_id) then to_jsonb(public.overseer__mc_hold_na_codes()) else '[]'::jsonb end,
    'notices', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'medication_name', n.medication_name, 'days', n.days_left,
              'order_now', n.order_requested, 'task_id', n.task_id) order by n.days_left, lower(n.medication_name))
            from public.mar_check_notice n where n.mar_check_id = m.mar_check_id and n.resident_id = m.resident_id), '[]'::jsonb),
    'issues', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'item_code', i.item_code, 'medication_name', i.medication_name,
              'days', i.days_left, 'note', i.note, 'status', i.status, 'urgent', i.urgent, 'task_id', i.task_id) order by t.sort, i.seq)
            from public.mar_check_issue i join public.mar_check_item t on t.code = i.item_code
            where i.mar_check_id = m.mar_check_id and i.resident_id = m.resident_id), '[]'::jsonb))
    order by m.resident_name, m.resident_id), '[]'::jsonb)
  from public.mar_check_resident m where m.mar_check_id = p_id
$$;

-- ── 4. the five functions ───────────────────────────────────────────────────
create or replace function public.mar_check_items_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_overseer() or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('code', i.code, 'sort', i.sort, 'question_text', i.question_text, 'answer_kind', i.answer_kind) order by i.sort, i.code)
    from public.mar_check_item i where i.active), '[]'::jsonb));
end $$;

create or replace function public.mar_check_start(p_facility_id uuid, p_week_start date, p_client_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); c public.mar_check; v_gate jsonb;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_client_key is null or p_week_start is null then
    raise exception 'A week and a request key are required.' using errcode = '22023';
  end if;
  if p_facility_id is null then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not public.overseer__home_ok(p_facility_id) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  v_gate := public.overseer__mar_check_gate(p_week_start, p_facility_id is null);
  if v_gate is not null then return v_gate; end if;

  select * into c from public.mar_check
    where overseer_id = v_uid and client_key = p_client_key and facility_id is not distinct from p_facility_id and week_start = p_week_start;
  if not found and p_facility_id is not null then
    select * into c from public.mar_check
      where overseer_id = v_uid and facility_id = p_facility_id and week_start = p_week_start and status <> 'cancelled';
  end if;
  if found then
    perform public.overseer__mc_sync_roster(c);
    return jsonb_build_object('ok', true, 'mar_check', public.overseer__mc_json(c), 'residents', public.overseer__mc_residents_json(c.id));
  end if;

  insert into public.mar_check (facility_id, is_practice, overseer_id, client_key, week_start, due_date)
  values (p_facility_id, p_facility_id is null, v_uid, p_client_key, p_week_start, public.overseer__thursday(p_week_start))
  on conflict do nothing
  returning * into c;
  if c.id is null then
    select * into c from public.mar_check
      where overseer_id = v_uid and client_key = p_client_key and facility_id is not distinct from p_facility_id and week_start = p_week_start;
    if not found and p_facility_id is not null then
      select * into c from public.mar_check
        where overseer_id = v_uid and facility_id = p_facility_id and week_start = p_week_start and status <> 'cancelled';
    end if;
    if c.id is null then raise exception 'That request key was already used for a different MAR check.' using errcode = '22023'; end if;
  end if;
  perform public.overseer__mc_sync_roster(c);
  return jsonb_build_object('ok', true, 'mar_check', public.overseer__mc_json(c), 'residents', public.overseer__mc_residents_json(c.id));
end $$;

-- p_answers = [{resident_id, status, note, issues:[{item_code, medication_name, days, note}]}]. Every entry and problem is checked BEFORE anything
-- is written, so a refusal saves nothing. An 'issues' list REPLACES that resident's problems; a Yes resident carries none. Check 5 is typed per
-- medication (a whole number of days, 14 or fewer); every other check is ticked (no medication). The resident's stored answer is the worst result.
create or replace function public.mar_check_save(p_mar_check_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.mar_check; a jsonb; w jsonb; v_gate jsonb; v_res uuid; v_tmp text; v_status text; v_stored text; v_note text; v_n int := 0;
  v_code text; v_kind text; v_med text; v_days integer; v_seen text[]; v_key text; v_met_at integer; v_urgent boolean; v_has boolean;
  v_days_err constant text := 'Enter a whole number of days, 0 or more.'; v_nmax integer := public.overseer__mc_notice_max();
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into c from public.mar_check where id = p_mar_check_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if c.status = 'submitted' then
    return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This MAR check is already submitted.');
  end if;
  if c.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This MAR check was cancelled.');
  end if;
  if c.is_practice then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not public.overseer__home_ok(c.facility_id) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  v_gate := public.overseer__mar_check_gate(c.week_start, c.is_practice);
  if v_gate is not null then return v_gate; end if;
  if jsonb_typeof(p_answers) is distinct from 'array' then
    raise exception 'Answers must be a list.' using errcode = '22023';
  end if;
  perform public.overseer__mc_sync_roster(c);
  select l.met_at into v_met_at from public.overseer__mc_days_limits() l;

  -- pass 1: check everything, write nothing
  for a in select * from jsonb_array_elements(p_answers) loop
    if jsonb_typeof(a) is distinct from 'object' then
      return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'An answer is not readable.');
    end if;
    v_tmp := a ->> 'resident_id';
    if v_tmp is null or v_tmp !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Choose a resident from the list.');
    end if;
    v_res := v_tmp::uuid;
    if not exists (select 1 from public.mar_check_resident m where m.mar_check_id = c.id and m.resident_id = v_res and m.left_at is null) then
      return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That resident is not in this home.');
    end if;
    v_status := a ->> 'status';
    if v_status is null or v_status not in ('met', 'needs_attention', 'not_met') then
      return jsonb_build_object('ok', false, 'code', 'status_not_allowed', 'error', 'Pick Yes, Needs attention or No.');
    end if;
    if char_length(coalesce(nullif(btrim(coalesce(a ->> 'note', '')), ''), '')) > 2000 then
      return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A note can be at most 2000 characters.');
    end if;
    if a ? 'issues' then
      if jsonb_typeof(a -> 'issues') is distinct from 'array' or jsonb_array_length(a -> 'issues') > 40 then
        return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Problems must be a list of at most 40.');
      end if;
      if v_status = 'met' and jsonb_array_length(a -> 'issues') > 0 then
        return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A Yes answer has no problems.');
      end if;
      v_seen := '{}';
      for w in select * from jsonb_array_elements(a -> 'issues') loop
        if jsonb_typeof(w) is distinct from 'object' then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A problem is not readable.');
        end if;
        v_code := w ->> 'item_code';
        v_kind := (select i.answer_kind from public.mar_check_item i where i.code = v_code and i.active);
        if v_kind is null then
          return jsonb_build_object('ok', false, 'code', 'unknown_item', 'error', 'A problem points at a check that does not exist.');
        end if;
        if v_code = any (public.overseer__mc_hold_na_codes()) and public.overseer__mc_on_hold(v_res) then
          return jsonb_build_object('ok', false, 'code', 'not_applicable', 'error', 'That check does not apply while the resident is on hospital hold.');
        end if;
        if char_length(coalesce(w ->> 'note', '')) > 300 then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A note on a problem can be at most 300 characters.');
        end if;
        if v_kind = 'days' then
          v_med := btrim(coalesce(w ->> 'medication_name', ''));
          if char_length(v_med) not between 1 and 100 then
            return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Type the medication (1 to 100 characters).');
          end if;
          v_days := public.overseer__mc_parse_days(w);
          if v_days is null then
            return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', v_days_err);
          end if;
          if v_days >= v_met_at then
            return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', v_met_at || ' or more days of supply is fine and is not a problem.');
          end if;
          v_key := v_code || '|' || lower(v_med);
        else
          if nullif(btrim(coalesce(w ->> 'medication_name', '')), '') is not null then
            return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Only the days of supply check names a medication.');
          end if;
          v_key := v_code;
        end if;
        if v_key = any (v_seen) then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The same problem is listed twice for one resident.');
        end if;
        v_seen := v_seen || v_key;
      end loop;
    end if;
    if a ? 'notices' then
      if jsonb_typeof(a -> 'notices') is distinct from 'array' or jsonb_array_length(a -> 'notices') > 40 then
        return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Notices must be a list of at most 40.');
      end if;
      v_seen := '{}';
      for w in select * from jsonb_array_elements(a -> 'notices') loop
        if jsonb_typeof(w) is distinct from 'object' then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A notice is not readable.');
        end if;
        v_med := btrim(coalesce(w ->> 'medication_name', ''));
        if char_length(v_med) not between 1 and 100 then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Type the medication (1 to 100 characters).');
        end if;
        v_days := public.overseer__mc_parse_days(w);
        if v_days is null then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', v_days_err);
        end if;
        if v_days < v_met_at or v_days > v_nmax then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A notice is for ' || v_met_at || ' to ' || v_nmax || ' days of supply.');
        end if;
        if w ? 'order_now' and jsonb_typeof(w -> 'order_now') not in ('boolean', 'null') then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Order it now is yes or no.');
        end if;
        if lower(v_med) = any (v_seen) then
          return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The same medication is listed twice for one resident.');
        end if;
        v_seen := v_seen || lower(v_med);
      end loop;
    end if;
  end loop;

  -- pass 2: write
  for a in select * from jsonb_array_elements(p_answers) loop
    v_res := (a ->> 'resident_id')::uuid;
    v_status := a ->> 'status';
    v_note := nullif(btrim(coalesce(a ->> 'note', '')), '');
    v_has := a ? 'issues';
    if v_has then
      select exists (select 1 from jsonb_array_elements(a -> 'issues') e(w) join public.mar_check_item t on t.code = e.w ->> 'item_code'
                      where t.answer_kind = 'days' and public.overseer__mc_days_urgent(public.overseer__mc_parse_days(e.w))) into v_urgent;
    else
      select exists (select 1 from public.mar_check_issue x where x.mar_check_id = c.id and x.resident_id = v_res and x.urgent) into v_urgent;
    end if;
    v_stored := case when v_status <> 'met' and v_urgent then 'not_met' else v_status end;
    update public.mar_check_resident set status = v_stored, note = v_note, updated_at = now() where mar_check_id = c.id and resident_id = v_res;
    if v_stored = 'met' then
      delete from public.mar_check_issue where mar_check_id = c.id and resident_id = v_res;
    elsif v_has then
      delete from public.mar_check_issue where mar_check_id = c.id and resident_id = v_res;
      for w in select * from jsonb_array_elements(a -> 'issues') loop
        v_code := w ->> 'item_code';
        v_kind := (select i.answer_kind from public.mar_check_item i where i.code = v_code);
        if v_kind = 'days' then
          v_days := public.overseer__mc_parse_days(w);
          insert into public.mar_check_issue (mar_check_id, resident_id, item_code, medication_name, days_left, note, status, urgent)
          values (c.id, v_res, v_code, btrim(w ->> 'medication_name'), v_days, nullif(btrim(coalesce(w ->> 'note', '')), ''),
                  public.overseer__mc_days_status(v_days), public.overseer__mc_days_urgent(v_days));
        else
          insert into public.mar_check_issue (mar_check_id, resident_id, item_code, note, status, urgent)
          values (c.id, v_res, v_code, nullif(btrim(coalesce(w ->> 'note', '')), ''), v_stored, false);
        end if;
      end loop;
    else
      update public.mar_check_issue x set status = v_stored, updated_at = now()
       where x.mar_check_id = c.id and x.resident_id = v_res
         and x.item_code in (select t.code from public.mar_check_item t where t.answer_kind = 'choice');
    end if;
    if a ? 'notices' then
      delete from public.mar_check_notice where mar_check_id = c.id and resident_id = v_res;
      insert into public.mar_check_notice (mar_check_id, resident_id, medication_name, days_left, order_requested)
        select c.id, v_res, btrim(e.w ->> 'medication_name'), public.overseer__mc_parse_days(e.w), coalesce((e.w ->> 'order_now')::boolean, false)
        from jsonb_array_elements(a -> 'notices') e(w);
    end if;
    v_n := v_n + 1;
  end loop;
  update public.mar_check set updated_at = now() where id = c.id;
  return jsonb_build_object('ok', true, 'saved', v_n);
end $$;

create or replace function public.mar_check_submit(p_mar_check_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.mar_check; r record; v_missing uuid[]; v_noissue uuid[]; v_home text; v_due date; v_task uuid; v_n int := 0; v_tasks jsonb := '[]'::jsonb;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); v_desc text; v_urgent int := 0; v_max integer; v_orders int := 0; v_order_tasks jsonb := '[]'::jsonb;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into c from public.mar_check where id = p_mar_check_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if c.status = 'submitted' then
    return jsonb_build_object('ok', true, 'already_submitted', true, 'tasks_created', 0, 'urgent_alerts', 0, 'urgent_issues', 0,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('task_id', i.task_id, 'item_code', i.item_code, 'resident_id', i.resident_id) order by i.seq)
                         from public.mar_check_issue i where i.mar_check_id = c.id and i.task_id is not null), '[]'::jsonb));
  end if;
  if c.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This MAR check was cancelled.');
  end if;
  if c.is_practice then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not public.overseer__home_ok(c.facility_id) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;

  perform public.overseer__mc_sync_roster(c);
  -- a resident on hospital hold: the two checks that do not apply carry no problem, and an unanswered hold resident defaults to Yes (no tap needed)
  delete from public.mar_check_issue i using public.mar_check_resident m
   where i.mar_check_id = c.id and m.mar_check_id = c.id and m.resident_id = i.resident_id and m.left_at is null
     and i.item_code = any (public.overseer__mc_hold_na_codes()) and public.overseer__mc_on_hold(m.resident_id);
  update public.mar_check_resident m set status = 'met', updated_at = now()
   where m.mar_check_id = c.id and m.left_at is null and m.status is null and public.overseer__mc_on_hold(m.resident_id);
  -- every resident still in the home needs an answer
  select coalesce(array_agg(m.resident_id order by m.resident_name, m.resident_id), '{}') into v_missing
    from public.mar_check_resident m where m.mar_check_id = c.id and m.left_at is null and m.status is null;
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'code', 'answer_missing', 'missing_residents', to_jsonb(v_missing), 'missing_issues', '[]'::jsonb,
      'error', 'Answer every resident before you submit.');
  end if;
  -- every Needs attention or No resident needs at least one problem, so no task is blank
  select coalesce(array_agg(m.resident_id order by m.resident_name, m.resident_id), '{}') into v_noissue
    from public.mar_check_resident m
    where m.mar_check_id = c.id and m.left_at is null and m.status in ('needs_attention', 'not_met')
      and not exists (select 1 from public.mar_check_issue i where i.mar_check_id = c.id and i.resident_id = m.resident_id);
  if cardinality(v_noissue) > 0 then
    return jsonb_build_object('ok', false, 'code', 'answer_missing', 'missing_residents', '[]'::jsonb, 'missing_issues', to_jsonb(v_noissue),
      'error', 'Tick at least one problem for each resident marked Needs attention or No.');
  end if;

  if c.is_practice then
    update public.mar_check set status = 'submitted', submitted_at = now(), updated_at = now() where id = c.id;
    return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', 0, 'urgent_alerts', 0, 'urgent_issues', 0, 'practice', true,
      'order_tasks_created', 0, 'order_tasks', '[]'::jsonb,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('item_code', i.item_code, 'question_text', t.question_text, 'urgent', i.urgent) order by m.resident_name, t.sort, i.seq)
                         from public.mar_check_issue i join public.mar_check_item t on t.code = i.item_code
                         join public.mar_check_resident m on m.mar_check_id = i.mar_check_id and m.resident_id = i.resident_id
                         where i.mar_check_id = c.id), '[]'::jsonb));
  end if;

  v_due := public.overseer__today();  -- same day the check is done (Pacific), not the Thursday
  select f.home_number into v_home from public.facility f where f.id = c.facility_id;
  select l.urgent_max into v_max from public.overseer__mc_days_limits() l;
  for r in
    select i.id issue_id, i.resident_id, i.item_code, i.status, i.urgent, i.days_left, i.note, i.medication_name, m.resident_name, m.note res_note,
           t.question_text, t.answer_kind
    from public.mar_check_issue i
    join public.mar_check_resident m on m.mar_check_id = i.mar_check_id and m.resident_id = i.resident_id
    join public.mar_check_item t on t.code = i.item_code
    where i.mar_check_id = c.id and i.task_id is null and m.status in ('needs_attention', 'not_met')
    order by m.resident_name, m.resident_id, t.sort, i.seq
  loop
    -- the NAMES go in the description only: task-reminder-sweep builds its emails from the title and the acceptance criteria
    v_desc := 'Category: Medications' || E'\nHome #' || coalesce(v_home, '?') || ' MAR check, week of ' || to_char(c.week_start, 'Mon DD')
      || E'\nCheck: ' || r.question_text
      || E'\nResident: ' || r.resident_name
      || case when r.answer_kind = 'days' then E'\nMedication: ' || r.medication_name else '' end
      || E'\nAnswer: ' || case when r.answer_kind = 'days' then r.days_left || ' days of supply left - ' else '' end
         || case r.status when 'not_met' then 'No' else 'Needs attention' end
      || case when r.urgent then E'\nURGENT: ' || v_max || ' days of supply or fewer.' else '' end
      || case when r.note is not null then E'\n' || r.note else '' end
      || case when r.res_note is not null then E'\nOverseer''s note: ' || r.res_note else '' end;
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('mar_check_item', 'MAR check: ' || r.question_text, v_desc,
            'The problem is fixed. Add a short note when you close it.',
            v_due, c.overseer_id, v_actor, case when r.urgent then 'high' else 'normal' end, 'auto', 'pending', c.facility_id)
    returning id into v_task;
    update public.mar_check_issue set task_id = v_task, updated_at = now() where id = r.issue_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'From the weekly MAR check');
    v_n := v_n + 1;
    if r.urgent then v_urgent := v_urgent + 1; end if;
    v_tasks := v_tasks || jsonb_build_object('task_id', v_task, 'item_code', r.item_code, 'resident_id', r.resident_id, 'due_date', v_due, 'urgent', r.urgent);
  end loop;

  if v_urgent > 0 then
    -- ONE critical alert for the home director and team leads. COUNTS AND THE HOME ONLY: no resident or medication name (alerts can be mailed).
    insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at,
      context_key, title, description, source_entity_type, source_entity_id)
    values ('mar_check_urgent', 'mar_check', 'critical', 'home_director', array['home_director', 'compliance_manager'], c.facility_id, now(),
      'mar_check_urgent:' || c.id, 'Urgent at home #' || coalesce(v_home, '?') || ': ' || v_urgent
        || case when v_urgent = 1 then ' medication has ' else ' medications have ' end || v_max || ' days of supply or fewer',
      'The weekly MAR check found low medication supply. The details are in the tasks on the overseer''s list. Open the home page.',
      'mar_check', c.id::text)
    on conflict (context_key) where resolved_at is null do nothing;
  end if;

  -- "Order it now" on a 15 to 21 day notice: one task per medication, due the THURSDAY of the check week (or today, if the check is done after that Thursday). A notice is not an issue and is not in any count above.
  for r in
    select n.id notice_id, n.medication_name, n.days_left, m.resident_name
    from public.mar_check_notice n join public.mar_check_resident m on m.mar_check_id = n.mar_check_id and m.resident_id = n.resident_id
    where n.mar_check_id = c.id and n.order_requested and n.task_id is null and m.left_at is null
    order by m.resident_name, m.resident_id, lower(n.medication_name)
  loop
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('mar_check_item', 'MAR check: Order it now',
            'Category: Medications' || E'\nHome #' || coalesce(v_home, '?') || ' MAR check, week of ' || to_char(c.week_start, 'Mon DD')
              || E'\nResident: ' || r.resident_name || E'\nMedication: ' || r.medication_name
              || E'\n' || r.days_left || ' days of supply left. It will run low before next week''s check.',
            'The medication is ordered. Add a short note when you close it.',
            public.overseer__mc_order_due(c.week_start, v_due), c.overseer_id, v_actor, 'normal', 'auto', 'pending', c.facility_id)
    returning id into v_task;
    update public.mar_check_notice set task_id = v_task, updated_at = now() where id = r.notice_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail) values (v_task, 'created', 'pending', v_actor, 'Order it now, from the weekly MAR check');
    v_orders := v_orders + 1;
    v_order_tasks := v_order_tasks || jsonb_build_object('task_id', v_task, 'resident_id', (select n.resident_id from public.mar_check_notice n where n.id = r.notice_id),
                                                         'due_date', public.overseer__mc_order_due(c.week_start, v_due));
  end loop;

  update public.mar_check set status = 'submitted', submitted_at = now(), updated_at = now() where id = c.id;
  return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', v_n, 'urgent_alerts', case when v_urgent > 0 then 1 else 0 end,
    'urgent_issues', v_urgent, 'tasks', v_tasks, 'order_tasks_created', v_orders, 'order_tasks', v_order_tasks);
end $$;

-- The roster of one home as the CRM lists it now. Only the overseer who holds that home (Practice: the three samples).
-- It returns a subset of what her read policies already allow her; it widens nothing.
create or replace function public.mar_check_home_residents(p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_facility_id is null then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true, 'practice', true,
      'residents', (select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name) from public.overseer__mc_practice_residents() s));
  elsif not public.overseer__home_ok(p_facility_id) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'practice', false, 'residents', coalesce((
    select jsonb_agg(jsonb_build_object('id', h.id, 'name', h.name) order by h.name, h.id) from public.overseer__mc_home_roster(p_facility_id) h), '[]'::jsonb));
end $$;

create or replace function public.mar_check_get(p_mar_check_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c public.mar_check;
begin
  select * into c from public.mar_check where id = p_mar_check_id;
  if not found or not (c.overseer_id = auth.uid() or (public.overseer__is_leadership() and not c.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'mar_check', public.overseer__mc_json(c), 'residents', public.overseer__mc_residents_json(c.id));
end $$;

-- ── 5. grants: signed-in logins only; the internal helpers get none ─────────
revoke all on function public.overseer__mar_check_gate(date, boolean) from public, anon, authenticated;
revoke all on function public.overseer__mc_parse_days(jsonb) from public, anon, authenticated;
revoke all on function public.overseer__mc_days_status(integer) from public, anon, authenticated;
revoke all on function public.overseer__mc_days_urgent(integer) from public, anon, authenticated;
revoke all on function public.overseer__mc_days_limits() from public, anon, authenticated;
revoke all on function public.overseer__mc_practice_residents() from public, anon, authenticated;
revoke all on function public.overseer__mc_home_roster(uuid) from public, anon, authenticated;
revoke all on function public.overseer__mc_on_hold(uuid) from public, anon, authenticated;
revoke all on function public.overseer__mc_order_due(date, date) from public, anon, authenticated;
revoke all on function public.overseer__mc_notice_max() from public, anon, authenticated;
revoke all on function public.overseer__mc_hold_na_codes() from public, anon, authenticated;
revoke all on function public.overseer__mc_sync_roster(public.mar_check) from public, anon, authenticated;
revoke all on function public.overseer__mc_json(public.mar_check) from public, anon, authenticated;
revoke all on function public.overseer__mc_residents_json(uuid) from public, anon, authenticated;
revoke all on function public.mar_check_items_list() from public, anon;
grant execute on function public.mar_check_items_list() to authenticated, service_role;
revoke all on function public.mar_check_start(uuid, date, uuid) from public, anon;
grant execute on function public.mar_check_start(uuid, date, uuid) to authenticated, service_role;
revoke all on function public.mar_check_save(uuid, jsonb) from public, anon;
grant execute on function public.mar_check_save(uuid, jsonb) to authenticated, service_role;
revoke all on function public.mar_check_submit(uuid) from public, anon;
grant execute on function public.mar_check_submit(uuid) to authenticated, service_role;
revoke all on function public.mar_check_home_residents(uuid) from public, anon;
grant execute on function public.mar_check_home_residents(uuid) to authenticated, service_role;
revoke all on function public.mar_check_get(uuid) from public, anon;
grant execute on function public.mar_check_get(uuid) to authenticated, service_role;

-- ── 6. task guard (NEW; Slice 1's task_walkthrough_item_guard is not edited) ─
-- A MAR check task is created by mar_check_submit only, is view-only for everyone but its assignee, and cannot be deleted from a browser.
create or replace function public.task_mar_check_item_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'mar_check_item' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'mar_check_item' then return old; end if;
  else
    if old.task_type is distinct from 'mar_check_item' and new.task_type is distinct from 'mar_check_item' then return new; end if;
  end if;
  -- mar_check_submit runs as the owner; so do the scheduled jobs and the service role
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'MAR check tasks are created and removed by the MAR check only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.facility_id is distinct from old.facility_id
     or new.due_date is distinct from old.due_date or new.assigned_to is distinct from old.assigned_to
     or new.reviewer_id is distinct from old.reviewer_id or new.title is distinct from old.title
     or new.source_entity_id is distinct from old.source_entity_id or new.priority is distinct from old.priority then
    raise exception 'The owner, due date and details of a MAR check task cannot be changed here.' using errcode = '42501';
  end if;
  if auth.uid() is distinct from old.assigned_to then
    raise exception 'You can see this task but not change it.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_task_mar_check_item_guard on public.task;
create trigger trg_task_mar_check_item_guard
  before insert or update or delete on public.task
  for each row execute function public.task_mar_check_item_guard();
