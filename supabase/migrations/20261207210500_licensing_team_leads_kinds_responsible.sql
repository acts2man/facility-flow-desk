-- ─────────────────────────────────────────────────────────────────────────────
-- Licensing: Team Leads get access, two new kinds (Appeals, Annual Visits), and
-- a "Responsible person" that is a real CRM person who is assigned the work.
--
-- 1. WHO. is_licensing_access() gains compliance_manager (the Team Lead seat),
--    so every licensing_* table, the licensing-documents bucket, the licensing
--    rows in public.task and the licensing block of review_due_items() open for
--    them (all of those already call this one function). is_licensing_admin()
--    (Remove) is NOT touched: Remove stays executive_director / app_manager.
--    is_facility_licensing_access() (the care-home Licensing tab) is NOT touched.
--
-- 2. KINDS. 'appeal' (Appeals) and 'annual_visit' (Annual Visits): the kind
--    CHECK, licensing_stages() and licensing_stage_label(). Mirrored by KINDS /
--    STAGES_BY_KIND in src/lib/licensingItems.js (licensing.test.js checks).
--
-- 3. RESPONSIBLE PERSON. licensing_item.responsible_user_id (nullable FK to
--    user_profile). responsible_person (text) stays: the typed name for
--    "Other", the display name for a CRM person. Nothing existing is assigned.
--    With a CRM person chosen:
--      a) the item's rolling review task (task.assigned_to) is assigned to them
--         (its due date, review cadence and "stays open until resolved or
--         removed" are unchanged);
--      b) next_deadline_date / target_date each get ONE separate one-off task
--         assigned to them, due that date ("<nickname> - deadline" /
--         "<nickname> - target date"); a changed date updates that same task, a
--         cleared date cancels it; resolving or removing the item closes or
--         cancels them.
--    With "Other" or nobody there is no assignment and the review task behaves
--    exactly as before (shared, no parties).
--    The person must be an ACTIVE user whose primary role is executive_director,
--    home_director or compliance_manager, who is not opted out of task
--    assignment and who holds no system role (app_manager / it_department):
--    licensing_assignable_user(), checked inside the RPCs.
--
--    The only relaxation of public.task: task_licensing_item_no_parties_check
--    no longer pins assigned_to / assigned_by to NULL (reviewer, requested
--    approver and escalated_to stay NULL). The source-entity pins and the
--    no-delete / no-re-type guard (task_licensing_item_guard) are unchanged.
--    Every licensing task is still created and changed only inside the
--    licensing_item_* RPCs (app.licensing_item_rpc flag).
--
--    Items are edited through the new licensing_item_update() RPC; the stamp
--    trigger now refuses a direct change of the responsible user, the two new
--    task links and the two dates, so a task can never drift from its item.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Access ───────────────────────────────────────────────────────────────

create or replace function public.is_licensing_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in ('executive_director', 'app_manager', 'home_director', 'compliance_manager')
  );
$$;
comment on function public.is_licensing_access() is
  'Licensing access gate: active user whose PRIMARY functional role is executive_director, app_manager, home_director or compliance_manager (Team Lead). Separate from is_legal_exec() and is_exec_projects_access(). Used by every licensing_* policy, the licensing-documents bucket, licensing task RLS and the licensing block of review_due_items().';
revoke all on function public.is_licensing_access() from public, anon;
grant execute on function public.is_licensing_access() to authenticated;

