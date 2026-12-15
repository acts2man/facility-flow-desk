-- Overseer task extension requests: an Administrator Overseer cannot move the due date of her own task. She gets ONE free extension on
-- her own (a new date up to 7 days after the current due date, applied at once, approvers are told); every other request on the same
-- task (a date more than 7 days out, or any request once the free one is used) goes to an approver for a decision.
--
-- DRAFT, pending owner approval. Not live until merged. Applied by the Supabase "Deploy to production" step on merge
-- (CLAUDE.md section 0A); never by MCP apply_migration.
-- Doc: docs/OVERSEER_TASK_EXTENSIONS.md. Rollback: supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql.
-- Proof: bash scripts/verify-overseer-extension-requests-sql.sh (throwaway Postgres) and supabase/tests/overseer_extension_requests/05_live_rollback_proof.sql
-- (one DO block that always ends in RAISE EXCEPTION, so nothing persists).
--
-- OWNER RULE (Troy, 2026-12-07):
--   * FREE extension on a task (her one extension without approval): she extends it herself. New date at most 7 days after the current due date, a typed
--     reason of 20 to 500 characters. It applies immediately (original_due_date stamped, reminder_stage and last_reminder_at cleared,
--     one database-written extension_applied event) and sends a HEADS-UP alert (not an approval) to the approvers: Team Leads, the Home
--     Director and the operations token holder. The alert carries NO reason text.
--   * EVERY OTHER request on the task needs approval: a new date MORE than 7 days after the current due date (including any date for a
--     task that is already more than 7 days overdue, where no allowed date is within 7 days of its due date), and any request after the
--     free extension has been used. Filing creates ONE approval_request task (category 'task_extension') and a task_extension_request
--     row. Only task_extension_decide() can decide it; the date does not move until an approver approves. Decline closes the approval
--     task as cancelled with the reason in review_note, and she may ask again.
--   * Owner rule 2026-12-07 (second ruling): her free extension is used up ONLY by a request that actually took the free route (a row of
--     kind 'self_service'). A request that goes to approval because the date is more than 7 days out does NOT use it up, whether it is
--     pending, approved or declined; a later request for a date within 7 days still takes the free route. There is no dead end: a
--     task 10 days overdue can always be sent as an approval request.
--   * One pending request per task at a time. Walkthrough and MAR due dates stay locked exactly as today.
--
-- What this adds, in order:
--   1. task.original_due_date (nullable), written by the database only: stamped on the FIRST change of an overseer-assigned task's
--      due date, whoever made it (her self-service extension, an approved one, or an executive's edit). It is the FIRST ORIGINAL DATE, a
--      record for v_task_metrics.days_late. IT IS NOT THE EXTENSION COUNTER: a date change by an executive, the owner login, the
--      Operations holder, service_role or the table owner stamps it, and must NOT use up her free extension or make the task look
--      "already extended". Nothing else writes it (searched repo and live 2026-12-07).
--      HOW EXTENSIONS ARE COUNTED (owner rule 2026-12-07): from the task_extension_request rows, which only task_extension_submit()
--      can write. Her FIRST (free) extension on a task = no row of kind 'self_service' exists for the task
--      (task_extension_free_available(), read under the task's row lock; a unique index on (task_id) where kind = 'self_service' is
--      the backstop). Once she has made one herself, every later request is kind 'approval'. A request that needs approval only because
--      its date is more than 7 days out is kind 'approval' too and leaves the free extension unused. A date moved by anyone else leaves
--      the count where it was, in both directions: before her extension it leaves it free, after it the next one still needs approval.
--   2. v_task_metrics.days_late reads coalesce(original_due_date, due_date). Nothing else in the view changes.
--   3. task_due_date_guard (BEFORE UPDATE on task, columns due_date, original_due_date, assigned_to):
--        - an overseer cannot change due_date on a task assigned to her, by any route (screen, direct API call);
--        - an overseer cannot move assigned_to AWAY from herself on a task assigned to her (closes "reassign it, edit the date while
--          it is someone else's, take it back"; reassigning goes through Operations / task_reassignment_request);
--        - nobody signed in can change the due date of a past_due_timesheets task (the generator is the only writer);
--        - original_due_date is written by the system only.
--      The one door through is the transaction flag app.task_extension_rpc, honoured only when current_user is not a signed-in role.
--      walkthrough_item, mar_check_item and recurring_task keep their own guards untouched.
--      task_extension_approval_guard (BEFORE INSERT OR UPDATE on task): an approval_request task of category 'task_extension' can be
--      created, approved, cancelled or re-pointed ONLY through the same door, so nobody (the requester, an executive, a script) can
--      approve it by a direct write.
--   4. task_extension_request: one row per request, kind 'self_service' (born applied) or 'approval' (pending, then approved or
--      declined). At most one self-service row per task and at most one pending row per task, both as unique indexes.
--   5. approvers BY ROLE (Team Lead, Home Director, operations token) and deciders (approvers plus executives), both skipping the
--      requester, inactive logins and logins with exclude_from_task_assignment. No platform-owner fallback: the owner is an
--      executive and is already a decider.
--   6. RPCs task_extension_submit / task_extension_decide / task_extension_inbox, the one-definition counter task_extension_free_available, and the alert writers. The approval_request task
--      reuses the existing task type and the first-decision-wins compare-and-set of claimApprovalDecision, done in the database.
--   7. task_event becomes append-only for signed-in users (UPDATE and DELETE policies and privileges removed; trigger backstop).
--
-- Not touched: canReassignTask, task_reassignment_request, the recurring / walkthrough / MAR guards, task-reminder-sweep (the sweep
-- skip for this task type goes into the v54 hand-deploy of that function; until then the requester, and only she, gets the sweep's
-- reminders about her own approval task), can_see_task and every RLS policy on task. No e-mail is sent.

-- ── 1. the column ───────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.task add column if not exists original_due_date date;

comment on column public.task.original_due_date is
  'The due date the task had BEFORE its first change, stamped by task_due_date_guard (only for a task assigned to an Administrator Overseer, or when an extension moves it). NULL = the due date never moved. A record for v_task_metrics.days_late ONLY: it is NOT how extensions are counted (that is task_extension_request, kind self_service).';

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
-- The door (app.task_extension_rpc = 'on') only counts when current_user is NOT a signed-in role, so a client that somehow set the
-- flag still goes through the checks: the extension functions run as their owner.
create or replace function public.task_due_date_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_signed boolean := current_user in ('authenticated', 'anon');
  v_rpc    boolean := coalesce(current_setting('app.task_extension_rpc', true), '') = 'on' and current_user not in ('authenticated', 'anon');
  v_uid    uuid    := auth.uid();
begin
  if not v_rpc then
    -- The record of the original date is the system's. A signed-in caller never writes it.
    if v_signed and new.original_due_date is distinct from old.original_due_date then
      raise exception 'The original due date is recorded by the system and cannot be edited.'
        using errcode = '42501';
    end if;

    -- Walkthrough, MAR-check and recurring tasks already have their own due-date guards (and their own error text). Leave them exactly
    -- as they are: no second answer from this trigger, no stamp. (Those due dates stay locked exactly as today.)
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

    -- ... and she cannot hand her own task to someone else: that would let her edit the date while it is theirs (when she is also the
    -- task's assigner she can still see and update it) and then take it back. A reassignment goes through Operations.
    if new.assigned_to is distinct from old.assigned_to
       and v_signed
       and v_uid is not null
       and old.assigned_to = v_uid
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot hand your own task to someone else here. Ask Operations to reassign it.'
        using errcode = '42501';
    end if;
  end if;

  -- Stamp the original date on the FIRST change (any route that got this far: an extension, or an executive's edit of an overseer's
  -- task). One place, so there is one definition of "original". This is a RECORD of the first original date (days_late reads it); it
  -- does not count extensions, so whoever moved the date, her free extension is unaffected (see task_extension_free_available).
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
  before update of due_date, original_due_date, assigned_to on public.task
  for each row
  when (new.due_date is distinct from old.due_date
        or new.original_due_date is distinct from old.original_due_date
        or new.assigned_to is distinct from old.assigned_to)
  execute function public.task_due_date_guard();

-- ── 3b. an extension approval task is changed by the extension functions only ────────────────────────────────────────────
-- The existing approval flow decides client-side (claimApprovalDecision) and task_update is USING can_see_task / WITH CHECK (true), so
-- the requester, who can see her own approval task, could set it to 'approved' with a direct write. For THIS category that must not
-- be possible: the approval is what moves the date. Created, approved, cancelled or re-pointed only through the door above. Reminder and
-- snooze columns are not protected (the sweep and the snooze menu still work).
create or replace function public.task_extension_approval_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_door boolean := coalesce(current_setting('app.task_extension_rpc', true), '') = 'on' and current_user not in ('authenticated', 'anon');
begin
  if v_door then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.task_type = 'approval_request' and new.approval_category = 'task_extension' then
      raise exception 'An extension approval is created by a request for more time only.' using errcode = '42501';
    end if;
    return new;
  end if;

  if (old.task_type = 'approval_request' and old.approval_category = 'task_extension')
     or (new.task_type = 'approval_request' and new.approval_category = 'task_extension') then
    if new.task_type is distinct from old.task_type
       or new.approval_category is distinct from old.approval_category
       or new.approval_amount is distinct from old.approval_amount
       or new.status is distinct from old.status
       or new.approved_by is distinct from old.approved_by
       or new.closed_at is distinct from old.closed_at
       or new.reviewed_at is distinct from old.reviewed_at
       or new.review_note is distinct from old.review_note
       or new.submitted_at is distinct from old.submitted_at
       or new.first_submitted_at is distinct from old.first_submitted_at
       or new.rework_count is distinct from old.rework_count
       or new.assigned_to is distinct from old.assigned_to
       or new.assigned_by is distinct from old.assigned_by
       or new.reviewer_id is distinct from old.reviewer_id
       or new.requested_approver_id is distinct from old.requested_approver_id
       or new.due_date is distinct from old.due_date
       or new.source is distinct from old.source
       or new.source_entity_type is distinct from old.source_entity_type
       or new.source_entity_id is distinct from old.source_entity_id then
      raise exception 'An extension approval is decided by an approver on the request for more time, not edited directly.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.task_extension_approval_guard() from public, anon, authenticated;

drop trigger if exists trg_task_extension_approval_guard on public.task;
create trigger trg_task_extension_approval_guard
  before insert or update on public.task
  for each row execute function public.task_extension_approval_guard();

-- The category list is a CHECK mirrored by APPROVAL_CATEGORIES in src/lib/taskApprovals.js. The new value is NOT offered on the
-- "new approval request" form (it is only ever created by task_extension_submit); the client only needs its label.
alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add constraint task_approval_category_check
  check (
    approval_category is null
    or approval_category in (
      'payment_plan', 'write_off', 'fee_waiver', 'refund', 'ap_disbursement', 'rate_exception',
      'subscription', 'software', 'equipment', 'supplies', 'vendor_contract', 'repair', 'marketing', 'travel',
      'hiring', 'contractor_rate', 'bonus', 'policy_exception', 'other',
      'task_extension'
    )
  );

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
-- kind 'self_service' = her free extension on a task (a date at most 7 days out), applied at once (status 'applied', resolved by herself).
-- kind 'approval'     = every request that needs a decision (a date more than 7 days out, or any request after the free one was used):
--                       'pending', then 'approved' or 'declined'. approval_task_id is its approval_request task.
create table if not exists public.task_extension_request (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null references public.task(id) on delete cascade,
  requested_by        uuid not null references public.user_profile(id),
  -- The date the overseer asks for, and the date the task had when she asked.
  requested_due_date  date not null,
  previous_due_date   date not null,
  -- Her reason in her own words, 20 to 500 characters.
  reason              text not null,
  kind                text not null,
  status              text not null default 'pending',
  approval_task_id    uuid references public.task(id) on delete set null,
  requested_at        timestamptz not null default now(),
  resolved_by         uuid references public.user_profile(id),
  resolved_at         timestamptz,
  -- Required for a decline.
  resolution_note     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint task_extension_request_kind_check check (kind in ('self_service', 'approval')),
  constraint task_extension_request_status_check check (status in ('pending', 'applied', 'approved', 'declined')),
  constraint task_extension_request_kind_status_check
    check ((kind = 'self_service' and status = 'applied') or (kind = 'approval' and status in ('pending', 'approved', 'declined'))),
  constraint task_extension_request_reason_check check (char_length(btrim(reason)) between 20 and 500),
  constraint task_extension_request_later_check check (requested_due_date > previous_due_date),
  -- The 7-day limit on the first, self-service extension is a constraint, not only a check in the function.
  constraint task_extension_request_self_service_limit_check
    check (kind <> 'self_service' or requested_due_date <= previous_due_date + 7),
  constraint task_extension_request_resolved_check
    check ((status = 'pending') = (resolved_at is null and resolved_by is null)),
  constraint task_extension_request_decline_note_check
    check (status <> 'declined' or char_length(btrim(coalesce(resolution_note, ''))) > 0)
);

-- One request waiting at a time per task, and at most one self-service extension per task, as unique indexes.
create unique index if not exists task_extension_request_one_pending_uidx
  on public.task_extension_request (task_id) where status = 'pending';
create unique index if not exists task_extension_request_one_self_service_uidx
  on public.task_extension_request (task_id) where kind = 'self_service';

comment on table public.task_extension_request is
  'Extension requests on overseer tasks. kind self_service = her free extension (applied at once, at most 7 days); kind approval = a request that needs a decision: a date more than 7 days out, or any request after the free one was used (pending / approved / declined, with an approval_request task). Written ONLY by task_extension_submit() / task_extension_decide(); no client write grant.';

drop trigger if exists trg_task_extension_request_touch on public.task_extension_request;
create trigger trg_task_extension_request_touch
  before update on public.task_extension_request
  for each row execute function public.task_reassignment_request_touch();   -- the existing generic updated_at toucher

-- ── 6. approvers and deciders, BY ROLE (pcp_chase_recipients pattern: home match, else every holder) ───────────────────────────
--   Team Lead     = compliance_manager. A Team Lead whose care_home_id is the task's home wins; with none, every active Team Lead.
--   Home Director = home_director.
--   Operations    = the `operations` token (assigned or additional role), the seat that already routes task reassignments.
--   Approvers = those three. They get the heads-up on a free extension and may decide a request that needs approval.
--   Deciders  = approvers plus the executive tier (executive_director / app_manager, the same predicate as can_manage_recurring_tasks()).
-- Never a name. A holder who is inactive or has exclude_from_task_assignment is skipped on EVERY path; the requester is never her own
-- approver. There is no platform-owner fallback: the owner is an app_manager, so he is already a decider.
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
end;
$$;

revoke all on function public.task_extension_approvers(uuid) from public, anon, authenticated;

create or replace function public.task_extension_deciders(p_task_id uuid)
returns table(user_id uuid, email text, routed_by text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with execs as (
    select up.id as uid, lower(up.email) as em, 'executive'::text as via
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and fa.assigned_role in ('executive_director', 'app_manager')
       and up.id is distinct from (select t.assigned_to from public.task t where t.id = p_task_id)
  ),
  everyone as (
    select a.user_id as uid, a.email as em, a.routed_by as via from public.task_extension_approvers(p_task_id) a
    union all
    select e.uid, e.em, e.via from execs e
  )
  select distinct on (x.uid) x.uid, x.em, x.via from everyone x order by x.uid, x.via;
$$;

revoke all on function public.task_extension_deciders(uuid) from public, anon, authenticated;

-- May the signed-in login decide a request on this task? Exactly the deciders above (so excluded, inactive and the requester never).
create or replace function public.can_decide_task_extension(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.task_extension_deciders(p_task_id) d where d.user_id = auth.uid());
$$;

revoke all on function public.can_decide_task_extension(uuid) from public, anon;
grant execute on function public.can_decide_task_extension(uuid) to authenticated, service_role;

-- ── 6b. alerts (system_alert, alert_domain 'task'; same shape the task module writes) ──────────────────────────────────────────
-- One row per recipient with a deterministic context_key <type>_<request id>_<user id>: a replay inserts nothing (checked against
-- every row, open or resolved, and backed by the open-context-key unique index). No reason text is ever put in an alert (system_alert
-- is readable by every signed-in login); the reason lives in the request, the approval task and task_event only.
create or replace function public.task_extension_alert(p_type text, p_request_id uuid, p_user uuid, p_severity text,
                                                       p_title text, p_description text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_key text := p_type || '_' || p_request_id::text || '_' || p_user::text;
  v_n   integer;
begin
  if exists (select 1 from public.system_alert a where a.context_key = v_key) then
    return false;
  end if;
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    (p_type, 'task', p_severity, p_user::text, p_title, p_description, '/tasks', v_key,
     'task_extension_request', p_request_id::text, 'task_extension', 'none', false)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

revoke all on function public.task_extension_alert(text, uuid, uuid, text, text, text) from public, anon, authenticated;

-- Fan an alert out to the approvers (heads-up) or to every decider (approval needed). Returns how many alerts were written.
create or replace function public.task_extension_notify(p_type text, p_request_id uuid, p_task_id uuid, p_severity text,
                                                        p_title text, p_description text, p_include_execs boolean)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  v_n integer := 0;
begin
  for r in
    select x.user_id
      from (select d.user_id from public.task_extension_deciders(p_task_id) d where p_include_execs
            union
            select a.user_id from public.task_extension_approvers(p_task_id) a where not p_include_execs) x
  loop
    if public.task_extension_alert(p_type, p_request_id, r.user_id, p_severity, p_title, p_description) then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.task_extension_notify(text, uuid, uuid, text, text, text, boolean) from public, anon, authenticated;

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

-- ── 8. the overseer asks for more time ───────────────────────────────────────────────────────────────────────────────────
-- The count comes from the REQUEST RECORDS, never from task.original_due_date and never from any date change: her free extension on
-- this task is available while no 'self_service' row exists for it. Only task_extension_submit() writes such a row, so a date moved
-- by an executive, the owner login, the Operations holder, service_role or the table owner cannot use it up, and it cannot make the
-- task look already extended. This one function is the single definition: submit uses it, and the screen asks it (through the
-- request table she can only partly see: a task handed to her after another overseer used the free extension shows no row to her).
-- It answers true only for the signed-in assignee of the task, so it tells nobody anything about a task that is not theirs.
create or replace function public.task_extension_free_available(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = (select auth.uid()))
     and not exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.kind = 'self_service');
$$;

revoke all on function public.task_extension_free_available(uuid) from public, anon;
grant execute on function public.task_extension_free_available(uuid) to authenticated;

-- Free route: self-service, a new date at most 7 days after the current due date, applied now, approvers told, while her free extension
-- is unused. Otherwise (a date more than 7 days out, or the free one already used): an approval_request task for the deciders, and the
-- free extension is NOT used up by that request.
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
  v_req_id uuid := gen_random_uuid();
  v_apr_id uuid;
  v_name   text;
  v_old    text;
  v_new    text;
  v_alerts integer;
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
  -- Ordinary tasks only. Walkthrough, MAR check, recurring, past-due-report and approval tasks keep their own fixed dates.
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
  if exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.status = 'pending') then
    raise exception 'This task already has a request for more time waiting for a decision.' using errcode = '23505';
  end if;

  select coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), 'An overseer')
    into v_name from public.user_profile up where up.id = v_uid;
  v_old := to_char(v_task.due_date, 'FMMon FMDD, YYYY');
  v_new := to_char(p_new_due_date, 'FMMon FMDD, YYYY');

  -- ── FREE extension: she extends it herself (counted from the request records, not from original_due_date) ──
  -- Only a date within 7 days of the current due date takes this route. A date further out (and every date on a task that is already
  -- more than 7 days overdue, since a new date cannot be in the past) falls through to the approval route below, and because no
  -- 'self_service' row is written it leaves her free extension unused.
  if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then
    begin
      insert into public.task_extension_request
        (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, resolved_by, resolved_at)
      values (v_req_id, p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason, 'self_service', 'applied', v_uid, now());
    exception when unique_violation then
      raise exception 'This task already used its one extension without approval.' using errcode = '23505';
    end;

    perform set_config('app.task_extension_rpc', 'on', true);
    update public.task
       set due_date         = p_new_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = p_task_id;
    perform set_config('app.task_extension_rpc', 'off', true);

    insert into public.task_event (task_id, event, actor_id, detail)
    values (p_task_id, 'extension_applied', public.effective_actor_uuid(v_uid),
            'Moved the due date from ' || v_old || ' to ' || v_new || ' (first extension, no approval needed). Reason: ' || v_reason);

    v_alerts := public.task_extension_notify(
      'task_extension_notice', v_req_id, p_task_id, 'info',
      'Heads-up: ' || v_name || ' moved a due date',
      v_name || ' used her one extension on "' || coalesce(v_task.title, 'a task') || '": due ' || v_old || ' to ' || v_new
        || '. No action is needed.',
      false);

    return jsonb_build_object('ok', true, 'kind', 'self_service', 'applied', true, 'status', 'applied',
                              'request_id', v_req_id, 'due_date', p_new_due_date, 'heads_up_sent', v_alerts);
  end if;

  -- ── Needs approval (a date more than 7 days out, or the free extension already used): an approver decides; the date does not move until then ──
  perform set_config('app.task_extension_rpc', 'on', true);
  insert into public.task
    (title, description, acceptance_criteria, assigned_to, assigned_by, priority, due_date, facility_id, status, source,
     source_entity_type, source_entity_id, task_type, approval_category, last_activity_at)
  values
    ('Extension request: ' || coalesce(v_task.title, 'task'),
     v_name || ' asks to move "' || coalesce(v_task.title, 'a task') || '" from ' || v_old || ' to ' || v_new || '. Reason: ' || v_reason,
     'Approve or decline the request for more time.',
     v_uid, v_uid, 'normal', v_task.due_date, v_task.facility_id, 'pending', 'auto',
     'task_extension_request', v_req_id, 'approval_request', 'task_extension', now())
  returning id into v_apr_id;
  perform set_config('app.task_extension_rpc', 'off', true);

  insert into public.task_extension_request
    (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, approval_task_id)
  values (v_req_id, p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason, 'approval', 'pending', v_apr_id);

  -- The history lines are written HERE, by the database, not by the browser.
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'extension_requested', public.effective_actor_uuid(v_uid),
          'Asked to move the due date from ' || v_old || ' to ' || v_new || ' (needs approval). Reason: ' || v_reason);
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_apr_id, 'created', 'pending', public.effective_actor_uuid(v_uid),
          'approval requested - extension of "' || coalesce(v_task.title, 'a task') || '" to ' || v_new);

  v_alerts := public.task_extension_notify(
    'task_approval_requested', v_req_id, p_task_id, 'warning',
    'Approval needed: ' || v_name || ' asks for more time',
    v_name || ' asks to move "' || coalesce(v_task.title, 'a task') || '" from ' || v_old || ' to ' || v_new
      || '. It stays on the old date until an approver decides.',
    true);

  return jsonb_build_object('ok', true, 'kind', 'approval', 'applied', false, 'status', 'pending',
                            'request_id', v_req_id, 'approval_task_id', v_apr_id, 'approval_alerts', v_alerts);
