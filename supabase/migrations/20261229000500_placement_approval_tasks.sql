-- ─────────────────────────────────────────────────────────────────────────────
-- Placement approval requests become TASKS for the Home Director.
--
-- Owner report (2026-12-28): a lead finished its Full Assessment and was submitted
-- for placement approval, but the Home Director got nothing in her Tasks.
--
-- BEFORE THIS (read on live 2026-12-28): "Submit for approval" on a Decision-stage
-- lead (PlacementApprovalControls.jsx) set lead.approval_status = 'pending', wrote a
-- lead_event and ONE unaddressed system_alert (placement_approval). No task was ever
-- made, so the approver only saw it if she opened the Alert Center or the Pending
-- approvals page.
--
-- WHAT THIS ADDS (database only; no screen change needed, every writer of
-- approval_status is covered because it is a trigger on lead):
--   * lead.approval_status changes TO 'pending' -> one task per active,
--     not-excluded login whose PRIMARY role is home_director (by role, never a name).
--     Nobody holds it -> every active executive_director instead. task_type
--     'placement_approval', source = the lead, due the next calendar day (Pacific),
--     reviewer = assignee. Description has the lead's full name (tasks are read
--     through can_see_task); the title carries initials.
--   * approval_status leaves 'pending' (approved / denied / cleared), or the lead is
--     placed or closed -> its open placement_approval tasks close by themselves
--     ('approved' with a note naming the decision, or 'cancelled'), one task_event each.
--   * The one lead pending on live when this applies gets its task now (backfill).
-- The alert is left exactly as it was. Touches no billing table. lead.status is read,
-- never written. A fault here never stops the lead save (WARNING only).
-- ─────────────────────────────────────────────────────────────────────────────

create unique index if not exists uq_task_placement_approval_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'placement_approval' and status in ('pending', 'rework', 'submitted');


-- ── 1. who approves ─────────────────────────────────────────────────────────
create or replace function public.placement_approval_task_recipients()
returns table (user_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with people as (
    select distinct up.id, public.normalize_role(fa.assigned_role) as role
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
       and public.normalize_role(fa.assigned_role) in ('home_director', 'executive_director')
  )
  select p.id from people p
   where p.role = case when exists (select 1 from people where role = 'home_director')
                       then 'home_director' else 'executive_director' end;
$$;

revoke all on function public.placement_approval_task_recipients() from public, anon, authenticated;


-- ── 2. make the tasks for one lead ──────────────────────────────────────────
create or replace function public.placement_approval_tasks_open(p_lead_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead     record;
  v_name     text;
  v_initials text;
  v_actor    uuid := public.effective_actor_uuid(auth.uid());
  v_due      date := (now() at time zone 'America/Los_Angeles')::date + 1;
  v_created  integer := 0;
  v_id       uuid;
  r          record;
begin
  select id, first_name, last_name, approval_requested_by into v_lead from public.lead where id = p_lead_id;
  if not found then return 0; end if;

  v_name := nullif(btrim(coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, '')), '');
  v_initials := coalesce(nullif(upper(left(btrim(coalesce(v_lead.first_name, '')), 1) ||
                                      left(btrim(coalesce(v_lead.last_name, '')), 1)), ''), 'lead');

  for r in select user_id from public.placement_approval_task_recipients() loop
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             last_activity_at)
    values ('Approve placement (' || v_initials || ')',
            'Placement approval requested for ' || coalesce(v_name, 'this lead') ||
              coalesce(' by ' || nullif(btrim(v_lead.approval_requested_by), ''), '') || '.' ||
              E'\nOpen the lead and press Approve or Deny: /leads/' || p_lead_id,
            'Approve or deny the placement on the lead card. This task closes by itself once it is decided.',
            v_due, 'high', 'auto', 'placement_approval',
            r.user_id, coalesce(v_actor, r.user_id), r.user_id, 'pending', 'lead', p_lead_id, now())
    on conflict do nothing
    returning id into v_id;
    if v_id is not null then
      v_created := v_created + 1;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_id, 'created', null, 'pending', coalesce(v_actor, r.user_id), 'Placement approval requested');
      v_id := null;
    end if;
  end loop;
  return v_created;
end;
$$;

revoke all on function public.placement_approval_tasks_open(uuid) from public, anon, authenticated;


-- ── 3. close them once decided ──────────────────────────────────────────────
create or replace function public.placement_approval_tasks_close(p_lead_id uuid, p_outcome text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now    timestamptz := now();
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  v_to     text := case when p_outcome in ('approved', 'denied') then 'approved' else 'cancelled' end;
  v_note   text := case p_outcome
                     when 'approved' then 'Closed automatically - placement approved'
                     when 'denied'   then 'Closed automatically - placement denied'
                     else 'Cancelled automatically - approval no longer pending'
                   end || ' on ' || to_char(now() at time zone 'America/Los_Angeles', 'Mon FMDD, FMHH12:MI AM') || ' PT';
  v_closed integer := 0;
  r        record;
begin
  for r in
    select t.id, t.status, t.assigned_to from public.task t
     where t.task_type = 'placement_approval' and t.source_entity_id = p_lead_id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task t
       set status = v_to,
           reviewed_at = case when v_to = 'approved' then coalesce(t.reviewed_at, v_now) else t.reviewed_at end,
           closed_at = coalesce(t.closed_at, v_now), last_activity_at = v_now, review_note = v_note
     where t.id = r.id and t.status in ('pending', 'rework', 'submitted');
    if not found then continue; end if;
    v_closed := v_closed + 1;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (r.id, v_to, r.status, v_to, coalesce(v_actor, r.assigned_to), v_note);
  end loop;
  return v_closed;
end;
$$;

revoke all on function public.placement_approval_tasks_close(uuid, text) from public, anon, authenticated;


-- ── 4. the trigger on lead ──────────────────────────────────────────────────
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
    elsif new.approval_status is distinct from old.approval_status then
      if new.approval_status = 'pending' then
        perform public.placement_approval_tasks_open(new.id);
      elsif old.approval_status = 'pending' then
        perform public.placement_approval_tasks_close(new.id, coalesce(new.approval_status, 'cleared'));
      end if;
    end if;
  exception when others then
    raise warning 'lead_placement_approval_tasks_sync failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.lead_placement_approval_tasks_sync() from public, anon, authenticated;

create or replace trigger trg_lead_placement_approval_tasks
  after update of approval_status, status on public.lead
  for each row
  execute function public.lead_placement_approval_tasks_sync();


-- ── 5. leads already waiting ────────────────────────────────────────────────
do $$
declare r record;
begin
  for r in select id from public.lead
            where approval_status = 'pending' and status not in ('placed', 'closed_lost')
  loop
    perform public.placement_approval_tasks_open(r.id);
  end loop;
end $$;