-- Who may be NAMED as the responsible person. Used by the RPCs, never trusted
-- from the browser. A system-role login (app_manager / it_department) can never
-- be named, whatever else it holds.
create or replace function public.licensing_assignable_user(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_user is not null
    and exists (
      select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = p_user
        and up.is_active
        and coalesce(up.exclude_from_task_assignment, false) = false
        and fa.assigned_role in ('executive_director', 'home_director', 'compliance_manager')
    )
    and not exists (
      select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = p_user
        and fa.assigned_role in ('app_manager', 'it_department')
    );
$$;
comment on function public.licensing_assignable_user(uuid) is
  'True when the user may be the responsible person on a licensing item: active, primary role executive_director / home_director / compliance_manager, not opted out of task assignment, and no app_manager / it_department role.';
revoke all on function public.licensing_assignable_user(uuid) from public, anon;
grant execute on function public.licensing_assignable_user(uuid) to authenticated;

-- ── 2. Kinds and stages ─────────────────────────────────────────────────────

alter table public.licensing_item drop constraint licensing_item_kind_check;
alter table public.licensing_item add constraint licensing_item_kind_check
  check (kind in ('application', 'license_change', 'enforcement', 'appeal', 'annual_visit'));

create or replace function public.licensing_stages(p_kind text)
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_kind
    when 'application'    then array['preparing', 'submitted', 'under_review', 'corrections_requested', 'inspection', 'approved']
    when 'license_change' then array['preparing', 'submitted', 'under_review', 'corrections_requested', 'inspection', 'approved']
    when 'enforcement'    then array['notice_received', 'response_due', 'response_submitted', 'monitoring', 'probation', 'closed']
    when 'appeal'         then array['preparing', 'filed', 'hearing_scheduled', 'decision_pending', 'decided']
    when 'annual_visit'   then array['scheduled', 'visit_completed', 'report_received', 'corrections_due', 'closed']
  end;
$$;
revoke all on function public.licensing_stages(text) from public, anon;
grant execute on function public.licensing_stages(text) to authenticated;

create or replace function public.licensing_stage_label(p_stage text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_stage
    when 'preparing'             then 'Preparing'
    when 'submitted'             then 'Submitted'
    when 'under_review'          then 'Under review'
    when 'corrections_requested' then 'Corrections requested'
    when 'inspection'            then 'Inspection'
    when 'approved'              then 'Approved'
    when 'notice_received'       then 'Notice received'
    when 'response_due'          then 'Response due'
    when 'response_submitted'    then 'Response submitted'
    when 'monitoring'            then 'Monitoring'
    when 'probation'             then 'Probation'
    when 'closed'                then 'Closed'
    when 'filed'                 then 'Filed'
    when 'hearing_scheduled'     then 'Hearing scheduled'
    when 'decision_pending'      then 'Decision pending'
    when 'decided'               then 'Decided'
    when 'scheduled'             then 'Scheduled'
    when 'visit_completed'       then 'Visit completed'
    when 'report_received'       then 'Report received'
    when 'corrections_due'       then 'Corrections due'
    else coalesce(p_stage, '—')
  end;
$$;
revoke all on function public.licensing_stage_label(text) from public, anon;
grant execute on function public.licensing_stage_label(text) to authenticated;

-- ── 3. Columns ──────────────────────────────────────────────────────────────

alter table public.licensing_item
  add column if not exists responsible_user_id uuid references public.user_profile(id) on delete set null,
  add column if not exists deadline_task_id    uuid references public.task(id) on delete set null,
  add column if not exists target_task_id      uuid references public.task(id) on delete set null;
comment on column public.licensing_item.responsible_user_id is
  'CRM person responsible for the item (NULL = nobody or "Other", typed in responsible_person). Set only through licensing_item_create / licensing_item_update; must pass licensing_assignable_user().';
comment on column public.licensing_item.deadline_task_id is
  'The one-off task for next_deadline_date (only while a CRM person is responsible). Written only by the licensing_item_* RPCs.';
comment on column public.licensing_item.target_task_id is
  'The one-off task for target_date (only while a CRM person is responsible). Written only by the licensing_item_* RPCs.';
create unique index if not exists licensing_item_deadline_task_idx on public.licensing_item (deadline_task_id) where deadline_task_id is not null;
create unique index if not exists licensing_item_target_task_idx   on public.licensing_item (target_task_id)   where target_task_id   is not null;

-- ── 4. The task CHECK: assigned_to / assigned_by may now be set ──────────────
-- BEFORE: task_type IS DISTINCT FROM 'licensing_item' OR (assigned_to IS NULL
--   AND assigned_by IS NULL AND reviewer_id IS NULL AND requested_approver_id IS NULL
--   AND escalated_to IS NULL)
-- AFTER:  task_type IS DISTINCT FROM 'licensing_item' OR (reviewer_id IS NULL
--   AND requested_approver_id IS NULL AND escalated_to IS NULL)

alter table public.task drop constraint task_licensing_item_no_parties_check;
alter table public.task add constraint task_licensing_item_no_parties_check check (
  task_type is distinct from 'licensing_item'
  or (reviewer_id is null and requested_approver_id is null and escalated_to is null)
);

-- ── 5. Stamp trigger: the new columns change only through the RPCs ──────────

create or replace function public.licensing_stamp_actor()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_rpc  boolean := coalesce(current_setting('app.licensing_item_rpc', true), '') = 'on';
  v_kind text;
begin
  if tg_table_name = 'licensing_item' then
    if tg_op = 'INSERT' then
      if not v_rpc then
        raise exception 'Add an item from the Licensing page (licensing_item_create).' using errcode = '42501';
      end if;
      new.created_by := coalesce(v_uid, new.created_by);
      new.created_at := now();
    else
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      if new.kind is distinct from old.kind then
        raise exception 'The kind of a licensing item cannot change. Remove it and add it again.' using errcode = '42501';
      end if;
      if not v_rpc and (
           new.stage is distinct from old.stage
        or new.task_id is distinct from old.task_id
        or new.resolved_on is distinct from old.resolved_on
        or new.resolution_outcome is distinct from old.resolution_outcome
        or new.deleted_at is distinct from old.deleted_at
        or new.deleted_by is distinct from old.deleted_by
      ) then
        raise exception 'Stage, review task, resolution and removal change only through Move stage / Resolve / Remove.'
          using errcode = '42501';
      end if;
      if not v_rpc and (
           new.responsible_user_id is distinct from old.responsible_user_id
        or new.deadline_task_id is distinct from old.deadline_task_id
        or new.target_task_id is distinct from old.target_task_id
        or new.next_deadline_date is distinct from old.next_deadline_date
        or new.target_date is distinct from old.target_date
      ) then
        raise exception 'The responsible person, the deadline and the target date change only by saving the item (licensing_item_update), which keeps their tasks in step.'
          using errcode = '42501';
      end if;
      if not v_rpc and old.deleted_at is not null then
        raise exception 'This item was removed.' using errcode = '42501';
      end if;
    end if;
    -- LLC follows the home (Facility → llc_id). A client value is ignored
    -- whenever a home is set.
    if new.facility_id is not null then
      new.llc_id := (select f.llc_id from public.facility f where f.id = new.facility_id);
    end if;
    new.updated_at := now();
  elsif tg_table_name = 'licensing_stage_event' then
    if tg_op = 'INSERT' then
      select i.kind into v_kind from public.licensing_item i where i.id = new.item_id;
      if v_kind is null or not (new.stage = any (public.licensing_stages(v_kind))) then
        raise exception 'That stage does not belong to this item''s kind.' using errcode = '23514';
      end if;
      new.recorded_by := coalesce(v_uid, new.recorded_by);
      new.created_at := now();
    end if;
  elsif tg_table_name = 'licensing_update' then
    if tg_op = 'INSERT' then
      select i.kind into v_kind from public.licensing_item i where i.id = new.item_id;
      if v_kind is null or not (new.stage_at_time = any (public.licensing_stages(v_kind))) then
        raise exception 'That stage does not belong to this item''s kind.' using errcode = '23514';
      end if;
      new.author_id := coalesce(v_uid, new.author_id);
      new.created_at := now();
    end if;
  elsif tg_table_name = 'licensing_document' then
    if tg_op = 'INSERT' then
      new.uploaded_by := coalesce(v_uid, new.uploaded_by);
      new.uploaded_at := now();
      new.deleted_at := null;
      new.deleted_by := null;
    else
      new.uploaded_by  := old.uploaded_by;
      new.uploaded_at  := old.uploaded_at;
      new.item_id      := old.item_id;
      new.storage_path := old.storage_path;
      if new.deleted_at is not null and old.deleted_at is null then
        new.deleted_by := coalesce(v_uid, new.deleted_by);
      elsif new.deleted_at is null then
        new.deleted_by := null;
      else
        new.deleted_at := old.deleted_at;
        new.deleted_by := old.deleted_by;
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- The nickname is the review task's title; the two dated tasks carry a suffix.
create or replace function public.licensing_item_sync_task_title()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.nickname is distinct from old.nickname then
    if new.task_id is not null then
      update public.task set title = new.nickname, updated_at = now() where id = new.task_id;
    end if;
    if new.deadline_task_id is not null then
      update public.task set title = new.nickname || ' - deadline', updated_at = now() where id = new.deadline_task_id;
    end if;
    if new.target_task_id is not null then
      update public.task set title = new.nickname || ' - target date', updated_at = now() where id = new.target_task_id;
    end if;
  end if;
  return null;
end;
$$;

-- ── 6. Task sync (internal; called only from the RPCs below) ────────────────

-- Brings the item's tasks in step with its responsible person and dates.
-- The caller has already turned app.licensing_item_rpc on.
create or replace function public.licensing_sync_item_tasks(p_item_id uuid)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_item     public.licensing_item;
  v_actor    uuid := public.effective_actor_uuid(auth.uid());
  v_assignee uuid;
  v_open     boolean;
  v_name     text;
  r          record;
  v_title    text;
  v_status   text;
  v_old_due  date;
  v_old_to   uuid;
  v_new_task uuid;
  v_n        int;
begin
  select * into v_item from public.licensing_item where id = p_item_id;
  if not found then
    return;
  end if;
  v_assignee := v_item.responsible_user_id;
  v_open := v_item.resolved_on is null and v_item.deleted_at is null;
  if v_assignee is not null then
    select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email)
      into v_name from public.user_profile up where up.id = v_assignee;
  end if;

  -- a) the rolling review task: only its assignee changes (due date, cadence
  --    and "stays open until resolved or removed" are untouched).
  if v_open and v_item.task_id is not null then
    update public.task
       set assigned_to      = v_assignee,
           assigned_by      = case when v_assignee is null then null else v_actor end,
           last_activity_at = now()
     where id = v_item.task_id
       and status in ('pending', 'rework')
       and assigned_to is distinct from v_assignee;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_item.task_id, 'reassigned', auth.uid(),
              case when v_assignee is null then 'Review task is shared again (no responsible person)'
                   else 'Review task assigned to ' || coalesce(v_name, 'the responsible person') end);
    end if;
  end if;

  -- b) the one-off dated tasks.
  for r in
    select * from (values
      ('deadline', v_item.next_deadline_date, v_item.deadline_task_id, ' - deadline',    'deadline'),
      ('target',   v_item.target_date,        v_item.target_task_id,   ' - target date', 'target date')
    ) as t(k, d, tid, suffix, human)
  loop
    v_title := v_item.nickname || r.suffix;
    v_status := null;
    if r.tid is not null then
      select t.status, t.due_date, t.assigned_to into v_status, v_old_due, v_old_to from public.task t where t.id = r.tid;
    end if;

    if v_open and v_assignee is not null and r.d is not null then
      if v_status in ('pending', 'rework') then
        -- the same task follows the date and the person
        if v_old_due is distinct from r.d or v_old_to is distinct from v_assignee then
          update public.task
             set due_date = r.d, assigned_to = v_assignee, assigned_by = v_actor,
                 reminder_stage = null, last_reminder_at = null, escalated_at = null,
                 last_activity_at = now()
           where id = r.tid;
          if v_old_due is distinct from r.d then
            insert into public.task_event (task_id, event, actor_id, detail)
            values (r.tid, 'edited', auth.uid(), format('The %s moved to %s', r.human, to_char(r.d, 'Mon DD, YYYY')));
          end if;
          if v_old_to is distinct from v_assignee then
            insert into public.task_event (task_id, event, actor_id, detail)
            values (r.tid, 'reassigned', auth.uid(), 'Assigned to ' || coalesce(v_name, 'the responsible person'));
          end if;
        end if;
      else
        -- none yet, or the old one was closed: a new one (the old stays as history)
        insert into public.task (
          title, task_type, source, source_entity_type, source_entity_id,
          status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
        ) values (
          v_title, 'licensing_item', 'manual', 'licensing_item', v_item.id,
          'pending', 'normal', r.d, v_assignee, v_actor,
          format('Be ready for the %s on this licensing item. This task closes when the date is cleared, or when the item is resolved or removed (Licensing).', r.human),
          now()
        )
        returning id into v_new_task;
        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_new_task, 'created', auth.uid(),
                format('Licensing %s task created for %s, due %s', r.human, coalesce(v_name, 'the responsible person'), to_char(r.d, 'Mon DD, YYYY')));
        if r.k = 'deadline' then
          update public.licensing_item set deadline_task_id = v_new_task where id = v_item.id;
        else
          update public.licensing_item set target_task_id = v_new_task where id = v_item.id;
        end if;
      end if;
    elsif v_status in ('pending', 'rework') then
      -- date cleared, person removed, or the item is closed: cancel it
      update public.task
         set status = 'cancelled', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = r.tid;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (r.tid, 'cancelled', v_status, 'cancelled', auth.uid(),
              case when r.d is null then format('The %s was cleared', r.human)
                   when v_assignee is null then 'No responsible person'
                   else 'Item closed' end);
    end if;
  end loop;
