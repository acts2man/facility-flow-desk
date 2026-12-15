-- Fire extinguisher service: one record per service visit per home, and a reminder task 60 days before it expires.
--
-- Owner request (Troy, 2026-11-30): a Fire Extinguishers tab on each home's Facilities page holding the service
-- expiration date. When the expiration is 60 days out, the overseer assigned to that home gets a task showing the
-- expiration date and a complete-by date, so the service is booked BEFORE it expires. The task closes when the new
-- service date and expiration date are entered (a task closes on the outcome, not on a click). Running the job twice
-- never makes a second task.
--
-- Decisions made here (owner asked to be told, not asked):
--   * One record per SERVICE VISIT for the home (service date, expiration date, vendor, notes, receipt via the shared
--     facility documents). History is kept; the home's current expiration is the latest expiration on file.
--   * Lead time 60 days (Troy's number). Complete-by = 14 days before expiration (never earlier than the day the task
--     is made). Both live in fire_extinguisher_rule() only.
--   * Recipient: every active Administrator Overseer whose homes include this one (shared copies; entering the new
--     dates closes all of them). A home with no overseer: every active Team Lead (primary role compliance_manager).
--     No Team Lead either: the earliest active app_manager. Never a typed name.
--   * Who reads / writes the records: primary role app_manager, executive_director, office_manager, compliance_manager,
--     home_director, accounting_manager, resident_services_coordinator, or an active platform admin. Never an
--     Administrator Overseer (the Operations tab is hidden for her and the overseer portal is not changed). Delete:
--     platform admins only. JS twin: FIRE_EXTINGUISHER_ROLES in src/lib/fireExtinguisher.js.
--   * The task cannot be marked done or submitted by hand while the new dates are missing (guard trigger), and only a
--     platform admin may cancel it. It writes no system_alert and sends no email of its own; task-reminder-sweep
--     treats it like any task with an assignee.
--   * The daily job is registered ACTIVE: it only acts on homes where someone has entered a record (0 on 2026-12-15).

-- ── 1. table ──────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.facility_fire_extinguisher_service (
  id              uuid primary key default gen_random_uuid(),
  facility_id     uuid not null references public.facility(id) on delete cascade,
  service_date    date,
  expiration_date date not null,
  vendor_name     text,
  notes           text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_at      timestamptz not null default now(),
  constraint facility_fire_extinguisher_dates_check
    check (service_date is null or expiration_date >= service_date),
  constraint facility_fire_extinguisher_notes_len_check
    check (notes is null or length(notes) <= 2000),
  constraint facility_fire_extinguisher_vendor_len_check
    check (vendor_name is null or length(vendor_name) <= 200)
);

create index if not exists idx_facility_fire_extinguisher_facility
  on public.facility_fire_extinguisher_service (facility_id, expiration_date desc);

comment on table public.facility_fire_extinguisher_service is
  'One row per fire extinguisher service visit for a home. The home''s current expiration is its latest expiration_date. '
  'Read/write: can_use_fire_extinguisher_records(); delete: is_exec(). Reminder tasks: fire_extinguisher_sync_facility().';

-- ── 2. rule constants (change here and in src/lib/fireExtinguisher.js together) ───────────────────────────────────
create or replace function public.fire_extinguisher_rule(p_key text)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_key
           when 'reminder_lead_days'    then 60
           when 'complete_by_days'      then 14
         end;
$$;
revoke all on function public.fire_extinguisher_rule(text) from public, anon;
grant execute on function public.fire_extinguisher_rule(text) to authenticated, service_role;

-- ── 3. access gate ────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.can_use_fire_extinguisher_records()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select not public.overseer_lock_applies()
     and (
       public.is_exec()
       or exists (
         select 1
           from public.user_profile up
           join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
          where up.id = auth.uid()
            and coalesce(up.is_active, false)
            and public.normalize_role(fa.assigned_role) = any (array[
              'app_manager', 'executive_director', 'office_manager', 'compliance_manager', 'home_director',
              'accounting_manager', 'resident_services_coordinator'
            ])
       )
     );
$$;
revoke all on function public.can_use_fire_extinguisher_records() from public, anon;
grant execute on function public.can_use_fire_extinguisher_records() to authenticated, service_role;

-- ── 4. row security and grants ────────────────────────────────────────────────────────────────────────────────────
alter table public.facility_fire_extinguisher_service enable row level security;

revoke all on public.facility_fire_extinguisher_service from public, anon;
revoke truncate, references, trigger on public.facility_fire_extinguisher_service from authenticated;
grant select, insert, update, delete on public.facility_fire_extinguisher_service to authenticated;
grant all on public.facility_fire_extinguisher_service to service_role;

