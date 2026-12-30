-- Repositioning every 2 hours on the MAR, from health flags, and a rate check for placement leads.
-- Owner request (Troy, 2026-12-29):
--   * health flags BEDRIDDEN and PRESSURE WOUND; a resident with either automatically gets "Reposition every 2 hours" on the MAR;
--   * hospice alone does not start it automatically: the home's overseer (or an administrator) is asked to answer yes / no;
--   * when a flag that started it is removed, a person is asked to end it (nothing is deleted, history stays);
--   * a placement lead whose assessment shows bedridden, hospice or wounds raises a rate check for the Home Director and executives.
--
-- What it writes, and what it never touches:
--   * two catalog rows in health_flag (only when missing), two new tables (resident_care_order, resident_care_review),
--     task rows of type 'care_order_review' and system_alert rows of type 'lead_care_rate_check'.
--   * It never writes public.medication / medication_log (the repositioning line is a care order, not a medication, so the
--     medication-list compare, the MAR check and every medication print are unchanged), and never touches a rate, billing profile,
--     invoice or payer. The rate check is a warning only.
--   * Nothing is back-filled. Only a flag added or removed after this migration, or an assessment saved after it, acts.
--   * No email is sent by it. Task titles and alert texts carry no health detail and no resident or lead name.
--
-- Access:
--   * both tables: RLS on, no policy, no client grant. Read and write only through the SECURITY DEFINER functions below.
--   * read (care_order_read): anyone medication_access_level() lets read the MAR (edit or view), or the home's overseer.
--   * answer / end (care_review_answer, care_hospice_answer, care_order_end): MAR edit level, or the resident's own home's
--     Administrator Overseer, or a home_admin of that home.
-- ROLLBACK: supabase/rollbacks/20261230194700_rollback_resident_reposition_orders.sql
-- PROOF: bash supabase/tests/resident_reposition_orders/run_local.sh

set local lock_timeout = '3s';

-- 1. Catalog flags (never a duplicate name, any case).
insert into public.health_flag (name)
select x.v from (values ('BEDRIDDEN'), ('PRESSURE WOUND')) as x(v)
where not exists (select 1 from public.health_flag h where upper(btrim(h.name)) = x.v);