end;
$$;
revoke all on function public.licensing_sync_item_tasks(uuid) from public, anon;
grant execute on function public.licensing_sync_item_tasks(uuid) to authenticated;

-- Resolve / Remove close or cancel the two dated tasks too.
create or replace function public.licensing_close_dated_tasks(p_item public.licensing_item, p_status text, p_detail text)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  with u as (
    update public.task t
       set status = p_status,
           reviewed_at = case when p_status = 'approved' then coalesce(t.reviewed_at, now()) else t.reviewed_at end,
           closed_at = coalesce(t.closed_at, now()),
           snoozed_until = null,
           last_activity_at = now()
     where t.id in (p_item.deadline_task_id, p_item.target_task_id)
       and t.status not in ('approved', 'cancelled')
    returning t.id, t.status
  )
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  select u.id, p_status, 'pending', p_status, auth.uid(), p_detail from u;
end;
$$;
revoke all on function public.licensing_close_dated_tasks(public.licensing_item, text, text) from public, anon;
grant execute on function public.licensing_close_dated_tasks(public.licensing_item, text, text) to authenticated;

-- ── 7. RPCs ─────────────────────────────────────────────────────────────────

-- licensing_item_create: unchanged except for responsible_user_id (validated,
-- display name stored in responsible_person) and the task sync at the end.
create or replace function public.licensing_item_create(p_item jsonb)
returns public.licensing_item
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_kind  text := nullif(p_item ->> 'kind', '');
  v_stage text;
  v_item  public.licensing_item;
  v_task  uuid;
  v_user  uuid := nullif(p_item ->> 'responsible_user_id', '')::uuid;
  v_name  text;
