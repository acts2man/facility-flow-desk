-- ─────────────────────────────────────────────────────────────────────────────
-- Lawsuits (Executive section, PR 1 of 3)
--
-- WHO: is_legal_exec() — the caller's PRIMARY functional role
-- (functional_assignment.assigned_role) is 'executive_director' or
-- 'app_manager', and their user_profile is active. The SAME predicate as the
-- client's canViewCashNotDepositedReport()/canViewLawsuits(). additional_roles,
-- tab_access and the platform 'admin' role cannot widen it. It is the ONE gate
-- used by: every legal_* table, the legal-documents bucket, the lawsuit rows in
-- public.task (and the task_comment/task_event/task_reassignment_request/
-- system_alert paths that could reveal one), and review_due_items().
--
-- WHAT:
--   legal_case, legal_case_stage_event, legal_case_update (the permanent case
--   history — it does not depend on the task), legal_payment, legal_document,
--   legal_audit (trigger-written old/new for every legal_* change),
--   legal_case_summary (security_invoker view: next review date + total paid,
--   computed, never stored), review_due_items() (dashboard tile source),
--   RPCs: legal_case_create / legal_case_log_update / legal_case_move_stage /
--   legal_case_resolve, private bucket legal-documents.
--
-- THE REVIEW TASK: one task row per case (task_type 'legal_case',
-- source_entity_type 'legal_case', source_entity_id = case id) with EVERY party
-- column NULL (assigned_to, assigned_by, reviewer_id, requested_approver_id,
-- escalated_to). The app shows it in every is_legal_exec user's My Queue. The
-- NULL parties are also what keeps the task-reminder-sweep edge function off it
-- (it reminds only assigned_to and escalates only to reviewer_id/assigned_by),
-- so no system_alert / communication_thread / email is ever written for it —
-- both of those tables are readable by every authenticated user. A CHECK pins
-- the NULLs so no screen can ever give the task a party.
--
-- Lawsuit tables are deliberately SEPARATE from any future permit / project /
-- licensing tables. Share UI, never tables.
--
-- No rows are seeded.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Access predicates ────────────────────────────────────────────────────

create or replace function public.is_legal_exec()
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
comment on function public.is_legal_exec() is
  'Lawsuits access gate: active user whose PRIMARY functional role is executive_director or app_manager. Used by every legal_* policy, the legal-documents bucket, lawsuit task RLS and review_due_items().';
revoke all on function public.is_legal_exec() from public, anon;
grant execute on function public.is_legal_exec() to authenticated;

