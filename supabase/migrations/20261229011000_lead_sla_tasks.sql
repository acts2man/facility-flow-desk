-- Lead SLA timers become tasks for the placement agent, due the day the timer runs out (owner ask 2026-12-28).
--
-- The timer is the board's own rule (src/lib/assessmentPipeline.js calcSlaStatus): it runs from
-- last_activity_at, else stage_entered_at, else created_at, for the stage's slaHours, and a lead with a
-- follow-up date (snooze_until) of today or later has no timer. Placed, On Hold and Closed - Lost have none.
--
-- Who gets it (owner rule): until 2027-01-01 (Pacific) every active login whose PRIMARY role is placement_agent
-- (today Mike Her and Jose Aranda; backups through additional_roles are left out). From 2027-01-01 the agent named
-- on the lead (lead.assigned_agent, matched to an active login by full name); no match -> the primary
-- placement agents, so a lead never goes without one.
--
-- One open task per lead per person (partial unique index). When the timer moves (the lead was worked or moved
-- stage) the task's due date moves with it; when the lead no longer has a timer due today or earlier, the task
-- closes as approved with a note. Mark done on the task counts as working the lead: it stamps
-- lead.last_activity_at, which restarts the timer and closes the other agent's copy.
-- Writes task and lead_event rows only. No alert, no email from this function.

create or replace function public.lead_sla_hours(p_status text)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_status
           when 'lead' then 24
           when 'pre_assessment' then 48
           when 'full_assessment' then 72
           when 'facility_tour' then 48
           when 'decision' then 48
         end;
$$;

