-- ─────────────────────────────────────────────────────────────────────────────
-- Licensing (PR 3 of 3): CCLD enforcement, new RCFE applications, license
-- changes.
--
-- The same design as Permits & Projects (20261009040006_permits_projects.sql),
-- in its OWN tables, functions, task branch and bucket. Nothing here reads,
-- writes or alters a legal_* or permit_* table or function, the
-- legal-documents / permit-documents buckets, or a lawsuit / permit policy.
-- review_due_items() is replaced with a version whose lawsuit and permit
-- blocks are word-for-word the ones 20261009040006 shipped, plus a licensing
-- block behind its own predicate.
--
-- WHO — the FIRST section wider than the executives:
--   is_licensing_access(): active user whose PRIMARY functional role is
--     executive_director, app_manager or home_director. By ROLE, never by
--     person. The ONE gate for every licensing_* table, the
--     licensing-documents bucket, the licensing rows in public.task (and the
--     task_comment / task_event / task_reassignment_request / system_alert
--     paths that could reveal one) and the licensing block of
--     review_due_items().
--   is_licensing_admin(): the same, without home_director. Used ONLY by
--     licensing_item_remove (Remove = soft delete).
-- Neither calls or changes is_legal_exec() / is_exec_projects_access(). A
-- home_director passes is_licensing_access() and NOTHING here grants her a
-- lawsuit or permit row: no licensing object references legal_* or permit_*.
--
-- KINDS AND STAGES: one fixed list per kind, defined in ONE place here —
-- public.licensing_stages(kind) — and mirrored by STAGES_BY_KIND in
-- src/lib/licensingItems.js (a test checks they match). The lists are a
-- PROPOSAL pending confirmation; to change one, replace that one function in
-- a new migration and edit the constant. Stages may move backward. The kind is
-- fixed once an item exists (a wrong kind = Remove and re-create).
--
-- THE REVIEW TASK: one task per item (task_type 'licensing_item',
-- source_entity_type 'licensing_item', source_entity_id = item id), every
-- party column NULL (CHECK). It shows in every is_licensing_access seat's My
-- Queue; any one of them logging an update moves its due date for all. The
-- NULL parties keep task-reminder-sweep off it. Resolve closes it (approved);
-- Remove closes it (cancelled).
--
-- LLC: with a home set, llc_id is DERIVED from facility.llc_id (CLAUDE.md §3
-- rule 3) by the stamp trigger; a client value is ignored.
--
-- No rows are seeded.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Access predicates, stage lists ───────────────────────────────────────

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
      and fa.assigned_role in ('executive_director', 'app_manager', 'home_director')
  );
$$;
comment on function public.is_licensing_access() is
  'Licensing access gate: active user whose PRIMARY functional role is executive_director, app_manager or home_director. Separate from is_legal_exec() and is_exec_projects_access(). Used by every licensing_* policy, the licensing-documents bucket, licensing task RLS and the licensing block of review_due_items().';
revoke all on function public.is_licensing_access() from public, anon;
grant execute on function public.is_licensing_access() to authenticated;

create or replace function public.is_licensing_admin()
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
      and fa.assigned_role in ('executive_director', 'app_manager')
  );
$$;
comment on function public.is_licensing_admin() is
  'Licensing Remove (soft delete) gate: active user whose PRIMARY functional role is executive_director or app_manager. Used only by licensing_item_remove.';
revoke all on function public.is_licensing_admin() from public, anon;
grant execute on function public.is_licensing_admin() to authenticated;