-- Whether an id (text, because system_alert.source_entity_id is text) names a
-- lawsuit review task. SECURITY DEFINER so a caller who cannot see the task
-- still gets the right answer inside a policy (an RLS-filtered EXISTS would
-- say "not a lawsuit task" and let the row through).
create or replace function public.is_legal_task(p_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (select 1 from public.task t where t.id = p_id::uuid and t.task_type = 'legal_case')
    else false
  end;
$$;
revoke all on function public.is_legal_task(text) from public, anon;
grant execute on function public.is_legal_task(text) to authenticated;

-- Next review date for a cadence. With a weekday (ISO 1=Mon … 7=Sun): the first
-- date on that weekday at least max(1, every_days - 6) days after p_from — so a
-- weekly Monday cadence logged on a Wednesday lands on the coming Monday, and a
-- two-week cadence lands on the Monday ~2 weeks out. Without a weekday: plain
-- p_from + every_days. Mirrored by nextReviewDate() in src/lib/legalCases.js.
create or replace function public.legal_next_review_date(p_from date, p_every_days int, p_weekday smallint)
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
revoke all on function public.legal_next_review_date(date, int, smallint) from public, anon;
grant execute on function public.legal_next_review_date(date, int, smallint) to authenticated;

-- ── 1. Tables ───────────────────────────────────────────────────────────────

create table public.legal_case (
  id                            uuid primary key default gen_random_uuid(),
  nickname                      text not null check (length(btrim(nickname)) > 0),
  legal_name                    text not null check (length(btrim(legal_name)) > 0),
  case_number                   text,
  court                         text,
  llc_id                        text references public.llc(llc_id) on update cascade,
  stage                         text not null default 'tracking'
                                  check (stage in ('tracking', 'served', 'discovery', 'mediation', 'resolved')),
  discovery_turn                text not null default 'unknown'
                                  check (discovery_turn in ('ours', 'theirs', 'both', 'unknown')),
  status_summary                text check (status_summary is null or length(status_summary) <= 200),
  served_on                     date,
  individuals_named             text,
  individuals_removed           boolean not null default false,
  individuals_removed_on        date,
  attorney_name                 text,
  attorney_firm                 text,
  amount_claimed                numeric(14,2) check (amount_claimed is null or amount_claimed >= 0),
  review_every_days             integer not null default 7 check (review_every_days between 1 and 365),
  review_weekday                smallint default 1 check (review_weekday is null or review_weekday between 1 and 7),
  task_id                       uuid references public.task(id) on delete set null,
  notes                         text,
  settlement_total              numeric(14,2) check (settlement_total is null or settlement_total >= 0),
  settlement_lump_sum           numeric(14,2) check (settlement_lump_sum is null or settlement_lump_sum >= 0),
  settlement_installment_amount numeric(14,2) check (settlement_installment_amount is null or settlement_installment_amount >= 0),
  settlement_installment_count  integer check (settlement_installment_count is null or settlement_installment_count >= 0),
  resolution_type               text check (resolution_type is null or resolution_type in
                                  ('names_removed', 'dismissed', 'settled', 'judgment', 'other')),
  resolution_text               text,
  resolution_amount_paid        numeric(14,2) check (resolution_amount_paid is null or resolution_amount_paid >= 0),
  resolved_on                   date,
  created_by                    uuid default auth.uid(),
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now(),
  constraint legal_case_resolved_pair_check check ((stage = 'resolved') = (resolved_on is not null))
);
comment on table public.legal_case is
  'Lawsuits (Executive section). is_legal_exec() only. Stage, task_id and creation change only through the legal_case_* RPCs. Never seeded.';
create index legal_case_stage_idx on public.legal_case (stage);
create index legal_case_llc_idx on public.legal_case (llc_id);
create unique index legal_case_task_idx on public.legal_case (task_id) where task_id is not null;

create table public.legal_case_stage_event (
  id          uuid primary key default gen_random_uuid(),
  case_id     uuid not null references public.legal_case(id) on delete restrict,
  stage       text not null check (stage in ('tracking', 'served', 'discovery', 'mediation', 'resolved')),
  reached_on  date not null,
  recorded_by uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
comment on table public.legal_case_stage_event is
  'Every stage a case reached, in order recorded. Stages may be skipped or moved back; every event is kept (append-only).';
create index legal_case_stage_event_case_idx on public.legal_case_stage_event (case_id, created_at);

create table public.legal_case_update (
  id               uuid primary key default gen_random_uuid(),
  case_id          uuid not null references public.legal_case(id) on delete restrict,
  stage_at_time    text not null check (stage_at_time in ('tracking', 'served', 'discovery', 'mediation', 'resolved')),
  update_date      date not null default ((now() at time zone 'America/Los_Angeles')::date),
  note             text not null check (length(btrim(note)) > 0),
  next_review_date date,
  author_id        uuid default auth.uid(),
  created_at       timestamptz not null default now()
);
comment on table public.legal_case_update is
  'The PERMANENT case history (append-only). Does not depend on the review task staying open.';
create index legal_case_update_case_idx on public.legal_case_update (case_id, update_date desc, created_at desc);

create table public.legal_payment (
  id             uuid primary key default gen_random_uuid(),
  case_id        uuid not null references public.legal_case(id) on delete restrict,
  paid_on        date not null,
  payee          text not null check (length(btrim(payee)) > 0),
  payment_type   text not null check (payment_type in
                   ('attorney_fee', 'settlement_lump_sum', 'settlement_installment', 'court_fee', 'other')),
  amount         numeric(14,2) not null check (amount > 0),
  paid_by_llc_id text references public.llc(llc_id) on update cascade,
  memo           text,
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now()
);
comment on table public.legal_payment is
  'Money paid on a case. Totals are computed on read (legal_case_summary / the Money tab), never stored.';
create index legal_payment_case_idx on public.legal_payment (case_id, paid_on);

create table public.legal_document (
  id              uuid primary key default gen_random_uuid(),
  case_id         uuid not null references public.legal_case(id) on delete restrict,
  document_type   text not null check (document_type in
                    ('complaint_summons', 'discovery', 'attorney_invoice', 'settlement_agreement',
                     'correspondence', 'court_order', 'other')),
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
  constraint legal_document_deleted_pair_check check ((deleted_at is null) = (deleted_by is null))
);
comment on table public.legal_document is
  'Files in the private legal-documents bucket. storage_path only — bytes are read through ~60s signed URLs, never a public URL. Soft-delete only.';
create index legal_document_case_idx on public.legal_document (case_id, uploaded_at desc);

create table public.legal_audit (
  id         bigint generated always as identity primary key,
  table_name text not null,
  row_id     uuid,
  action     text not null check (action in ('insert', 'update', 'delete')),
  actor_id   uuid,
  changed_at timestamptz not null default now(),
  old_row    jsonb,
  new_row    jsonb
);
comment on table public.legal_audit is
  'Trigger-written old/new for every insert/update/delete on the legal_* tables. Separate from audit_log on purpose: audit_log is readable by it_department/compliance_manager. Stores user ids only.';
create index legal_audit_row_idx on public.legal_audit (table_name, row_id, changed_at desc);

-- ── 2. Triggers: actor stamping, immutables, RPC-only columns, audit ─────────

-- Who did it is ALWAYS the signed-in user (a client cannot claim to be someone
-- else); fields that record who/when on insert never change afterwards.
create or replace function public.legal_stamp_actor()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_rpc boolean := coalesce(current_setting('app.legal_case_rpc', true), '') = 'on';
begin
  if tg_table_name = 'legal_case' then
    if tg_op = 'INSERT' then
      if not v_rpc then
        raise exception 'Create a case from the Lawsuits page (legal_case_create).' using errcode = '42501';
      end if;
      new.created_by := coalesce(v_uid, new.created_by);
      new.created_at := now();
    else
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      if not v_rpc and (
           new.stage is distinct from old.stage
        or new.task_id is distinct from old.task_id
        or new.resolved_on is distinct from old.resolved_on
      ) then
        raise exception 'Stage, review task and resolution change only through Move stage / Resolve.'
          using errcode = '42501';
      end if;
    end if;
    new.updated_at := now();
  elsif tg_table_name = 'legal_case_stage_event' then
    if tg_op = 'INSERT' then new.recorded_by := coalesce(v_uid, new.recorded_by); new.created_at := now(); end if;
  elsif tg_table_name = 'legal_case_update' then
    if tg_op = 'INSERT' then new.author_id := coalesce(v_uid, new.author_id); new.created_at := now(); end if;
  elsif tg_table_name = 'legal_payment' then
    if tg_op = 'INSERT' then
      new.created_by := coalesce(v_uid, new.created_by);
      new.created_at := now();
    else
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      new.case_id := old.case_id;
    end if;
  elsif tg_table_name = 'legal_document' then
    if tg_op = 'INSERT' then
      new.uploaded_by := coalesce(v_uid, new.uploaded_by);
      new.uploaded_at := now();
      new.deleted_at := null;
      new.deleted_by := null;
    else
      new.uploaded_by  := old.uploaded_by;
      new.uploaded_at  := old.uploaded_at;
      new.case_id      := old.case_id;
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

create trigger trg_legal_case_stamp before insert or update on public.legal_case
  for each row execute function public.legal_stamp_actor();
create trigger trg_legal_case_stage_event_stamp before insert on public.legal_case_stage_event
  for each row execute function public.legal_stamp_actor();
create trigger trg_legal_case_update_stamp before insert on public.legal_case_update
  for each row execute function public.legal_stamp_actor();
create trigger trg_legal_payment_stamp before insert or update on public.legal_payment
  for each row execute function public.legal_stamp_actor();
create trigger trg_legal_document_stamp before insert or update on public.legal_document
  for each row execute function public.legal_stamp_actor();

-- Keep the review task's neutral title in step with the nickname.
create or replace function public.legal_case_sync_task_title()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.task_id is not null and new.nickname is distinct from old.nickname then
    update public.task set title = 'Lawsuit review: ' || new.nickname, updated_at = now()
     where id = new.task_id;
  end if;
  return null;
end;
$$;
create trigger trg_legal_case_sync_task_title after update of nickname on public.legal_case
  for each row execute function public.legal_case_sync_task_title();

create or replace function public.legal_audit_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
begin
  insert into public.legal_audit (table_name, row_id, action, actor_id, old_row, new_row)
  values (tg_table_name, (coalesce(v_new, v_old) ->> 'id')::uuid, lower(tg_op), auth.uid(), v_old, v_new);
  return null;
end;
$$;
revoke all on function public.legal_audit_write() from public, anon, authenticated;

create trigger trg_legal_case_audit after insert or update or delete on public.legal_case
  for each row execute function public.legal_audit_write();
create trigger trg_legal_case_stage_event_audit after insert or update or delete on public.legal_case_stage_event
  for each row execute function public.legal_audit_write();
create trigger trg_legal_case_update_audit after insert or update or delete on public.legal_case_update
  for each row execute function public.legal_audit_write();
create trigger trg_legal_payment_audit after insert or update or delete on public.legal_payment
  for each row execute function public.legal_audit_write();
create trigger trg_legal_document_audit after insert or update or delete on public.legal_document
  for each row execute function public.legal_audit_write();

-- ── 3. RLS + grants on the legal tables ─────────────────────────────────────

alter table public.legal_case             enable row level security;
alter table public.legal_case_stage_event enable row level security;
alter table public.legal_case_update      enable row level security;
alter table public.legal_payment          enable row level security;
alter table public.legal_document         enable row level security;
alter table public.legal_audit            enable row level security;

revoke all on public.legal_case, public.legal_case_stage_event, public.legal_case_update,
              public.legal_payment, public.legal_document, public.legal_audit
  from public, anon, authenticated;

-- Cases: read/insert/update (insert only via the RPC — trigger above). No delete.
grant select, insert, update on public.legal_case to authenticated;
-- Stage events + updates: append-only history.
grant select, insert on public.legal_case_stage_event to authenticated;
grant select, insert on public.legal_case_update to authenticated;
-- Payments: add / edit / remove a mistaken entry (every change audited).
grant select, insert, update, delete on public.legal_payment to authenticated;
-- Documents: soft-delete only (update deleted_at), never a hard delete.
grant select, insert, update on public.legal_document to authenticated;
-- Audit: read only; written by the SECURITY DEFINER trigger.
grant select on public.legal_audit to authenticated;

create policy legal_case_exec_all on public.legal_case
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());
create policy legal_case_stage_event_exec_all on public.legal_case_stage_event
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());
create policy legal_case_update_exec_all on public.legal_case_update
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());
create policy legal_payment_exec_all on public.legal_payment
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());
create policy legal_document_exec_all on public.legal_document
  for all to authenticated using (public.is_legal_exec()) with check (public.is_legal_exec());