create or replace function public.lead_sla_stage_label(p_status text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_status
           when 'lead' then 'Lead'
           when 'pre_assessment' then 'Pre-Assessment'
           when 'full_assessment' then 'Full Assessment'
           when 'facility_tour' then 'Facility Tour'
           when 'decision' then 'Decision'
         end;
$$;

-- The people a lead's agent tasks go to. Also meant for other lead tasks later.
create or replace function public.lead_agent_task_recipients(p_lead_id uuid, p_today date default null)
returns table(user_id uuid)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_agent text;
  v_match uuid;
begin
  if v_today >= date '2027-01-01' then
    select lower(regexp_replace(btrim(coalesce(l.assigned_agent, '')), '\s+', ' ', 'g')) into v_agent
      from public.lead l where l.id = p_lead_id;
    if coalesce(v_agent, '') <> '' then
      select up.id into v_match
        from public.user_profile up
       where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
         and lower(regexp_replace(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '\s+', ' ', 'g')) = v_agent
       order by up.id
       limit 1;
      if v_match is not null then
        return query select v_match;
        return;
      end if;
    end if;
  end if;

  return query
    select distinct up.id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
       and public.normalize_role(fa.assigned_role) = 'placement_agent';
end;
$$;

revoke all on function public.lead_agent_task_recipients(uuid, date) from public, anon, authenticated;

create unique index if not exists uq_task_lead_sla_open
  on public.task (source_entity_id, assigned_to)
  where task_type = 'lead_sla' and status in ('pending', 'rework', 'submitted');

create or replace function public.lead_sla_sync(p_dry_run boolean default true, p_lead_id uuid default null, p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today   date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  l         record;
  r         record;
  v_hours   integer;
  v_due     date;
  v_want    boolean;
  v_name    text;
  v_init    text;
  v_title   text;
  v_desc    text;
  v_created integer := 0;
  v_moved   integer := 0;
  v_closed  integer := 0;
  v_n       integer;
  v_prev    text := coalesce(current_setting('app.lead_sla_sync', true), '');
begin
  perform set_config('app.lead_sla_sync', 'on', true);

  for l in
    select x.* from public.lead x
     where (p_lead_id is null or x.id = p_lead_id)
       and (p_lead_id is not null
            or public.lead_sla_hours(x.status) is not null
            or exists (select 1 from public.task t where t.task_type = 'lead_sla' and t.source_entity_id = x.id
                         and t.status in ('pending', 'rework', 'submitted')))
  loop
    v_hours := public.lead_sla_hours(l.status);
    v_due := null;
    if v_hours is not null and coalesce(l.last_activity_at, l.stage_entered_at, l.created_at) is not null then
      v_due := ((coalesce(l.last_activity_at, l.stage_entered_at, l.created_at) + make_interval(hours => v_hours))
                at time zone 'America/Los_Angeles')::date;
    end if;
    v_want := v_due is not null and v_due <= v_today
              and (l.snooze_until is null or l.snooze_until < v_today);

    if not v_want then
      if coalesce(p_dry_run, true) then
        select count(*) into v_n from public.task t
         where t.task_type = 'lead_sla' and t.source_entity_id = l.id and t.status in ('pending', 'rework', 'submitted');
      else
        update public.task t
           set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
               review_note = 'Closed automatically on ' || to_char(v_today, 'Mon DD') ||
                             ': the lead was worked, moved stage, got a follow-up date, or no longer has a timer.'
         where t.task_type = 'lead_sla' and t.source_entity_id = l.id and t.status in ('pending', 'rework', 'submitted');
        get diagnostics v_n = row_count;
      end if;
      v_closed := v_closed + v_n;
      continue;
    end if;

    v_name := nullif(btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')), '');
    v_init := upper(left(btrim(coalesce(l.first_name, '')), 1) || left(btrim(coalesce(l.last_name, '')), 1));
    if v_init = '' then v_init := '?'; end if;
    v_title := 'Lead timer due: ' || public.lead_sla_stage_label(l.status) || ' (' || v_init || ')';
    v_desc := coalesce(v_name, 'This lead') || ' has been in ' || public.lead_sla_stage_label(l.status) ||
              ' without being worked, and its ' || v_hours || '-hour timer runs out ' || to_char(v_due, 'Mon DD') || '.' ||
              E'\nOpen the lead: /leads/' || l.id;

    -- the open copies that belong to someone who is no longer a recipient close
    if not coalesce(p_dry_run, true) then
      update public.task t
         set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
             review_note = 'Closed automatically: this lead''s timer now goes to another agent.'
       where t.task_type = 'lead_sla' and t.source_entity_id = l.id and t.status in ('pending', 'rework', 'submitted')
         and not (t.assigned_to in (select x.user_id from public.lead_agent_task_recipients(l.id, v_today) x));
      get diagnostics v_n = row_count;
      v_closed := v_closed + v_n;
    end if;

    for r in select x.user_id from public.lead_agent_task_recipients(l.id, v_today) x loop
      if exists (select 1 from public.task t where t.task_type = 'lead_sla' and t.source_entity_id = l.id
                   and t.assigned_to = r.user_id and t.status in ('pending', 'rework', 'submitted')) then
        if coalesce(p_dry_run, true) then
          select count(*) into v_n from public.task t where t.task_type = 'lead_sla' and t.source_entity_id = l.id
             and t.assigned_to = r.user_id and t.status in ('pending', 'rework', 'submitted')
             and (t.due_date is distinct from v_due or t.title is distinct from v_title);
        else
          update public.task t
             set due_date = v_due, title = v_title, description = v_desc, last_activity_at = now()
           where t.task_type = 'lead_sla' and t.source_entity_id = l.id and t.assigned_to = r.user_id
             and t.status in ('pending', 'rework', 'submitted')
             and (t.due_date is distinct from v_due or t.title is distinct from v_title);
          get diagnostics v_n = row_count;
        end if;
        v_moved := v_moved + v_n;
      else
        if not coalesce(p_dry_run, true) then
          insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                   assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                   last_activity_at)
          values (v_title, v_desc,
                  'Work the lead (call, log an update, set a follow-up date, or move the stage), then mark this done. '
                  'Marking it done counts as working the lead and restarts its timer. If another agent got the same '
                  'task, theirs closes too.',
                  v_due, 'normal', 'auto', 'lead_sla', r.user_id, r.user_id, 'pending', 'lead', l.id, now())
          on conflict do nothing;
          get diagnostics v_n = row_count;
          v_created := v_created + v_n;
        else
          v_created := v_created + 1;
        end if;
      end if;
    end loop;
  end loop;

  perform set_config('app.lead_sla_sync', v_prev, true);
  return jsonb_build_object('ok', true, 'dry_run', coalesce(p_dry_run, true), 'today', v_today,
                            'created', v_created, 'moved', v_moved, 'closed', v_closed);
end;
$$;

revoke all on function public.lead_sla_sync(boolean, uuid, date) from public, anon, authenticated;

-- A lead save re-checks that lead's timer task. Never stops the save.
create or replace function public.lead_sla_sync_on_lead()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if current_setting('app.lead_sla_sync', true) = 'on' then return null; end if;
  begin
    perform public.lead_sla_sync(false, new.id, null);
  exception when others then
    raise warning 'lead_sla_sync failed for lead %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.lead_sla_sync_on_lead() from public, anon, authenticated;

create or replace trigger trg_lead_sla_sync
  after update of status, last_activity_at, stage_entered_at, snooze_until, assigned_agent on public.lead
  for each row execute function public.lead_sla_sync_on_lead();

-- Mark done on a timer task = the lead was worked: stamp last_activity_at (which restarts the timer and, through
-- the lead trigger, closes the other copy) and log it on the lead.
create or replace function public.lead_sla_task_done()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if current_setting('app.lead_sla_sync', true) = 'on' then return null; end if;
  begin
    insert into public.lead_event (lead_id, event_type, detail, actor_user_id, occurred_at)
    values (new.source_entity_id, 'activity', 'Lead timer task marked done.',
            coalesce(public.effective_actor_uuid(auth.uid())::text, new.assigned_to::text), now());
    update public.lead set last_activity_at = now() where id = new.source_entity_id;
  exception when others then
    raise warning 'lead_sla_task_done failed for task %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.lead_sla_task_done() from public, anon, authenticated;

create or replace trigger trg_task_lead_sla_done
  after update of status on public.task
  for each row
  when (new.task_type = 'lead_sla' and new.status = 'approved' and old.status is distinct from 'approved'
        and new.source_entity_id is not null)
  execute function public.lead_sla_task_done();

-- Every morning, Monday-Friday, 15:10 UTC (07:10 PST): the timers that run out today get their task.
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - lead-sla-tasks-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'lead-sla-tasks-daily') then
    return;
  end if;
  perform cron.schedule('lead-sla-tasks-daily', '10 15 * * 1-5', 'select public.lead_sla_sync(false);');
end $$;