create or replace function public.is_licensing_task(p_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (select 1 from public.task t where t.id = p_id::uuid and t.task_type = 'licensing_item')
    else false
  end;
$$;
revoke all on function public.is_licensing_task(text) from public, anon;
grant execute on function public.is_licensing_task(text) to authenticated;

-- THE stage lists (proposal). Mirrored by STAGES_BY_KIND in
-- src/lib/licensingItems.js. The last entry of each list is the stage that
-- prompts "Resolve now?".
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
    else coalesce(p_stage, '—')
  end;
$$;
revoke all on function public.licensing_stage_label(text) from public, anon;
grant execute on function public.licensing_stage_label(text) to authenticated;

-- A copy of permit_next_review_date() so licensing never depends on a permit
-- function. Mirrored by nextReviewDate() in src/lib/licensingItems.js.
create or replace function public.licensing_next_review_date(p_from date, p_every_days int, p_weekday smallint)
returns date
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_weekday is null then p_from + greatest(coalesce(p_every_days, 7), 1)
    else (p_from + greatest(greatest(coalesce(p_every_days, 7), 1) - 6, 1))
         + ((p_weekday - extract(isodow from (p_from + greatest(greatest(coalesce(p_every_days, 7), 1) - 6, 1)))::int + 7) % 7)
  end;
$$;
revoke all on function public.licensing_next_review_date(date, int, smallint) from public, anon;
grant execute on function public.licensing_next_review_date(date, int, smallint) to authenticated;

-- ── 1. Tables ───────────────────────────────────────────────────────────────

create table public.licensing_item (
  id                      uuid primary key default gen_random_uuid(),
  kind                    text not null check (kind in ('application', 'license_change', 'enforcement')),
  nickname                text not null check (length(btrim(nickname)) > 0),
  description             text,
  enforcement_action_type text,
  facility_id             uuid references public.facility(id) on delete set null,
  llc_id                  text references public.llc(llc_id) on update cascade,
  licensee_name           text,
  ccld_number             text,
  address                 text,
  stage                   text not null,
  status_summary          text check (status_summary is null or length(status_summary) <= 200),
  responsible_person      text,
  next_deadline_date      date,
  target_date             date,
  review_every_days       integer not null default 7 check (review_every_days between 1 and 365),
  review_weekday          smallint default 1 check (review_weekday is null or review_weekday between 1 and 7),
  task_id                 uuid references public.task(id) on delete set null,
  notes                   text,
  resolution_outcome      text check (resolution_outcome is null or resolution_outcome in
                            ('approved', 'withdrawn', 'denied', 'closed', 'other')),
  resolution_text         text,
  resolved_on             date,
  external_source         text,
  external_id             text,
  deleted_at              timestamptz,
  deleted_by              uuid,
  removal_reason          text,
  created_by              uuid default auth.uid(),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint licensing_item_stage_kind_check check (stage = any (public.licensing_stages(kind))),
  constraint licensing_item_resolved_pair_check check ((resolved_on is null) = (resolution_outcome is null)),
  constraint licensing_item_deleted_pair_check check ((deleted_at is null) = (deleted_by is null))
);
comment on table public.licensing_item is
  'Licensing (CCLD enforcement, new RCFE applications, license changes). is_licensing_access() only. Stage, task_id, resolution and removal change only through the licensing_item_* RPCs; kind is fixed after creation; llc_id is derived from facility_id when one is set. Soft-delete only (Remove: executive_director / app_manager). Never seeded.';
create index licensing_item_stage_idx on public.licensing_item (kind, stage);
create index licensing_item_facility_idx on public.licensing_item (facility_id);
create unique index licensing_item_task_idx on public.licensing_item (task_id) where task_id is not null;
create unique index licensing_item_external_idx on public.licensing_item (external_source, external_id)
  where external_source is not null and external_id is not null;

create table public.licensing_stage_event (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references public.licensing_item(id) on delete restrict,
  stage       text not null,
  reached_on  date not null,
  recorded_by uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
comment on table public.licensing_stage_event is
  'Every stage an item reached, in the order recorded (backward moves included; append-only). The stage must belong to the item''s kind (stamp trigger).';
create index licensing_stage_event_item_idx on public.licensing_stage_event (item_id, created_at);

create table public.licensing_update (
  id               uuid primary key default gen_random_uuid(),
  item_id          uuid not null references public.licensing_item(id) on delete restrict,
  stage_at_time    text not null,
  update_date      date not null default ((now() at time zone 'America/Los_Angeles')::date),
  note             text not null check (length(btrim(note)) > 0),
  next_review_date date,
  author_id        uuid default auth.uid(),
  created_at       timestamptz not null default now()
);
comment on table public.licensing_update is
  'The PERMANENT item timeline (append-only), stamped with the stage at the time. Does not depend on the review task staying open.';
create index licensing_update_item_idx on public.licensing_update (item_id, update_date desc, created_at desc);

create table public.licensing_document (
  id              uuid primary key default gen_random_uuid(),
  item_id         uuid not null references public.licensing_item(id) on delete restrict,
  document_type   text not null check (document_type in
                    ('application', 'notice', 'plan_of_correction', 'correspondence', 'inspection_report', 'license', 'other')),
  title           text,
  file_name       text not null,
  storage_path    text not null unique,
  mime_type       text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes between 0 and 52428800),
  document_date   date,
  uploaded_by     uuid default auth.uid(),
  uploaded_at     timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid,
  constraint licensing_document_deleted_pair_check check ((deleted_at is null) = (deleted_by is null))
);
comment on table public.licensing_document is
  'Files in the private licensing-documents bucket. storage_path only — bytes are read through ~60s signed URLs, never a public URL. Soft-delete only.';
create index licensing_document_item_idx on public.licensing_document (item_id, uploaded_at desc);

create table public.licensing_audit (
  id         bigint generated always as identity primary key,
  table_name text not null,
  row_id     uuid,
  action     text not null check (action in ('insert', 'update', 'delete')),
  actor_id   uuid,
  changed_at timestamptz not null default now(),
  old_row    jsonb,
  new_row    jsonb
);
comment on table public.licensing_audit is
  'Trigger-written old/new for every insert/update/delete on the licensing_* tables. Separate from audit_log, legal_audit and permit_audit. Stores user ids only.';
create index licensing_audit_row_idx on public.licensing_audit (table_name, row_id, changed_at desc);

-- ── 2. Triggers: actor stamping, kind lock, stage-in-kind, LLC, audit ───────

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

create trigger trg_licensing_item_stamp before insert or update on public.licensing_item
  for each row execute function public.licensing_stamp_actor();
create trigger trg_licensing_stage_event_stamp before insert on public.licensing_stage_event
  for each row execute function public.licensing_stamp_actor();
create trigger trg_licensing_update_stamp before insert on public.licensing_update
  for each row execute function public.licensing_stamp_actor();
create trigger trg_licensing_document_stamp before insert or update on public.licensing_document
  for each row execute function public.licensing_stamp_actor();

-- Keep the review task's title in step with the nickname (the nickname IS the
-- task title).
create or replace function public.licensing_item_sync_task_title()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.task_id is not null and new.nickname is distinct from old.nickname then
    update public.task set title = new.nickname, updated_at = now()
     where id = new.task_id;
  end if;
  return null;