drop policy if exists fire_extinguisher_select on public.facility_fire_extinguisher_service;
create policy fire_extinguisher_select on public.facility_fire_extinguisher_service
  for select to authenticated
  using ((select public.can_use_fire_extinguisher_records()));

drop policy if exists fire_extinguisher_insert on public.facility_fire_extinguisher_service;
create policy fire_extinguisher_insert on public.facility_fire_extinguisher_service
  for insert to authenticated
  with check ((select public.can_use_fire_extinguisher_records()));

drop policy if exists fire_extinguisher_update on public.facility_fire_extinguisher_service;
create policy fire_extinguisher_update on public.facility_fire_extinguisher_service
  for update to authenticated
  using ((select public.can_use_fire_extinguisher_records()))
  with check ((select public.can_use_fire_extinguisher_records()));

drop policy if exists fire_extinguisher_delete on public.facility_fire_extinguisher_service;
create policy fire_extinguisher_delete on public.facility_fire_extinguisher_service
  for delete to authenticated
  using ((select public.can_use_fire_extinguisher_records()) and (select public.is_exec()));

-- ── 5. who-and-when stamp (the client value is never trusted) ─────────────────────────────────────────────────────
create or replace function public.fire_extinguisher_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := public.effective_actor_uuid(auth.uid());
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.facility_id := old.facility_id;  -- a record never moves to another home
  end if;
  new.updated_by := public.effective_actor_uuid(auth.uid());
  new.updated_at := now();
  new.vendor_name := nullif(btrim(new.vendor_name), '');
  new.notes := nullif(btrim(new.notes), '');
  return new;
end;
$$;
revoke all on function public.fire_extinguisher_stamp() from public, anon;

drop trigger if exists trg_fire_extinguisher_stamp on public.facility_fire_extinguisher_service;
create trigger trg_fire_extinguisher_stamp
  before insert or update on public.facility_fire_extinguisher_service
  for each row execute function public.fire_extinguisher_stamp();

-- ── 6. who gets the reminder ──────────────────────────────────────────────────────────────────────────────────────
-- Returns one row per recipient plus how they were chosen ('overseer', 'team_lead', 'app_manager').
create or replace function public.fire_extinguisher_recipients(p_facility uuid)
returns table (user_id uuid, routed_as text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return query
    select distinct up.id, 'overseer'::text
      from public.user_profile up
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and exists (select 1 from public.functional_assignment fa
                    where lower(fa.user_email) = lower(up.email)
                      and public.normalize_role(fa.assigned_role) = 'home_overseer')
       and p_facility in (select public.overseer__own_homes_of(up.id));
  if found then return; end if;

  return query
    select distinct up.id, 'team_lead'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and public.normalize_role(fa.assigned_role) = 'compliance_manager';
  if found then return; end if;

  return query
    select up.id, 'app_manager'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'app_manager'
     order by up.created_at
     limit 1;
end;
$$;
revoke all on function public.fire_extinguisher_recipients(uuid) from public, anon, authenticated;
grant execute on function public.fire_extinguisher_recipients(uuid) to service_role;

-- ── 7. is a reminder task's job done? ────────────────────────────────────────────────────────────────────────────
-- Done when the home now has a LATER expiration than the record the task was raised for, or that record's own date
-- was corrected to beyond the reminder window, or the record is gone.
create or replace function public.fire_extinguisher_task_satisfied(p_record uuid, p_today date default null)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
           when r.id is null then true
           when exists (select 1 from public.facility_fire_extinguisher_service x
                         where x.facility_id = r.facility_id and x.expiration_date > r.expiration_date) then true
           when r.expiration_date - public.fire_extinguisher_rule('reminder_lead_days')
                > coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date) then true
           else false
         end
    from (select 1) one
    left join public.facility_fire_extinguisher_service r on r.id = p_record;
$$;
revoke all on function public.fire_extinguisher_task_satisfied(uuid, date) from public, anon;
grant execute on function public.fire_extinguisher_task_satisfied(uuid, date) to authenticated, service_role;

-- ── 8. sync one home: close finished tasks, raise a missing reminder ──────────────────────────────────────────────
create or replace function public.fire_extinguisher_sync_facility(
  p_facility uuid, p_dry_run boolean default true, p_today date default null)
