-- Possible correction (task_type 'error_found'), Part B step 1: the database
-- side of "Confirmed error" and "Not an error". No screen uses this yet; the
-- screens ship in a later PR.
--
-- What it adds
-- ------------
--   task.error_correction_task_id   on the REPORT only (error_found): the
--       "Correction needed" task Operations created when confirming it. The
--       link lives on the report side ONLY (owner decision, option b): the
--       fixer's task carries source_entity_type = 'error_found_report' and
--       source_entity_id = NULL, so nothing on the fixer's row points back to
--       the report or, through it, to the reporter.
--
--   public.can_close_error_found()  SQL twin of canCloseErrorFound() in
--       src/lib/taskErrorFound.js: the signed-in, active user holds
--       'operations' or 'app_manager' as primary OR additional role
--       (trimmed, case-insensitive). correctionFlowSql.test.js pins the list.
--
--   public.confirm_possible_correction(...)  ONE transaction that
--       1. refuses unless can_close_error_found();
--       2. locks the report (FOR UPDATE) and requires it to be an OPEN
--          error_found row with no correction task yet — a second click or a
--          second Operations seat waits on the lock, then finds it closed and
--          is refused (first wins);
--       3. inserts the ordinary task for the fixer: task_type 'task',
--          assigned_to = fixer, assigned_by = reviewer_id = the caller
--          (Operations), source 'manual', resident / home copied from the
--          report, NOTHING else from the report (no error_* column can be set
--          on a 'task' row anyway: task_error_fields_check);
--       4. closes the report as confirmed (outcome + who/when, status
--          approved, error_closed_by) and stores the link;
--       5. writes the timeline lines.
--       Any failure rolls the whole thing back.
--
--   public.decide_not_an_error(report)  same gate and lock; closes the report
--       as not_an_error and creates nothing.
--
--   public.error_correction_attachments(...)  rebuilds the attachment list
--       the fixer gets. Only files ALREADY COPIED to a new folder under a
--       neutral name are accepted ("Attachment N.ext" at
--       care-home-files/<uuid>/<digits>-attachment-<N>.<ext>), never one of
--       the report's own URLs, and every entry is rebuilt as
--       { name, url, uploaded_at: now(), uploaded_by: null } — the
--       uploader's email cannot be carried across.
--
-- The report's 'approved' timeline line reads 'error closed' for BOTH
-- outcomes, so a reporter's timeline is the same either way. The outcome
-- line starts with 'review outcome', which the Tasks page already hides from
-- anyone who cannot close reports.
--
-- What it deliberately does NOT do: change can_see_task, any RLS policy,
-- system_alert / communication_* access, routing, alerts or emails. All
-- three functions run as the caller (SECURITY INVOKER) except the role check,
-- which reads user_profile / functional_assignment the same way
-- is_exec_or_home_director() does. Existing rows are not written.

begin;

-- ── 1. The link, on the report side only ──────────────────────────────────
alter table public.task
  add column if not exists error_correction_task_id uuid
    references public.task(id) on delete set null;

create unique index if not exists task_error_correction_task_id_uidx
  on public.task (error_correction_task_id)
  where error_correction_task_id is not null;

-- Like every other error_* column: NULL unless the row is an error_found
-- report. Re-stated with the new column.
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
      and error_correction_task_id is null
    )
  );

-- A correction task exists only behind a confirmed error, so the outcome
-- cannot be flipped back once one was created.
alter table public.task drop constraint if exists task_error_correction_link_check;
alter table public.task add  constraint task_error_correction_link_check
  -- coalesce: a NULL outcome must FAIL the check, not slip through as unknown.
  check (error_correction_task_id is null or coalesce(error_review_outcome, '') = 'confirmed_error');

-- The fixer's task never points at the report.
alter table public.task drop constraint if exists task_correction_no_report_pointer_check;
alter table public.task add  constraint task_correction_no_report_pointer_check
  check (source_entity_type is distinct from 'error_found_report'
         or (source_entity_id is null and coalesce(task_type, '') = 'task'));

