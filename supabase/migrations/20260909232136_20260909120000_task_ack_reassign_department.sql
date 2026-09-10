-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Task module: acknowledgment, reassignment requests, department routing.
--
-- Three additive changes, all on top of 20260908120000 (Error Found / self-close):
--
--   1. ACKNOWLEDGE. Two columns, acknowledged_at / acknowledged_by, written once
--      by the assignee (or their coverage backup) as a read receipt. They gate
--      NOTHING: a task submits, approves, closes and cancels exactly as before
--      whether or not it was acknowledged. The UI hides the control on a task
--      whose creator (assigned_by) is its assignee — there is nobody to receipt.
--
--   2. REQUEST REASSIGNMENT. A new table, task_reassignment_request. The
--      assignee files one with a reason; it does NOT touch task.assigned_to.
--      The task stays with them, keeps its due date, keeps ageing. Operations
--      (the same "operations" token 20260908120100 seeded for Error Found) is
--      notified and either reassigns — which is the ONLY moment assigned_to
--      changes — or declines with a reason. One open request per task
--      (partial unique index).
--
--   3. DEPARTMENT TASKS. A task may be handed to a department instead of a
--      person. It resolves to that department's default assignee AT CREATION
--      (read from app_config, seeded below), so it is a normal assigned task
--      from its first second; task.department records that it arrived that way.
--      An unconfigured department falls back to the platform owner with a
--      routing_warning event, and System Health shows the gap — the same shape
--      as Error Found routing.
--
-- Who may change assigned_to is enforced in the client (canReassignTask:
-- executive_director / app_manager / the operations token). The blanket RLS
-- policy on public.task is unchanged here on purpose — task visibility RLS is
-- a separate, queued piece of work.
--
-- IMPORTANT: apply this to Supabase BEFORE the frontend is published — the
-- Tasks page writes columns and a table that do not exist until this runs.

begin;

-- ── 1. Acknowledgment ────────────────────────────────────────────────────────
alter table public.task add column if not exists acknowledged_at timestamptz;
alter table public.task add column if not exists acknowledged_by uuid references public.user_profile(id);

-- A receipt names who and when, or it is not a receipt: both set, or both null.
alter table public.task drop constraint if exists task_acknowledged_pair_check;
alter table public.task add  constraint task_acknowledged_pair_check
  check ((acknowledged_at is null) = (acknowledged_by is null));

-- ── 2. Department routing record ─────────────────────────────────────────────
-- Set ONLY when the task was handed to a department; null for every other task.
-- The vocabulary mirrors DEPARTMENTS in src/lib/taskDepartments.js.
alter table public.task add column if not exists department text;
alter table public.task drop constraint if exists task_department_check;
alter table public.task add  constraint task_department_check
  check (department is null or department in ('resident_services', 'accounting', 'office'));
create index if not exists idx_task_department on public.task (department) where department is not null;

-- ── 3. Reassignment requests ─────────────────────────────────────────────────
create table if not exists public.task_reassignment_request (
  id                   uuid primary key default gen_random_uuid(),
  task_id              uuid not null references public.task(id) on delete cascade,
  requested_by         uuid not null references public.user_profile(id),
  -- Where the requester thinks the work belongs, in their words. Required.
  reason               text not null,
  status               text not null default 'pending',
  requested_at         timestamptz not null default now(),
  -- The assignee at the time of the request (normally the requester, but a
  -- coverage backup may file on the covered person's behalf).
  previous_assignee_id uuid references public.user_profile(id),
  resolved_by          uuid references public.user_profile(id),
  resolved_at          timestamptz,
  -- Set on 'reassigned' only: who the task went to.
  new_assignee_id      uuid references public.user_profile(id),
  -- Set on 'declined' only: why. Required for a decline.
  resolution_note      text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint task_reassignment_request_status_check
    check (status in ('pending', 'reassigned', 'declined')),
  constraint task_reassignment_request_reason_check
    check (length(trim(reason)) > 0),
  constraint task_reassignment_request_resolution_check check (
       (status = 'pending'    and resolved_at is null     and resolved_by is null     and new_assignee_id is null)
    or (status = 'reassigned' and resolved_at is not null and resolved_by is not null and new_assignee_id is not null)
    or (status = 'declined'   and resolved_at is not null and resolved_by is not null and new_assignee_id is null
        and length(trim(coalesce(resolution_note, ''))) > 0)
  )
);

-- One OPEN request per task. A second "request reassignment" while one is
-- pending is refused by the database, not just the UI.
create unique index if not exists idx_task_reassignment_request_one_pending
  on public.task_reassignment_request (task_id) where status = 'pending';
create index if not exists idx_task_reassignment_request_status
  on public.task_reassignment_request (status, requested_at);
create index if not exists idx_task_reassignment_request_task
  on public.task_reassignment_request (task_id);

create or replace function public.task_reassignment_request_touch()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_task_reassignment_request_touch on public.task_reassignment_request;
create trigger trg_task_reassignment_request_touch
  before update on public.task_reassignment_request
  for each row execute function public.task_reassignment_request_touch();

-- Same blanket policy every task table carries today (task, task_event,
-- task_comment). The queued task-visibility RLS work is where this narrows;
-- when it does, this table needs: INSERT by the task's assignee (or their
-- coverage backup), SELECT by the requester + operations-token holders + the
-- exec tier, UPDATE by operations-token holders + the exec tier.
alter table public.task_reassignment_request enable row level security;
drop policy if exists task_reassignment_request_authenticated_all on public.task_reassignment_request;
create policy task_reassignment_request_authenticated_all on public.task_reassignment_request
  for all to authenticated using (true) with check (true);