returns table (action text, facility_id uuid, record_id uuid, task_id uuid, assignee uuid, routed_as text,
               expiration_date date, complete_by date)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today   constant date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_lead    constant int  := public.fire_extinguisher_rule('reminder_lead_days');
  v_by_days constant int  := public.fire_extinguisher_rule('complete_by_days');
  v_months  constant text[] := array['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  v_actor   uuid := public.effective_actor_uuid(auth.uid());
  v_by      uuid;
  v_cur     record;
  v_home    text;
  v_due     date;
  v_title   text;
  v_desc    text;
  v_task    uuid;
  t         record;
  rcp       record;
begin
  -- (a) close open reminders whose job is done
  for t in
    select k.id, k.status, k.source_entity_id, k.assigned_to
      from public.task k
     where k.task_type = 'fire_extinguisher_service'
       and k.facility_id = p_facility
       and k.status in ('pending', 'rework', 'submitted')
  loop
    if public.fire_extinguisher_task_satisfied(t.source_entity_id, v_today) then
      if not p_dry_run then
        update public.task
           set status = 'approved', reviewed_at = coalesce(reviewed_at, now()),
               closed_at = coalesce(closed_at, now()), last_activity_at = now(),
               review_note = 'Closed automatically - new fire extinguisher service dates were entered.'
         where id = t.id and status in ('pending', 'rework', 'submitted');
        if found then
          insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
          values (t.id, 'approved', t.status, 'approved', v_actor,
                  'New fire extinguisher service dates entered on the Fire Extinguishers tab');
        end if;
      end if;
      return query select 'closed'::text, p_facility, t.source_entity_id, t.id, t.assigned_to, null::text,
                          null::date, null::date;
    end if;
  end loop;

  -- (b) the home's current record (latest expiration)
  select x.id, x.expiration_date into v_cur
    from public.facility_fire_extinguisher_service x
   where x.facility_id = p_facility
   order by x.expiration_date desc, x.created_at desc
   limit 1;
  if v_cur.id is null then
    return;
  end if;
  if v_cur.expiration_date - v_lead > v_today then
    return;  -- not inside the reminder window yet
  end if;
  if exists (select 1 from public.task k
              where k.task_type = 'fire_extinguisher_service' and k.source_entity_id = v_cur.id) then
    return;  -- one batch of reminders per record, ever (also covers a cancelled one)
  end if;

  select coalesce('#' || nullif(btrim(f.home_number::text), '') || ' ', '') || coalesce(f.name, 'this home')
    into v_home
    from public.facility f where f.id = p_facility;
  v_due := greatest(v_cur.expiration_date - v_by_days, v_today);
  v_title := 'Schedule fire extinguisher service - ' || v_home;
  v_desc := 'The fire extinguisher service for ' || v_home || ' '
         || case when v_cur.expiration_date < v_today then 'EXPIRED on ' else 'expires on ' end
         || v_months[extract(month from v_cur.expiration_date)::int] || ' '
         || extract(day from v_cur.expiration_date)::int || ', ' || extract(year from v_cur.expiration_date)::int
         || '.' || E'\n' || 'Complete the service by: '
         || v_months[extract(month from v_due)::int] || ' ' || extract(day from v_due)::int || ', '
         || extract(year from v_due)::int || '.' || E'\n\n'
         || 'Book the fire extinguisher company now so the service is done before it expires. After the service, '
         || 'the new service date and expiration date go on the home''s Operations > Fire Extinguishers tab '
         || '(send the receipt to your Team Lead or the office if you cannot enter it yourself). '
         || 'This task closes by itself when the new dates are saved.';

  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where public.normalize_role(fa.assigned_role) = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for rcp in select * from public.fire_extinguisher_recipients(p_facility) loop
    if p_dry_run then
      return query select 'would create'::text, p_facility, v_cur.id, null::uuid, rcp.user_id, rcp.routed_as,
                          v_cur.expiration_date, v_due;
      continue;
    end if;

    v_task := null;
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             facility_id, last_activity_at)
    values (v_title, v_desc,
            'The new fire extinguisher service date and expiration date are saved on the home''s Fire Extinguishers tab. '
              || 'This task closes by itself when they are.',
            v_due, 'normal', 'auto', 'fire_extinguisher_service',
            rcp.user_id, coalesce(v_by, rcp.user_id), null, 'pending',
            'facility_fire_extinguisher_service', v_cur.id, p_facility, now())
    on conflict do nothing
    returning id into v_task;

    if v_task is null then
      continue;
    end if;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task, 'created', null, 'pending', v_actor,
            'Fire extinguisher service reminder (' || rcp.routed_as || ')');
    return query select 'created'::text, p_facility, v_cur.id, v_task, rcp.user_id, rcp.routed_as,
                        v_cur.expiration_date, v_due;
  end loop;
