-- ─────────────────────────────────────────────────────────────────────────────
-- Placement approval, round 2 (owner asks 2026-12-28, after the first task went to the Home Director):
--   1. Every approval request goes to the Home Director(s) AND every Executive Director (by role, never by
--      name). Each gets their own copy; the first Approve / Deny closes every copy (unchanged close rule).
--   2. The agent who asked for approval is the task's assigned_by, so they can open the task and are
--      notified of questions posted on it (task comments notify the other parties). Read from the lead's
--      latest 'approval_requested' lead_event, else the signed-in caller.
--   3. Once decided, the agent who asked gets ONE task saying approved or denied (with the reason), so they
--      know without opening the lead: task_type 'placement_decision_notice', reviewer = assignee, so Mark done
--      closes it; it also closes by itself when the lead is placed or closed. The decider's name comes from
--      user_profile through effective_actor_uuid(), never the free-text approval_decided_by.
--   4. Task wording now points at the task's own buttons (the screen adds the assessments, Approve / Deny and
--      Ask a question inside the task; Mark done is not offered on an approval task).
--   5. Backfill: copies for any lead still pending, and a decision notice for leads decided in the last 2 days
--      whose agent never got one (today: one test lead).
--   6. Once a lead is Placed, Resident Services gets a task to convert it to a resident (placement agents can't
--      open the conversion; owner report 2026-12-28: Jose placed a lead and saw no Convert button). One copy per
--      active primary resident_services_coordinator, plus a Team Lead who also holds that role (by role); it closes for everyone when the lead is converted
--      (lead.converted_resident_id set), placed at an outside facility, or moved off Placed. Mark done closes one copy.
-- Writes task / task_event only. Touches no billing table. lead is read, never written.
-- ─────────────────────────────────────────────────────────────────────────────

create unique index if not exists uq_task_placement_decision_notice_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'placement_decision_notice' and status in ('pending', 'rework', 'submitted');


-- ── 1. who approves: Home Directors + Executive Directors ─────────────────────
create or replace function public.placement_approval_task_recipients()
returns table (user_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
     and public.normalize_role(fa.assigned_role) in ('home_director', 'executive_director');
$$;

revoke all on function public.placement_approval_task_recipients() from public, anon, authenticated;


-- ── helpers ───────────────────────────────────────────────────────────────────
create or replace function public.placement_approval_requester(p_lead_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- lead_event.actor_user_id is text; only a well-formed uuid counts.
  select public.effective_actor_uuid(e.actor_user_id::uuid)
    from public.lead_event e
   where e.lead_id = p_lead_id and e.event_type = 'approval_requested' and e.actor_user_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   order by e.occurred_at desc nulls last
   limit 1;
$$;

revoke all on function public.placement_approval_requester(uuid) from public, anon, authenticated;

create or replace function public.placement_user_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')
    from public.user_profile up where up.id = p_user;
$$;

revoke all on function public.placement_user_name(uuid) from public, anon, authenticated;


-- ── 2. make the approval copies for one lead ─────────────────────────────────
create or replace function public.placement_approval_tasks_open(p_lead_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead      record;
  v_name      text;
  v_initials  text;
  v_requester uuid;
  v_req_name  text;
  v_due       date := (now() at time zone 'America/Los_Angeles')::date + 1;
  v_created   integer := 0;
  v_id        uuid;
  r           record;
begin
  select id, first_name, last_name into v_lead from public.lead where id = p_lead_id;
  if not found then return 0; end if;

  -- The submit screen updates the lead BEFORE it writes its lead_event, so while the trigger runs the
  -- signed-in caller is the requester; the event is the source for a backfill.
  v_requester := coalesce(public.effective_actor_uuid(auth.uid()), public.placement_approval_requester(p_lead_id));
  v_req_name := public.placement_user_name(v_requester);
  v_name := nullif(btrim(coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, '')), '');
  v_initials := coalesce(nullif(upper(left(btrim(coalesce(v_lead.first_name, '')), 1) ||
                                      left(btrim(coalesce(v_lead.last_name, '')), 1)), ''), 'lead');

  for r in select user_id from public.placement_approval_task_recipients() loop
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             last_activity_at)
    values ('Approve placement (' || v_initials || ')',
            'Placement approval requested for ' || coalesce(v_name, 'this lead') ||
              coalesce(' by ' || v_req_name, '') || '.' ||
              E'\nOpen the Pre-Assessment and Full Assessment below, then press Approve or Deny. ' ||
              'Use Ask a question if something is unclear; the agent is told and the request stays open.',
            'Approve or deny the placement with the buttons in this task. It closes for everyone once one person decides.',
            v_due, 'high', 'auto', 'placement_approval',
            r.user_id, coalesce(v_requester, r.user_id), r.user_id, 'pending', 'lead', p_lead_id, now())
    on conflict do nothing
    returning id into v_id;
    if v_id is not null then
      v_created := v_created + 1;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_id, 'created', null, 'pending', coalesce(v_requester, r.user_id), 'Placement approval requested');
      v_id := null;
    end if;
  end loop;
  return v_created;
