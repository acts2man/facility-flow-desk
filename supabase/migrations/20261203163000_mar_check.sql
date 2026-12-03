-- Overseer portal, Slice 2, stream S7: MAR check v1 (database).
--
-- WHAT IT IS: once a week the overseer answers five questions about each home's medication stock. Paper is still the MAR record.
-- This check does not read or write any medication table, and it does not feed the Staff 4 scorecard.
--
-- ADDS: tables mar_check_item, mar_check, mar_check_answer; functions mar_check_items_list, mar_check_start, mar_check_save,
--       mar_check_submit, mar_check_get; internal helpers overseer__mar_check_gate and overseer__mc_json (no client grant);
--       a NEW task guard function and trigger for task type 'mar_check_item'.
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
-- TASKS (addendum M1, changed by the owner 2026-12-03): mar_check_submit makes ONE task of type 'mar_check_item' per needs_attention
--   or not_met answer, assigned to the overseer, due the SAME DAY the check is submitted (overseer__today(), Pacific; the contract said
--   overseer__thursday(week_start)), source 'auto'. Practice makes none. A second submit makes none.
-- QUESTION 5 (owner decision 2026-12-03): a whole number, 'Fewest days of supply left on any medication in this home'. The database
--   computes the answer from the number: 15 or more = met; 7 to 14 = needs_attention; under 7 = not_met AND urgent. An urgent answer
--   makes a high-priority task and one critical alert for the home director and team leads (same recipients as a walkthrough urgent item).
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

create table if not exists public.mar_check_answer (
  id uuid primary key default gen_random_uuid(),
  mar_check_id uuid not null references public.mar_check(id) on delete cascade,
  item_code text not null references public.mar_check_item(code),
  status text not null check (status in ('met', 'needs_attention', 'not_met')),
  days_left integer check (days_left is null or days_left between 0 and 3650),
  urgent boolean not null default false,
  note text,
  task_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mar_check_answer_note_len check (char_length(coalesce(note, '')) <= 2000),
  constraint mar_check_answer_urgent_ck check (not urgent or status = 'not_met'),
  unique (mar_check_id, item_code)
);

-- Lock every new table: row security ON, no policy, nothing for anon / PUBLIC / signed-in logins. Only the functions below reach them.
alter table public.mar_check_item enable row level security;
revoke all on public.mar_check_item from public, anon, authenticated;
alter table public.mar_check enable row level security;
revoke all on public.mar_check from public, anon, authenticated;
alter table public.mar_check_answer enable row level security;
revoke all on public.mar_check_answer from public, anon, authenticated;

-- ── 2. the five questions (the owner's wording, stored exactly; the screen only capitalises the first letter) ──
insert into public.mar_check_item (code, sort, question_text, answer_kind) values
  ('MAR1', 1, 'what is on-site matches the med list', 'choice'),
  ('MAR2', 2, 'quantity left matches the dosage that should remain', 'choice'),
  ('MAR3', 3, 'nothing is expired', 'choice'),
  ('MAR4', 4, 'old prescriptions are disposed of', 'choice'),
  ('MAR5', 5, 'Fewest days of supply left on any medication in this home', 'days')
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

-- The one place the thresholds live: 15 or more days = met; 7 to 14 = needs_attention; under 7 = not_met (and urgent).
create or replace function public.overseer__mc_days_status(p_days integer) returns text
language sql immutable set search_path = public as $$
  select case when p_days >= 15 then 'met' when p_days >= 7 then 'needs_attention' else 'not_met' end
$$;

create or replace function public.overseer__mc_json(c public.mar_check) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'status', c.status, 'facility_id', c.facility_id, 'is_practice', c.is_practice,
    'week_start', c.week_start, 'due_date', c.due_date, 'submitted_at', c.submitted_at)
$$;

create or replace function public.overseer__mc_answers_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('item_code', a.item_code, 'status', a.status, 'days', a.days_left, 'urgent', a.urgent, 'note', a.note, 'task_id', a.task_id)
    order by i.sort, i.code), '[]'::jsonb)
  from public.mar_check_answer a join public.mar_check_item i on i.code = a.item_code
  where a.mar_check_id = p_id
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
    return jsonb_build_object('ok', true, 'mar_check', public.overseer__mc_json(c), 'answers', public.overseer__mc_answers_json(c.id));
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
  return jsonb_build_object('ok', true, 'mar_check', public.overseer__mc_json(c), 'answers', public.overseer__mc_answers_json(c.id));