begin
  if not public.is_licensing_access() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if v_kind is null or public.licensing_stages(v_kind) is null then
    raise exception 'Choose a kind.' using errcode = '22023';
  end if;
  if v_user is not null then
    if not public.licensing_assignable_user(v_user) then
      raise exception 'Choose a person who works in Licensing, or use Other.' using errcode = '22023';
    end if;
    select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email)
      into v_name from public.user_profile up where up.id = v_user;
  end if;
  v_stage := coalesce(nullif(p_item ->> 'stage', ''), (public.licensing_stages(v_kind))[1]);

  perform set_config('app.licensing_item_rpc', 'on', true);

  insert into public.licensing_item (
    kind, nickname, description, enforcement_action_type, facility_id, llc_id, licensee_name,
    ccld_number, address, stage, status_summary, responsible_person, responsible_user_id,
    next_deadline_date, target_date, review_every_days, review_weekday, notes, external_source, external_id
  )
  select
    v_kind, btrim(r.nickname), r.description, nullif(btrim(coalesce(r.enforcement_action_type, '')), ''),
    r.facility_id, nullif(r.llc_id, ''), r.licensee_name, r.ccld_number, r.address, v_stage,
    r.status_summary, case when v_user is not null then v_name else r.responsible_person end, v_user,
    r.next_deadline_date, r.target_date,
    coalesce(r.review_every_days, 7),
    case when p_item ? 'review_weekday' then r.review_weekday else 1 end, r.notes,
    nullif(r.external_source, ''), nullif(r.external_id, '')
  from jsonb_populate_record(null::public.licensing_item, p_item) r
  returning * into v_item;

  insert into public.licensing_stage_event (item_id, stage, reached_on)
  values (v_item.id, v_stage, coalesce(nullif(p_item ->> 'stage_reached_on', '')::date, v_today));

  insert into public.task (
    title, task_type, source, source_entity_type, source_entity_id,
    status, priority, due_date, acceptance_criteria, last_activity_at
  ) values (
    v_item.nickname, 'licensing_item', 'manual', 'licensing_item', v_item.id,
    'pending', 'normal',
    public.licensing_next_review_date(v_today, v_item.review_every_days, v_item.review_weekday),
    'Log an update on the Licensing page. Logging moves this review forward; it closes when the item is resolved or removed.',
    now()
  )
  returning id into v_task;

  insert into public.task_event (task_id, event, actor_id, detail)
  values (v_task, 'created', auth.uid(), 'Licensing review task created');

  update public.licensing_item set task_id = v_task where id = v_item.id;
  perform public.licensing_sync_item_tasks(v_item.id);
  select * into v_item from public.licensing_item where id = v_item.id;
  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

