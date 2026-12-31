-- Backfill tasks go to Placement only (owner rule 2026-12-31).
--
-- Before: backfill_plan_make_tasks() (20270103071500) gave a task to every active login that held
-- placement_agent as its PRIMARY role OR as a backup (additional_roles). On live (read 2026-12-31) that made
-- six copies of one plan: the two Placement agents plus an accountant, the office manager, a Team Lead and the
-- RSC, who only carry Placement as a backup. Owner: "Those should be placement only".
--
-- Now the recipients are public.discharge_fyi_recipients('placement_agent') (20270103194300): active logins
-- whose PRIMARY role is placement_agent; only when no such login is active do the backup holders get it, so a
-- plan is never announced to nobody. exclude_from_task_assignment is still honoured. Nothing else in the
-- function changes (text, due date, one task per plan per person, plan-close trigger).
--
-- Clean-up of OPEN backfill tasks held by someone who is not a Placement recipient (no row is deleted):
--   * if every Placement recipient already has a copy of that plan, the extra copy is closed as cancelled with
--     a review note saying Placement already has it (this stops its reminder emails: the sweep reads open tasks);
--   * otherwise it is handed to a Placement recipient who has no copy yet.
-- Roles on the logins are not changed.

set local lock_timeout = '3s';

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
    select r.user_id as id
      from public.discharge_fyi_recipients('placement_agent') r
      join public.user_profile up on up.id = r.user_id
     where not coalesce(up.exclude_from_task_assignment, false)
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
            p.id, p.id, 'pending', 'backfill_plan', v_plan.id, null, now())
    on conflict do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.backfill_plan_make_tasks(uuid) from public, anon, authenticated;
grant execute on function public.backfill_plan_make_tasks(uuid) to service_role;

do $$
declare
  t record;
  v_to uuid;
  v_cancelled int := 0;
  v_moved int := 0;
begin
  for t in
    select tk.id, tk.source_entity_id
      from public.task tk
     where tk.task_type = 'backfill_plan'
       and tk.status in ('pending', 'rework', 'submitted')
       and tk.assigned_to is not null
       and tk.assigned_to not in (select r.user_id from public.discharge_fyi_recipients('placement_agent') r)
     order by tk.created_at, tk.id
  loop
    select r.user_id into v_to
      from public.discharge_fyi_recipients('placement_agent') r
      join public.user_profile up on up.id = r.user_id
     where not coalesce(up.exclude_from_task_assignment, false)
       and not exists (select 1 from public.task x
                        where x.task_type = 'backfill_plan'
                          and x.source_entity_id = t.source_entity_id
                          and x.assigned_to = r.user_id)
     order by r.user_id
     limit 1;

    if v_to is null then
      update public.task
         set status = 'cancelled', closed_at = now(), last_activity_at = now(),
             review_note = 'Closed: backfill tasks go to Placement only, and Placement already has this one.'
       where id = t.id;
      v_cancelled := v_cancelled + 1;
    else
      update public.task
         set assigned_to = v_to, reviewer_id = v_to, last_activity_at = now(),
             reminder_stage = null, last_reminder_at = null
       where id = t.id;
      v_moved := v_moved + 1;
    end if;
  end loop;
  raise notice 'backfill tasks outside Placement: % closed, % moved to Placement', v_cancelled, v_moved;
end $$;
