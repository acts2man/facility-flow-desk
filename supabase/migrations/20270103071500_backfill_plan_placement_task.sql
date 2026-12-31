-- A backfill plan now tells Placement: one task per Placement person when a plan is made.
--
-- Before this a plan was silent (a row on /backfill and a dashboard line inside 7 days).
-- Rule (owner request): when someone makes a backfill plan (Mark Vacating), every active login whose primary
-- role is placement_agent, or who holds it as a backup role, gets ONE task: which home, room, bed, who is
-- moving out, and the date. The task closes by itself when the plan is set to completed or cancelled.
--   * recipients: same role-or-backup rule the MasterCare follow-up tasks use; excluded logins are skipped.
--   * one task per plan per person (partial unique index); a repeat never makes a second.
--   * writes task rows only. No alert, email or note. Old open plans get nothing (trigger acts on new rows).
--   * a failure here never stops a plan from saving (own exception block, WARNING only).
-- The one existing plan that was just re-pointed to the right resident gets its task at the end of this file.

set local lock_timeout = '3s';

create unique index if not exists uq_task_backfill_plan_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'backfill_plan';

create or replace function public.backfill_plan_make_tasks(p_plan_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_plan  record;
  v_info  record;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_due   date;
  v_n     integer := 0;
  p       record;
begin
  select * into v_plan from public.backfill_plan where id = p_plan_id;
  if not found or v_plan.status not in ('planned', 'pending') then
    return 0;
  end if;

  select f.name as facility_name, f.home_number, r.room_number, b.bed_label,
         btrim(coalesce(rs.first_name, '') || ' ' || coalesce(rs.last_name, '')) as resident_name
    into v_info
    from public.bed b
    join public.room r on r.id = b.room_id
    join public.facility f on f.id = r.facility_id
    left join public.resident rs on rs.id = v_plan.outgoing_resident_id
   where b.id = v_plan.bed_id;
  if not found then
    return 0;
  end if;

  v_due := public.add_work_days(v_today, 1);
  if v_plan.expected_vacancy_date is not null and v_due > v_plan.expected_vacancy_date then
    v_due := greatest(v_today, v_plan.expected_vacancy_date);
  end if;

  for p in
    select distinct up.id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
       and (public.normalize_role(fa.assigned_role) = 'placement_agent'
            or exists (select 1 from jsonb_array_elements_text(
                         case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
                        where public.normalize_role(ar.r) = 'placement_agent'))
  loop
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                             department, last_activity_at)
    values ('Find the next resident: ' || 'Home #' || coalesce(nullif(v_info.home_number, ''), '?') || ' bed opening ' ||
              to_char(v_plan.expected_vacancy_date, 'Mon DD'),
            btrim(coalesce(v_info.resident_name, 'A resident')) || ' is expected to move out of ' ||
              regexp_replace(coalesce(v_info.facility_name, 'the home'), '^#\d+\s*', '') || ' (home #' ||
              coalesce(v_info.home_number, '?') || '), Room ' || coalesce(v_info.room_number, '?') || ', Bed ' ||
              coalesce(v_info.bed_label, '?') || ', on ' || to_char(v_plan.expected_vacancy_date, 'FMMon DD, YYYY') ||
              '. Start finding the next person for this bed.' ||
              case when nullif(btrim(v_plan.notes), '') is not null then E'\nNote: ' || btrim(v_plan.notes) else '' end ||
              E'\nBackfill plan: /backfill/' || v_plan.id,
            'Closes by itself when the backfill plan is marked completed or cancelled. Mark done also closes it.',
            v_due, 'normal', 'auto', 'backfill_plan',
            p.id, p.id, 'pending', 'backfill_plan', v_plan.id, 'placement', now())
    on conflict do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.backfill_plan_make_tasks(uuid) from public, anon, authenticated;
grant execute on function public.backfill_plan_make_tasks(uuid) to service_role;

create or replace function public.backfill_plan_task_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if tg_op = 'INSERT' then
      perform public.backfill_plan_make_tasks(new.id);
    elsif new.status in ('completed', 'cancelled') and old.status is distinct from new.status then
      update public.task t
         set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
             review_note = 'Closed automatically: the backfill plan was marked ' || new.status || '.'
       where t.task_type = 'backfill_plan' and t.source_entity_id = new.id
         and t.status in ('pending', 'rework', 'submitted');
    end if;
  exception when others then
    raise warning 'backfill_plan_task_trigger failed for plan %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

revoke all on function public.backfill_plan_task_trigger() from public, anon, authenticated;

drop trigger if exists trg_backfill_plan_tasks on public.backfill_plan;
create trigger trg_backfill_plan_tasks
  after insert or update of status on public.backfill_plan
  for each row execute function public.backfill_plan_task_trigger();

-- One-time: the plan that was just moved to the right resident (home 13 bed, 2027-01-13) was never announced.
-- Only when it now points at that bed; otherwise nothing.
do $$
begin
  if exists (select 1 from public.backfill_plan
              where id = 'd950a28e-a074-413a-aad1-16c2ba15b290'
                and bed_id = '1247e941-1b41-48e3-97c7-99859080b097') then
    perform public.backfill_plan_make_tasks('d950a28e-a074-413a-aad1-16c2ba15b290');
  end if;
end $$;