create policy legal_audit_exec_select on public.legal_audit
  for select to authenticated using (public.is_legal_exec());

-- ── 4. Computed summary (never stored) ──────────────────────────────────────

-- security_invoker: the caller's RLS applies to legal_case, task and
-- legal_payment, so a non-legal caller gets zero rows.
create view public.legal_case_summary
with (security_invoker = true) as
select
  c.id,
  c.nickname,
  c.legal_name,
  c.llc_id,
  c.stage,
  c.status_summary,
  c.discovery_turn,
  c.resolved_on,
  c.task_id,
  t.status   as task_status,
  coalesce(
    case when t.status in ('pending', 'rework') then t.due_date end,
    case when c.stage <> 'resolved' then lu.next_review_date end
  )          as next_review_date,
  lu.update_date as last_update_date,
  coalesce(p.total_paid, 0)::numeric(14,2) as total_paid
from public.legal_case c
left join public.task t on t.id = c.task_id
left join lateral (
  select u.update_date, u.next_review_date
  from public.legal_case_update u
  where u.case_id = c.id
  order by u.update_date desc, u.created_at desc
  limit 1
) lu on true
left join lateral (
  select sum(lp.amount) as total_paid from public.legal_payment lp where lp.case_id = c.id
) p on true;
comment on view public.legal_case_summary is
  'Lawsuits list rows: next review date (open task due date, else latest update) and total paid, computed on read.';
