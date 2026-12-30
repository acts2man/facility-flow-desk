-- Owner decision 2026-12-30: until every overseer is in the CRM, a task that would go to an overseer who cannot take
-- it goes to the Team Lead, not the Home Director. The Home Director is for escalation only.
--  1. staff_onboarding_recipients: overseer-kind tasks fall back to EVERY active Team Lead (a shared task: the first to
--     finish closes it for the others, as staff_onboarding_close_tasks already does), then the app manager. The association
--     task keeps its one named Team Lead. The Home Director branch is gone. A home still switches to its
--     overseer by itself the moment that person has a login that takes tasks.
--  2. facility_visit_fallback_director (licensing citation tasks): same order, Team Lead first; the Home Director stays
--     last so a citation task never goes to nobody.
--  3. The open onboarding tasks that sit with a Home Director are moved to the Team Leads (one shared copy each), due
--     Tuesday Jan 5 2027. Titles gain the company name (trigger + backfill).
--     Nothing is deleted, no alert or email is written (the reminder sweep reminds from the new due date).
-- Body of staff_onboarding_recipients is the 20261230153000 function minus the Home Director branch.
set local lock_timeout = '3s';

create or replace function public.staff_onboarding_recipients(p_facility uuid, p_kind text)
returns table (user_id uuid, routed_as text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_kind = 'overseer' then
    return query
      select distinct up.id, 'overseer'::text
        from public.user_profile up
       where coalesce(up.is_active, false)
         and not coalesce(up.exclude_from_task_assignment, false)
         and exists (select 1 from public.functional_assignment fa
                      where lower(fa.user_email) = lower(up.email)
                        and public.normalize_role(fa.assigned_role) = 'home_overseer')
         and p_facility in (select public.overseer__own_homes_of(up.id));
    if found then return; end if;
  end if;
  if p_kind = 'team_lead' then
    return query
      select up.id, 'team_lead'::text
        from public.staff_association_assignee sa
        join public.user_profile up on up.id = sa.user_id
       where coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false);
    if found then return; end if;
  end if;
  return query
    select distinct up.id, 'team_lead'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and public.normalize_role(fa.assigned_role) = 'compliance_manager';
  if found then return; end if;
  return query
    select up.id, 'app_manager'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = 'app_manager'
     order by up.created_at limit 1;
end;
$$;
revoke all on function public.staff_onboarding_recipients(uuid, text) from public, anon, authenticated;
grant execute on function public.staff_onboarding_recipients(uuid, text) to service_role;

create or replace function public.facility_visit_fallback_director() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select up.id from public.staff_association_assignee sa
       join public.user_profile up on up.id = sa.user_id
      where up.is_active and coalesce(up.exclude_from_task_assignment, false) = false),
    (select up.id from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.is_active and coalesce(up.exclude_from_task_assignment, false) = false
        and public.normalize_role(fa.assigned_role) = 'compliance_manager'
      order by up.created_at nulls last, up.id limit 1),
    (select up.id from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.is_active and coalesce(up.exclude_from_task_assignment, false) = false
        and public.normalize_role(fa.assigned_role) = 'home_director'
      order by up.created_at nulls last, up.id limit 1));
$$;
revoke all on function public.facility_visit_fallback_director() from public, anon, authenticated;

-- The company name goes in the title of the health / TB / training tasks (one per company, so they no longer look like
-- duplicates). A trigger does it for new tasks; the update below does it for open ones.
create or replace function public.task_staff_onboarding_company_title()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare v_llc text;
begin
  select l.name into v_llc
    from public.staff_llc_onboarding o join public.llc l on l.llc_id = o.llc_id
   where o.id = new.source_entity_id;
  if v_llc is not null and position(v_llc in new.title) = 0 then
    new.title := new.title || ' - ' || v_llc;
  end if;
  return new;
end $$;
revoke all on function public.task_staff_onboarding_company_title() from public, anon, authenticated;
drop trigger if exists trg_task_staff_onboarding_company_title on public.task;
create trigger trg_task_staff_onboarding_company_title before insert on public.task
  for each row when (new.task_type in ('staff_health_screen_tb', 'staff_training_first20', 'staff_training_next20'))
  execute function public.task_staff_onboarding_company_title();

update public.task t set title = t.title || ' - ' || l.name
  from public.staff_llc_onboarding o join public.llc l on l.llc_id = o.llc_id
 where o.id = t.source_entity_id
   and t.task_type in ('staff_health_screen_tb', 'staff_training_first20', 'staff_training_next20')
   and t.status in ('pending', 'rework', 'submitted')
   and position(l.name in t.title) = 0;

-- Move the open onboarding tasks that sit with a Home Director to every Team Lead (one copy each, shared).
do $$
declare
  r record;
  rc record;
  v_first boolean;
  n int := 0;
begin
  for r in
    select t.id
      from public.task t
      join public.user_profile up on up.id = t.assigned_to
     where t.task_type in ('staff_health_screen_tb', 'staff_training_first20', 'staff_training_next20')
       and t.status in ('pending', 'rework')
       and exists (select 1 from public.functional_assignment fa
                    where lower(fa.user_email) = lower(up.email)
                      and public.normalize_role(fa.assigned_role) = 'home_director')
       and not exists (select 1 from public.task_comment c where c.task_id = t.id)
  loop
    v_first := true;
    for rc in select user_id from public.staff_onboarding_recipients(null, 'overseer') loop
      if v_first then
        update public.task
           set assigned_to = rc.user_id, due_date = date '2027-01-05',
               reminder_stage = null, last_reminder_at = null, last_activity_at = now()
         where id = r.id;
        update public.task set original_due_date = null where id = r.id and original_due_date is not null;
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (r.id, 'reassigned', null, null, null,
                'Moved from the Home Director to the Team Leads: the home overseer is not in the CRM yet (Home Director is for escalation only). Due Tue Jan 5 2027.');
        v_first := false;
      else
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                                 facility_id, last_activity_at)
        select t.title, t.description, t.acceptance_criteria, date '2027-01-05', t.priority, t.source, t.task_type,
               rc.user_id, t.assigned_by, null, 'pending', t.source_entity_type, t.source_entity_id,
               t.facility_id, now()
          from public.task t where t.id = r.id
        on conflict do nothing;
      end if;
    end loop;
    n := n + 1;
  end loop;
  raise notice 'moved % onboarding tasks to the Team Leads', n;
end $$;