-- ── 2. Who may confirm / dismiss (twin of canCloseErrorFound) ──────────────
create or replace function public.can_close_error_found()
returns boolean
language sql stable security definer set search_path = public
as $f$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
     where up.id = auth.uid()
       and coalesce(up.is_active, false)
       and (
         lower(btrim(coalesce(fa.assigned_role, ''))) in ('operations', 'app_manager')
         or exists (
           select 1
             from jsonb_array_elements_text(
                    case when jsonb_typeof(fa.additional_roles) = 'array'
                         then fa.additional_roles else '[]'::jsonb end) r(role)
            where lower(btrim(r.role)) in ('operations', 'app_manager'))
       )
  );
$f$;

comment on function public.can_close_error_found() is
  'SQL twin of canCloseErrorFound() (src/lib/taskErrorFound.js): the signed-in active user holds operations or app_manager as primary or additional role. Gate for confirm_possible_correction / decide_not_an_error.';

-- ── 3. Attachments the fixer gets: copies only, neutral names, no uploader ─
create or replace function public.error_correction_attachments(p_attachments jsonb, p_report_attachments jsonb)
returns jsonb
language plpgsql stable set search_path = public
as $f$
declare
  v_out  jsonb := '[]'::jsonb;
  v_el   jsonb;
  v_name text;
  v_url  text;
begin
  if p_attachments is null or p_attachments = 'null'::jsonb then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'Attachments must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_attachments) > 20 then
    raise exception 'At most 20 attachments can be copied to a correction task.' using errcode = '22023';
  end if;

  for v_el in select value from jsonb_array_elements(p_attachments) loop
    if jsonb_typeof(v_el) <> 'object' then
      raise exception 'Each attachment must be an object.' using errcode = '22023';
    end if;
    v_name := v_el ->> 'name';
    v_url  := v_el ->> 'url';
    if v_name is null or v_name !~ '^Attachment [0-9]{1,2}(\.[A-Za-z0-9]{1,8})?$' then
      raise exception 'Attachment names must be neutral ("Attachment 1.png"), got %.', coalesce(v_name, 'nothing')
        using errcode = '22023';
    end if;
    if v_url is null
       or v_url !~ '^https://[^/]+/storage/v1/object/public/care-home-files/[0-9a-f-]{36}/[0-9]+-attachment-[0-9]{1,2}(\.[A-Za-z0-9]{1,8})?$' then
      raise exception 'Attachment % must be a copy in its own folder (care-home-files/<uuid>/<n>-attachment-<n>.<ext>).', v_name
        using errcode = '22023';
    end if;
    if coalesce(p_report_attachments, '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('url', v_url)) then
      raise exception 'Attachment % points at the report''s own file. Copy it first.', v_name
        using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'name', v_name,
      'url', v_url,
      'uploaded_at', now(),
      'uploaded_by', null));
  end loop;
  return v_out;
end;
$f$;

-- ── 4. Confirmed error → close the report + create the correction task ─────
create or replace function public.confirm_possible_correction(
  p_report_id           uuid,
  p_title               text,
  p_description         text,
  p_acceptance_criteria text,
  p_fixer_id            uuid,
  p_due_date            date,
  p_priority            text  default 'normal',
  p_attachments         jsonb default '[]'::jsonb)
returns uuid
language plpgsql security invoker set search_path = public
as $f$
declare
  v_uid      uuid := auth.uid();
  v_now      timestamptz := now();
  v_priority text := coalesce(nullif(btrim(p_priority), ''), 'normal');
  v_report   public.task%rowtype;
  v_att      jsonb;
  v_new      uuid;
  v_prev     text;