-- licensing_item_update: the Overview "Save". Only the keys present in p_fields
-- change. Kind, stage, resolution and removal never change here.
create or replace function public.licensing_item_update(p_item_id uuid, p_fields jsonb)
returns public.licensing_item
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_item public.licensing_item;
  v_new  public.licensing_item;
  v_f    jsonb;
  v_name text;
begin
  if not public.is_licensing_access() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_item from public.licensing_item where id = p_item_id for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_item.deleted_at is not null then
    raise exception 'This item was removed.' using errcode = '22023';
  end if;

  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_f
    from jsonb_each(coalesce(p_fields, '{}'::jsonb)) e
   where e.key = any (array[
     'nickname', 'description', 'enforcement_action_type', 'facility_id', 'llc_id', 'licensee_name',
     'ccld_number', 'address', 'status_summary', 'responsible_person', 'responsible_user_id',
     'next_deadline_date', 'target_date', 'review_every_days', 'review_weekday', 'notes', 'resolution_text'
   ]);
  v_new := jsonb_populate_record(v_item, v_f);

  if v_new.responsible_user_id is distinct from v_item.responsible_user_id then
    if v_new.responsible_user_id is not null then
      if not public.licensing_assignable_user(v_new.responsible_user_id) then
        raise exception 'Choose a person who works in Licensing, or use Other.' using errcode = '22023';
      end if;
      select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email)
        into v_name from public.user_profile up where up.id = v_new.responsible_user_id;
      v_new.responsible_person := v_name;
    elsif not (v_f ? 'responsible_person') then
      v_new.responsible_person := null;   -- back to nobody: drop the old display name
    end if;
  elsif v_new.responsible_user_id is not null then
    v_new.responsible_person := v_item.responsible_person;   -- a CRM person's name is never typed over
  end if;

  perform set_config('app.licensing_item_rpc', 'on', true);
  update public.licensing_item set
    nickname                = v_new.nickname,
    description             = v_new.description,
    enforcement_action_type = nullif(btrim(coalesce(v_new.enforcement_action_type, '')), ''),
    facility_id             = v_new.facility_id,
    llc_id                  = nullif(v_new.llc_id, ''),
    licensee_name           = v_new.licensee_name,
    ccld_number             = v_new.ccld_number,
    address                 = v_new.address,
    status_summary          = v_new.status_summary,
    responsible_person      = v_new.responsible_person,
    responsible_user_id     = v_new.responsible_user_id,
    next_deadline_date      = v_new.next_deadline_date,
    target_date             = v_new.target_date,
    review_every_days       = coalesce(v_new.review_every_days, 7),
    review_weekday          = v_new.review_weekday,
    notes                   = v_new.notes,
    resolution_text         = v_new.resolution_text
  where id = p_item_id;

  perform public.licensing_sync_item_tasks(p_item_id);
  select * into v_new from public.licensing_item where id = p_item_id;
  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_new;