end;
$$;

revoke all on function public.placement_approval_tasks_open(uuid) from public, anon, authenticated;


-- ── 3. tell the agent who asked ──────────────────────────────────────────────
create or replace function public.placement_decision_notice_open(p_lead_id uuid, p_outcome text, p_decider uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead      record;
  v_requester uuid := public.placement_approval_requester(p_lead_id);
  v_decider   text := coalesce(public.placement_user_name(public.effective_actor_uuid(p_decider)), 'an approver');
  v_initials  text;
  v_name      text;
  v_when      text := to_char(now() at time zone 'America/Los_Angeles', 'Mon FMDD, FMHH12:MI AM') || ' PT';
  v_due       date := (now() at time zone 'America/Los_Angeles')::date + 1;
  v_id        uuid;
begin
  if p_outcome not in ('approved', 'denied') or v_requester is null then return 0; end if;
  if v_requester = public.effective_actor_uuid(p_decider) then return 0; end if; -- decided their own request
  select id, first_name, last_name, approval_note, approval_decided_at into v_lead from public.lead where id = p_lead_id;
  if not found then return 0; end if;
  v_when := to_char(coalesce(v_lead.approval_decided_at, now()) at time zone 'America/Los_Angeles', 'Mon FMDD, FMHH12:MI AM') || ' PT';
  v_name := coalesce(nullif(btrim(coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, '')), ''), 'this lead');
  v_initials := coalesce(nullif(upper(left(btrim(coalesce(v_lead.first_name, '')), 1) ||
                                      left(btrim(coalesce(v_lead.last_name, '')), 1)), ''), 'lead');

  -- An older notice still open for this lead (decided, re-submitted, decided again) is replaced.
  update public.task t
     set status = 'cancelled', closed_at = now(), last_activity_at = now(),
         review_note = 'Replaced by a newer decision on ' || v_when
   where t.task_type = 'placement_decision_notice' and t.source_entity_id = p_lead_id
     and t.status in ('pending', 'rework', 'submitted');

  insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                           assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                           last_activity_at)
  values (case p_outcome when 'approved' then 'Placement approved (' else 'Placement denied (' end || v_initials || ')',
          case p_outcome
            when 'approved' then 'The placement for ' || v_name || ' was approved by ' || v_decider || ' on ' || v_when || '.' ||
                                 case when public.is_mc_lt_lead(p_lead_id)
                                   then E'\nNext (MasterCare Long-Term): when MasterCare approves the Wrap packet, press ''Wrap approved'' on the MasterCare card and upload the approved SBA. Then move the lead to Placed.'
                                   else E'\nNext: open the lead card and move the lead to Placed. That opens the move-in form.' end
            else 'The placement for ' || v_name || ' was denied by ' || v_decider || ' on ' || v_when || '.' ||
                 coalesce(E'\nReason: ' || nullif(btrim(v_lead.approval_note), ''), '') ||
                 E'\nNext: fix what the reason says, then press Submit for approval again on the lead card.'
          end,
          case p_outcome
            when 'approved' then 'Move the lead to Placed. This closes by itself when the lead is placed, or press Mark done.'
            else 'Fix it and submit again, or close the lead. Press Mark done when handled.'
          end,
          v_due, 'normal', 'auto', 'placement_decision_notice',
          v_requester, coalesce(public.effective_actor_uuid(p_decider), v_requester), v_requester, 'pending',
          'lead', p_lead_id, now())
  on conflict do nothing
  returning id into v_id;
  if v_id is null then return 0; end if;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (v_id, 'created', null, 'pending', coalesce(public.effective_actor_uuid(p_decider), v_requester),
          'Placement ' || p_outcome);
  return 1;
