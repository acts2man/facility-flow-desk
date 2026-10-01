-- Error Found: "Who made the error?" — record-keeping only.
--
-- Three new columns on public.task, all nullable and all Error Found only:
--
--   error_made_by               the staff member who made the error. The
--                               reporter's optional guess at creation, or
--                               what Operations set. NULL = not specified /
--                               not a person.
--   error_made_by_confirmed_by  the Operations seat that confirmed or changed
--   error_made_by_confirmed_at  error_made_by. Both NULL = it is still only
--                               the reporter's guess. Set together or not at
--                               all (task_error_made_by_confirmed_pair_check).
--
-- What this migration deliberately does NOT do:
--   * change can_see_task or any RLS policy. Naming someone in error_made_by
--     grants them NO visibility of the report — it stays visible exactly to
--     the people who could already see it (the reporter + Operations).
--   * route, alert or assign anything off error_made_by. assigned_to,
--     assigned_by and reviewer_id are untouched.
--   * add error_made_by to v_task_metrics (a later change, if wanted).
--
-- task_error_fields_check is re-stated with the three new columns: like the
-- other error_* columns they must be NULL unless task_type = 'error_found'.
-- Every existing row passes (the columns are new, so they are NULL).

begin;

alter table public.task add column if not exists error_made_by              uuid references public.user_profile(id);
alter table public.task add column if not exists error_made_by_confirmed_by uuid references public.user_profile(id);
alter table public.task add column if not exists error_made_by_confirmed_at timestamptz;

alter table public.task drop constraint if exists task_error_fields_check;
alter table public.task add  constraint task_error_fields_check
  check (
    task_type = 'error_found'
    or (
      error_what_wrong    is null
      and error_what_affected is null
      and error_corrected = false
      and error_closed_by is null
      and error_made_by is null
      and error_made_by_confirmed_by is null
      and error_made_by_confirmed_at is null
    )
  );

-- Confirmed-by and confirmed-at travel together: a stamp with no person (or a
-- person with no time) cannot tell "reporter's guess" from "Operations
-- confirmed".
alter table public.task drop constraint if exists task_error_made_by_confirmed_pair_check;
alter table public.task add  constraint task_error_made_by_confirmed_pair_check
  check ((error_made_by_confirmed_by is null) = (error_made_by_confirmed_at is null));

commit;

NOTIFY pgrst, 'reload schema';