revoke all on public.legal_case_summary from public, anon, authenticated;
grant select on public.legal_case_summary to authenticated;

-- ── 5. The review task: CHECK, guard trigger, RLS ───────────────────────────

-- Every party column NULL on a lawsuit task. This is what keeps the reminder
-- sweep (and every comment / assignment notifier) from writing an alert, a
-- thread or an email about it.
alter table public.task
  add constraint task_legal_case_no_parties_check check (
    task_type is distinct from 'legal_case'
    or (assigned_to is null and assigned_by is null and reviewer_id is null
        and requested_approver_id is null and escalated_to is null)
  );

create or replace function public.task_legal_case_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_rpc boolean := coalesce(current_setting('app.legal_case_rpc', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if not v_rpc then
      raise exception 'Lawsuit review tasks are created from the Lawsuits page.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    raise exception 'A lawsuit review task cannot be deleted; resolve the case instead.' using errcode = '42501';
  end if;
  -- UPDATE
  if new.task_type is distinct from old.task_type
     or new.source_entity_type is distinct from old.source_entity_type
     or new.source_entity_id is distinct from old.source_entity_id then
    raise exception 'A lawsuit review task cannot be re-typed or re-linked.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and not v_rpc then
    raise exception 'A lawsuit review task stays open until the case is resolved (Lawsuits → Resolve).'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger trg_task_legal_case_guard_ins before insert on public.task
  for each row when (new.task_type = 'legal_case')
  execute function public.task_legal_case_guard();
create trigger trg_task_legal_case_guard_upd before update on public.task
  for each row when (old.task_type = 'legal_case' or new.task_type = 'legal_case')
  execute function public.task_legal_case_guard();
create trigger trg_task_legal_case_guard_del before delete on public.task
  for each row when (old.task_type = 'legal_case')
  execute function public.task_legal_case_guard();

-- ADDITIVE change to the four existing task policies (ALTER POLICY keeps
-- their names, commands and roles — authenticated): a non-legal row resolves through
-- exactly the same can_see_task(...) / true expressions as before; a legal_case
-- row resolves through is_legal_exec() alone (so home_director, which
-- can_see_task admits to every task, is excluded from these rows).
alter policy task_select on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  );

alter policy task_update on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  )
  with check (task_type is distinct from 'legal_case' or public.is_legal_exec());