end;
$$;

revoke all on function public.placement_decision_notice_open(uuid, text, uuid) from public, anon, authenticated;



-- ── 3b. Resident Services: convert a placed lead ─────────────────────────────
create unique index if not exists uq_task_lead_convert_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'lead_convert_to_resident' and status in ('pending', 'rework', 'submitted');

create or replace function public.lead_convert_tasks_open(p_lead_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead record; v_initials text; v_name text; v_agent uuid; v_agent_name text;
  v_due date := (now() at time zone 'America/Los_Angeles')::date + 1;
  v_created integer := 0; v_id uuid; r record;
begin
  select id, first_name, last_name, status, converted_resident_id into v_lead from public.lead where id = p_lead_id;
  if not found or v_lead.status <> 'placed' or v_lead.converted_resident_id is not null then return 0; end if;
  if exists (select 1 from public.outside_placement op where op.lead_id = p_lead_id and op.status <> 'cancelled') then return 0; end if;
  v_agent := coalesce(public.effective_actor_uuid(auth.uid()), public.placement_approval_requester(p_lead_id));
  v_agent_name := public.placement_user_name(v_agent);
  v_name := coalesce(nullif(btrim(coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, '')), ''), 'this lead');
  v_initials := coalesce(nullif(upper(left(btrim(coalesce(v_lead.first_name, '')), 1) || left(btrim(coalesce(v_lead.last_name, '')), 1)), ''), 'lead');
  for r in
    select distinct up.id as user_id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
       and (public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
            -- A Team Lead who also holds Resident Services (owner 2026-12-18: moving into that seat, full function in both).
            or (public.normalize_role(fa.assigned_role) = 'compliance_manager'
                and coalesce(fa.additional_roles::jsonb, '[]'::jsonb) ? 'resident_services_coordinator'))
  loop
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id, last_activity_at)
    values ('Convert placed lead to resident (' || v_initials || ')',
            v_name || ' was moved to Placed' || coalesce(' by ' || v_agent_name, '') || '.' ||
              E'\nOpen the lead card and press Convert to Resident (the move-in form), then run activation.',
            'Closes by itself for everyone once the lead is converted to a resident.',
            v_due, 'high', 'auto', 'lead_convert_to_resident',
            r.user_id, coalesce(v_agent, r.user_id), r.user_id, 'pending', 'lead', p_lead_id, now())
    on conflict do nothing
    returning id into v_id;
    if v_id is not null then
      v_created := v_created + 1;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_id, 'created', null, 'pending', coalesce(v_agent, r.user_id), 'Lead placed');
      v_id := null;
    end if;
  end loop;
  return v_created;
end;
$$;

revoke all on function public.lead_convert_tasks_open(uuid) from public, anon, authenticated;