end $$;

-- p_answers = [{item_code, status, note}]. Every entry is checked BEFORE anything is written, so a refusal saves nothing.
create or replace function public.mar_check_save(p_mar_check_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.mar_check; a jsonb; v_code text; v_status text; v_note text; v_n int := 0; v_gate jsonb; v_kind text; v_days integer;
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

  for a in select * from jsonb_array_elements(p_answers) loop
    if jsonb_typeof(a) is distinct from 'object' then
      return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'An answer is not readable.');
    end if;
    v_code := a ->> 'item_code';
    if v_code is null or not exists (select 1 from public.mar_check_item where code = v_code and active) then
      return jsonb_build_object('ok', false, 'code', 'unknown_item', 'error', 'An answer points at a question that does not exist.');
    end if;
    select i.answer_kind into v_kind from public.mar_check_item i where i.code = v_code;
    if v_kind = 'days' then
      -- a number question: the answer is computed from the number, whatever status the browser sent
      if public.overseer__mc_parse_days(a) is null then
        return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Enter a whole number of days, 0 or more.');
      end if;
    else
      v_status := a ->> 'status';
      if v_status is null or v_status not in ('met', 'needs_attention', 'not_met') then
        return jsonb_build_object('ok', false, 'code', 'status_not_allowed', 'error', 'Pick Yes, Needs attention or No.');
      end if;
    end if;
    v_note := nullif(btrim(coalesce(a ->> 'note', '')), '');
    if char_length(coalesce(v_note, '')) > 2000 then
      return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'A note can be at most 2000 characters.');
    end if;
  end loop;

  for a in select * from jsonb_array_elements(p_answers) loop
    select i.answer_kind into v_kind from public.mar_check_item i where i.code = a ->> 'item_code';
    if v_kind = 'days' then
      v_days := public.overseer__mc_parse_days(a);
      insert into public.mar_check_answer (mar_check_id, item_code, status, days_left, urgent, note)
      values (c.id, a ->> 'item_code', public.overseer__mc_days_status(v_days), v_days, v_days < 7, nullif(btrim(coalesce(a ->> 'note', '')), ''))
      on conflict (mar_check_id, item_code) do update
        set status = excluded.status, days_left = excluded.days_left, urgent = excluded.urgent, note = excluded.note, updated_at = now();
    else
      insert into public.mar_check_answer (mar_check_id, item_code, status, days_left, urgent, note)
      values (c.id, a ->> 'item_code', a ->> 'status', null, false, nullif(btrim(coalesce(a ->> 'note', '')), ''))
      on conflict (mar_check_id, item_code) do update
        set status = excluded.status, days_left = null, urgent = false, note = excluded.note, updated_at = now();
    end if;
    v_n := v_n + 1;
  end loop;
  update public.mar_check set updated_at = now() where id = c.id;
  return jsonb_build_object('ok', true, 'saved', v_n);
end $$;