-- 2. Which care kind a flag name means. NULL = none.
create or replace function public.care_order__flag_kind(p_name text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case upper(btrim(coalesce(p_name, '')))
    when 'BEDRIDDEN'       then 'bedridden'
    when 'BED RIDDEN'      then 'bedridden'
    when 'PRESSURE WOUND'  then 'pressure_wound'
    when 'PRESSURE WOUNDS' then 'pressure_wound'
    when 'HOSPICE'         then 'hospice'
    else null end
$$;
revoke all on function public.care_order__flag_kind(text) from public, anon, authenticated;

-- 3. Tables.
create table if not exists public.resident_care_order (
  id             uuid primary key default gen_random_uuid(),
  resident_id    uuid not null references public.resident(id) on delete cascade,
  kind           text not null default 'reposition_q2h' check (kind in ('reposition_q2h')),
  status         text not null default 'active' check (status in ('active', 'ended')),
  started_reason text not null check (started_reason in ('bedridden', 'pressure_wound', 'hospice_confirmed', 'manual')),
  started_at     timestamptz not null default now(),
  started_by     uuid,
  ended_at       timestamptz,
  ended_by       uuid,
  end_note       text,
  constraint resident_care_order_end_pair check ((status = 'ended') = (ended_at is not null))
);
create unique index if not exists resident_care_order_one_active
  on public.resident_care_order (resident_id, kind) where status = 'active';

create table if not exists public.resident_care_review (
  id          uuid primary key default gen_random_uuid(),
  resident_id uuid not null references public.resident(id) on delete cascade,
  kind        text not null check (kind in ('hospice_reposition', 'flag_removed')),
  order_id    uuid references public.resident_care_order(id) on delete set null,
  status      text not null default 'open' check (status in ('open', 'answered', 'closed')),
  answer      text check (answer in ('yes', 'no')),
  note        text,
  task_id     uuid references public.task(id) on delete set null,
  created_at  timestamptz not null default now(),
  answered_at timestamptz,
  answered_by uuid,
  constraint resident_care_review_answer_pair check ((status = 'answered') = (answer is not null))
);
create unique index if not exists resident_care_review_one_open
  on public.resident_care_review (resident_id, kind) where status = 'open';

alter table public.resident_care_order enable row level security;
alter table public.resident_care_review enable row level security;
revoke all on table public.resident_care_order from public, anon, authenticated;
revoke all on table public.resident_care_review from public, anon, authenticated;

-- 4. Gates.
create or replace function public.care_order__can_read(p_resident uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.medication_access_level() is not null, false)
      or coalesce((select public.overseer_lock_applies()) and public.overseer_can_access_resident(p_resident::text), false)
$$;
revoke all on function public.care_order__can_read(uuid) from public, anon, authenticated;

create or replace function public.care_order__can_answer(p_resident uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.medication_access_level() = 'edit', false)
      or coalesce(public.normalize_role(public.medication__primary_role()) = 'home_overseer'
                  and public.overseer_can_access_resident(p_resident::text), false)
      or coalesce(public.normalize_role(public.medication__primary_role()) = 'home_admin'
                  and public.medication__resident_home_ok(p_resident), false)
$$;
revoke all on function public.care_order__can_answer(uuid) from public, anon, authenticated;

-- 5. A question task for the home's overseer (fallback: the resident services coordinator). Generic words only.
create or replace function public.care_order__task(p_resident uuid, p_review uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_home uuid; v_to uuid; v_num text; v_task uuid;
begin
  v_home := public.appointment_task_home(p_resident);
  v_to := public.appointment_task_overseer(v_home);
  if v_to is null then
    select a.user_id into v_to from public.weekly_insurance_rsc_assignee() a limit 1;
  end if;
  if v_to is null then return null; end if;
  select f.home_number::text into v_num from public.facility f where f.id = v_home;
  insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                           assigned_to, assigned_by, reviewer_id, status, resident_id, facility_id,
                           source_entity_type, source_entity_id, last_activity_at)
  values ('Repositioning question' || coalesce(' - Home #' || v_num, ''),
          'Open the resident''s MAR tab and answer the repositioning question there.',
          'The repositioning question on the MAR tab is answered.',
          (now() at time zone 'America/Los_Angeles')::date + 1, 'high', 'auto', 'care_order_review',
          v_to, v_to, v_to, 'pending', p_resident, v_home, 'resident_care_review', p_review, now())
  returning id into v_task;
  update public.resident_care_review set task_id = v_task where id = p_review;
  return v_task;
end $$;
revoke all on function public.care_order__task(uuid, uuid) from public, anon, authenticated;

-- Close a review's task (approved, with a note). Never deletes.
create or replace function public.care_order__close_task(p_task uuid, p_note text) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.task
     set status = 'approved', review_note = p_note, reviewed_at = now(), closed_at = now(), last_activity_at = now()
   where id = p_task and status in ('pending', 'submitted', 'rework')
$$;
revoke all on function public.care_order__close_task(uuid, text) from public, anon, authenticated;

create or replace function public.care_order__open_review(p_resident uuid, p_kind text, p_order uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  insert into public.resident_care_review (resident_id, kind, order_id)
  values (p_resident, p_kind, p_order)
  on conflict (resident_id, kind) where status = 'open' do nothing
  returning id into v_id;
  if v_id is not null then perform public.care_order__task(p_resident, v_id); end if;
  return v_id;
end $$;
revoke all on function public.care_order__open_review(uuid, text, uuid) from public, anon, authenticated;

-- Does the resident still hold a flag that starts repositioning by itself?
create or replace function public.care_order__has_auto_flag(p_resident uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.resident_health_flag rhf
    left join public.health_flag hf on hf.id = rhf.health_flag_id
    where rhf.resident_id = p_resident
      and public.care_order__flag_kind(coalesce(nullif(btrim(rhf.health_flag_name), ''), hf.name)) in ('bedridden', 'pressure_wound'))
$$;
revoke all on function public.care_order__has_auto_flag(uuid) from public, anon, authenticated;

create or replace function public.care_order__has_hospice_flag(p_resident uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.resident_health_flag rhf
    left join public.health_flag hf on hf.id = rhf.health_flag_id
    where rhf.resident_id = p_resident
      and public.care_order__flag_kind(coalesce(nullif(btrim(rhf.health_flag_name), ''), hf.name)) = 'hospice')
$$;
revoke all on function public.care_order__has_hospice_flag(uuid) from public, anon, authenticated;

-- 6. Flag added / removed.
create or replace function public.care_order__flag_added(p_resident uuid, p_kind text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  if p_kind in ('bedridden', 'pressure_wound') then
    insert into public.resident_care_order (resident_id, kind, started_reason, started_by)
    values (p_resident, 'reposition_q2h', p_kind, public.effective_actor_uuid(auth.uid()))
    on conflict (resident_id, kind) where status = 'active' do nothing;
    -- Any open question is settled by the flag: close it and its task.
    for r in select id, task_id from public.resident_care_review where resident_id = p_resident and status = 'open' loop
      update public.resident_care_review set status = 'closed', answered_at = now(),
             note = 'Closed automatically: a health flag that needs repositioning is on the resident.'
       where id = r.id;
      if r.task_id is not null then
        perform public.care_order__close_task(r.task_id, 'Closed automatically: settled by a health flag.');
      end if;
    end loop;
  elsif p_kind = 'hospice' then
    if not exists (select 1 from public.resident_care_order where resident_id = p_resident and status = 'active') then
      perform public.care_order__open_review(p_resident, 'hospice_reposition', null);
    end if;
  end if;
end $$;
revoke all on function public.care_order__flag_added(uuid, text) from public, anon, authenticated;

create or replace function public.care_order__flag_removed(p_resident uuid, p_kind text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare o record; r record;
begin
  select * into o from public.resident_care_order where resident_id = p_resident and status = 'active' limit 1;
  if p_kind in ('bedridden', 'pressure_wound') then
    if o.id is not null and o.started_reason in ('bedridden', 'pressure_wound')
       and not public.care_order__has_auto_flag(p_resident) then
      perform public.care_order__open_review(p_resident, 'flag_removed', o.id);
    end if;
  elsif p_kind = 'hospice' then
    if not public.care_order__has_hospice_flag(p_resident) then
      for r in select id, task_id from public.resident_care_review
                where resident_id = p_resident and kind = 'hospice_reposition' and status = 'open' loop
        update public.resident_care_review set status = 'closed', answered_at = now(),
               note = 'Closed automatically: the hospice flag was removed.' where id = r.id;
        if r.task_id is not null then
          perform public.care_order__close_task(r.task_id, 'Closed automatically: the hospice flag was removed.');
        end if;
      end loop;
      if o.id is not null and o.started_reason = 'hospice_confirmed' and not public.care_order__has_auto_flag(p_resident) then
        perform public.care_order__open_review(p_resident, 'flag_removed', o.id);
      end if;
    end if;
  end if;
end $$;
revoke all on function public.care_order__flag_removed(uuid, text) from public, anon, authenticated;

-- Trigger: a fault here never stops a flag from saving.
create or replace function public.care_order_on_flag_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_res uuid; v_name text; v_kind text;
begin
  begin
    if tg_op = 'INSERT' then
      v_res := new.resident_id;
      v_name := coalesce(nullif(btrim(new.health_flag_name), ''), (select name from public.health_flag where id = new.health_flag_id));
    else
      v_res := old.resident_id;
      v_name := coalesce(nullif(btrim(old.health_flag_name), ''), (select name from public.health_flag where id = old.health_flag_id));
    end if;
    v_kind := public.care_order__flag_kind(v_name);
    if v_kind is not null and v_res is not null then
      if tg_op = 'INSERT' then perform public.care_order__flag_added(v_res, v_kind);
      else perform public.care_order__flag_removed(v_res, v_kind); end if;
    end if;
  exception when others then
    raise warning 'care order sync skipped: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.care_order_on_flag_change() from public, anon, authenticated;

drop trigger if exists trg_resident_health_flag_care_order on public.resident_health_flag;
create trigger trg_resident_health_flag_care_order
  after insert or delete on public.resident_health_flag
  for each row execute function public.care_order_on_flag_change();

-- 7. Screen functions.
create or replace function public.care_order_read(p_resident uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_room text;
begin
  if p_resident is null or not public.care_order__can_read(p_resident) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select rm.room_level into v_room
    from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where a.resident_id = p_resident and a.status = 'active'
   order by a.start_date desc nulls last limit 1;
  return jsonb_build_object(
    'orders', coalesce((select jsonb_agg(to_jsonb(o) order by o.started_at desc)
                          from (select id, kind, status, started_reason, started_at, ended_at, end_note
                                  from public.resident_care_order where resident_id = p_resident
                                 order by started_at desc limit 10) o), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(to_jsonb(v) order by v.created_at desc)
                           from (select id, kind, status, answer, note, created_at, answered_at
                                   from public.resident_care_review where resident_id = p_resident
                                  order by created_at desc limit 10) v), '[]'::jsonb),
    'has_auto_flag', public.care_order__has_auto_flag(p_resident),
    'has_hospice_flag', public.care_order__has_hospice_flag(p_resident),
    'has_bedridden_flag', exists (select 1 from public.resident_health_flag rhf
                                   left join public.health_flag hf on hf.id = rhf.health_flag_id
                                  where rhf.resident_id = p_resident
                                    and public.care_order__flag_kind(coalesce(nullif(btrim(rhf.health_flag_name), ''), hf.name)) = 'bedridden'),
    'room_level', v_room,
    'can_answer', public.care_order__can_answer(p_resident));
end $$;
revoke all on function public.care_order_read(uuid) from public, anon;
grant execute on function public.care_order_read(uuid) to authenticated;

-- Answer an open review.
--   hospice_reposition: yes = start repositioning every 2 hours, no = not needed.
--   flag_removed:      yes = keep repositioning, no = end it (a note is required to end it).
create or replace function public.care_review_answer(p_review uuid, p_answer text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v record; v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_by uuid := public.effective_actor_uuid(auth.uid());
begin
  select * into v from public.resident_care_review where id = p_review for update;
  if v.id is null or not public.care_order__can_answer(v.resident_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v.status <> 'open' then return jsonb_build_object('ok', false, 'error', 'This question was already answered.'); end if;
  if p_answer not in ('yes', 'no') then return jsonb_build_object('ok', false, 'error', 'Answer yes or no.'); end if;
  if v.kind = 'flag_removed' and p_answer = 'no' and length(coalesce(v_note, '')) < 5 then
    return jsonb_build_object('ok', false, 'error', 'Write a short note saying why repositioning can stop.');
  end if;

  if v.kind = 'hospice_reposition' and p_answer = 'yes' then
    insert into public.resident_care_order (resident_id, kind, started_reason, started_by)
    values (v.resident_id, 'reposition_q2h', 'hospice_confirmed', v_by)
    on conflict (resident_id, kind) where status = 'active' do nothing;
  elsif v.kind = 'flag_removed' and p_answer = 'no' then
    update public.resident_care_order set status = 'ended', ended_at = now(), ended_by = v_by, end_note = v_note
     where resident_id = v.resident_id and status = 'active';
  end if;

  update public.resident_care_review set status = 'answered', answer = p_answer, note = v_note,
         answered_at = now(), answered_by = v_by where id = v.id;
  if v.task_id is not null then perform public.care_order__close_task(v.task_id, 'Answered on the MAR tab.'); end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.care_review_answer(uuid, text, text) from public, anon;
grant execute on function public.care_review_answer(uuid, text, text) to authenticated;

-- The hospice question for a resident who has the flag but no open question (flags added before this migration).
create or replace function public.care_hospice_answer(p_resident uuid, p_answer text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if p_resident is null or not public.care_order__can_answer(p_resident) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not public.care_order__has_hospice_flag(p_resident) then
    return jsonb_build_object('ok', false, 'error', 'This resident has no hospice flag.');
  end if;
  select id into v_id from public.resident_care_review
   where resident_id = p_resident and kind = 'hospice_reposition' and status = 'open';
  if v_id is null then
    insert into public.resident_care_review (resident_id, kind) values (p_resident, 'hospice_reposition') returning id into v_id;
  end if;
  return public.care_review_answer(v_id, p_answer, p_note);
end $$;
revoke all on function public.care_hospice_answer(uuid, text, text) from public, anon;
grant execute on function public.care_hospice_answer(uuid, text, text) to authenticated;

-- End an active order by hand (a note is required). The row stays as history.
create or replace function public.care_order_end(p_order uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare o record; r record; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into o from public.resident_care_order where id = p_order for update;
  if o.id is null or not public.care_order__can_answer(o.resident_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if o.status <> 'active' then return jsonb_build_object('ok', false, 'error', 'This line has already ended.'); end if;
  if length(coalesce(v_note, '')) < 5 then
    return jsonb_build_object('ok', false, 'error', 'Write a short note saying why repositioning can stop.');
  end if;
  update public.resident_care_order set status = 'ended', ended_at = now(),
         ended_by = public.effective_actor_uuid(auth.uid()), end_note = v_note where id = o.id;
  for r in select id, task_id from public.resident_care_review
            where resident_id = o.resident_id and kind = 'flag_removed' and status = 'open' loop
    update public.resident_care_review set status = 'closed', answered_at = now(), note = 'Closed: the line was ended by hand.' where id = r.id;
    if r.task_id is not null then perform public.care_order__close_task(r.task_id, 'Closed: the line was ended by hand.'); end if;
  end loop;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.care_order_end(uuid, text) from public, anon;
grant execute on function public.care_order_end(uuid, text) to authenticated;

-- 8. Placement leads: rate check alert for the Home Director and executives. Once per lead, ever (open or resolved).
create or replace function public.lead_care_rate__raise(p_lead uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_key text := 'lead_care_rate_check:' || p_lead::text;
begin
  if p_lead is null then return; end if;
  if not exists (select 1 from public.lead l where l.id = p_lead and coalesce(l.status, '') not in ('placed', 'closed_lost')) then return; end if;
  if exists (select 1 from public.system_alert where context_key = v_key) then return; end if;
  insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, context_key, title, description,
                                   action_url, source_entity_type, source_entity_id, promotable, triggered_at, triggered_by_action)
  values ('lead_care_rate_check', 'placement', 'warning', 'executive_director', array['home_director', 'app_manager'], v_key,
          'Rate check: a placement lead needs extra care',
          'The assessment shows care that needs extra staffing. Check that the right (higher) rate is charged before placement. Open the lead to see why.',
          '/leads/' || p_lead::text, 'lead', p_lead::text, false, now(), 'assessment_saved')
  on conflict do nothing;
end $$;
revoke all on function public.lead_care_rate__raise(uuid) from public, anon, authenticated;

create or replace function public.lead_care_rate_on_pre_assessment() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    if coalesce(new.flag_bedridden, false) or coalesce(new.flag_hospice, false) or coalesce(new.flag_wound_care, false) then
      perform public.lead_care_rate__raise(new.resident_id);
    end if;
  exception when others then raise warning 'lead rate check skipped: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.lead_care_rate_on_pre_assessment() from public, anon, authenticated;

create or replace function public.lead_care_rate_on_in_person() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    if coalesce(new.ambulatory_status, '') = 'Bedridden' or coalesce(new.wounds_present, false) or coalesce(new.hospice_enrolled, false) then
      perform public.lead_care_rate__raise(new.resident_id);
    end if;
  exception when others then raise warning 'lead rate check skipped: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.lead_care_rate_on_in_person() from public, anon, authenticated;

drop trigger if exists trg_pre_assessment_care_rate on public.pre_assessment;
create trigger trg_pre_assessment_care_rate after insert or update on public.pre_assessment
  for each row execute function public.lead_care_rate_on_pre_assessment();
drop trigger if exists trg_in_person_assessment_care_rate on public.in_person_assessment;
create trigger trg_in_person_assessment_care_rate after insert or update on public.in_person_assessment
  for each row execute function public.lead_care_rate_on_in_person();

-- 9. Lead conversion: a bedridden lead now becomes the BEDRIDDEN flag (was 'Non-ambulatory', which is not in the catalog),
--    so a converted bedridden lead gets repositioning through the same trigger. Every other key is unchanged.
create or replace function public.lead_carry_over_flag_name(p_key text)
 returns text language sql immutable set search_path to 'public', 'pg_temp' as $function$
  select case lower(btrim(p_key))
    when 'dementia'            then 'DEMENTIA'
    when 'alzheimers'          then 'DEMENTIA'
    when 'sundowning'          then 'DEMENTIA'
    when 'fall_risk'           then 'FALL RISK'
    when 'aggressive'          then 'BEHAVIOR'
    when 'wandering'           then 'AWOL'
    when 'hospice'             then 'HOSPICE'
    when 'bedridden'           then 'BEDRIDDEN'
    when 'oxygen'              then 'OXYGEN'
    when 'wound_care'          then 'WOUND CARE'
    when 'catheter'            then 'CATHETER'
    when 'dialysis'            then 'DIALYSIS'
    when 'two_person_transfer' then '2-PERSON TRANSFER'
    when 'insulin_dependent'   then 'INSULIN DEPENDENT'
    when 'tube_feeding'        then 'TUBE FEEDING'
    when 'allergy'             then 'FOOD/MED ALLERGY'
    else null
  end
$function$;
