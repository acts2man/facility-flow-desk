-- Error Found ("Possible correction" on screen): review outcome + type.
--
-- Four new columns on public.task, all nullable and all Error Found only:
--
--   error_review_outcome    Operations' decision on the report:
--                             needs_review     — not decided yet
--                             confirmed_error  — it was a real error
--                             not_an_error     — it was not
--                           NULL reads as needs_review. There is NO column
--                           default: a default would be written onto every
--                           ordinary task too, which task_error_fields_check
--                           refuses. Existing reports stay NULL (= needs
--                           review) and are marked by hand.
--   error_review_decided_by the Operations seat that decided, and when.
--   error_review_decided_at Set together or not at all, and set EXACTLY when
--                           the outcome is confirmed_error or not_an_error
--                           (task_error_review_decided_check).
--   error_type              optional category picked by the reporter or
--                           Operations. One of six fixed values (below).
--
-- What this migration deliberately does NOT do:
--   * change can_see_task or any RLS policy;
--   * close, route, alert or create anything off the outcome. Setting it is a
--     record only (the follow-up "Correction needed" task is a later change);
--   * touch any existing row — every new column is NULL on every row, which
--     passes every check below.
--
-- task_error_fields_check is re-stated with the four new columns: like the
-- other error_* columns they must be NULL unless task_type = 'error_found'.

begin;

alter table public.task add column if not exists error_review_outcome    text;
alter table public.task add column if not exists error_review_decided_by uuid references public.user_profile(id);
alter table public.task add column if not exists error_review_decided_at timestamptz;
alter table public.task add column if not exists error_type              text;

alter table public.task drop constraint if exists task_error_review_outcome_check;
alter table public.task add  constraint task_error_review_outcome_check
  check (error_review_outcome is null
         or error_review_outcome in ('needs_review', 'confirmed_error', 'not_an_error'));

-- Decided-by and decided-at travel together, and are present exactly when a
-- decision has been made. "needs_review" (or NULL) carries no decider.
alter table public.task drop constraint if exists task_error_review_decided_check;
alter table public.task add  constraint task_error_review_decided_check
  check (
    (error_review_decided_by is null) = (error_review_decided_at is null)
    and (error_review_decided_by is not null)
        = (coalesce(error_review_outcome, 'needs_review') in ('confirmed_error', 'not_an_error'))
  );

alter table public.task drop constraint if exists task_error_type_check;
alter table public.task add  constraint task_error_type_check
  check (error_type is null
         or error_type in ('wrong_account_or_invoice', 'payment_not_posted', 'wrong_amount',
                           'check_not_logged', 'wrong_status_or_coding', 'other'));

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
      and error_review_outcome is null
      and error_review_decided_by is null
      and error_review_decided_at is null
      and error_type is null
    )
  );

commit;

NOTIFY pgrst, 'reload schema';