end;
$$;
create trigger trg_licensing_item_sync_task_title after update of nickname on public.licensing_item
  for each row execute function public.licensing_item_sync_task_title();

create or replace function public.licensing_audit_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
begin
  insert into public.licensing_audit (table_name, row_id, action, actor_id, old_row, new_row)
  values (tg_table_name, (coalesce(v_new, v_old) ->> 'id')::uuid, lower(tg_op), auth.uid(), v_old, v_new);
  return null;
end;
$$;
revoke all on function public.licensing_audit_write() from public, anon, authenticated;

create trigger trg_licensing_item_audit after insert or update or delete on public.licensing_item
  for each row execute function public.licensing_audit_write();
create trigger trg_licensing_stage_event_audit after insert or update or delete on public.licensing_stage_event
  for each row execute function public.licensing_audit_write();
create trigger trg_licensing_update_audit after insert or update or delete on public.licensing_update
  for each row execute function public.licensing_audit_write();
create trigger trg_licensing_document_audit after insert or update or delete on public.licensing_document
  for each row execute function public.licensing_audit_write();

-- ── 3. RLS + grants on the licensing tables ─────────────────────────────────

alter table public.licensing_item        enable row level security;
alter table public.licensing_stage_event enable row level security;
alter table public.licensing_update      enable row level security;
alter table public.licensing_document    enable row level security;
alter table public.licensing_audit       enable row level security;

