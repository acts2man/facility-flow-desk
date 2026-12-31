-- Placement first-week check: in the first days after a placement moves in, the home's Administrator Overseer records
-- what the resident is really like, item by item, beside what Placement wrote in its assessment. A "does not match"
-- result flags the placement payout for a person to review. NOTHING here holds, reduces or cancels a payout: no payout,
-- payout line, fee, company item, check or payment table is written by this file.
--
-- What it adds:
--   * placement_quality_setting: the first-week check window (default 8 days) and the date tasks start (2027-01-01).
--     Read by placement_first_week_window_days(). It is NOT the payout hold: placement_payout_hold_days() is not
--     changed here, so no payout's ready date, cancel-review rule or Pay button moves when the window changes.
--     Changed only through placement_quality_set_window() (executive seats, note required, logged).
--   * placement_first_week_check: one row per save, append-only (history kept for reports). Each row keeps a copy of
--     what Placement's assessment said at the time, so a later assessment edit does not rewrite history.
--   * placement_first_week_review: a payout seat's recorded decision on a "does not match" check (pay / do not pay,
--     note required). A record only.
--   * placement_first_week_get / _save / _review / _flags / _task_sync and the daily cron job
--     placement-first-week-tasks-daily (tasks only, no alert; task-reminder-sweep reminds on them like any task).
--
-- Access: record = the resident's Administrator Overseer (her homes, overseer_can_access_resident) or leadership
-- (overseer__is_leadership: executive_director, app_manager, home_director, compliance_manager). View = those plus the
-- Placement Payouts seats (can_use_payout_page('placement'): the payout tier plus logins granted that page) and platform admins. Tables: RLS on, no policy, no client grant.

-- ── 1. settings ─────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.placement_quality_setting (
  key        text primary key check (key in ('window_days', 'check_start_date')),
  value      text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.placement_quality_setting enable row level security;
revoke all on public.placement_quality_setting from public, anon, authenticated;

insert into public.placement_quality_setting (key, value) values ('window_days', '8'), ('check_start_date', '2027-01-01')
on conflict (key) do nothing;

create table if not exists public.placement_quality_setting_log (
  id         uuid primary key default gen_random_uuid(),
  key        text not null,
  old_value  text,
  new_value  text not null,
  note       text not null,
  changed_by uuid,
  changed_at timestamptz not null default now()
);
alter table public.placement_quality_setting_log enable row level security;
revoke all on public.placement_quality_setting_log from public, anon, authenticated;

-- The first-week check window. Bounded 1..60; a missing or bad value is 8. Separate from the payout hold on purpose.
create or replace function public.placement_first_week_window_days() returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select case when s.value ~ '^\d{1,2}$' and s.value::int between 1 and 60 then s.value::int end
       from public.placement_quality_setting s where s.key = 'window_days'),
    8)
$$;
revoke all on function public.placement_first_week_window_days() from public, anon;
grant execute on function public.placement_first_week_window_days() to authenticated, service_role;

create or replace function public.placement_first_week_start_date() returns date
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select case when s.value ~ '^\d{4}-\d{2}-\d{2}$' then s.value::date end
       from public.placement_quality_setting s where s.key = 'check_start_date'),
    date '2027-01-01')
$$;
revoke all on function public.placement_first_week_start_date() from public, anon, authenticated;

create or replace function public.placement_quality_can_set() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer__role() in ('executive_director', 'app_manager'), false)
$$;
revoke all on function public.placement_quality_can_set() from public, anon;
grant execute on function public.placement_quality_can_set() to authenticated;