grant select, insert, update, delete on public.task_reassignment_request to authenticated, service_role;

comment on table public.task_reassignment_request is
  'An assignee''s request that a task be moved to someone else. Never changes '
  'task.assigned_to by itself: Operations (the operations routing token) reassigns '
  'or declines. One pending request per task.';

-- ── 4. Department default assignees + insurance default (app_config) ────────
-- Same convention as collections_task_assignees / delivery_queue_task_assignees:
-- the value is the user's EMAIL, resolved to an active user_profile at the
-- moment a task is created. Changing who holds a seat is a data change on
-- Admin Users → Task routing, not a code change. `on conflict do nothing` so a
-- re-run never overwrites a value an admin has since changed.
--
-- Seeds (confirmed 2026-09-09):
--   Resident Services -> Alyssa Kerswell (resident_services_coordinator)
--   Accounting        -> Desiree Morales (accounting_manager; also the
--                        collections / delivery-queue assignee)
--   Office            -> Esther Waqalala. NOTE: the charter calls this seat
--                        "Office Assistant"; Esther's functional_assignment
--                        carries office_manager as an ADDITIONAL role, which is
--                        a different thing and is deliberately NOT renamed here.
--                        The seed is the person, not the role.
--   Insurance verification default -> Alyssa Kerswell (Resident Services);
--                        reassignable to the Office seat via this same key.
insert into public.app_config (key, value, updated_at) values
  ('task_department_default_resident_services', 'sacramentoseniorcare1@gmail.com',   now()),
  ('task_department_default_accounting',        'bookkeeping.department02@gmail.com', now()),
  ('task_department_default_office',            'tikotikocaesther@gmail.com',         now()),
  ('insurance_verification_default_assignee',   'sacramentoseniorcare1@gmail.com',   now())
on conflict (key) do nothing;

-- Fail loudly if a seeded seat does not resolve to an ACTIVE user — a routing
-- target that points at nobody must never ship silently. Scoped, like the
-- operations-token guard, to a database that actually carries these accounts:
-- a preview branch built from migrations + seed has no user rows and nothing
-- to verify.
do $$
declare
  k text;
  v text;
  n int;
begin
  if not exists (select 1 from public.user_profile where lower(email) = 'sacramentoseniorcare1@gmail.com') then
    raise notice 'task routing seeds: no Resident Services account in this database — nothing to verify (expected on a preview branch)';
    return;
  end if;
  for k, v in
    select c.key, c.value from public.app_config c
     where c.key in ('task_department_default_resident_services',
                     'task_department_default_accounting',
                     'task_department_default_office',
                     'insurance_verification_default_assignee')
  loop
    select count(*) into n from public.user_profile up
     where lower(up.email) = lower(v) and coalesce(up.is_active, false);
    if n <> 1 then
      raise exception '% must name exactly one active user (found % for %)', k, n, v;
    end if;
  end loop;
end $$;

commit;

-- PostgREST caches the schema; without this the new columns and table 404
-- until the API restarts on its own.
notify pgrst, 'reload schema';