begin
  if v_uid is null or not public.can_close_error_found() then
    raise exception 'Only Operations can confirm a possible correction.' using errcode = '42501';
  end if;
  if nullif(btrim(p_title), '') is null then
    raise exception 'A title is required.' using errcode = '22023';
  end if;
  if nullif(btrim(p_acceptance_criteria), '') is null then
    raise exception '"Done when" is required.' using errcode = '22023';
  end if;
  if p_due_date is null then
    raise exception 'A due date is required.' using errcode = '22023';
  end if;
  if v_priority not in ('low', 'normal', 'high') then
    raise exception 'Unknown priority %.', v_priority using errcode = '22023';
  end if;
  if p_fixer_id is null
     or not exists (select 1 from public.user_profile where id = p_fixer_id and coalesce(is_active, false)) then
    raise exception 'Pick an active person to fix it.' using errcode = '22023';
  end if;

  -- First wins: the lock makes a second call wait, and the status /
  -- link test then refuses it.
  select * into v_report
    from public.task
   where id = p_report_id
     and task_type = 'error_found'
     and status = 'pending'
     and error_correction_task_id is null
   for update;
  if not found then
    raise exception 'This possible correction is already closed, or it was not found.'
      using errcode = 'P0001', hint = 'already_decided';
  end if;

  v_att := public.error_correction_attachments(p_attachments, v_report.attachments);

  insert into public.task (
    title, description, acceptance_criteria, due_date, priority, status, source, task_type,
    assigned_to, assigned_by, reviewer_id, resident_id, facility_id, attachments,
    source_entity_type, source_entity_id, last_activity_at)
  values (
    btrim(p_title), nullif(btrim(p_description), ''), btrim(p_acceptance_criteria), p_due_date,
    v_priority, 'pending', 'manual', 'task',
    p_fixer_id, v_uid, v_uid, v_report.resident_id, v_report.facility_id, v_att,
    'error_found_report', null, v_now)
  returning id into v_new;

  v_prev := case v_report.error_review_outcome
              when 'confirmed_error' then 'confirmed error'
              when 'not_an_error'    then 'not an error'
              else 'needs review' end;

  update public.task
     set error_review_outcome     = 'confirmed_error',
         error_review_decided_by  = v_uid,
         error_review_decided_at  = v_now,
         error_correction_task_id = v_new,
         status                   = 'approved',
         error_closed_by          = v_uid,
         closed_at                = v_now,
         reviewed_at              = v_now,
         last_activity_at         = v_now,
         snoozed_until            = null
   where id = p_report_id;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail) values
    (p_report_id, 'approved', 'pending', 'approved', v_uid, 'error closed'),
    (p_report_id, 'edited',   null,      null,       v_uid,
       'review outcome ' || v_prev || ' → confirmed error · correction task created'),
    (v_new,       'created',  null,      'pending',  v_uid, 'correction needed · sent by Operations');

  return v_new;
end;
$f$;

-- ── 5. Not an error → close the report, create nothing ──────────────────────
create or replace function public.decide_not_an_error(p_report_id uuid)
returns void
language plpgsql security invoker set search_path = public
as $f$
declare
  v_uid    uuid := auth.uid();
  v_now    timestamptz := now();
  v_report public.task%rowtype;
  v_prev   text;
begin
  if v_uid is null or not public.can_close_error_found() then
    raise exception 'Only Operations can decide a possible correction.' using errcode = '42501';
  end if;

  select * into v_report
    from public.task
   where id = p_report_id
     and task_type = 'error_found'
     and status = 'pending'
     and error_correction_task_id is null
   for update;
  if not found then
    raise exception 'This possible correction is already closed, or it was not found.'
      using errcode = 'P0001', hint = 'already_decided';
  end if;

  v_prev := case v_report.error_review_outcome
              when 'confirmed_error' then 'confirmed error'
              when 'not_an_error'    then 'not an error'
              else 'needs review' end;

  update public.task
     set error_review_outcome    = 'not_an_error',
         error_review_decided_by = v_uid,
         error_review_decided_at = v_now,
         status                  = 'approved',
         error_closed_by         = v_uid,
         closed_at               = v_now,
         reviewed_at             = v_now,
         last_activity_at        = v_now,
         snoozed_until           = null
   where id = p_report_id;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail) values
    (p_report_id, 'approved', 'pending', 'approved', v_uid, 'error closed'),
    (p_report_id, 'edited',   null,      null,       v_uid, 'review outcome ' || v_prev || ' → not an error');
end;
$f$;

-- ── 6. Grants: signed-in users only (each function checks the role itself) ─
revoke all on function public.can_close_error_found()                                         from public, anon;
revoke all on function public.error_correction_attachments(jsonb, jsonb)                       from public, anon;
revoke all on function public.confirm_possible_correction(uuid, text, text, text, uuid, date, text, jsonb) from public, anon;
revoke all on function public.decide_not_an_error(uuid)                                       from public, anon;
grant execute on function public.can_close_error_found()                                       to authenticated;
grant execute on function public.error_correction_attachments(jsonb, jsonb)                     to authenticated;
grant execute on function public.confirm_possible_correction(uuid, text, text, text, uuid, date, text, jsonb) to authenticated;
grant execute on function public.decide_not_an_error(uuid)                                     to authenticated;

commit;

NOTIFY pgrst, 'reload schema';
