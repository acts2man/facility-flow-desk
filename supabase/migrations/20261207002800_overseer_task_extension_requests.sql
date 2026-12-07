-- Overseer task extension requests: an Administrator Overseer cannot move the due date of her own task;
-- she asks once, with a reason and a new date, and an approver decides.
--
-- DRAFT, pending owner approval. Not live until merged. Applied by the Supabase "Deploy to production" step on merge
-- (CLAUDE.md section 0A); never by MCP apply_migration.
-- Doc: docs/OVERSEER_TASK_EXTENSIONS.md. Rollback: supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql.
-- Proof: bash scripts/verify-overseer-extension-requests-sql.sh (throwaway Postgres; every check runs inside a transaction that rolls back).
--
-- What this adds, in order:
--   1. task.original_due_date (nullable). Stamped by the database on the FIRST due-date change of an overseer-assigned task.
--   2. v_task_metrics.days_late reads coalesce(original_due_date, due_date). Nothing else in the view changes.
--   3. task_due_date_guard (BEFORE UPDATE on task):
--        - an overseer cannot change due_date on a task assigned to her, by any route (screen, direct API call);
--        - nobody signed in can change the due date of a past_due_timesheets task (the generator is the only writer);
--        - original_due_date is written by the system only.
--      The one door through is the transaction flag app.task_extension_rpc, set by task_extension_decide() (same style as
--      app.recurring_task_rpc). walkthrough_item, mar_check_item and recurring_task keep their own guards untouched, and this
--      trigger returns early for those types so their answers (error text, stamping) are exactly what they were.
--   4. task_extension_request (one row per task, ever) + RPCs task_extension_submit / task_extension_decide / task_extension_inbox.
--      Approvers resolve BY ROLE (pcp_chase_recipients pattern), never by name.
--   5. task_event becomes append-only for signed-in users (UPDATE and DELETE policies and privileges removed; trigger backstop).
--
-- Not touched: assigned_to rules (canReassignTask), task_reassignment_request, the recurring / walkthrough / MAR guards, the
-- reminder sweep, any system_alert, any e-mail. No alert or e-mail is written by this migration.

-- ── 1. the column ───────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.task add column if not exists original_due_date date;

comment on column public.task.original_due_date is
  'The due date the task had BEFORE its first change, stamped by task_due_date_guard (only for a task assigned to an Administrator Overseer, or when an approved extension moves it). NULL = the due date never moved. Read by v_task_metrics.days_late.';

-- ── 2. who is an overseer, by user id (the existing overseer_lock_applies() reads auth.uid(); the stamp needs "the assignee") ──
create or replace function public.task_assignee_is_overseer(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_user is not null and exists (
    select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = p_user
       and public.normalize_role(fa.assigned_role) = 'home_overseer');
$$;

revoke all on function public.task_assignee_is_overseer(uuid) from public, anon;
grant execute on function public.task_assignee_is_overseer(uuid) to authenticated, service_role;

-- ── 3. the due-date guard ────────────────────────────────────────────────────────────────────────────────────────────
-- SECURITY INVOKER on purpose: current_user must stay the caller's role ('authenticated' for a signed-in request, the owner or
-- service_role for the schedulers), exactly as in task_walkthrough_item_guard.
create or replace function public.task_due_date_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_rpc    boolean := coalesce(current_setting('app.task_extension_rpc', true), '') = 'on';
  v_uid    uuid    := auth.uid();
  v_signed boolean := current_user in ('authenticated', 'anon');