create or replace function public.placement_quality_set_window(p_days integer, p_note text, p_dry_run boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_old text;
begin
  if not public.placement_quality_can_set() then
    raise exception 'Only an Executive Director or App Manager can change the placement review window.' using errcode = '42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 60 then
    return jsonb_build_object('ok', false, 'error', 'The window must be 1 to 60 days.');
  end if;
  if length(btrim(coalesce(p_note, ''))) < 5 then
    return jsonb_build_object('ok', false, 'error', 'Say why the window is changing.');
  end if;
  select value into v_old from public.placement_quality_setting where key = 'window_days';
  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'old_days', v_old, 'new_days', p_days);
  end if;
  update public.placement_quality_setting
     set value = p_days::text, updated_at = now(), updated_by = public.effective_actor_uuid(auth.uid())
   where key = 'window_days';
  insert into public.placement_quality_setting_log (key, old_value, new_value, note, changed_by)
  values ('window_days', v_old, p_days::text, btrim(p_note), public.effective_actor_uuid(auth.uid()));
  return jsonb_build_object('ok', true, 'old_days', v_old, 'new_days', p_days);
end $$;
revoke all on function public.placement_quality_set_window(integer, text, boolean) from public, anon;
grant execute on function public.placement_quality_set_window(integer, text, boolean) to authenticated;

-- ── 2. tables ───────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.placement_first_week_check (
  id                 uuid primary key default gen_random_uuid(),
  resident_id        uuid not null references public.resident(id) on delete cascade,
  lead_id            uuid,
  placement_payout_id uuid,
  facility_id        uuid,
  move_in_date       date,
  window_days        integer not null,
  items              jsonb not null,
  overall            text not null check (overall in ('matches', 'does_not_match')),
  comments           text,
  recorded_by        uuid,
  recorded_at        timestamptz not null default now()
);
create index if not exists placement_first_week_check_resident_idx
  on public.placement_first_week_check (resident_id, recorded_at desc);
alter table public.placement_first_week_check enable row level security;
revoke all on public.placement_first_week_check from public, anon, authenticated;

create table if not exists public.placement_first_week_review (
  id          uuid primary key default gen_random_uuid(),
  check_id    uuid not null references public.placement_first_week_check(id) on delete cascade,
  decision    text not null check (decision in ('pay', 'do_not_pay')),
  note        text not null,
  decided_by  uuid,
  decided_at  timestamptz not null default now()
);
create index if not exists placement_first_week_review_check_idx on public.placement_first_week_review (check_id, decided_at desc);
alter table public.placement_first_week_review enable row level security;
revoke all on public.placement_first_week_review from public, anon, authenticated;

-- History is never edited: a correction is a new save.
create or replace function public.placement_first_week_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;  -- the resident cascade (a purge) is allowed
  end if;
  raise exception 'First-week checks and reviews are history and cannot be changed. Save a new check instead.'
    using errcode = '42501';
end $$;
drop trigger if exists placement_first_week_check_append_only on public.placement_first_week_check;
create trigger placement_first_week_check_append_only before update or delete on public.placement_first_week_check
  for each row execute function public.placement_first_week_append_only();
drop trigger if exists placement_first_week_review_append_only on public.placement_first_week_review;
create trigger placement_first_week_review_append_only before update or delete on public.placement_first_week_review
  for each row execute function public.placement_first_week_append_only();