create or replace function public.mar_check_submit(p_mar_check_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.mar_check; r record; v_missing text[]; v_home text; v_due date; v_task uuid; v_n int := 0; v_tasks jsonb := '[]'::jsonb;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); v_desc text; v_urgent int := 0;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into c from public.mar_check where id = p_mar_check_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if c.status = 'submitted' then
    return jsonb_build_object('ok', true, 'already_submitted', true, 'tasks_created', 0,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('task_id', a.task_id, 'item_code', a.item_code))
                         from public.mar_check_answer a where a.mar_check_id = c.id and a.task_id is not null), '[]'::jsonb));
  end if;
  if c.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This MAR check was cancelled.');
  end if;
  if c.is_practice then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not public.overseer__home_ok(c.facility_id) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;

  select coalesce(array_agg(i.code order by i.sort, i.code), '{}') into v_missing
    from public.mar_check_item i
    where i.active and not exists (select 1 from public.mar_check_answer a where a.mar_check_id = c.id and a.item_code = i.code);
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'code', 'answer_missing', 'missing', to_jsonb(v_missing),
      'error', 'Answer all five questions before you submit.');
  end if;

  if c.is_practice then
    update public.mar_check set status = 'submitted', submitted_at = now(), updated_at = now() where id = c.id;
    return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', 0, 'urgent_alerts', 0, 'practice', true,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('item_code', a.item_code, 'question_text', i.question_text, 'urgent', a.urgent) order by i.sort)
                         from public.mar_check_answer a join public.mar_check_item i on i.code = a.item_code
                         where a.mar_check_id = c.id and a.status in ('needs_attention', 'not_met')), '[]'::jsonb));
  end if;

  v_due := public.overseer__today();  -- same day the check is done (Pacific), not the Thursday
  select f.home_number into v_home from public.facility f where f.id = c.facility_id;
  for r in
    select a.id answer_id, a.status, a.note, a.days_left, a.urgent, i.question_text, i.answer_kind
    from public.mar_check_answer a join public.mar_check_item i on i.code = a.item_code
    where a.mar_check_id = c.id and a.status in ('needs_attention', 'not_met') and a.task_id is null
    order by i.sort, i.code
  loop
    v_desc := 'Category: Medications' || E'\nHome #' || coalesce(v_home, '?') || ' MAR check, week of ' || to_char(c.week_start, 'Mon DD')
      || E'\nQuestion: ' || r.question_text
      || E'\nAnswer: ' || case when r.answer_kind = 'days' then r.days_left || ' days of supply left - ' else '' end
         || case r.status when 'not_met' then 'No' else 'Needs attention' end
      || case when r.urgent then E'\nURGENT: less than 7 days of supply left.' else '' end
      || case when r.note is not null then E'\n' || r.note else '' end;
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('mar_check_item', 'MAR check: ' || r.question_text, v_desc,
            'The medication problem is fixed. Add a short note when you close it.',
            v_due, c.overseer_id, v_actor, case when r.urgent then 'high' else 'normal' end, 'auto', 'pending', c.facility_id)
    returning id into v_task;
    update public.mar_check_answer set task_id = v_task where id = r.answer_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'From the weekly MAR check');
    v_n := v_n + 1;
    v_tasks := v_tasks || jsonb_build_object('task_id', v_task, 'question_text', r.question_text, 'due_date', v_due, 'urgent', r.urgent);
    if r.urgent then
      v_urgent := v_urgent + 1;
      -- the MAR check has its own alert (the walkthrough's is written inline in walkthrough_submit and cannot be called):
      -- one critical alert for the home director and the team leads, never twice for the same answer
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at,
        context_key, title, description, source_entity_type, source_entity_id)
      values ('mar_check_urgent', 'mar_check', 'critical', 'home_director', array['home_director', 'compliance_manager'], c.facility_id, now(),
        'mar_check_urgent:' || r.answer_id, 'Urgent at home #' || coalesce(v_home, '?') || ': ' || r.days_left || ' days of medication supply left',
        'The weekly MAR check found less than 7 days of supply left on a medication. Open the home page.', 'mar_check_answer', r.answer_id::text)
      on conflict (context_key) where resolved_at is null do nothing;
    end if;
  end loop;

  update public.mar_check set status = 'submitted', submitted_at = now(), updated_at = now() where id = c.id;
  return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', v_n, 'urgent_alerts', v_urgent, 'tasks', v_tasks);
end $$;

create or replace function public.mar_check_get(p_mar_check_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c public.mar_check;
begin
  select * into c from public.mar_check where id = p_mar_check_id;
  if not found or not (c.overseer_id = auth.uid() or (public.overseer__is_leadership() and not c.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'mar_check', public.overseer__mc_json(c), 'answers', public.overseer__mc_answers_json(c.id));
end $$;

-- ── 5. grants: signed-in logins only; the internal helpers get none ─────────
revoke all on function public.overseer__mar_check_gate(date, boolean) from public, anon, authenticated;
revoke all on function public.overseer__mc_parse_days(jsonb) from public, anon, authenticated;
revoke all on function public.overseer__mc_days_status(integer) from public, anon, authenticated;
revoke all on function public.overseer__mc_json(public.mar_check) from public, anon, authenticated;
revoke all on function public.overseer__mc_answers_json(uuid) from public, anon, authenticated;
revoke all on function public.mar_check_items_list() from public, anon;
grant execute on function public.mar_check_items_list() to authenticated, service_role;
revoke all on function public.mar_check_start(uuid, date, uuid) from public, anon;
grant execute on function public.mar_check_start(uuid, date, uuid) to authenticated, service_role;
revoke all on function public.mar_check_save(uuid, jsonb) from public, anon;
grant execute on function public.mar_check_save(uuid, jsonb) to authenticated, service_role;
revoke all on function public.mar_check_submit(uuid) from public, anon;
grant execute on function public.mar_check_submit(uuid) to authenticated, service_role;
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