begin
  if not v_rpc then
    -- The record of the original date is the system's. A signed-in caller never writes it.
    if v_signed and new.original_due_date is distinct from old.original_due_date then
      raise exception 'The original due date is recorded by the system and cannot be edited.'
        using errcode = '42501';
    end if;

    -- Walkthrough, MAR-check and recurring tasks already have their own due-date guards (and their own error text). Leave them exactly
    -- as they are: no second answer from this trigger, no stamp. (Requirement 6: those due dates stay locked exactly as today.)
    if coalesce(old.task_type, 'task') in ('walkthrough_item', 'mar_check_item', 'recurring_task')
       or coalesce(new.task_type, 'task') in ('walkthrough_item', 'mar_check_item', 'recurring_task') then
      return new;
    end if;

    -- The past-due time report list is generated daily; its due date is set by the generator only.
    if v_signed
       and new.due_date is distinct from old.due_date
       and (old.task_type = 'past_due_timesheets' or new.task_type = 'past_due_timesheets') then
      raise exception 'The due date of a past-due time report task is set by the system.'
        using errcode = '42501';
    end if;

    -- An Administrator Overseer cannot move the due date of a task assigned to her. She asks for more time instead.
    if new.due_date is distinct from old.due_date
       and v_uid is not null
       and old.assigned_to = v_uid
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot change the due date of your own task. Use "Ask for more time" on the task.'
        using errcode = '42501';
    end if;
  end if;

  -- Stamp the original date on the FIRST change (any route that got this far: an approved extension, or an executive's edit of an
  -- overseer's task). One place, so there is one definition of "original".
  if new.due_date is distinct from old.due_date
     and new.original_due_date is null
     and old.original_due_date is null
     and (v_rpc or public.task_assignee_is_overseer(old.assigned_to)) then
    new.original_due_date := old.due_date;
  end if;

  return new;
end;
$$;

revoke all on function public.task_due_date_guard() from public, anon, authenticated;

drop trigger if exists trg_task_due_date_guard on public.task;
create trigger trg_task_due_date_guard
  before update of due_date, original_due_date on public.task
  for each row
  when (new.due_date is distinct from old.due_date or new.original_due_date is distinct from old.original_due_date)
  execute function public.task_due_date_guard();

-- ── 4. v_task_metrics: days_late measured from the ORIGINAL due date when there is one ─────────────────────────────────
-- Same columns, order and types as live (read 2026-12-07). Only the two days_late expressions changed. is_overdue still reads
-- due_date: an extended task is not overdue until its new date.
create or replace view public.v_task_metrics
with (security_invoker = true)
as
 SELECT id AS task_id,
    title,
    assigned_to AS assignee,
    reviewer_id AS reviewer,
    assigned_by,
    priority,
    status,
    due_date,
    created_at,
    first_submitted_at,
    closed_at,
    last_activity_at,
    COALESCE(rework_count, 0) AS rework_count,
        CASE
            WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_first_submit,
        CASE
            WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_close,
        CASE
            WHEN due_date IS NULL THEN 0
            WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - COALESCE(original_due_date, due_date))
            ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - COALESCE(original_due_date, due_date))
        END AS days_late,
        CASE
            WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date)
            ELSE NULL::integer
        END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type,
    error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
        CASE
            WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text)
            ELSE NULL::text
        END AS closed_month
   FROM task t;

-- ── 5. the request table (task_reassignment_request shape, with a due-date pair instead of an assignee pair) ──────────────
create table if not exists public.task_extension_request (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null references public.task(id) on delete cascade,
  requested_by        uuid not null references public.user_profile(id),
  -- The date the overseer asks for, and the date the task had when she asked.
  requested_due_date  date not null,
  previous_due_date   date not null,
  -- Her reason in her own words, 20 to 500 characters.
  reason              text not null,
  status              text not null default 'pending',
  requested_at        timestamptz not null default now(),
  resolved_by         uuid references public.user_profile(id),
  resolved_at         timestamptz,
  -- Required for a decline.
  resolution_note     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- ONE request per task, ever (a decline does not buy a second try).
  constraint task_extension_request_one_per_task unique (task_id),
  constraint task_extension_request_status_check check (status in ('pending', 'approved', 'declined')),
  constraint task_extension_request_reason_check check (char_length(btrim(reason)) between 20 and 500),
  constraint task_extension_request_later_check check (requested_due_date > previous_due_date),
  constraint task_extension_request_resolved_check
    check ((status = 'pending') = (resolved_at is null and resolved_by is null)),
  constraint task_extension_request_decline_note_check
    check (status <> 'declined' or char_length(btrim(coalesce(resolution_note, ''))) > 0)
);

comment on table public.task_extension_request is
  'One extension request per task, ever. Written ONLY by task_extension_submit() / task_extension_decide(); no client write grant. Read by the requester and by approvers resolved by role.';