alter policy task_delete on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  );

alter policy task_insert on public.task
  with check (task_type is distinct from 'legal_case' or public.is_legal_exec());

-- Other paths that could reveal a lawsuit task. RESTRICTIVE, so they only ever
-- narrow the existing permissive policies, and only for rows tied to a
-- lawsuit task. task_comment / task_event SELECT is already covered (their
-- policies are EXISTS over task, which is RLS-filtered); these close INSERT.
create policy task_comment_legal_guard_ins on public.task_comment
  as restrictive for insert to authenticated
  with check (not public.is_legal_task(task_id::text) or public.is_legal_exec());

create policy task_event_legal_guard_ins on public.task_event
  as restrictive for insert to authenticated
  with check (not public.is_legal_task(task_id::text) or public.is_legal_exec());

-- task_reassignment_request is `authenticated_all USING true` today.
create policy task_reassignment_request_legal_guard on public.task_reassignment_request
  as restrictive for all to authenticated
  using (not public.is_legal_task(task_id::text) or public.is_legal_exec())
  with check (not public.is_legal_task(task_id::text) or public.is_legal_exec());

-- system_alert is `authenticated_all USING true` today, so an alert about a
-- lawsuit task would be readable by everyone: refuse to write one at all, for
-- every role (the service-role sweep bypasses RLS, but never selects a
-- party-less task — see the header).
create policy system_alert_no_legal_task_ins on public.system_alert
  as restrictive for insert to authenticated
  with check (
    (task_id is null or not public.is_legal_task(task_id::text))
    and (source_entity_type is distinct from 'task' or not public.is_legal_task(source_entity_id))
  );
