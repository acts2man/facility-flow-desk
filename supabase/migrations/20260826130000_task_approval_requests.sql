-- Executive Approval flow — approval-request tasks on the existing task module.
--
-- An approval request is an ordinary `task` row with task_type='approval_request'
-- (the task_type column has existed since 20260724000000_task_module_v1 and has
-- never carried a value on any row). It is NOT assigned to one person: it is
-- raised BY the requester and routed to the executive_director / app_manager
-- tier as a group, where the FIRST exec to act resolves it.
--
-- IMPORTANT: apply this to Supabase BEFORE the frontend is published, or the
-- Approvals tab writes columns that do not exist yet.
--
-- Additive only. Every column is nullable and nothing is backfilled: existing
-- task rows are untouched and keep behaving exactly as before.

begin;

-- ── New columns ──────────────────────────────────────────────────────────────
-- Dollar amount under approval. Nullable — only approval_request rows carry it.
alter table public.task add column if not exists approval_amount numeric;

-- What KIND of approval is being asked for. Nullable for the same reason.
alter table public.task add column if not exists approval_category text;

-- The exec who granted the approval. Stays NULL on a decline — the presence of
-- a value is the permanent record that the approval actually existed.
alter table public.task add column if not exists approved_by uuid references public.user_profile(id);

-- ── Constraint ───────────────────────────────────────────────────────────────
-- NULL is allowed (every non-approval task). Any non-null value must be one of
-- the six recognised categories.
alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add  constraint task_approval_category_check
  check (
    approval_category is null
    or approval_category in (
      'payment_plan',
      'write_off',
      'fee_waiver',
      'refund',
      'ap_disbursement',
      'rate_exception'
    )
  );

commit;

-- PostgREST caches the schema; without this the new columns 404 until the API
-- restarts on its own.
notify pgrst, 'reload schema';