-- ── 3. what Placement said, item by item ────────────────────────────────────────────────────────────────────────────
-- One list of items, in order. The text is built from the newest Full Assessment and Pre-Assessment (looked up under
-- the resident and the lead id, as the resident Assessments tab does). Blank = Placement recorded nothing for it.
create or replace function public.placement_first_week_items(p_resident uuid, p_lead uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  f record;
  p record;
  yn constant text[] := array['No', 'Yes'];
begin
  select * into f from public.in_person_assessment a
   where a.resident_id in (p_resident, p_lead)
   order by (a.status = 'completed') desc, coalesce(a.completed_at, a.updated_at, a.created_at) desc nulls last
   limit 1;
  select * into p from public.pre_assessment a
   where a.resident_id in (p_resident, p_lead)
   order by coalesce(a.completed_at, a.updated_at, a.created_at) desc nulls last
   limit 1;

  return jsonb_build_array(
    jsonb_build_object('key', 'mobility', 'label', 'Walking / mobility', 'placement_said', nullif(concat_ws('; ',
      f.ambulatory_status, case when p.flag_bedridden then 'Pre-screen: bedridden' end), '')),
    jsonb_build_object('key', 'transfers', 'label', 'Transfers', 'placement_said', nullif(concat_ws('; ',
      f.transfer_ability, case when p.flag_two_person_transfer then 'Pre-screen: two-person transfer' end), '')),
    jsonb_build_object('key', 'falls', 'label', 'Falls', 'placement_said', nullif(concat_ws('; ',
      case when f.fall_history is not null then 'Fall history: ' || yn[f.fall_history::int + 1] end,
      case when nullif(f.fall_count, '') is not null then 'Count: ' || f.fall_count end,
      case when p.flag_fall_risk then 'Pre-screen: fall risk' end), '')),
    jsonb_build_object('key', 'memory', 'label', 'Memory / thinking', 'placement_said', nullif(concat_ws('; ',
      f.cognitive_status, f.cognition_diagnosis,
      case when p.flag_dementia then 'Pre-screen: dementia' end,
      case when p.flag_alzheimers then 'Pre-screen: Alzheimer''s' end), '')),
    jsonb_build_object('key', 'behavior', 'label', 'Behavior (wandering, aggression, exit seeking)', 'placement_said', nullif(concat_ws('; ',
      case when nullif(f.behavior_wandering, '') is not null then 'Wandering: ' || f.behavior_wandering end,
      case when nullif(f.behavior_aggression_verbal, '') is not null then 'Verbal aggression: ' || f.behavior_aggression_verbal end,
      case when nullif(f.behavior_aggression_physical, '') is not null then 'Physical aggression: ' || f.behavior_aggression_physical end,
      case when nullif(f.elopement_risk, '') is not null then 'Exit seeking: ' || f.elopement_risk end,
      case when p.flag_aggressive then 'Pre-screen: aggressive' end,
      case when p.flag_wandering then 'Pre-screen: wandering' end,
      case when p.flag_sundowning then 'Pre-screen: sundowning' end), '')),
    jsonb_build_object('key', 'toileting', 'label', 'Toileting / continence', 'placement_said', nullif(concat_ws('; ',
      case when nullif(f.adl_toileting, '') is not null then 'Toileting: ' || f.adl_toileting end,
      case when nullif(f.adl_continence, '') is not null then 'Continence: ' || f.adl_continence end,
      f.adl_continence_type,
      case when p.flag_catheter then 'Pre-screen: catheter' end), '')),
    jsonb_build_object('key', 'personal_care', 'label', 'Bathing / dressing', 'placement_said', nullif(concat_ws('; ',
      case when nullif(f.adl_bathing, '') is not null then 'Bathing: ' || f.adl_bathing end,
      case when nullif(f.adl_dressing, '') is not null then 'Dressing: ' || f.adl_dressing end), '')),
    jsonb_build_object('key', 'medications', 'label', 'Taking medications', 'placement_said', nullif(concat_ws('; ',
      f.adl_medication_mgmt, case when p.flag_medication_mgmt then 'Pre-screen: needs medication help' end), '')),
    jsonb_build_object('key', 'insulin', 'label', 'Insulin / diabetes', 'placement_said', nullif(concat_ws('; ',
      case when nullif(f.diabetes_insulin, '') is not null then 'Insulin: ' || f.diabetes_insulin end,
      f.diabetes_insulin_frequency,
      case when f.diabetes_self_managed is not null then 'Self-manages: ' || yn[f.diabetes_self_managed::int + 1] end,
      case when p.flag_insulin_dependent then 'Pre-screen: insulin dependent' end), '')),
    jsonb_build_object('key', 'oxygen', 'label', 'Oxygen', 'placement_said', nullif(concat_ws('; ',
      case when nullif(f.oxygen_flow_rate, '') is not null then 'Flow: ' || f.oxygen_flow_rate end,
      case when f.oxygen_self_managed is not null then 'Self-manages: ' || yn[f.oxygen_self_managed::int + 1] end,
      case when p.flag_oxygen then 'Pre-screen: oxygen' end), '')),
    jsonb_build_object('key', 'skin', 'label', 'Skin / wounds', 'placement_said', nullif(concat_ws('; ',
      case when f.wounds_present is not null then 'Wounds: ' || yn[f.wounds_present::int + 1] end,
      f.skin_integrity, f.wound_stage,
      case when p.flag_wound_care then 'Pre-screen: wound care' end), '')),
    jsonb_build_object('key', 'eating', 'label', 'Eating / diet', 'placement_said', nullif(concat_ws('; ',
      case when nullif(f.adl_eating, '') is not null then 'Eating: ' || f.adl_eating end,
      f.diet_type, f.food_texture, f.fluid_consistency,
      case when p.flag_tube_feeding then 'Pre-screen: tube feeding' end), '')),
    jsonb_build_object('key', 'equipment', 'label', 'Equipment (hospital bed, walker, wheelchair)', 'placement_said', nullif(f.dme, '')),
    jsonb_build_object('key', 'mood', 'label', 'Mood / mental health', 'placement_said', nullif(concat_ws('; ',
      f.emotional_status, f.mental_health_diagnosis), ''))
  );
end $$;
revoke all on function public.placement_first_week_items(uuid, uuid) from public, anon, authenticated;

-- ── 4. who may record and view ──────────────────────────────────────────────────────────────────────────────────────
create or replace function public.placement_first_week_can_record(p_resident uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer_can_access_resident(p_resident::text), false)
      or coalesce(public.overseer__is_leadership(), false)
$$;
revoke all on function public.placement_first_week_can_record(uuid) from public, anon, authenticated;

create or replace function public.placement_first_week_can_view(p_resident uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.placement_first_week_can_record(p_resident)
      or coalesce(public.can_use_payout_page('placement'), false)
      or coalesce(public.is_exec(), false)
$$;
revoke all on function public.placement_first_week_can_view(uuid) from public, anon, authenticated;

-- The placement a resident came in by: the newest payout record, else the lead converted into them.
create or replace function public.placement_first_week_context(p_resident uuid)
returns table (payout_id uuid, lead_id uuid, move_in_date date, facility_id uuid, home_label text)
language sql stable security definer set search_path = public, pg_temp as $$
  with pp as (
    select x.id, x.lead_id, x.move_in_date from public.placement_payout x
     where x.resident_id = p_resident order by x.created_at desc limit 1
  ), ld as (
    select l.id from public.lead l where l.converted_resident_id = p_resident order by l.created_at desc limit 1
  ), h as (
    select * from public.placement_resident_home(p_resident) limit 1
  )
  select (select id from pp),
         coalesce((select lead_id from pp), (select id from ld)),
         coalesce((select move_in_date from pp), (select r.move_in_date from public.resident r where r.id = p_resident)),
         (select h.facility_id from h),
         (select h.facility_label from h)
$$;
revoke all on function public.placement_first_week_context(uuid) from public, anon, authenticated;

create or replace function public.placement_first_week_person(p_user uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p_user is null then 'System'
              else coalesce(nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.display_name, 'A CRM user') end
    from (select 1) d left join public.user_profile up on up.id = p_user
$$;
revoke all on function public.placement_first_week_person(uuid) from public, anon, authenticated;

-- ── 5. read for the resident page ───────────────────────────────────────────────────────────────────────────────────
create or replace function public.placement_first_week_get(p_resident uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  c record;
  v_window int := public.placement_first_week_window_days();
  v_checks jsonb;
begin
  if p_resident is null or not public.placement_first_week_can_view(p_resident) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into c from public.placement_first_week_context(p_resident);
  if c.lead_id is null and c.payout_id is null then
    return jsonb_build_object('available', false);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', k.id, 'overall', k.overall, 'comments', k.comments, 'items', k.items,
           'window_days', k.window_days, 'recorded_at', k.recorded_at,
           'recorded_by', public.placement_first_week_person(k.recorded_by),
           'late', c.move_in_date is not null
                   and (k.recorded_at at time zone 'America/Los_Angeles')::date > c.move_in_date + k.window_days,
           'reviews', coalesce((select jsonb_agg(jsonb_build_object(
                          'decision', rv.decision, 'note', rv.note, 'decided_at', rv.decided_at,
                          'decided_by', public.placement_first_week_person(rv.decided_by)) order by rv.decided_at desc)
                        from public.placement_first_week_review rv where rv.check_id = k.id), '[]'::jsonb)
         ) order by k.recorded_at desc), '[]'::jsonb)
    into v_checks
    from public.placement_first_week_check k where k.resident_id = p_resident;

  return jsonb_build_object(
    'available', true,
    'can_record', public.placement_first_week_can_record(p_resident),
    'can_review', coalesce(public.can_use_payout_page('placement'), false),
    'window_days', v_window,
    'move_in_date', c.move_in_date,
    'due_date', c.move_in_date + v_window,
    'home', c.home_label,
    'has_payout', c.payout_id is not null,
    'items', public.placement_first_week_items(p_resident, c.lead_id),
    'checks', v_checks);
end $$;
revoke all on function public.placement_first_week_get(uuid) from public, anon;
grant execute on function public.placement_first_week_get(uuid) to authenticated;

-- ── 6. save a check ─────────────────────────────────────────────────────────────────────────────────────────────────
-- p_items: [{key, finding: matches|differs|not_seen, note}]. Every item must be answered. "differs" needs a note.
create or replace function public.placement_first_week_save(p_resident uuid, p_items jsonb, p_overall text, p_comments text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  c record;
  v_said jsonb;
  v_out jsonb := '[]'::jsonb;
  v_item jsonb;
  v_ans jsonb;
  v_finding text;
  v_note text;
  v_differs int := 0;
  v_id uuid;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  t record;
begin
  if p_resident is null or not public.placement_first_week_can_record(p_resident) then
    raise exception 'Only this home''s Administrator Overseer or leadership can record the first-week check.' using errcode = '42501';
  end if;
  select * into c from public.placement_first_week_context(p_resident);
  if c.lead_id is null and c.payout_id is null then
    return jsonb_build_object('ok', false, 'error', 'This resident did not come through a placement lead.');
  end if;
  if p_overall is null or p_overall not in ('matches', 'does_not_match') then
    return jsonb_build_object('ok', false, 'error', 'Choose whether the resident matches what Placement described.');
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    return jsonb_build_object('ok', false, 'error', 'Answer every item.');
  end if;

  perform pg_advisory_xact_lock(hashtext('placement_first_week_task_sync'));
  v_said := public.placement_first_week_items(p_resident, c.lead_id);
  for v_item in select * from jsonb_array_elements(v_said) loop
    select a into v_ans from jsonb_array_elements(p_items) a where a->>'key' = v_item->>'key' limit 1;
    v_finding := v_ans->>'finding';
    v_note := nullif(btrim(coalesce(v_ans->>'note', '')), '');
    if v_finding is null or v_finding not in ('matches', 'differs', 'not_seen') then
      return jsonb_build_object('ok', false, 'error', 'Answer every item: ' || (v_item->>'label') || '.');
    end if;
    if v_finding = 'differs' and length(coalesce(v_note, '')) < 5 then
      return jsonb_build_object('ok', false, 'error', 'Say what is different for: ' || (v_item->>'label') || '.');
    end if;
    if v_finding = 'differs' then v_differs := v_differs + 1; end if;
    v_out := v_out || jsonb_build_array(v_item || jsonb_build_object('finding', v_finding, 'note', left(v_note, 1000)));
  end loop;
  if p_overall = 'does_not_match' and length(btrim(coalesce(p_comments, ''))) < 10 then
    return jsonb_build_object('ok', false, 'error', 'Say what does not match what Placement described.');
  end if;
  if p_overall = 'matches' and v_differs > 0 then
    return jsonb_build_object('ok', false, 'error',
      'Some items are marked different. Choose "Does not match", or change those items.');
  end if;

  insert into public.placement_first_week_check
    (resident_id, lead_id, placement_payout_id, facility_id, move_in_date, window_days, items, overall, comments, recorded_by)
  values (p_resident, c.lead_id, c.payout_id, c.facility_id, c.move_in_date, public.placement_first_week_window_days(),
          v_out, p_overall, left(nullif(btrim(coalesce(p_comments, '')), ''), 4000), v_actor)
  returning id into v_id;

  -- Close the overseer's open first-week task for this resident (its whole job was this save).
  for t in select tk.id, tk.status from public.task tk
            where tk.task_type = 'placement_first_week_check' and tk.resident_id = p_resident
              and tk.status not in ('approved', 'cancelled')
  loop
    update public.task set status = 'approved', closed_at = now(), reviewed_at = now(),
                           review_note = 'Closed automatically - first-week check recorded.', last_activity_at = now()
     where id = t.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (t.id, 'approved', t.status, 'approved', v_actor, 'First-week check recorded.');
  end loop;

  return jsonb_build_object('ok', true, 'id', v_id, 'overall', p_overall, 'differs', v_differs);
end $$;
revoke all on function public.placement_first_week_save(uuid, jsonb, text, text) from public, anon;
grant execute on function public.placement_first_week_save(uuid, jsonb, text, text) to authenticated;

-- ── 7. a payout seat's review decision (a record; the payout is not touched) ────────────────────────────────────────
create or replace function public.placement_first_week_review(p_check uuid, p_decision text, p_note text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_overall text;
  v_rec uuid;
  v_id uuid;
begin
  if not coalesce(public.can_use_payout_page('placement'), false) then
    raise exception 'Only payout seats can record a review decision.' using errcode = '42501';
  end if;
  select overall, recorded_by into v_overall, v_rec from public.placement_first_week_check where id = p_check;
  if v_overall is null then
    return jsonb_build_object('ok', false, 'error', 'That check was not found.');
  end if;
  if v_overall <> 'does_not_match' then
    return jsonb_build_object('ok', false, 'error', 'Only a check that does not match needs a review decision.');
  end if;
  if v_rec is not null and (v_rec = auth.uid() or v_rec = public.effective_actor_uuid(auth.uid())) then
    return jsonb_build_object('ok', false, 'error', 'The person who recorded the check cannot also review it.');
  end if;
  if p_decision is null or p_decision not in ('pay', 'do_not_pay') then
    return jsonb_build_object('ok', false, 'error', 'Choose Pay or Do not pay.');
  end if;
  if length(btrim(coalesce(p_note, ''))) < 5 then
    return jsonb_build_object('ok', false, 'error', 'Add a note explaining the decision.');
  end if;
  insert into public.placement_first_week_review (check_id, decision, note, decided_by)
  values (p_check, p_decision, left(btrim(p_note), 2000), public.effective_actor_uuid(auth.uid()))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;
revoke all on function public.placement_first_week_review(uuid, text, text) from public, anon;
grant execute on function public.placement_first_week_review(uuid, text, text) to authenticated;

-- ── 8. flags for the Placement Payouts page ─────────────────────────────────────────────────────────────────────────
-- One row per payout: the newest check's result and the newest review decision on it. Read only.
create or replace function public.placement_first_week_flags()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_window int := public.placement_first_week_window_days();
begin
  if not coalesce(public.can_use_payout_page('placement'), false) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'payout_id', pp.id, 'resident_id', pp.resident_id,
             'state', coalesce(k.overall, 'not_done'),
             'check_id', k.id, 'recorded_at', k.recorded_at,
             'due_date', pp.move_in_date + v_window,
             'review_decision', rv.decision, 'review_at', rv.decided_at))
      from public.placement_payout pp
      left join lateral (select x.id, x.overall, x.recorded_at from public.placement_first_week_check x
                          where x.placement_payout_id = pp.id
                             or (x.placement_payout_id is null and x.resident_id = pp.resident_id)
                          order by x.recorded_at desc limit 1) k on true
      left join lateral (select y.decision, y.decided_at from public.placement_first_week_review y
                          where y.check_id = k.id order by y.decided_at desc limit 1) rv on true
     where pp.resident_id is not null
       and pp.move_in_date >= public.placement_first_week_start_date()), '[]'::jsonb);