drop trigger if exists trg_task_extension_request_touch on public.task_extension_request;
create trigger trg_task_extension_request_touch
  before update on public.task_extension_request
  for each row execute function public.task_reassignment_request_touch();   -- the existing generic updated_at toucher

-- ── 6. approvers, BY ROLE (pcp_chase_recipients pattern: home match, else every holder, else the platform owner) ─────────────
--   Team Lead     = compliance_manager. A Team Lead whose care_home_id is the task's home wins; with none, every active Team Lead.
--   Home Director = home_director.
--   Operations    = the `operations` token (assigned or additional role), the seat that already routes task reassignments.
--   Nobody        = the platform owner, never an unrouted request.
-- Never a name. A holder who is inactive or has exclude_from_task_assignment is skipped; the requester is never her own approver.
create or replace function public.task_extension_approvers(p_task_id uuid)
returns table(user_id uuid, email text, routed_by text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_fac uuid;
  v_requester uuid;
begin
  select t.facility_id, t.assigned_to into v_fac, v_requester from public.task t where t.id = p_task_id;

  return query
  with holders as (
    select up.id as uid, lower(up.email) as em, public.normalize_role(fa.assigned_role) as arole,
           nullif(btrim(fa.care_home_id), '') as home,
           (case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) as extra
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and up.id is distinct from v_requester
  ),
  tl_home as (
    select h.uid, h.em, 'home_team_lead'::text as via from holders h
     where h.arole = 'compliance_manager' and v_fac is not null and h.home = v_fac::text
  ),
  tl_all as (
    select h.uid, h.em, 'all_team_leads'::text as via from holders h
     where h.arole = 'compliance_manager' and not exists (select 1 from tl_home)
  ),
  hd as (
    select h.uid, h.em, 'home_director'::text as via from holders h where h.arole = 'home_director'
  ),
  ops as (
    select h.uid, h.em, 'operations'::text as via from holders h
     where h.arole = 'operations' or h.extra ? 'operations'
  ),
  everyone as (
    select * from tl_home union all select * from tl_all union all select * from hd union all select * from ops
  )
  select distinct on (e.uid) e.uid, e.em, e.via from everyone e order by e.uid, e.via;
  if found then
    return;
  end if;

  return query
  select up.id, lower(up.email), 'fallback_platform_owner'::text
    from public.user_profile up
   where up.id = public.weekly_insurance_platform_owner()
     and up.id is distinct from v_requester;
end;
$$;

revoke all on function public.task_extension_approvers(uuid) from public, anon, authenticated;

-- May the signed-in login decide a request on this task? An approver above, or the executive tier (executive_director /
-- app_manager: they can already edit any due date, so this widens nothing; reused from can_manage_recurring_tasks, not copied).
create or replace function public.can_decide_task_extension(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and (public.can_manage_recurring_tasks()
          or exists (select 1 from public.task_extension_approvers(p_task_id) a where a.user_id = auth.uid()));
$$;

revoke all on function public.can_decide_task_extension(uuid) from public, anon;
grant execute on function public.can_decide_task_extension(uuid) to authenticated, service_role;

-- ── 7. row security for the request table ───────────────────────────────────────────────────────────────────────────────
-- Read: the requester, and whoever may decide. Write: nobody signed in (the two RPCs run as the owner). One policy per command.
alter table public.task_extension_request enable row level security;

revoke all on public.task_extension_request from public, anon, authenticated;
grant select on public.task_extension_request to authenticated;

drop policy if exists task_extension_request_select on public.task_extension_request;
create policy task_extension_request_select on public.task_extension_request
  for select to authenticated
  using (requested_by = (select auth.uid()) or public.can_decide_task_extension(task_id));

drop policy if exists task_extension_request_no_client_insert on public.task_extension_request;
create policy task_extension_request_no_client_insert on public.task_extension_request
  for insert to authenticated with check (false);

drop policy if exists task_extension_request_no_client_update on public.task_extension_request;
create policy task_extension_request_no_client_update on public.task_extension_request
  for update to authenticated using (false) with check (false);

drop policy if exists task_extension_request_no_client_delete on public.task_extension_request;
create policy task_extension_request_no_client_delete on public.task_extension_request
  for delete to authenticated using (false);

-- ── 8. the overseer files ONE request ────────────────────────────────────────────────────────────────────────────────────
create or replace function public.task_extension_submit(p_task_id uuid, p_new_due_date date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_task   public.task%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_id     uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to ask for more time.' using errcode = '42501';
  end if;
  if not (select public.overseer_lock_applies()) then
    raise exception 'Only an Administrator Overseer asks for more time this way.' using errcode = '42501';
  end if;

  select * into v_task from public.task t where t.id = p_task_id for update;
  if not found or v_task.assigned_to is distinct from v_uid then
    raise exception 'You can ask for more time only on a task assigned to you.' using errcode = '42501';
  end if;
  -- Ordinary tasks only. Walkthrough, MAR check, recurring and past-due-report tasks keep their own fixed dates.
  if coalesce(v_task.task_type, 'task') <> 'task' then
    raise exception 'This kind of task has a fixed due date and cannot be extended.' using errcode = '42501';
  end if;
  if v_task.status not in ('pending', 'rework') then
    raise exception 'This task is already closed or waiting for review.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 20 or char_length(v_reason) > 500 then
    raise exception 'Say why you need more time, in 20 to 500 characters.' using errcode = '22023';
  end if;
  if p_new_due_date is null or p_new_due_date <= v_task.due_date or p_new_due_date < v_today then
    raise exception 'Pick a new due date after the current one (and not in the past).' using errcode = '22023';
  end if;
  if exists (select 1 from public.task_extension_request r where r.task_id = p_task_id) then
    raise exception 'This task already has an extension request. Only one request is allowed per task.'
      using errcode = '23505';
  end if;

  begin
    insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason)
    values (p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'This task already has an extension request. Only one request is allowed per task.'
      using errcode = '23505';
  end;

  -- The history line is written HERE, by the database, not by the browser.
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'extension_requested', public.effective_actor_uuid(v_uid),
          'Asked to move the due date from ' || to_char(v_task.due_date, 'FMMon FMDD, YYYY') || ' to '
          || to_char(p_new_due_date, 'FMMon FMDD, YYYY') || '. Reason: ' || v_reason);

  return jsonb_build_object('ok', true, 'request_id', v_id, 'status', 'pending');
end;
$$;

revoke all on function public.task_extension_submit(uuid, date, text) from public, anon;
grant execute on function public.task_extension_submit(uuid, date, text) to authenticated;

-- ── 9. an approver decides (first decision wins) ───────────────────────────────────────────────────────────────────────────
-- Approving applies the new date, stamps original_due_date (task_due_date_guard), clears reminder_stage and last_reminder_at so the
-- reminder sweep starts counting again from the new date, and writes the task_event, all in this one transaction.
create or replace function public.task_extension_decide(p_request_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_req   public.task_extension_request%rowtype;
  v_task  public.task%rowtype;
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor uuid;
  v_now_status text;
begin
  if v_uid is null then
    raise exception 'Sign in to decide a request.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'A decision is approved or declined.' using errcode = '22023';
  end if;

  select * into v_req from public.task_extension_request r where r.id = p_request_id;
  if not found then
    raise exception 'That extension request does not exist.' using errcode = 'P0002';
  end if;
  if not public.can_decide_task_extension(v_req.task_id) then
    raise exception 'You are not an approver for this request.' using errcode = '42501';
  end if;
  if v_uid = v_req.requested_by then
    raise exception 'You cannot decide your own request.' using errcode = '42501';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Say why you are declining.' using errcode = '22023';
  end if;

  -- Someone already decided it: report that (the claimReassignmentDecision answer), never an error about the task's NEW state.
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_req.status);
  end if;

  select * into v_task from public.task t where t.id = v_req.task_id for update;

  if p_decision = 'approved' then
    -- Checked BEFORE the claim, so a refusal leaves the request pending (the approver can still decline it).
    if not found or v_task.status not in ('pending', 'rework') then
      raise exception 'The task is already closed or waiting for review, so it cannot be extended.' using errcode = '22023';
    end if;
    if v_task.assigned_to is distinct from v_req.requested_by then
      raise exception 'The task has moved to someone else since this was requested. Decline it.' using errcode = '22023';
    end if;
    if v_task.due_date >= v_req.requested_due_date then
      raise exception 'The task is already due on or after the requested date. Decline it.' using errcode = '22023';
    end if;
    if coalesce(v_task.task_type, 'task') <> 'task' then
      raise exception 'This kind of task has a fixed due date and cannot be extended.' using errcode = '42501';
    end if;
  end if;

  v_actor := public.effective_actor_uuid(v_uid);

  -- Compare-and-set on status = 'pending' (the claimReassignmentDecision pattern, done in the database).
  update public.task_extension_request r
     set status = p_decision, resolved_by = v_actor, resolved_at = now(), resolution_note = v_note
   where r.id = p_request_id and r.status = 'pending'
  returning * into v_req;
  if not found then
    select r.status into v_now_status from public.task_extension_request r where r.id = p_request_id;
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_now_status);
  end if;

  if v_req.status = 'approved' then
    perform set_config('app.task_extension_rpc', 'on', true);
    update public.task
       set due_date         = v_req.requested_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = v_req.task_id;
    perform set_config('app.task_extension_rpc', 'off', true);

    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_approved', v_actor,
            'Due date moved from ' || to_char(v_req.previous_due_date, 'FMMon FMDD, YYYY') || ' to '
            || to_char(v_req.requested_due_date, 'FMMon FMDD, YYYY') || '.'
            || case when v_note is not null then ' Note: ' || v_note else '' end);
  else
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_declined', v_actor,
            'Extension to ' || to_char(v_req.requested_due_date, 'FMMon FMDD, YYYY') || ' declined. Reason: ' || v_note);
  end if;

  return jsonb_build_object('ok', true, 'claimed', true, 'status', v_req.status,
                            'due_date', case when v_req.status = 'approved' then v_req.requested_due_date else v_task.due_date end);