create policy system_alert_no_legal_task_upd on public.system_alert
  as restrictive for update to authenticated
  using (true)
  with check (
    (task_id is null or not public.is_legal_task(task_id::text))
    and (source_entity_type is distinct from 'task' or not public.is_legal_task(source_entity_id))
  );

-- ── 6. RPCs (SECURITY INVOKER: the caller's RLS applies on top of the check) ─
-- Each RPC turns app.legal_case_rpc on (transaction-local) only for the writes
-- the guards reserve to it, and turns it off again before returning, so no
-- later statement in the same transaction inherits the bypass.

create or replace function public.legal_stage_label(p_stage text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_stage
    when 'tracking'  then 'Tracking only'
    when 'served'    then 'Formally served'
    when 'discovery' then 'Discovery'
    when 'mediation' then 'Mediation'
    when 'resolved'  then 'Resolution'
    else coalesce(p_stage, '—')
  end;
$$;
revoke all on function public.legal_stage_label(text) from public, anon;
grant execute on function public.legal_stage_label(text) to authenticated;

create or replace function public.legal_case_create(p_case jsonb)
returns public.legal_case
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_stage text := coalesce(nullif(p_case ->> 'stage', ''), 'tracking');
  v_case  public.legal_case;
  v_task  uuid;
  v_reach date;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if v_stage = 'resolved' then
    raise exception 'Add the case first, then use Resolve.' using errcode = '22023';
  end if;

  perform set_config('app.legal_case_rpc', 'on', true);

  insert into public.legal_case (
    nickname, legal_name, case_number, court, llc_id, stage, discovery_turn, status_summary,
    served_on, individuals_named, individuals_removed, individuals_removed_on,
    attorney_name, attorney_firm, amount_claimed, review_every_days, review_weekday, notes,
    settlement_total, settlement_lump_sum, settlement_installment_amount, settlement_installment_count
  )
  select
    btrim(r.nickname), btrim(r.legal_name), r.case_number, r.court, nullif(r.llc_id, ''), v_stage,
    coalesce(r.discovery_turn, 'unknown'), r.status_summary,
    r.served_on, r.individuals_named, coalesce(r.individuals_removed, false), r.individuals_removed_on,
    r.attorney_name, r.attorney_firm, r.amount_claimed, coalesce(r.review_every_days, 7),
    case when p_case ? 'review_weekday' then r.review_weekday else 1 end, r.notes,
    r.settlement_total, r.settlement_lump_sum, r.settlement_installment_amount, r.settlement_installment_count
  from jsonb_populate_record(null::public.legal_case, p_case) r
  returning * into v_case;

  v_reach := coalesce(
    nullif(p_case ->> 'stage_reached_on', '')::date,
    case when v_stage = 'served' then v_case.served_on end,
    v_today
  );
  insert into public.legal_case_stage_event (case_id, stage, reached_on)
  values (v_case.id, v_stage, v_reach);

  insert into public.task (
    title, task_type, source, source_entity_type, source_entity_id,
    status, priority, due_date, acceptance_criteria, last_activity_at
  ) values (
    'Lawsuit review: ' || v_case.nickname, 'legal_case', 'manual', 'legal_case', v_case.id,
    'pending', 'normal',
    public.legal_next_review_date(v_today, v_case.review_every_days, v_case.review_weekday),
    'Log a case update on the Lawsuits page. Logging moves this review forward; it closes when the case is resolved.',
    now()
  )
  returning id into v_task;

  insert into public.task_event (task_id, event, actor_id, detail)
  values (v_task, 'created', auth.uid(), 'Lawsuit review task created');

  update public.legal_case set task_id = v_task where id = v_case.id returning * into v_case;
  perform set_config('app.legal_case_rpc', 'off', true);
  return v_case;
end;
$$;

create or replace function public.legal_case_log_update(
  p_case_id uuid,
  p_note text,
  p_update_date date default null,
  p_next_review_date date default null
)
returns public.legal_case_update
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_case  public.legal_case;
  v_next  date;
  v_upd   public.legal_case_update;
  v_n     int;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_case from public.legal_case where id = p_case_id for update;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;
  if v_case.stage = 'resolved' then
    raise exception 'This case is resolved.' using errcode = '22023';
  end if;
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'A note is required.' using errcode = '22023';
  end if;

  v_next := coalesce(p_next_review_date,
                     public.legal_next_review_date(v_today, v_case.review_every_days, v_case.review_weekday));
  if v_next < v_today then
    raise exception 'The next review date cannot be in the past.' using errcode = '22023';
  end if;

  insert into public.legal_case_update (case_id, stage_at_time, update_date, note, next_review_date)
  values (v_case.id, v_case.stage, coalesce(p_update_date, v_today), btrim(p_note), v_next)
  returning * into v_upd;

  if v_case.task_id is not null then
    perform set_config('app.legal_case_rpc', 'on', true);

    update public.task
       set due_date         = v_next,
           reminder_stage   = null,
           last_reminder_at = null,
           escalated_at     = null,
           snoozed_until    = null,
           last_activity_at = now()
     where id = v_case.task_id
       and status in ('pending', 'rework');
    get diagnostics v_n = row_count;
    if v_n = 0 then
      raise exception 'The review task for this case is not open.' using errcode = '22023';
    end if;

    insert into public.task_comment (task_id, author_id, body, kind)
    values (
      v_case.task_id, auth.uid(),
      format('Case update (%s, %s): %s%s Next review %s.',
             public.legal_stage_label(v_case.stage),
             to_char(v_upd.update_date, 'Mon DD, YYYY'),
             left(btrim(p_note), 280),
             case when length(btrim(p_note)) > 280 then '…' else '' end,
             to_char(v_next, 'Mon DD, YYYY')),
      'comment'
    );
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_case.task_id, 'edited', auth.uid(), 'Case update logged; next review ' || v_next::text);
    perform set_config('app.legal_case_rpc', 'off', true);
  end if;

  return v_upd;
end;
$$;

create or replace function public.legal_case_move_stage(
  p_case_id uuid,
  p_stage text,
  p_reached_on date default null
)
returns public.legal_case
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_case  public.legal_case;
  v_reach date;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if p_stage not in ('tracking', 'served', 'discovery', 'mediation') then
    raise exception 'Use Resolve to close a case.' using errcode = '22023';
  end if;
  select * into v_case from public.legal_case where id = p_case_id for update;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;
  if v_case.stage = 'resolved' then
    raise exception 'This case is resolved.' using errcode = '22023';
  end if;
  if v_case.stage = p_stage then
    raise exception 'The case is already at that stage.' using errcode = '22023';
  end if;

  v_reach := coalesce(p_reached_on, v_today);
  perform set_config('app.legal_case_rpc', 'on', true);

  update public.legal_case
     set stage     = p_stage,
         served_on = case when p_stage = 'served' then coalesce(served_on, v_reach) else served_on end
   where id = v_case.id
  returning * into v_case;

  insert into public.legal_case_stage_event (case_id, stage, reached_on)
  values (v_case.id, p_stage, v_reach);

  perform set_config('app.legal_case_rpc', 'off', true);
  return v_case;
end;
$$;

create or replace function public.legal_case_resolve(
  p_case_id uuid,
  p_resolution_type text,
  p_resolution_text text,
  p_amount_paid numeric,
  p_resolved_on date default null
)
returns public.legal_case
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_case  public.legal_case;
  v_on    date;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if p_resolution_type is null
     or p_resolution_type not in ('names_removed', 'dismissed', 'settled', 'judgment', 'other') then
    raise exception 'Choose a resolution type.' using errcode = '22023';
  end if;
  if p_amount_paid is null or p_amount_paid < 0 then
    raise exception 'Enter the total amount paid (0 if none).' using errcode = '22023';
  end if;
  select * into v_case from public.legal_case where id = p_case_id for update;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;
  if v_case.stage = 'resolved' then
    raise exception 'This case is already resolved.' using errcode = '22023';
  end if;

  v_on := coalesce(p_resolved_on, v_today);
  perform set_config('app.legal_case_rpc', 'on', true);

  update public.legal_case
     set stage                  = 'resolved',
         resolution_type        = p_resolution_type,
         resolution_text        = nullif(btrim(coalesce(p_resolution_text, '')), ''),
         resolution_amount_paid = p_amount_paid,
         resolved_on            = v_on
   where id = v_case.id
  returning * into v_case;

  insert into public.legal_case_stage_event (case_id, stage, reached_on)
  values (v_case.id, 'resolved', v_on);

  if v_case.task_id is not null then
    update public.task
       set status           = 'approved',
           reviewed_at      = coalesce(reviewed_at, now()),
           closed_at        = coalesce(closed_at, now()),
           snoozed_until    = null,
           last_activity_at = now()
     where id = v_case.task_id
       and status not in ('approved', 'cancelled');

    insert into public.task_comment (task_id, author_id, body, kind)
    values (v_case.task_id, auth.uid(), 'Case resolved. Review task closed.', 'comment');
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_case.task_id, 'approved', 'pending', 'approved', auth.uid(), 'Case resolved');
  end if;

  perform set_config('app.legal_case_rpc', 'off', true);
  return v_case;