end;
$$;

-- licensing_item_resolve: unchanged except that the dated tasks close too.
create or replace function public.licensing_item_resolve(
  p_item_id uuid,
  p_outcome text,
  p_resolution_text text,
  p_resolved_on date default null
)
returns public.licensing_item
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_item  public.licensing_item;
begin
  if not public.is_licensing_access() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('approved', 'withdrawn', 'denied', 'closed', 'other') then
    raise exception 'Choose an outcome.' using errcode = '22023';
  end if;
  select * into v_item from public.licensing_item where id = p_item_id for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_item.deleted_at is not null then
    raise exception 'This item was removed.' using errcode = '22023';
  end if;
  if v_item.resolved_on is not null then
    raise exception 'This item is already resolved.' using errcode = '22023';
  end if;

  perform set_config('app.licensing_item_rpc', 'on', true);
  update public.licensing_item
     set resolution_outcome = p_outcome,
         resolution_text    = nullif(btrim(coalesce(p_resolution_text, '')), ''),
         resolved_on        = coalesce(p_resolved_on, v_today)
   where id = v_item.id
  returning * into v_item;

  if v_item.task_id is not null then
    update public.task
       set status           = 'approved',
           reviewed_at      = coalesce(reviewed_at, now()),
           closed_at        = coalesce(closed_at, now()),
           snoozed_until    = null,
           last_activity_at = now()
     where id = v_item.task_id
       and status not in ('approved', 'cancelled');

    insert into public.task_comment (task_id, author_id, body, kind)
    values (v_item.task_id, auth.uid(), 'Item resolved. Review task closed.', 'comment');
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_item.task_id, 'approved', 'pending', 'approved', auth.uid(), 'Item resolved');
  end if;
  perform public.licensing_close_dated_tasks(v_item, 'approved', 'Item resolved');

  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

