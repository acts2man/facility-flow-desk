-- Staff onboarding: one association task per association, for one named Team Lead.
-- Owner decision 2026-12-29: the association task goes to Julie only. The first run gave a copy to every
-- Team Lead (2 people, 32 tasks for 16 associations).
--  1. staff_association_assignee: who gets association tasks. RLS on, no policy, no grant: it changes only by
--     a migration (like weekly_insurance_spot_checkers), never through app_config.
--  2. staff_onboarding_recipients: for the Team Lead kind, the listed person while active and not excluded;
--     otherwise every Team Lead as before (so a task never goes to nobody).
--  3. The extra copies still untouched (pending, no comment, no event but 'created') are cancelled, not deleted.
set local lock_timeout = '3s';

create table if not exists public.staff_association_assignee (
  user_id uuid primary key references public.user_profile(id),
  created_at timestamptz not null default now()
);
alter table public.staff_association_assignee enable row level security;
revoke all on public.staff_association_assignee from public, anon, authenticated;

insert into public.staff_association_assignee (user_id)
select up.id from public.user_profile up
 where up.id = '89ee67c1-c54a-499b-856b-17b54e37dea9'::uuid
on conflict do nothing;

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
    return query
      select distinct up.id, 'home_director'::text
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where coalesce(up.is_active, false)
         and not coalesce(up.exclude_from_task_assignment, false)
         and public.normalize_role(fa.assigned_role) = 'home_director';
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
revoke all on function public.staff_onboarding_recipients(uuid, text) from public, anon;

do $$
declare r record; n int := 0;
begin
  for r in
    select t.id from public.task t
     where t.task_type = 'staff_home_association' and t.status = 'pending'
       and t.assigned_to not in (select user_id from public.staff_association_assignee)
       and exists (select 1 from public.task t2 where t2.task_type = 'staff_home_association'
                    and t2.source_entity_id = t.source_entity_id
                    and t2.assigned_to in (select user_id from public.staff_association_assignee))
       and not exists (select 1 from public.task_comment c where c.task_id = t.id)
       and not exists (select 1 from public.task_event e where e.task_id = t.id and e.event <> 'created')
  loop
    update public.task set status = 'cancelled', closed_at = now(),
           review_note = 'Duplicate copy: one association task per association goes to one person.'
     where id = r.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (r.id, 'cancelled', 'pending', 'cancelled', null, 'Duplicate association copy cancelled by the CRM');
    n := n + 1;
  end loop;
  raise notice 'cancelled % duplicate association copies', n;
exception when others then
  raise warning 'duplicate association cleanup skipped: %', sqlerrm;
end $$;