end;
$$;

revoke all on function public.legal_case_create(jsonb) from public, anon;
revoke all on function public.legal_case_log_update(uuid, text, date, date) from public, anon;
revoke all on function public.legal_case_move_stage(uuid, text, date) from public, anon;
revoke all on function public.legal_case_resolve(uuid, text, text, numeric, date) from public, anon;
grant execute on function public.legal_case_create(jsonb) to authenticated;
grant execute on function public.legal_case_log_update(uuid, text, date, date) to authenticated;
grant execute on function public.legal_case_move_stage(uuid, text, date) to authenticated;
grant execute on function public.legal_case_resolve(uuid, text, text, numeric, date) to authenticated;

-- ── 7. Dashboard tile source ────────────────────────────────────────────────

-- One row per item due for review (next review date today or earlier, Pacific).
-- Each SOURCE is its own block behind its own predicate; a caller who fails a
-- predicate gets nothing from that block — not a row, not a count. Later PRs
-- add 'permit' / 'project' blocks here, each with ITS OWN predicate.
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
  return;
end;
$$;
revoke all on function public.review_due_items() from public, anon;
grant execute on function public.review_due_items() to authenticated;

-- ── 8. Private bucket legal-documents ───────────────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('legal-documents', 'legal-documents', false, 52428800, null)
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit;

-- Read (incl. signed-URL creation) and upload: is_legal_exec() only. No update
-- or delete policy: documents are soft-deleted in legal_document and the bytes
-- are kept.
create policy "legal_documents_exec_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'legal-documents' and public.is_legal_exec());

create policy "legal_documents_exec_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'legal-documents' and public.is_legal_exec());

notify pgrst, 'reload schema';