end;
$$;

revoke all on function public.task_extension_decide(uuid, text, text) from public, anon;
grant execute on function public.task_extension_decide(uuid, text, text) to authenticated;

-- ── 10. the approver's inbox ───────────────────────────────────────────────────────────────────────────────────────────────────
-- A Team Lead cannot read an overseer's task through can_see_task, so the queue comes from here: pending requests this login may
-- decide, with only what is needed to decide (title, dates, reason, who asked).
create or replace function public.task_extension_inbox()
returns table(request_id uuid, task_id uuid, task_title text, requester_id uuid, requester_name text,
              previous_due_date date, requested_due_date date, reason text, requested_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id, r.task_id, t.title, r.requested_by,
         nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
         r.previous_due_date, r.requested_due_date, r.reason, r.requested_at
    from public.task_extension_request r
    join public.task t on t.id = r.task_id
    left join public.user_profile up on up.id = r.requested_by
   where r.status = 'pending'
     and r.requested_by is distinct from auth.uid()
     and public.can_decide_task_extension(r.task_id)
   order by r.requested_at, r.id;
$$;

revoke all on function public.task_extension_inbox() from public, anon;
grant execute on function public.task_extension_inbox() to authenticated;

-- ── 11. task_event is append-only for signed-in users ─────────────────────────────────────────────────────────────────────────
-- Live had UPDATE and DELETE policies (any login that can see the task could rewrite or erase its history). Nothing in the app,
-- the edge functions or any SQL function updates or deletes a task_event row (searched 2026-12-07), so nothing is lost. The
-- foreign-key cascade when a task is deleted runs as the table owner and is unaffected. service_role and the owner are unchanged.
drop policy if exists task_event_update on public.task_event;
drop policy if exists task_event_delete on public.task_event;
revoke update, delete on public.task_event from public, anon, authenticated;

create or replace function public.task_event_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'The task history cannot be edited or deleted.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function public.task_event_append_only() from public, anon, authenticated;

drop trigger if exists trg_task_event_append_only on public.task_event;
create trigger trg_task_event_append_only
  before update or delete on public.task_event
  for each row execute function public.task_event_append_only();