end $$;
revoke all on function public.placement_first_week_flags() from public, anon;
grant execute on function public.placement_first_week_flags() to authenticated;

-- ── 9. the overseer's task, made daily ──────────────────────────────────────────────────────────────────────────────
-- For each placement payout that moved in on/after the start date, inside the window, with no check yet and no
-- first-week task yet: one task to the home's one Administrator Overseer (appointment_task_overseer: none or two =
-- no task, reported), due move-in + window. One per resident. Tasks only, no alert (the reminder sweep reminds).
create or replace function public.placement_first_week_task_sync(p_dry_run boolean default true, p_today date default null)
returns table (resident_id uuid, outcome text, task_id uuid, due_date date)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_window int := public.placement_first_week_window_days();
  v_start date := public.placement_first_week_start_date();
  r record;
  v_home record;
  v_who uuid;
  v_id uuid;
  v_name text;
begin
  if auth.uid() is not null and not public.placement_quality_can_set() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('placement_first_week_task_sync'));

  for r in
    select distinct on (pp.resident_id) pp.resident_id, pp.move_in_date
      from public.placement_payout pp
      join public.resident rs on rs.id = pp.resident_id
     where pp.status in ('active', 'needs_review')
       and pp.move_in_date >= v_start
       and pp.move_in_date <= v_today
       and v_today <= pp.move_in_date + v_window
       and rs.status = 'active' and not coalesce(rs.is_soft_deleted, false)
       and not exists (select 1 from public.placement_first_week_check k where k.resident_id = pp.resident_id)
       and not exists (select 1 from public.task tk where tk.task_type = 'placement_first_week_check'
                                                     and tk.resident_id = pp.resident_id)
     order by pp.resident_id, pp.move_in_date desc
  loop
    select * into v_home from public.placement_resident_home(r.resident_id) limit 1;
    v_who := public.appointment_task_overseer(v_home.facility_id);
    if v_who is null then
      return query select r.resident_id, 'skipped: the home has no single Administrator Overseer'::text, null::uuid,
                          r.move_in_date + v_window;
      continue;
    end if;
    if p_dry_run then
      return query select r.resident_id, 'would create'::text, null::uuid, r.move_in_date + v_window;
      continue;
    end if;
    select btrim(concat_ws(' ', x.first_name, x.last_name)) into v_name from public.resident x where x.id = r.resident_id;
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             resident_id, facility_id, last_activity_at)
    values ('First-week check on a new resident',
            coalesce(v_name, 'A new resident') || ' moved into ' || coalesce(v_home.facility_label, 'your home') || ' on '
              || to_char(r.move_in_date, 'Mon DD') || '. Open the resident, Assessments tab, "First-week check": for each item'
              || ' say whether the resident matches what Placement described, and note anything different.',
            'The first-week check is saved on the resident''s Assessments tab.',
            r.move_in_date + v_window, 'normal', 'auto', 'placement_first_week_check',
            v_who, null, v_who, 'pending', 'resident', r.resident_id,
            r.resident_id, v_home.facility_id, now())
    returning id into v_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_id, 'created', 'pending', null, 'Created automatically for a new placement.');
    return query select r.resident_id, 'created'::text, v_id, r.move_in_date + v_window;
  end loop;
end $$;
revoke all on function public.placement_first_week_task_sync(boolean, date) from public, anon;
grant execute on function public.placement_first_week_task_sync(boolean, date) to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'placement-first-week-tasks-daily') then
      perform cron.unschedule('placement-first-week-tasks-daily');
    end if;
    perform cron.schedule('placement-first-week-tasks-daily', '12 15 * * *',
      $cmd$ select count(*) from public.placement_first_week_task_sync(false) $cmd$);
  end if;
end
$$;