revoke all on public.licensing_item, public.licensing_stage_event, public.licensing_update,
              public.licensing_document, public.licensing_audit
  from public, anon, authenticated;

-- Items: read/insert/update (insert only via the RPC — trigger above). No delete.
grant select, insert, update on public.licensing_item to authenticated;
-- Stage events + updates: append-only history.
grant select, insert on public.licensing_stage_event to authenticated;
grant select, insert on public.licensing_update to authenticated;
-- Documents: soft-delete only (update deleted_at), never a hard delete.
grant select, insert, update on public.licensing_document to authenticated;
-- Audit: read only; written by the SECURITY DEFINER trigger.
grant select on public.licensing_audit to authenticated;

create policy licensing_item_access_all on public.licensing_item
  for all to authenticated using (public.is_licensing_access()) with check (public.is_licensing_access());
create policy licensing_stage_event_access_all on public.licensing_stage_event
  for all to authenticated using (public.is_licensing_access()) with check (public.is_licensing_access());
create policy licensing_update_access_all on public.licensing_update
  for all to authenticated using (public.is_licensing_access()) with check (public.is_licensing_access());
create policy licensing_document_access_all on public.licensing_document
  for all to authenticated using (public.is_licensing_access()) with check (public.is_licensing_access());
create policy licensing_audit_access_select on public.licensing_audit
  for select to authenticated using (public.is_licensing_access());

-- ── 4. Computed summary (never stored) ──────────────────────────────────────

create view public.licensing_item_summary
with (security_invoker = true) as
select
  i.id,
  i.kind,
  i.nickname,
  i.enforcement_action_type,
  i.licensee_name,
  i.ccld_number,
  i.facility_id,
  i.llc_id,
  i.stage,
  se.reached_on as stage_reached_on,
  i.status_summary,
  i.responsible_person,
  i.next_deadline_date,
  i.target_date,
  i.resolution_outcome,
  i.resolved_on,
  i.deleted_at,
  i.task_id,
  t.status   as task_status,
  coalesce(
    case when t.status in ('pending', 'rework') then t.due_date end,
    case when i.resolved_on is null and i.deleted_at is null then lu.next_review_date end
  )          as next_review_date,
  lu.update_date as last_update_date
from public.licensing_item i
left join public.task t on t.id = i.task_id
left join lateral (
  select e.reached_on
  from public.licensing_stage_event e
  where e.item_id = i.id and e.stage = i.stage
  order by e.created_at desc
  limit 1
) se on true
left join lateral (
  select u.update_date, u.next_review_date
  from public.licensing_update u
  where u.item_id = i.id
  order by u.update_date desc, u.created_at desc
  limit 1
) lu on true;
comment on view public.licensing_item_summary is
  'Licensing list rows: current stage date, next review date (open task due date, else latest update), next deadline — computed on read.';
revoke all on public.licensing_item_summary from public, anon, authenticated;
grant select on public.licensing_item_summary to authenticated;

-- ── 5. The review task: CHECK, guard trigger, RLS ───────────────────────────

alter table public.task
  add constraint task_licensing_item_no_parties_check check (
    task_type is distinct from 'licensing_item'
    or (assigned_to is null and assigned_by is null and reviewer_id is null
        and requested_approver_id is null and escalated_to is null)
  );