-- licensing_item_remove: unchanged except that the dated tasks are cancelled too.
create or replace function public.licensing_item_remove(p_item_id uuid, p_reason text default null)
returns public.licensing_item
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_item public.licensing_item;
begin
  if not public.is_licensing_admin() then
    raise exception 'Only an executive can remove a licensing item.' using errcode = '42501';
  end if;
  select * into v_item from public.licensing_item where id = p_item_id for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_item.deleted_at is not null then
    raise exception 'This item was already removed.' using errcode = '22023';
  end if;

  perform set_config('app.licensing_item_rpc', 'on', true);
  update public.licensing_item
     set deleted_at     = now(),
         deleted_by     = auth.uid(),
         removal_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = v_item.id
  returning * into v_item;

  if v_item.task_id is not null then
    update public.task
       set status           = 'cancelled',
           closed_at        = coalesce(closed_at, now()),
           snoozed_until    = null,
           last_activity_at = now()
     where id = v_item.task_id
       and status not in ('approved', 'cancelled');

    insert into public.task_comment (task_id, author_id, body, kind)
    values (v_item.task_id, auth.uid(), 'Item removed. Review task cancelled.', 'comment');
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_item.task_id, 'cancelled', 'pending', 'cancelled', auth.uid(), 'Item removed');
  end if;
  perform public.licensing_close_dated_tasks(v_item, 'cancelled', 'Item removed');

  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

revoke all on function public.licensing_item_create(jsonb) from public, anon;
revoke all on function public.licensing_item_update(uuid, jsonb) from public, anon;
revoke all on function public.licensing_item_resolve(uuid, text, text, date) from public, anon;
revoke all on function public.licensing_item_remove(uuid, text) from public, anon;
grant execute on function public.licensing_item_create(jsonb) to authenticated;
grant execute on function public.licensing_item_update(uuid, jsonb) to authenticated;
grant execute on function public.licensing_item_resolve(uuid, text, text, date) to authenticated;
grant execute on function public.licensing_item_remove(uuid, text) to authenticated;

notify pgrst, 'reload schema';