create or replace function public.lead_convert_tasks_close(p_lead_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_n integer;
begin
  update public.task t
     set status = 'approved', reviewed_at = coalesce(t.reviewed_at, now()), closed_at = coalesce(t.closed_at, now()),
         last_activity_at = now(), review_note = 'Closed automatically - ' || p_reason
   where t.task_type = 'lead_convert_to_resident' and t.source_entity_id = p_lead_id
     and t.status in ('pending', 'rework', 'submitted');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function public.lead_convert_tasks_close(uuid, text) from public, anon, authenticated;

create or replace function public.lead_convert_tasks_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if new.converted_resident_id is not null and old.converted_resident_id is null then
      perform public.lead_convert_tasks_close(new.id, 'lead converted to a resident');
    elsif new.status = 'placed' and old.status is distinct from 'placed' then
      perform public.lead_convert_tasks_open(new.id);
    elsif old.status = 'placed' and new.status is distinct from 'placed' then
      perform public.lead_convert_tasks_close(new.id, 'lead moved off Placed');
    end if;
  exception when others then
    raise warning 'lead_convert_tasks_sync failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.lead_convert_tasks_sync() from public, anon, authenticated;

create or replace trigger trg_lead_convert_tasks
  after update of status, converted_resident_id on public.lead
  for each row
  execute function public.lead_convert_tasks_sync();

-- An outside placement means there is nothing to convert.
create or replace function public.outside_placement_close_convert_tasks()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if new.lead_id is not null and new.status <> 'cancelled' then
      perform public.lead_convert_tasks_close(new.lead_id, 'placed at an outside facility');
    end if;
  exception when others then
    raise warning 'outside_placement_close_convert_tasks failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.outside_placement_close_convert_tasks() from public, anon, authenticated;

create or replace trigger trg_outside_placement_close_convert_tasks
  after insert or update of lead_id, status on public.outside_placement
  for each row
  execute function public.outside_placement_close_convert_tasks();

-- ── 4. the trigger on lead (close rule unchanged; adds the notice) ────────────
create or replace function public.lead_placement_approval_tasks_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if new.status in ('placed', 'closed_lost') and old.status is distinct from new.status then
      perform public.placement_approval_tasks_close(new.id, 'lead_closed');
      update public.task t
         set status = 'approved', reviewed_at = coalesce(t.reviewed_at, now()), closed_at = coalesce(t.closed_at, now()),
             last_activity_at = now(),
             review_note = 'Closed automatically - lead ' || case new.status when 'placed' then 'placed' else 'closed' end
       where t.task_type = 'placement_decision_notice' and t.source_entity_id = new.id
         and t.status in ('pending', 'rework', 'submitted');
    elsif new.approval_status is distinct from old.approval_status then
      if new.approval_status = 'pending' then
        perform public.placement_approval_tasks_open(new.id);
      elsif old.approval_status = 'pending' then
        perform public.placement_approval_tasks_close(new.id, coalesce(new.approval_status, 'cleared'));
        perform public.placement_decision_notice_open(new.id, new.approval_status, auth.uid());
      end if;
    end if;
  exception when others then
    raise warning 'lead_placement_approval_tasks_sync failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.lead_placement_approval_tasks_sync() from public, anon, authenticated;


-- ── 5. backfill ──────────────────────────────────────────────────────────────
do $$
declare r record;
begin
  -- Pending leads: add the Executive Director copies (existing copies are kept by the unique index).
  for r in select id from public.lead
            where approval_status = 'pending' and status not in ('placed', 'closed_lost')
  loop
    perform public.placement_approval_tasks_open(r.id);
  end loop;

  -- Decided in the last 2 days with no notice yet: tell the agent who asked.
  for r in
    select l.id, l.approval_status,
           (select e.actor_user_id::uuid from public.lead_event e
             where e.lead_id = l.id and e.event_type in ('approval_granted', 'approval_denied')
               and e.actor_user_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             order by e.occurred_at desc nulls last limit 1) as decider
      from public.lead l
     where l.approval_status in ('approved', 'denied')
       and l.status not in ('placed', 'closed_lost')
       and l.approval_decided_at > now() - interval '2 days'
       and exists (select 1 from public.task t where t.task_type = 'placement_approval' and t.source_entity_id = l.id)
       and not exists (select 1 from public.task t where t.task_type = 'placement_decision_notice' and t.source_entity_id = l.id)
  loop
    perform public.placement_decision_notice_open(r.id, r.approval_status, r.decider);
  end loop;

  -- Placed in the last 3 days and not converted: Resident Services gets the convert task.
  for r in select l.id from public.lead l
            where l.status = 'placed' and l.converted_resident_id is null
              and l.updated_at > now() - interval '3 days'
  loop
    perform public.lead_convert_tasks_open(r.id);
  end loop;
end $$;