create or replace function public.task_licensing_item_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_rpc boolean := coalesce(current_setting('app.licensing_item_rpc', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if not v_rpc then
      raise exception 'Licensing review tasks are created from the Licensing page.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    raise exception 'A licensing review task cannot be deleted; resolve or remove the item instead.' using errcode = '42501';
  end if;
  -- UPDATE
  if new.task_type is distinct from old.task_type
     or new.source_entity_type is distinct from old.source_entity_type
     or new.source_entity_id is distinct from old.source_entity_id then
    raise exception 'A licensing review task cannot be re-typed or re-linked.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and not v_rpc then
    raise exception 'A licensing review task stays open until the item is resolved or removed (Licensing).'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger trg_task_licensing_item_guard_ins before insert on public.task
  for each row when (new.task_type = 'licensing_item')
  execute function public.task_licensing_item_guard();
create trigger trg_task_licensing_item_guard_upd before update on public.task
  for each row when (old.task_type = 'licensing_item' or new.task_type = 'licensing_item')
  execute function public.task_licensing_item_guard();
create trigger trg_task_licensing_item_guard_del before delete on public.task
  for each row when (old.task_type = 'licensing_item')
  execute function public.task_licensing_item_guard();

-- ADDITIVE change to the four task policies: one more WHEN branch. The
-- 'legal_case' and 'permit_item' branches and the ELSE branch are exactly the
-- text 20261009040006 shipped, so lawsuit, permit and every other row resolve
-- exactly as before.
alter policy task_select on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         when task_type = 'permit_item' then public.is_exec_projects_access()
         when task_type = 'licensing_item' then public.is_licensing_access()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  );

alter policy task_update on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         when task_type = 'permit_item' then public.is_exec_projects_access()
         when task_type = 'licensing_item' then public.is_licensing_access()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  )
  with check ((task_type is distinct from 'legal_case' or public.is_legal_exec())
              and (task_type is distinct from 'permit_item' or public.is_exec_projects_access())
              and (task_type is distinct from 'licensing_item' or public.is_licensing_access()));

alter policy task_delete on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         when task_type = 'permit_item' then public.is_exec_projects_access()
         when task_type = 'licensing_item' then public.is_licensing_access()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  );

alter policy task_insert on public.task
  with check ((task_type is distinct from 'legal_case' or public.is_legal_exec())
              and (task_type is distinct from 'permit_item' or public.is_exec_projects_access())
              and (task_type is distinct from 'licensing_item' or public.is_licensing_access()));

-- Other paths that could reveal a licensing task. RESTRICTIVE, so they only
-- ever narrow the existing permissive policies, and only for rows tied to a
-- licensing task. (The lawsuit and permit guards are untouched.)
create policy task_comment_licensing_guard_ins on public.task_comment
  as restrictive for insert to authenticated
  with check (not public.is_licensing_task(task_id::text) or public.is_licensing_access());

create policy task_event_licensing_guard_ins on public.task_event
  as restrictive for insert to authenticated
  with check (not public.is_licensing_task(task_id::text) or public.is_licensing_access());

create policy task_reassignment_request_licensing_guard on public.task_reassignment_request
  as restrictive for all to authenticated
  using (not public.is_licensing_task(task_id::text) or public.is_licensing_access())
  with check (not public.is_licensing_task(task_id::text) or public.is_licensing_access());

create policy system_alert_no_licensing_task_ins on public.system_alert
  as restrictive for insert to authenticated
  with check (
    (task_id is null or not public.is_licensing_task(task_id::text))
    and (source_entity_type is distinct from 'task' or not public.is_licensing_task(source_entity_id))
  );
create policy system_alert_no_licensing_task_upd on public.system_alert
  as restrictive for update to authenticated
  using (true)
  with check (
    (task_id is null or not public.is_licensing_task(task_id::text))
    and (source_entity_type is distinct from 'task' or not public.is_licensing_task(source_entity_id))
  );