end;
$$;

revoke all on function public.task_extension_submit(uuid, date, text) from public, anon;
grant execute on function public.task_extension_submit(uuid, date, text) to authenticated;

-- ── 9. an approver decides (first decision wins) ───────────────────────────────────────────────────────────────────────────
-- Only an 'approval' request can be decided. Approving applies the new date (the guard stamps original_due_date only if it was never
-- stamped), clears reminder_stage and last_reminder_at so the reminder sweep starts counting again from the new date, closes the
-- approval task as approved and writes the task_event, all in this one transaction. Declining closes the approval task as cancelled with
-- the reason in review_note; the date does not move and she may ask again.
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
  v_title text;
  v_new   text;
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
  if v_req.kind <> 'approval' then
    raise exception 'This extension was applied without approval; there is nothing to decide.' using errcode = '22023';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Say why you are declining.' using errcode = '22023';
  end if;

  -- Someone already decided it: report that (the claimApprovalDecision answer), never an error about the task's NEW state.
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

  -- Compare-and-set on status = 'pending' (the claimApprovalDecision pattern, done in the database).
  update public.task_extension_request r
     set status = p_decision, resolved_by = v_actor, resolved_at = now(), resolution_note = v_note
   where r.id = p_request_id and r.status = 'pending'
  returning * into v_req;
  if not found then
    select r.status into v_now_status from public.task_extension_request r where r.id = p_request_id;
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_now_status);
  end if;

  v_title := coalesce(v_task.title, 'a task');
  v_new := to_char(v_req.requested_due_date, 'FMMon FMDD, YYYY');

  perform set_config('app.task_extension_rpc', 'on', true);
  if v_req.status = 'approved' then
    update public.task
       set due_date         = v_req.requested_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = v_req.task_id;
    update public.task
       set status = 'approved', approved_by = v_actor, closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = v_req.approval_task_id and status = 'pending';
  else
    update public.task
       set status = 'cancelled', review_note = v_note, closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = v_req.approval_task_id and status = 'pending';
  end if;
  perform set_config('app.task_extension_rpc', 'off', true);

  if v_req.status = 'approved' then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_approved', v_actor,
            'Due date moved from ' || to_char(v_req.previous_due_date, 'FMMon FMDD, YYYY') || ' to ' || v_new || '.'
            || case when v_note is not null then ' Note: ' || v_note else '' end);
  else
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_declined', v_actor,
            'Extension to ' || v_new || ' declined. Reason: ' || v_note);
  end if;
  if v_req.approval_task_id is not null then
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_req.approval_task_id, case when v_req.status = 'approved' then 'approved' else 'declined' end, 'pending',
            case when v_req.status = 'approved' then 'approved' else 'cancelled' end, v_actor,
            case when v_req.status = 'approved' then 'approval granted' else v_note end);
  end if;

  -- Nobody should keep an actionable "approval needed" alert for a decided request; the requester is told the outcome once.
  update public.system_alert a
     set resolved_at = now(), resolved_by = 'task_extension_decide', resolved_notes = v_req.status
   where a.alert_type = 'task_approval_requested' and a.source_entity_type = 'task_extension_request'
     and a.source_entity_id = v_req.id::text and a.resolved_at is null;
  perform public.task_extension_alert(
    case when v_req.status = 'approved' then 'task_approval_granted' else 'task_approval_declined' end,
    v_req.id, v_req.requested_by, case when v_req.status = 'approved' then 'info' else 'warning' end,
    case when v_req.status = 'approved' then 'Approved: more time on "' || v_title || '"' else 'Declined: more time on "' || v_title || '"' end,
    case when v_req.status = 'approved' then 'Your task is now due ' || v_new || '.'
         else 'Your request for more time was declined and the due date did not change. You may ask again.' end);

  return jsonb_build_object('ok', true, 'claimed', true, 'status', v_req.status,
                            'due_date', case when v_req.status = 'approved' then v_req.requested_due_date else v_task.due_date end);
end;
$$;

revoke all on function public.task_extension_decide(uuid, text, text) from public, anon;
grant execute on function public.task_extension_decide(uuid, text, text) to authenticated;

-- ── 10. the approver's inbox ───────────────────────────────────────────────────────────────────────────────────────────────────
-- A Team Lead cannot read an overseer's task (or the approval task) through can_see_task, so the queue comes from here: pending
-- requests this login may decide, with only what is needed to decide (title, dates, reason, who asked).
create or replace function public.task_extension_inbox()
returns table(request_id uuid, task_id uuid, task_title text, requester_id uuid, requester_name text,
              previous_due_date date, requested_due_date date, reason text, requested_at timestamptz, approval_task_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id, r.task_id, t.title, r.requested_by,
         nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
         r.previous_due_date, r.requested_due_date, r.reason, r.requested_at, r.approval_task_id
    from public.task_extension_request r
    join public.task t on t.id = r.task_id
    left join public.user_profile up on up.id = r.requested_by
   where r.status = 'pending'
     and r.kind = 'approval'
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