end;
$$;
revoke all on function public.fire_extinguisher_sync_facility(uuid, boolean, date) from public, anon, authenticated;
grant execute on function public.fire_extinguisher_sync_facility(uuid, boolean, date) to service_role;

-- one task per person per record, whatever runs it
create unique index if not exists uq_task_fire_extinguisher_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'fire_extinguisher_service';

-- ── 9. the daily job: every home that has a record, or an open reminder ───────────────────────────────────────────
create or replace function public.generate_fire_extinguisher_tasks(p_dry_run boolean default true, p_today date default null)
returns table (action text, facility_id uuid, record_id uuid, task_id uuid, assignee uuid, routed_as text,
               expiration_date date, complete_by date)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  f uuid;
begin
  if auth.uid() is not null and not public.is_exec() then
    raise exception 'Only an administrator can run the fire extinguisher reminder job by hand.' using errcode = '42501';
  end if;
  for f in
    select x.facility_id from public.facility_fire_extinguisher_service x
    union
    select k.facility_id from public.task k
     where k.task_type = 'fire_extinguisher_service' and k.status in ('pending', 'rework', 'submitted')
       and k.facility_id is not null
  loop
    return query select * from public.fire_extinguisher_sync_facility(f, p_dry_run, p_today);
  end loop;
end;
$$;
revoke all on function public.generate_fire_extinguisher_tasks(boolean, date) from public, anon;
grant execute on function public.generate_fire_extinguisher_tasks(boolean, date) to authenticated, service_role;

-- ── 10. saving a record syncs its home at once (a fault never stops the save) ─────────────────────────────────────
create or replace function public.fire_extinguisher_after_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    perform public.fire_extinguisher_sync_facility(coalesce(new.facility_id, old.facility_id), false, null);
  exception when others then
    raise warning 'fire extinguisher reminder sync failed for facility %: %',
      coalesce(new.facility_id, old.facility_id), sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.fire_extinguisher_after_change() from public, anon, authenticated;

drop trigger if exists trg_fire_extinguisher_after_change on public.facility_fire_extinguisher_service;
create trigger trg_fire_extinguisher_after_change
  after insert or update or delete on public.facility_fire_extinguisher_service
  for each row execute function public.fire_extinguisher_after_change();

-- ── 11. task guard: no hand-close without the new dates; only admins cancel; no hand-made copies ─────────────────
create or replace function public.task_fire_extinguisher_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Fire extinguisher reminders are created by the CRM from the Fire Extinguishers tab.'
      using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if new.status in ('submitted', 'approved')
       and not public.fire_extinguisher_task_satisfied(new.source_entity_id) then
      raise exception 'Enter the new service date and expiration date on the home''s Fire Extinguishers tab. This task closes by itself when they are saved.'
        using errcode = '42501';
    end if;
    if new.status = 'cancelled' and not public.is_exec() then
      raise exception 'Only an administrator can cancel a fire extinguisher reminder.' using errcode = '42501';
    end if;
  end if;
  if new.source_entity_id is distinct from old.source_entity_id
     or new.facility_id is distinct from old.facility_id
     or new.task_type is distinct from old.task_type then
    raise exception 'A fire extinguisher reminder cannot be re-linked.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.task_fire_extinguisher_guard() from public, anon;

drop trigger if exists trg_task_fire_extinguisher_guard_ins on public.task;
create trigger trg_task_fire_extinguisher_guard_ins
  before insert on public.task
  for each row when (new.task_type = 'fire_extinguisher_service')
  execute function public.task_fire_extinguisher_guard();

drop trigger if exists trg_task_fire_extinguisher_guard_upd on public.task;
create trigger trg_task_fire_extinguisher_guard_upd
  before update on public.task
  for each row when (old.task_type = 'fire_extinguisher_service')
  execute function public.task_fire_extinguisher_guard();

-- ── 12. receipts: facility documents may be filed from this tab ───────────────────────────────────────────────────
alter table public.facility_document drop constraint if exists facility_document_entity_type_check;
alter table public.facility_document add constraint facility_document_entity_type_check
  check (entity_type = any (array['general', 'insurance_policy', 'lease', 'license', 'utility_account', 'association',
                                  'service_contract', 'maintenance', 'licensing_visit', 'fire_extinguisher']));

-- ── 13. daily job, 15:35 UTC (07:35 PST / 08:35 PDT). Created only when missing. ─────────────────────────────────
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - fire-extinguisher-reminders-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'fire-extinguisher-reminders-daily') then
    return;
  end if;
  perform cron.schedule('fire-extinguisher-reminders-daily', '35 15 * * *',
                        'select count(*) from public.generate_fire_extinguisher_tasks(false);');
end $$;