-- ── 6. RPCs (SECURITY INVOKER: the caller's RLS applies on top of the check) ─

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
begin
  if not public.is_licensing_access() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if v_kind is null or public.licensing_stages(v_kind) is null then
    raise exception 'Choose a kind.' using errcode = '22023';
  end if;
  v_stage := coalesce(nullif(p_item ->> 'stage', ''), (public.licensing_stages(v_kind))[1]);

  perform set_config('app.licensing_item_rpc', 'on', true);

  insert into public.licensing_item (
    kind, nickname, description, enforcement_action_type, facility_id, llc_id, licensee_name,
    ccld_number, address, stage, status_summary, responsible_person, next_deadline_date, target_date,
    review_every_days, review_weekday, notes, external_source, external_id
  )
  select
    v_kind, btrim(r.nickname), r.description, nullif(btrim(coalesce(r.enforcement_action_type, '')), ''),
    r.facility_id, nullif(r.llc_id, ''), r.licensee_name, r.ccld_number, r.address, v_stage,
    r.status_summary, r.responsible_person, r.next_deadline_date, r.target_date,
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

  update public.licensing_item set task_id = v_task where id = v_item.id returning * into v_item;
  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

create or replace function public.licensing_item_log_update(
  p_item_id uuid,
  p_note text,
  p_update_date date default null,
  p_next_review_date date default null
)
returns public.licensing_update
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_item  public.licensing_item;
  v_next  date;
  v_upd   public.licensing_update;
  v_n     int;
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
  if v_item.resolved_on is not null then
    raise exception 'This item is resolved.' using errcode = '22023';
  end if;
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'A note is required.' using errcode = '22023';
  end if;

  v_next := coalesce(p_next_review_date,
                     public.licensing_next_review_date(v_today, v_item.review_every_days, v_item.review_weekday));
  if v_next < v_today then
    raise exception 'The next review date cannot be in the past.' using errcode = '22023';
  end if;

  insert into public.licensing_update (item_id, stage_at_time, update_date, note, next_review_date)
  values (v_item.id, v_item.stage, coalesce(p_update_date, v_today), btrim(p_note), v_next)
  returning * into v_upd;

  if v_item.task_id is not null then
    perform set_config('app.licensing_item_rpc', 'on', true);

    update public.task
       set due_date         = v_next,
           reminder_stage   = null,
           last_reminder_at = null,
           escalated_at     = null,
           snoozed_until    = null,
           last_activity_at = now()
     where id = v_item.task_id
       and status in ('pending', 'rework');
    get diagnostics v_n = row_count;
    if v_n = 0 then
      raise exception 'The review task for this item is not open.' using errcode = '22023';
    end if;

    insert into public.task_comment (task_id, author_id, body, kind)
    values (
      v_item.task_id, auth.uid(),
      format('Update (%s, %s): %s%s Next review %s.',
             public.licensing_stage_label(v_item.stage),
             to_char(v_upd.update_date, 'Mon DD, YYYY'),
             left(btrim(p_note), 280),
             case when length(btrim(p_note)) > 280 then '…' else '' end,
             to_char(v_next, 'Mon DD, YYYY')),
      'comment'
    );
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_item.task_id, 'edited', auth.uid(), 'Update logged; next review ' || v_next::text);
    perform set_config('app.licensing_item_rpc', 'off', true);
  end if;

  return v_upd;
end;
$$;

-- Any stage of the item's own kind, forward or BACKWARD. The last stage does
-- not close anything; the page offers Resolve.
create or replace function public.licensing_item_move_stage(
  p_item_id uuid,
  p_stage text,
  p_reached_on date default null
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
  select * into v_item from public.licensing_item where id = p_item_id for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if p_stage is null or not (p_stage = any (public.licensing_stages(v_item.kind))) then
    raise exception 'Choose a stage for this kind of item.' using errcode = '22023';
  end if;
  if v_item.deleted_at is not null then
    raise exception 'This item was removed.' using errcode = '22023';
  end if;
  if v_item.resolved_on is not null then
    raise exception 'This item is resolved.' using errcode = '22023';
  end if;
  if v_item.stage = p_stage then
    raise exception 'The item is already at that stage.' using errcode = '22023';
  end if;

  perform set_config('app.licensing_item_rpc', 'on', true);
  update public.licensing_item set stage = p_stage where id = v_item.id returning * into v_item;
  insert into public.licensing_stage_event (item_id, stage, reached_on)
  values (v_item.id, p_stage, coalesce(p_reached_on, v_today));
  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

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

  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

-- Soft delete — executive_director / app_manager ONLY (is_licensing_admin()),
-- enforced here. The item, its timeline, stage events, documents and audit
-- rows all stay; the item leaves the list, the tile and every queue, and its
-- review task is closed as cancelled.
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

  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_item;
end;
$$;

revoke all on function public.licensing_item_create(jsonb) from public, anon;
revoke all on function public.licensing_item_log_update(uuid, text, date, date) from public, anon;
revoke all on function public.licensing_item_move_stage(uuid, text, date) from public, anon;
revoke all on function public.licensing_item_resolve(uuid, text, text, date) from public, anon;
revoke all on function public.licensing_item_remove(uuid, text) from public, anon;
grant execute on function public.licensing_item_create(jsonb) to authenticated;
grant execute on function public.licensing_item_log_update(uuid, text, date, date) to authenticated;
grant execute on function public.licensing_item_move_stage(uuid, text, date) to authenticated;
grant execute on function public.licensing_item_resolve(uuid, text, text, date) to authenticated;
grant execute on function public.licensing_item_remove(uuid, text) to authenticated;

-- ── 7. Dashboard tile source ────────────────────────────────────────────────

-- The lawsuit and permit blocks below are word-for-word the ones
-- 20261009040006 shipped. The licensing block is new and sits behind
-- is_licensing_access() alone. A licensing item is due when its review date OR
-- its next deadline is today or past. The return shape is shared with the
-- blocks above, so the REASON leads the status line ("Review", "Deadline Oct
-- 10", "Review + deadline Oct 10"); next_review_date carries the earliest due
-- date. Removed and resolved items never appear.
create or replace function public.review_due_items()
returns table (
  source           text,
  item_id          uuid,
  label            text,
  stage            text,
  status_summary   text,
  next_review_date date,
  is_overdue       boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  -- Source: lawsuits. Gate: is_legal_exec(), nothing else.
  if public.is_legal_exec() then
    return query
      select 'lawsuit'::text, s.id, s.nickname, s.stage, s.status_summary, s.next_review_date,
             s.next_review_date < v_today
        from public.legal_case_summary s
       where s.stage <> 'resolved'
         and s.next_review_date is not null
         and s.next_review_date <= v_today
       order by s.next_review_date, s.nickname;
  end if;
  -- Source: permits & projects. Gate: is_exec_projects_access(), nothing else.
  if public.is_exec_projects_access() then
    return query
      select 'permit'::text, s.id, s.nickname, s.stage, s.status_summary, s.next_review_date,
             s.next_review_date < v_today
        from public.permit_item_summary s
       where s.resolved_on is null
         and s.deleted_at is null
         and s.next_review_date is not null
         and s.next_review_date <= v_today
       order by s.next_review_date, s.nickname;
  end if;
  -- Source: licensing. Gate: is_licensing_access(), nothing else.
  if public.is_licensing_access() then
    return query
      select 'licensing'::text, d.id, d.nickname, d.stage,
             concat_ws(' · ',
               case when d.review_due and d.deadline_due
                      then 'Review + deadline ' || to_char(d.next_deadline_date, 'Mon DD')
                    when d.deadline_due then 'Deadline ' || to_char(d.next_deadline_date, 'Mon DD')
                    else 'Review' end,
               d.status_summary),
             least(case when d.review_due then d.next_review_date end,
                   case when d.deadline_due then d.next_deadline_date end),
             least(case when d.review_due then d.next_review_date end,
                   case when d.deadline_due then d.next_deadline_date end) < v_today
        from (
          select s.id, s.nickname, s.stage, s.status_summary, s.next_review_date, s.next_deadline_date,
                 coalesce(s.next_review_date <= v_today, false)   as review_due,
                 coalesce(s.next_deadline_date <= v_today, false) as deadline_due
            from public.licensing_item_summary s
           where s.resolved_on is null
             and s.deleted_at is null
        ) d
       where d.review_due or d.deadline_due
       order by 6, 3;
  end if;
  return;
end;
$$;
revoke all on function public.review_due_items() from public, anon;
grant execute on function public.review_due_items() to authenticated;

-- ── 8. Private bucket licensing-documents ───────────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('licensing-documents', 'licensing-documents', false, 52428800, null)
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit;

-- Read (incl. signed-URL creation) and upload: is_licensing_access() only. No
-- update or delete policy: documents are soft-deleted in licensing_document
-- and the bytes are kept.
create policy "licensing_documents_access_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'licensing-documents' and public.is_licensing_access());

create policy "licensing_documents_access_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'licensing-documents' and public.is_licensing_access());

notify pgrst, 'reload schema';
