-- Licensing & Ombudsman visits: Technical violation type, repeat violations, a fuller "Who is responsible" list with a
-- Home Director fallback, and civil penalties (owner requests 2026-12-29).
--
-- 1. Citation type: Type A, Type B or Technical violation ('other' stays valid for older rows). A technical violation's
--    task is due the day before its correction date, like Type B.
-- 2. Repeat violation: a citation whose "cited for" matches one given at the same home on an earlier visit within 6
--    months, whatever code section it was under, is stamped repeat_of_deficiency_id. The screen opens the civil
--    penalty box for it (a repeat within 6 months brings an immediate civil penalty).
-- 3. Who is responsible: the home's overseer logins are listed even when the login is set not to take tasks, and
--    Administrator Overseer staff records at the home are listed too. The correction task goes to the person named when
--    they take CRM tasks, otherwise to the home's overseer, otherwise to the Home Director. A cited citation with a due
--    date always gets a task, also when nobody was named.
-- 4. Civil penalty: a licensing visit can say a civil penalty was imposed, with the amount, the due date and a photo of
--    the notice. Saving it gives the home's overseer (else the Home Director) a task, due 30 days after the visit, to
--    watch the mail for the invoice and bring it to the office. When that task is marked done, accounting gets a task
--    to pay it (the companion migration adds the trigger on task). Accounting sees every penalty on /civil-penalties
--    and marks it paid there. Marking paid is a record only: no payment, check or bank table is written.
--
-- Who reads and writes the new objects:
--   facility_visit_civil_penalty / facility_visit_civil_penalty_file: RLS on, no client grant. Read through
--   facility_visit_penalties_for_home() (can_use_facility_visits(home): the five licensing seats, an overseer for her
--   own homes) and civil_penalty_list() (can_pay_civil_penalties(): primary or backup role accounting_manager,
--   office_manager, executive_director, app_manager). Written only by facility_visit_save(), facility_visit_penalty_attach()
--   and civil_penalty_mark_paid().
--   Storage folder <home>/civil_penalty/ in the private facility-documents bucket: read and add = licensing seats,
--   penalty seats, or an overseer for her own homes; change and remove = licensing seats and penalty seats only.

set local lock_timeout = '3s';

-- 1. Types ------------------------------------------------------------------------------------------------------
alter table public.facility_licensing_deficiency drop constraint if exists facility_licensing_deficiency_deficiency_type_check;
alter table public.facility_licensing_deficiency add constraint facility_licensing_deficiency_deficiency_type_check
  check (deficiency_type in ('type_a', 'type_b', 'technical', 'other'));

alter table public.facility_licensing_deficiency
  add column if not exists repeat_of_deficiency_id uuid references public.facility_licensing_deficiency(id) on delete set null;
comment on column public.facility_licensing_deficiency.repeat_of_deficiency_id is
  'Set by facility_visit_save(): the same "cited for" at this home on an earlier visit within 6 months (2026-12-29).';

alter table public.facility_licensing_visit add column if not exists civil_penalty_imposed boolean;
comment on column public.facility_licensing_visit.civil_penalty_imposed is
  'Whether a civil penalty was imposed on this visit (null = not answered). Details in facility_visit_civil_penalty.';

-- 2. Civil penalty tables -----------------------------------------------------------------------------------------
create table if not exists public.facility_visit_civil_penalty (
  id                  uuid primary key default gen_random_uuid(),
  visit_id            uuid not null unique references public.facility_licensing_visit(id) on delete cascade,
  facility_id         uuid not null references public.facility(id),
  amount              numeric(12,2) not null check (amount > 0),
  due_date            date not null,
  status              text not null default 'awaiting_invoice'
                        check (status in ('awaiting_invoice', 'ready_to_pay', 'paid', 'cancelled')),
  notes               text,
  mail_task_id        uuid references public.task(id) on delete set null,
  pay_task_id         uuid references public.task(id) on delete set null,
  invoice_received_at timestamptz,
  paid_at             timestamptz,
  paid_on             date,
  paid_by             uuid,
  paid_note           text,
  cancelled_at        timestamptz,
  cancelled_by        uuid,
  created_at          timestamptz not null default now(),
  created_by          uuid,
  updated_at          timestamptz not null default now()
);
alter table public.facility_visit_civil_penalty enable row level security;
revoke all on table public.facility_visit_civil_penalty from public, anon, authenticated;
create index if not exists facility_visit_civil_penalty_facility_idx on public.facility_visit_civil_penalty (facility_id);

-- A penalty that is not taken off (cancelled) cannot be removed by any route, a cascade from deleting its visit or its home
-- included (row triggers fire on cascades). Break glass for a person fixing data by hand:
--   set local app.civil_penalty_allow_delete = 'on';
create or replace function public.facility_visit_civil_penalty_keep() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.status <> 'cancelled'
     and coalesce(current_setting('app.civil_penalty_allow_delete', true), '') <> 'on' then
    raise exception 'This visit has a civil penalty. Answer No to the civil penalty question and save first (accounting must do that once it is ready to pay), then delete.'
      using errcode = '42501';
  end if;
  return old;
end;
$$;
revoke all on function public.facility_visit_civil_penalty_keep() from public, anon, authenticated;
drop trigger if exists facility_visit_civil_penalty_keep on public.facility_visit_civil_penalty;
create trigger facility_visit_civil_penalty_keep before delete on public.facility_visit_civil_penalty
  for each row execute function public.facility_visit_civil_penalty_keep();
comment on table public.facility_visit_civil_penalty is
  'A civil penalty imposed on a licensing visit (2026-12-29). RLS on, no client grant: written by facility_visit_save(), civil_penalty_mark_paid() and the task trigger.';

create table if not exists public.facility_visit_civil_penalty_file (
  id           uuid primary key default gen_random_uuid(),
  penalty_id   uuid not null references public.facility_visit_civil_penalty(id) on delete cascade,
  kind         text not null check (kind in ('notice', 'invoice', 'receipt')),
  storage_path text not null unique,
  file_name    text not null,
  mime_type    text,
  file_size    bigint,
  uploaded_by  uuid,
  created_at   timestamptz not null default now()
);
alter table public.facility_visit_civil_penalty_file enable row level security;
revoke all on table public.facility_visit_civil_penalty_file from public, anon, authenticated;
create index if not exists facility_visit_civil_penalty_file_penalty_idx on public.facility_visit_civil_penalty_file (penalty_id);
comment on table public.facility_visit_civil_penalty_file is
  'Photos / files of a civil penalty notice, invoice or receipt (bucket facility-documents, folder <home>/civil_penalty/<penalty>/). Written only by facility_visit_penalty_attach().';

-- Who pays civil penalties: the Check Deposits seats (primary or backup role). Client twin: canPayCivilPenalties().
create or replace function public.can_pay_civil_penalties()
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
      and coalesce(up.is_active, false)
      and (
        public.normalize_role(fa.assigned_role) = any (array[
          'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
        ])
        or exists (
          select 1
          from jsonb_array_elements_text(
            case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end
          ) ar(role)
          where public.normalize_role(ar.role) = any (array[
            'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
          ])
        )
      )
  );
$$;
revoke all on function public.can_pay_civil_penalties() from public, anon;
grant execute on function public.can_pay_civil_penalties() to authenticated, service_role;

-- 3. Who is responsible, and who gets the task -------------------------------------------------------------------
create or replace function public.facility_visit_takes_tasks(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and exists (
    select 1 from public.user_profile up
     where up.id = p_user and up.is_active and coalesce(up.exclude_from_task_assignment, false) = false);
$$;
revoke all on function public.facility_visit_takes_tasks(uuid) from public, anon, authenticated;

create or replace function public.facility_visit_user_name(p_user uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email)
    from public.user_profile up where up.id = p_user;
$$;
revoke all on function public.facility_visit_user_name(uuid) from public, anon, authenticated;

-- An overseer login of the home, active, whether or not it is set to take tasks (the list shows her either way).
create or replace function public.facility_visit_is_home_overseer_login(p_user uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and exists (
    select 1 from public.user_profile up
     where up.id = p_user and up.is_active
       and exists (select 1 from public.functional_assignment fa
                    where lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer')
       and exists (select 1 from public.user_facility_access ufa
                    where ufa.facility_id = p_facility
                      and (ufa.user_id = up.id or lower(ufa.user_email) = lower(up.email))));
$$;
revoke all on function public.facility_visit_is_home_overseer_login(uuid, uuid) from public, anon, authenticated;

-- The active login of a staff record (matched on the staff contact email), whether or not it takes tasks.
create or replace function public.facility_visit_staff_login_any(p_staff uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select up.id from public.staff s
    join public.user_profile up on lower(up.email) = lower(btrim(s.contact_email))
   where s.id = p_staff and nullif(btrim(s.contact_email), '') is not null and up.is_active
   order by up.created_at nulls last
   limit 1;
$$;
revoke all on function public.facility_visit_staff_login_any(uuid) from public, anon, authenticated;

-- An active staff record with an active Administrator Overseer role row at the home.
create or replace function public.facility_visit_is_home_overseer_staff(p_staff uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_staff is not null and exists (
    select 1 from public.staff s
     where s.id = p_staff and coalesce(s.status, 'active') = 'active'
       and exists (select 1 from public.staff_role_assignment r
                    where r.staff_id = s.id and r.facility_id = p_facility and r.status = 'active'
                      and lower(coalesce(r.staff_role, '')) = 'administrator_overseer'));
$$;
revoke all on function public.facility_visit_is_home_overseer_staff(uuid, uuid) from public, anon, authenticated;

create or replace function public.facility_visit_is_home_responsible_staff(p_staff uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.facility_visit_is_home_admin_staff(p_staff, p_facility)
      or public.facility_visit_is_home_overseer_staff(p_staff, p_facility);
$$;
revoke all on function public.facility_visit_is_home_responsible_staff(uuid, uuid) from public, anon, authenticated;

create or replace function public.facility_visit_assignable_user(p_user uuid, p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null
    and (public.facility_visit_is_home_overseer_login(p_user, p_facility)
         or exists (select 1 from public.user_profile up
                      join public.staff s on lower(btrim(s.contact_email)) = lower(up.email)
                     where up.id = p_user and up.is_active
                       and public.facility_visit_is_home_responsible_staff(s.id, p_facility)));
$$;
revoke all on function public.facility_visit_assignable_user(uuid, uuid) from public, anon, authenticated;

create or replace function public.facility_visit_check_responsible(p_user uuid, p_staff uuid, p_facility uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_user is not null and not public.facility_visit_assignable_user(p_user, p_facility) then
    raise exception 'Pick the home''s overseer or an administrator of this home.' using errcode = '22023';
  end if;
  if p_staff is not null and not public.facility_visit_is_home_responsible_staff(p_staff, p_facility) then
    raise exception 'Pick the home''s overseer or an administrator of this home.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.facility_visit_check_responsible(uuid, uuid, uuid) from public, anon, authenticated;

-- The Home Director who covers when a home has nobody who takes tasks: the oldest active home_director login (primary
-- role) that takes tasks. Chosen by role, never by name.
create or replace function public.facility_visit_fallback_director() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select up.id from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and coalesce(up.exclude_from_task_assignment, false) = false
     and public.normalize_role(fa.assigned_role) = 'home_director'
   order by up.created_at nulls last, up.id
   limit 1;
$$;
revoke all on function public.facility_visit_fallback_director() from public, anon, authenticated;

-- Who gets a visit task at a home: the named person when they take tasks, else the home's one overseer who takes
-- tasks, else the Home Director.
create or replace function public.facility_visit_task_owner(p_facility uuid, p_responsible uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(case when public.facility_visit_takes_tasks(p_responsible) then p_responsible end,
                  public.facility_visit_home_overseer(p_facility),
                  public.facility_visit_fallback_director());
$$;
revoke all on function public.facility_visit_task_owner(uuid, uuid) from public, anon, authenticated;

-- The form's list. takes_tasks false = shown, but the task goes to the overseer / Home Director instead.
drop function if exists public.facility_visit_responsible_candidates(uuid);
create function public.facility_visit_responsible_candidates(p_facility uuid)
returns table (user_id uuid, staff_id uuid, display_name text, role text, takes_tasks boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    with people as (
      select up.id as user_id, null::uuid as staff_id,
             public.facility_visit_user_name(up.id) as display_name,
             'overseer'::text as role
        from public.user_profile up
       where public.facility_visit_is_home_overseer_login(up.id, p_facility)
      union all
      select public.facility_visit_staff_login_any(s.id),
             case when public.facility_visit_staff_login_any(s.id) is null then s.id end,
             nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
             case when public.facility_visit_is_home_overseer_staff(s.id, p_facility) then 'overseer' else 'administrator' end
        from public.staff s
       where public.facility_visit_is_home_responsible_staff(s.id, p_facility)
    ), one as (
      select distinct on (coalesce(p.user_id, p.staff_id)) p.user_id, p.staff_id, p.display_name, p.role
        from people p
       where p.display_name is not null
       order by coalesce(p.user_id, p.staff_id), case p.role when 'overseer' then 0 else 1 end
    )
    select o.user_id, o.staff_id, o.display_name, o.role,
           case when o.user_id is null then false else public.facility_visit_takes_tasks(o.user_id) end
      from one o
     -- A staff record with no login is left out when a login of the same name is already listed.
     where o.user_id is not null
        or not exists (select 1 from one o2 where o2.user_id is not null and lower(o2.display_name) = lower(o.display_name))
     order by case o.role when 'overseer' then 0 else 1 end, o.display_name;
end;
$$;
revoke all on function public.facility_visit_responsible_candidates(uuid) from public, anon;
grant execute on function public.facility_visit_responsible_candidates(uuid) to authenticated;

-- 4. Civil penalty tasks ----------------------------------------------------------------------------------------
-- Accounting's task owner: the oldest active login whose primary role is accounting_manager and that takes tasks,
-- else the oldest such executive_director. By role, never by name.
create or replace function public.facility_visit_penalty_payer() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select up.id from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and coalesce(up.exclude_from_task_assignment, false) = false
     and public.normalize_role(fa.assigned_role) in ('accounting_manager', 'executive_director')
   order by case public.normalize_role(fa.assigned_role) when 'accounting_manager' then 0 else 1 end,
            up.created_at nulls last, up.id
   limit 1;
$$;
revoke all on function public.facility_visit_penalty_payer() from public, anon, authenticated;

create or replace function public.facility_visit_home_label(p_facility uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select concat_ws(' ', case when nullif(btrim(f.home_number::text), '') is not null then 'Home #' || btrim(f.home_number::text) end,
                   nullif(btrim(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')), ''))
    from public.facility f where f.id = p_facility;
$$;
revoke all on function public.facility_visit_home_label(uuid) from public, anon, authenticated;

-- Keeps a penalty's tasks in step with it: the "watch the mail" task while the invoice is awaited, the "pay it" task
-- once it is ready to pay; both cancelled when the penalty is taken off, closed when it is paid.
create or replace function public.facility_visit_penalty_sync(p_penalty uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p        public.facility_visit_civil_penalty;
  v_visit  date;
  v_home   text;
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  v_who    uuid;
  v_due    date;
  v_new    uuid;
  v_title  text;
  v_desc   text;
  v_mstat  text;
  v_pstat  text;
begin
  select * into p from public.facility_visit_civil_penalty where id = p_penalty;
  if not found then return; end if;
  select visit_date into v_visit from public.facility_licensing_visit where id = p.visit_id;
  v_home := coalesce(public.facility_visit_home_label(p.facility_id), 'the home');
  select status into v_mstat from public.task where id = p.mail_task_id;
  select status into v_pstat from public.task where id = p.pay_task_id;

  if p.status in ('cancelled', 'paid') then
    for v_new in select t.id from public.task t
                  where t.id in (p.mail_task_id, p.pay_task_id) and t.status in ('pending', 'rework', 'submitted') loop
      update public.task
         set status = case when p.status = 'paid' then 'approved' else 'cancelled' end,
             closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = v_new;
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_new, case when p.status = 'paid' then 'approved' else 'cancelled' end, auth.uid(),
              case when p.status = 'paid' then 'The civil penalty was marked paid' else 'The civil penalty was taken off the visit' end);
    end loop;
    return;
  end if;

  if p.status = 'awaiting_invoice' and (v_mstat is null or v_mstat = 'cancelled') then
    v_who := public.facility_visit_task_owner(p.facility_id, null);
    if v_who is not null then
      v_due := greatest(coalesce(v_visit, v_today) + 30, v_today);
      v_title := left('Watch the mail for the civil penalty invoice (' || v_home || ')', 200);
      v_desc := concat_ws(E'\n',
        'A civil penalty of $' || to_char(p.amount, 'FM999,999,990.00') || ' was imposed on the licensing visit of '
          || to_char(v_visit, 'Mon DD, YYYY') || '. Payment is due ' || to_char(p.due_date, 'Mon DD, YYYY') || '.',
        'The notice comes first; the invoice comes later by mail. When it arrives, bring it to the office (you can also add a photo of it on the visit).');
      insert into public.task (
        title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
        status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
      ) values (
        v_title, v_desc, 'civil_penalty_invoice', 'manual', 'facility_visit_civil_penalty', p.id, p.facility_id,
        'pending', 'high', v_due, v_who, v_actor,
        'The civil penalty invoice has been delivered to the office. Marking this done sends accounting a task to pay it.',
        now()
      ) returning id into v_new;
      update public.facility_visit_civil_penalty set mail_task_id = v_new where id = p.id;
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_new, 'created', auth.uid(), 'Task created from a civil penalty on a licensing visit, due ' || to_char(v_due, 'Mon DD, YYYY'));
    end if;
  elsif p.status = 'awaiting_invoice' and v_mstat in ('pending', 'rework') then
    update public.task
       set description = concat_ws(E'\n',
             'A civil penalty of $' || to_char(p.amount, 'FM999,999,990.00') || ' was imposed on the licensing visit of '
               || to_char(v_visit, 'Mon DD, YYYY') || '. Payment is due ' || to_char(p.due_date, 'Mon DD, YYYY') || '.',
             'The notice comes first; the invoice comes later by mail. When it arrives, bring it to the office (you can also add a photo of it on the visit).')
     where id = p.mail_task_id;
  end if;

  if p.status = 'ready_to_pay' and v_pstat in ('pending', 'rework', 'submitted') then
    -- Keep the open pay task in step with the amount and due date accounting sees.
    update public.task
       set title = left('Pay the civil penalty: $' || to_char(p.amount, 'FM999,999,990.00') || ', ' || v_home
                        || ', due ' || to_char(p.due_date, 'Mon DD'), 200),
           description = concat_ws(E'\n',
             'Civil penalty from the licensing visit of ' || to_char(v_visit, 'Mon DD, YYYY') || ' at ' || v_home || '.',
             'Amount $' || to_char(p.amount, 'FM999,999,990.00') || ', due ' || to_char(p.due_date, 'Mon DD, YYYY') || '.',
             'The invoice was delivered to the office. The notice and invoice photos are on the Civil Penalties page (Payroll).'),
           due_date = greatest(p.due_date, v_today)
     where id = p.pay_task_id
       and (title, description, due_date) is distinct from
           (left('Pay the civil penalty: $' || to_char(p.amount, 'FM999,999,990.00') || ', ' || v_home
                 || ', due ' || to_char(p.due_date, 'Mon DD'), 200),
            concat_ws(E'\n',
             'Civil penalty from the licensing visit of ' || to_char(v_visit, 'Mon DD, YYYY') || ' at ' || v_home || '.',
             'Amount $' || to_char(p.amount, 'FM999,999,990.00') || ', due ' || to_char(p.due_date, 'Mon DD, YYYY') || '.',
             'The invoice was delivered to the office. The notice and invoice photos are on the Civil Penalties page (Payroll).'),
            greatest(p.due_date, v_today));
  end if;

  if p.status = 'ready_to_pay' and (v_pstat is null or v_pstat = 'cancelled') then
    v_who := public.facility_visit_penalty_payer();
    if v_who is not null then
      v_due := greatest(p.due_date, v_today);
      v_title := left('Pay the civil penalty: $' || to_char(p.amount, 'FM999,999,990.00') || ', ' || v_home
                      || ', due ' || to_char(p.due_date, 'Mon DD'), 200);
      v_desc := concat_ws(E'\n',
        'Civil penalty from the licensing visit of ' || to_char(v_visit, 'Mon DD, YYYY') || ' at ' || v_home || '.',
        'Amount $' || to_char(p.amount, 'FM999,999,990.00') || ', due ' || to_char(p.due_date, 'Mon DD, YYYY') || '.',
        'The invoice was delivered to the office. The notice and invoice photos are on the Civil Penalties page (Payroll).');
      insert into public.task (
        title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
        status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
      ) values (
        v_title, v_desc, 'civil_penalty_payment', 'manual', 'facility_visit_civil_penalty', p.id, p.facility_id,
        'pending', 'high', v_due, v_who, v_actor,
        'Pay the penalty to the address on the notice or invoice, then press Mark paid on the Civil Penalties page (Payroll). That records how it was paid and closes this task.',
        now()
      ) returning id into v_new;
      update public.facility_visit_civil_penalty set pay_task_id = v_new where id = p.id;
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_new, 'created', auth.uid(), 'Task created: the civil penalty invoice was delivered to the office');
    end if;
  end if;
end;
$$;
revoke all on function public.facility_visit_penalty_sync(uuid) from public, anon, authenticated;

-- 5. The task and the save door ---------------------------------------------------------------------------
create or replace function public.facility_visit_sync_tasks(p_visit uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v        public.facility_licensing_visit;
  d        record;
  v_home   text;
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  v_want   boolean;
  v_due    date;
  v_ts     text;
  v_tstat  text;
  v_tdue   date;
  v_new    uuid;
  v_title  text;
  v_desc   text;
  v_who    uuid;
  v_rname  text;
  v_rep    record;
  v_todo   text;
  v_hlabel text;
begin
  select * into v from public.facility_licensing_visit where id = p_visit;
  if not found then return; end if;
  select coalesce(nullif(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''), ''), 'the home') into v_home
    from public.facility f where f.id = v.facility_id;
  v_hlabel := nullif(btrim(public.facility_visit_home_label(v.facility_id)), '');

  for d in select * from public.facility_licensing_deficiency where visit_id = p_visit order by created_at loop
    -- The task goes to the responsible person when they take CRM tasks; otherwise (an administrator with no login, a
    -- login set to "don't assign tasks", or nobody named) to the home's overseer, else the Home Director (2026-12-29).
    v_who := public.facility_visit_task_owner(v.facility_id, d.responsible_user_id);
    v_rname := case when d.responsible_user_id is not null then public.facility_visit_user_name(d.responsible_user_id)
                    else d.responsible_name end;
    select d2.id, v2.visit_date into v_rep
      from public.facility_licensing_deficiency d2
      join public.facility_licensing_visit v2 on v2.id = d2.visit_id
     where d2.id = d.repeat_of_deficiency_id;
    v_want := coalesce(v.cited, false)
              and v_who is not null
              and d.poc_due_date is not null
              and d.status not in ('cleared', 'overturned');
    -- Type A citations are due the next business day, so their task is due ON the correction date; others the day before
    -- (owner rule 2026-12-29).
    v_due := case when d.deficiency_type = 'type_a' then d.poc_due_date else d.poc_due_date - 1 end;
    v_tstat := null; v_tdue := null;
    if d.task_id is not null then
      select status, due_date into v_tstat, v_tdue from public.task where id = d.task_id;
    end if;

    -- Owner rule 2026-12-29: the task's header says what needs to be done (the first sentence of the plan of
    -- correction, else "Fix <what was cited>"); opening it says what happened and the whole plan.
    v_todo := nullif(btrim(split_part(regexp_replace(coalesce(d.poc_text, ''), '\s+', ' ', 'g'), '. ', 1)), '');
    if v_todo is not null and right(v_todo, 1) not in ('.', '!', '?') then v_todo := v_todo || '.'; end if;
    v_title := coalesce(v_hlabel, v_home) || ': '
               || case when d.repeat_of_deficiency_id is not null then 'Repeat citation - ' else '' end
               || coalesce(v_todo, 'Fix ' || coalesce(nullif(btrim(d.regulation_title), ''), 'the citation') || '.');
    if length(v_title) > 200 then v_title := left(v_title, 197) || '...'; end if;
    v_desc := concat_ws(E'\n',
      'WHAT HAPPENED',
      case when v.visit_agency = 'ombudsman' then 'Ombudsman visit on ' else 'Licensing visit on ' end
        || to_char(v.visit_date, 'Mon DD, YYYY') || ' at ' || coalesce(v_hlabel, v_home) || '.',
      case d.deficiency_type when 'type_a' then 'Type A citation' when 'type_b' then 'Type B citation'
                             when 'technical' then 'Technical violation' else 'Citation' end
        || case when nullif(btrim(coalesce(d.section_cited, '')), '') is not null then ', section ' || btrim(d.section_cited) else '' end
        || ': ' || coalesce(nullif(btrim(d.regulation_title), ''), 'not named') || '.',
      case when nullif(btrim(coalesce(d.deficiency_text, '')), '') is not null then 'What the evaluator wrote: ' || btrim(d.deficiency_text) end,
      case when v_rep.id is not null
           then 'Repeat violation: the same citation was given at this home on ' || to_char(v_rep.visit_date, 'Mon DD, YYYY')
                || '. A repeat within 6 months brings an immediate civil penalty.' end,
      '',
      'WHAT TO DO',
      coalesce(nullif(btrim(coalesce(d.poc_text, '')), ''), 'No plan of correction was written on the visit. Read the citation and agree the fix with the evaluator.'),
      'Correction due ' || to_char(d.poc_due_date, 'Mon DD, YYYY') || '. '
        || case when d.deficiency_type = 'type_a' then 'This task is due the same day (Type A).'
                else 'This task is due the day before, so there is time to send the proof.' end,
      case when d.responsible_user_id is null and d.responsible_staff_id is null
             then 'Nobody was named responsible, so this task is yours to follow up.'
           when v_who is distinct from d.responsible_user_id
             then 'Responsible: ' || coalesce(v_rname, 'the person named') || '. They do not take CRM tasks, so this task is yours to follow up.'
           else 'Responsible: ' || coalesce(v_rname, 'you') || '.' end,
      'Keep the proof (photos, signed forms, training statements) with the visit on the home''s Licensing & Ombudsman Visits tab, then mark this task done.');

    if v_want then
      if v_tstat in ('pending', 'rework') then
        if v_tdue is distinct from v_due
           or (select assigned_to from public.task where id = d.task_id) is distinct from v_who then
          update public.task
             set due_date = v_due, assigned_to = v_who, assigned_by = coalesce(assigned_by, v_actor),
                 title = v_title, description = v_desc,
                 reminder_stage = null, last_reminder_at = null, escalated_at = null, last_activity_at = now()
           where id = d.task_id;
          insert into public.task_event (task_id, event, actor_id, detail)
          values (d.task_id, 'edited', auth.uid(), 'The citation was updated: due ' || to_char(v_due, 'Mon DD, YYYY'));
        else
          update public.task set title = v_title, description = v_desc where id = d.task_id
            and (title is distinct from v_title or description is distinct from v_desc);
        end if;
      elsif v_tstat is null or (v_tstat in ('approved', 'cancelled') and v_tdue is distinct from v_due) then
        insert into public.task (
          title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
          status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
        ) values (
          v_title, v_desc, 'facility_visit_correction', 'manual', 'facility_licensing_deficiency', d.id, v.facility_id,
          'pending', 'high', v_due, v_who, v_actor,
          'Carry out the plan of action for this citation and mark the task done when the correction is complete. It closes by itself if the citation is cleared.',
          now()
        ) returning id into v_new;
        update public.facility_licensing_deficiency set task_id = v_new where id = d.id;
        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_new, 'created', auth.uid(), 'Task created from a licensing / ombudsman visit citation, due ' || to_char(v_due, 'Mon DD, YYYY'));
      end if;
    elsif v_tstat in ('pending', 'rework') then
      update public.task
         set status = 'cancelled', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = d.task_id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (d.task_id, 'cancelled', v_tstat, 'cancelled', auth.uid(),
              case when d.status in ('cleared', 'overturned') then 'The citation was cleared'
                   when v_who is null then 'Nobody to give the task to'
                   when d.poc_due_date is null then 'No correction due date'
                   else 'The visit is no longer marked cited' end);
    end if;
  end loop;
end;
$$;
revoke all on function public.facility_visit_sync_tasks(uuid) from public, anon, authenticated;
create or replace function public.facility_visit_save(
  p_facility  uuid,
  p_visit_id  uuid,
  p_visit     jsonb,
  p_citations jsonb default '[]'::jsonb,
  p_remove    uuid[] default '{}'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_visit   public.facility_licensing_visit;
  v_id      uuid;
  v_date    date;
  v_agency  text;
  v_cited   boolean;
  v_locked  boolean;
  c         jsonb;
  v_cid     uuid;
  v_old     public.facility_licensing_deficiency;
  v_resp    uuid;
  v_rstaff  uuid;
  v_rname   text;
  v_dtype   text;
  v_due     date;
  v_title   text;
  v_count   int := 0;
  v_alerts  int;
  v_ttask   public.task;
  v_pen     jsonb;
  v_pimp    boolean;
  v_pamt    numeric;
  v_pdue    date;
  v_prow    public.facility_visit_civil_penalty;
  v_ptxt    text;
  v_pid     uuid;
  v_repeats int := 0;
begin
  if v_uid is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'You do not have access to this home''s visits.' using errcode = '42501';
  end if;
  v_locked := (select public.overseer_lock_applies());

  v_agency := coalesce(nullif(btrim(p_visit ->> 'visit_agency'), ''), 'licensing');
  if v_agency not in ('licensing', 'ombudsman') then
    raise exception 'Choose licensing or ombudsman.' using errcode = '22023';
  end if;
  begin
    v_date := nullif(btrim(p_visit ->> 'visit_date'), '')::date;
  exception when others then
    raise exception 'The visit date is not a valid date.' using errcode = '22023';
  end;
  if v_date is null then raise exception 'Enter the visit date.' using errcode = '22023'; end if;
  if not (p_visit ? 'cited') or jsonb_typeof(p_visit -> 'cited') <> 'boolean' then
    raise exception 'Say whether the home was cited.' using errcode = '22023';
  end if;
  v_cited := (p_visit ->> 'cited')::boolean;
  if jsonb_typeof(coalesce(p_citations, '[]'::jsonb)) <> 'array' then
    raise exception 'Citations must be a list.' using errcode = '22023';
  end if;
  if v_cited and jsonb_array_length(coalesce(p_citations, '[]'::jsonb)) = 0 and p_visit_id is null then
    raise exception 'Add at least one citation, or mark the visit as not cited.' using errcode = '22023';
  end if;
  if not v_cited and jsonb_array_length(coalesce(p_citations, '[]'::jsonb)) > 0 then
    raise exception 'A visit marked not cited cannot have citations.' using errcode = '22023';
  end if;

  if p_visit_id is null then
    insert into public.facility_licensing_visit
      (facility_id, visit_date, visit_type, visit_agency, cited, outcome, notes, lpa_name, internal_status)
    values
      (p_facility, v_date,
       coalesce(nullif(btrim(p_visit ->> 'visit_type'), ''), 'other'),
       v_agency, v_cited,
       case when v_cited then 'deficiencies_cited' else 'no_deficiencies' end,
       nullif(btrim(p_visit ->> 'notes'), ''), nullif(btrim(p_visit ->> 'lpa_name'), ''),
       case when v_cited then 'open' else 'closed' end)
    returning id into v_id;
  else
    select * into v_visit from public.facility_licensing_visit where id = p_visit_id and facility_id = p_facility;
    if not found then raise exception 'That visit was not found at this home.' using errcode = 'P0002'; end if;
    v_id := v_visit.id;
    update public.facility_licensing_visit
       set visit_date = v_date,
           visit_agency = v_agency,
           visit_type = coalesce(nullif(btrim(p_visit ->> 'visit_type'), ''), visit_type),
           cited = v_cited,
           outcome = case when outcome is null or outcome in ('deficiencies_cited', 'no_deficiencies')
                          then case when v_cited then 'deficiencies_cited' else 'no_deficiencies' end
                          else outcome end,
           notes = nullif(btrim(p_visit ->> 'notes'), ''),
           lpa_name = nullif(btrim(p_visit ->> 'lpa_name'), ''),
           updated_at = now()
     where id = v_id;
  end if;

  -- Removing a citation is for the licensing seats; an overseer adds and edits.
  if coalesce(array_length(p_remove, 1), 0) > 0 then
    if v_locked or not public.is_facility_licensing_access() then
      raise exception 'Only a Team Lead, Home Director or executive can remove a citation.' using errcode = '42501';
    end if;
    update public.task set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now()
     where status in ('pending', 'rework')
       and id in (select task_id from public.facility_licensing_deficiency where visit_id = v_id and id = any (p_remove) and task_id is not null);
    delete from public.facility_licensing_deficiency where visit_id = v_id and id = any (p_remove);
  end if;

  for c in select * from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) loop
    v_title := nullif(btrim(c ->> 'regulation_title'), '');
    if v_title is null then raise exception 'Choose what the home was cited for.' using errcode = '22023'; end if;
    begin
      v_due := nullif(btrim(c ->> 'poc_due_date'), '')::date;
    exception when others then
      raise exception 'A correction due date is not a valid date.' using errcode = '22023';
    end;
    v_dtype := coalesce(nullif(btrim(c ->> 'deficiency_type'), ''), 'other');
    if v_dtype not in ('type_a', 'type_b', 'technical', 'other') then
      raise exception 'Choose Type A, Type B or Technical violation.' using errcode = '22023';
    end if;
    v_resp := nullif(btrim(c ->> 'responsible_user_id'), '')::uuid;
    v_rstaff := nullif(btrim(c ->> 'responsible_staff_id'), '')::uuid;
    v_rname := null;
    if v_resp is not null then
      v_rstaff := null;
    elsif v_rstaff is not null then
      -- An administrator or overseer picked by staff record. Their login is used when they have one (even one set not
      -- to take tasks: the record names them, and the task goes to whoever can take it).
      v_resp := public.facility_visit_staff_login_any(v_rstaff);
      if v_resp is not null then
        v_rstaff := null;
      else
        select nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), '') into v_rname from public.staff s where s.id = v_rstaff;
      end if;
    end if;
    if c ->> 'status' is not null and (c ->> 'status') not in ('open', 'poc_submitted', 'cleared', 'appealed', 'overturned') then
      raise exception 'Unknown citation status.' using errcode = '22023';
    end if;

    v_cid := nullif(btrim(c ->> 'id'), '')::uuid;
    if v_cid is not null then
      select * into v_old from public.facility_licensing_deficiency where id = v_cid and visit_id = v_id;
      if not found then raise exception 'A citation does not belong to this visit.' using errcode = 'P0002'; end if;
      if v_resp is distinct from v_old.responsible_user_id or v_rstaff is distinct from v_old.responsible_staff_id then
        perform public.facility_visit_check_responsible(v_resp, v_rstaff, p_facility);
      end if;
      -- An overseer cannot move the due date of, or hand off, a task assigned to her (she asks for more time instead).
      if v_locked and v_old.task_id is not null then
        select * into v_ttask from public.task where id = v_old.task_id;
        if v_ttask.assigned_to = v_uid and v_ttask.status in ('pending', 'rework')
           and (v_old.poc_due_date is distinct from v_due or v_old.responsible_user_id is distinct from v_resp) then
          raise exception 'You cannot change the due date or the person on your own task. Use "Ask for more time" on the task.' using errcode = '42501';
        end if;
      end if;
      update public.facility_licensing_deficiency
         set deficiency_type = v_dtype,
             section_cited = nullif(btrim(c ->> 'section_cited'), ''),
             regulation_title = v_title,
             deficiency_text = nullif(btrim(c ->> 'deficiency_text'), ''),
             poc_text = nullif(btrim(c ->> 'poc_text'), ''),
             poc_due_date = v_due,
             responsible_user_id = v_resp,
             responsible_staff_id = v_rstaff,
             responsible_name = case when v_rstaff is not null then v_rname
                                     -- A name typed before 2026-12-29 is kept while it is left as it is; no new typed names.
                                     when v_resp is null and nullif(btrim(c ->> 'responsible_name'), '') = v_old.responsible_name
                                       then v_old.responsible_name
                                     else null end,
             status = coalesce(nullif(c ->> 'status', ''), status),
             date_cleared = case when coalesce(nullif(c ->> 'status', ''), status) = 'cleared'
                                 then coalesce(date_cleared, (now() at time zone 'America/Los_Angeles')::date) else date_cleared end,
             updated_at = now()
       where id = v_cid;
    else
      perform public.facility_visit_check_responsible(v_resp, v_rstaff, p_facility);
      insert into public.facility_licensing_deficiency
        (visit_id, deficiency_type, section_cited, regulation_title, deficiency_text, poc_text, poc_due_date,
         responsible_user_id, responsible_staff_id, responsible_name, status)
      values
        (v_id, v_dtype, nullif(btrim(c ->> 'section_cited'), ''), v_title, nullif(btrim(c ->> 'deficiency_text'), ''),
         nullif(btrim(c ->> 'poc_text'), ''), v_due, v_resp, v_rstaff, v_rname,
         coalesce(nullif(c ->> 'status', ''), 'open'));
    end if;
    v_count := v_count + 1;
  end loop;

  -- Repeat violations (owner rule 2026-12-29): the same "cited for" at this home on an earlier visit within 6 months,
  -- whatever code section it was under. An immediate civil penalty follows a repeat.
  update public.facility_licensing_deficiency d
     set repeat_of_deficiency_id = (
           select d2.id from public.facility_licensing_deficiency d2
             join public.facility_licensing_visit v2 on v2.id = d2.visit_id
            where v2.facility_id = p_facility and d2.visit_id <> v_id
              and lower(btrim(d2.regulation_title)) = lower(btrim(d.regulation_title))
              and v2.visit_date <= v_date and v2.visit_date >= (v_date - interval '6 months')::date
            order by v2.visit_date desc, d2.created_at desc limit 1)
   where d.visit_id = v_id;
  select count(*) into v_repeats from public.facility_licensing_deficiency where visit_id = v_id and repeat_of_deficiency_id is not null;

  -- A visit carrying a live civil penalty stays a licensing visit (the penalty list reads it).
  if v_agency <> 'licensing' and exists (select 1 from public.facility_visit_civil_penalty cp
                                          where cp.visit_id = v_id and cp.status <> 'cancelled') then
    raise exception 'This visit has a civil penalty, so it stays a licensing visit. Take the penalty off first.' using errcode = '22023';
  end if;

  -- Civil penalty (owner request 2026-12-29). Left alone when the form does not send it.
  if p_visit ? 'civil_penalty' and jsonb_typeof(p_visit -> 'civil_penalty') = 'object' then
    v_pen := p_visit -> 'civil_penalty';
    if jsonb_typeof(v_pen -> 'imposed') is distinct from 'boolean' then
      raise exception 'Say whether a civil penalty was imposed.' using errcode = '22023';
    end if;
    v_pimp := (v_pen ->> 'imposed')::boolean;
    select * into v_prow from public.facility_visit_civil_penalty where visit_id = v_id for update;
    if v_pimp then
      if v_agency <> 'licensing' then
        raise exception 'Only a licensing visit can carry a civil penalty.' using errcode = '22023';
      end if;
      -- Read exactly as entered: digits with at most 2 decimals (no rounding, no exponent, no commas).
      v_ptxt := btrim(coalesce(v_pen ->> 'amount', ''));
      if v_ptxt !~ '^[0-9]{1,6}(\.[0-9]{1,2})?$' then
        raise exception 'Enter the civil penalty amount in dollars and cents, under $1,000,000 (for example 500 or 1250.00).' using errcode = '22023';
      end if;
      v_pamt := v_ptxt::numeric(12,2);
      if v_pamt <= 0 then
        raise exception 'Enter the civil penalty amount.' using errcode = '22023';
      end if;
      begin
        v_pdue := nullif(btrim(v_pen ->> 'due_date'), '')::date;
      exception when others then
        raise exception 'The civil penalty due date is not a valid date.' using errcode = '22023';
      end;
      if v_pdue is null then raise exception 'Enter the civil penalty due date.' using errcode = '22023'; end if;
      if v_prow.id is null then
        begin
          insert into public.facility_visit_civil_penalty (visit_id, facility_id, amount, due_date, notes, created_by)
          values (v_id, p_facility, v_pamt, v_pdue, nullif(btrim(v_pen ->> 'notes'), ''), public.effective_actor_uuid(v_uid))
          returning id into v_pid;
        exception when unique_violation then
          raise exception 'Someone else saved a civil penalty on this visit at the same moment. Reload the visit and try again.' using errcode = '40001';
        end;
      else
        v_pid := v_prow.id;
        if v_prow.status = 'paid' then
          if v_prow.amount is distinct from v_pamt or v_prow.due_date is distinct from v_pdue then
            raise exception 'This civil penalty is already marked paid. Ask accounting to change it.' using errcode = '22023';
          end if;
        elsif v_prow.status = 'ready_to_pay'
              and (v_prow.amount is distinct from v_pamt or v_prow.due_date is distinct from v_pdue)
              and not public.can_pay_civil_penalties() then
          -- Accounting is handling it: only a penalty seat may change the money (and the pay task follows, see sync).
          raise exception 'Accounting is paying this civil penalty. Ask accounting to change the amount or due date.' using errcode = '42501';
        elsif v_prow.status = 'cancelled' and v_prow.invoice_received_at is not null
              and not public.can_pay_civil_penalties() then
          -- Putting back a penalty whose invoice already came in sends it straight to accounting: same rule as changing it.
          raise exception 'This civil penalty already went to accounting once. Ask accounting to put it back.' using errcode = '42501';
        else
          update public.facility_visit_civil_penalty
             set amount = v_pamt, due_date = v_pdue, notes = nullif(btrim(v_pen ->> 'notes'), ''),
                 status = case when status = 'cancelled'
                               then case when invoice_received_at is not null then 'ready_to_pay' else 'awaiting_invoice' end
                               else status end,
                 cancelled_at = null, cancelled_by = null, updated_at = now()
           where id = v_pid;
        end if;
      end if;
      perform public.facility_visit_penalty_sync(v_pid);
    elsif v_prow.id is not null and v_prow.status <> 'cancelled' then
      if v_prow.status = 'paid' then
        raise exception 'This civil penalty is already marked paid, so it cannot be taken off.' using errcode = '22023';
      end if;
      if v_prow.status = 'ready_to_pay' and not public.can_pay_civil_penalties() then
        raise exception 'Accounting is paying this civil penalty. Ask accounting before taking it off.' using errcode = '42501';
      end if;
      if v_locked or not public.is_facility_licensing_access() then
        raise exception 'Only a Team Lead, Home Director or executive can take a civil penalty off a visit.' using errcode = '42501';
      end if;
      update public.facility_visit_civil_penalty
         set status = 'cancelled', cancelled_at = now(), cancelled_by = public.effective_actor_uuid(v_uid), updated_at = now()
       where id = v_prow.id;
      perform public.facility_visit_penalty_sync(v_prow.id);
    end if;
    update public.facility_licensing_visit set civil_penalty_imposed = v_pimp where id = v_id;
  end if;

  perform public.facility_visit_sync_tasks(v_id);
  v_alerts := public.facility_visit_notify_leadership(v_id);

  return jsonb_build_object('ok', true, 'visit_id', v_id, 'citations_saved', v_count, 'leadership_alerts', v_alerts,
                            'repeat_citations', v_repeats, 'civil_penalty_id', v_pid);
end;
$$;
revoke all on function public.facility_visit_save(uuid, uuid, jsonb, jsonb, uuid[]) from public, anon;
grant execute on function public.facility_visit_save(uuid, uuid, jsonb, jsonb, uuid[]) to authenticated;

-- 6. Civil penalty reads, files and Mark paid --------------------------------------------------------------------
create or replace function public.facility_visit_penalty_files(p_penalty uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'storage_path', f.storage_path,
                                               'file_name', f.file_name, 'mime_type', f.mime_type, 'created_at', f.created_at)
                            order by f.created_at), '[]'::jsonb)
    from public.facility_visit_civil_penalty_file f where f.penalty_id = p_penalty;
$$;
revoke all on function public.facility_visit_penalty_files(uuid) from public, anon, authenticated;

-- The penalties on one home's visits, for the Visits tab.
create or replace function public.facility_visit_penalties_for_home(p_facility uuid)
returns table (id uuid, visit_id uuid, amount numeric, due_date date, status text, notes text,
               invoice_received_at timestamptz, paid_on date, mail_task_id uuid, pay_task_id uuid, files jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select p.id, p.visit_id, p.amount, p.due_date, p.status, p.notes, p.invoice_received_at, p.paid_on,
           p.mail_task_id, p.pay_task_id, public.facility_visit_penalty_files(p.id)
      from public.facility_visit_civil_penalty p
     where p.facility_id = p_facility
     order by p.created_at desc;
end;
$$;
revoke all on function public.facility_visit_penalties_for_home(uuid) from public, anon;
grant execute on function public.facility_visit_penalties_for_home(uuid) to authenticated;

-- Every penalty, for the Civil Penalties page (accounting).
create or replace function public.civil_penalty_list()
returns table (id uuid, visit_id uuid, facility_id uuid, home_label text, company_name text, visit_date date,
               amount numeric, due_date date, status text, notes text, invoice_received_at timestamptz,
               paid_on date, paid_note text, paid_by_name text, mail_task_id uuid, mail_task_status text,
               pay_task_id uuid, pay_task_status text, files jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.can_pay_civil_penalties() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query
    select p.id, p.visit_id, p.facility_id, public.facility_visit_home_label(p.facility_id),
           (select l.name from public.llc l
             join public.facility f on f.llc_id = l.llc_id where f.id = p.facility_id limit 1),
           v.visit_date, p.amount, p.due_date, p.status, p.notes, p.invoice_received_at, p.paid_on, p.paid_note,
           public.facility_visit_user_name(p.paid_by), p.mail_task_id, mt.status, p.pay_task_id, pt.status,
           public.facility_visit_penalty_files(p.id), p.created_at
      from public.facility_visit_civil_penalty p
      join public.facility_licensing_visit v on v.id = p.visit_id
      left join public.task mt on mt.id = p.mail_task_id
      left join public.task pt on pt.id = p.pay_task_id
     order by case p.status when 'ready_to_pay' then 0 when 'awaiting_invoice' then 1 when 'paid' then 2 else 3 end,
              p.due_date, p.created_at;
end;
$$;
revoke all on function public.civil_penalty_list() from public, anon;
grant execute on function public.civil_penalty_list() to authenticated;

-- Records a file the caller already uploaded to <home>/civil_penalty/<penalty>/.
create or replace function public.facility_visit_penalty_attach(
  p_penalty uuid, p_kind text, p_storage_path text, p_file_name text,
  p_mime_type text default null, p_file_size bigint default null
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  p     public.facility_visit_civil_penalty;
  v_id  uuid;
begin
  if v_uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into p from public.facility_visit_civil_penalty where id = p_penalty;
  if not found or not (public.can_use_facility_visits(p.facility_id) or public.can_pay_civil_penalties()) then
    raise exception 'You cannot add files to this civil penalty.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('notice', 'invoice', 'receipt') then
    raise exception 'Say whether this is the notice, the invoice or a receipt.' using errcode = '22023';
  end if;
  if p_storage_path is null or p_storage_path not like p.facility_id::text || '/civil_penalty/' || p.id::text || '/%'
     or p_storage_path like '%..%' then
    raise exception 'That file is not stored under this civil penalty''s folder.' using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects o
                  where o.bucket_id = 'facility-documents' and o.name = p_storage_path
                    and (o.owner = v_uid or o.owner_id = v_uid::text)) then
    raise exception 'Upload the file first.' using errcode = '22023';
  end if;
  select f.id into v_id from public.facility_visit_civil_penalty_file f where f.storage_path = p_storage_path;
  if v_id is not null then return v_id; end if;
  insert into public.facility_visit_civil_penalty_file (penalty_id, kind, storage_path, file_name, mime_type, file_size, uploaded_by)
  values (p.id, p_kind, p_storage_path, coalesce(nullif(btrim(coalesce(p_file_name, '')), ''), 'file'),
          nullif(p_mime_type, ''), p_file_size, v_uid)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.facility_visit_penalty_attach(uuid, text, text, text, text, bigint) from public, anon;
grant execute on function public.facility_visit_penalty_attach(uuid, text, text, text, text, bigint) to authenticated;

-- Accounting marks a penalty paid. A record only: no payment, check or bank row is written.
create or replace function public.civil_penalty_mark_paid(p_penalty uuid, p_paid_on date, p_note text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p      public.facility_visit_civil_penalty;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if auth.uid() is null or not public.can_pay_civil_penalties() then
    raise exception 'Only accounting can mark a civil penalty paid.' using errcode = '42501';
  end if;
  select * into p from public.facility_visit_civil_penalty where id = p_penalty for update;
  if not found then raise exception 'That civil penalty was not found.' using errcode = 'P0002'; end if;
  if p.status = 'paid' then return jsonb_build_object('ok', true, 'already_paid', true); end if;
  if p.status = 'cancelled' then raise exception 'This civil penalty was taken off its visit.' using errcode = '22023'; end if;
  if p_paid_on is null or p_paid_on > v_today then
    raise exception 'Enter the date it was paid (today or earlier).' using errcode = '22023';
  end if;
  if v_note is null or length(v_note) < 3 then
    raise exception 'Say how it was paid (for example the check number).' using errcode = '22023';
  end if;
  update public.facility_visit_civil_penalty
     set status = 'paid', paid_on = p_paid_on, paid_at = now(), paid_note = left(v_note, 500),
         paid_by = public.effective_actor_uuid(auth.uid()), updated_at = now()
   where id = p.id;
  perform public.facility_visit_penalty_sync(p.id);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.civil_penalty_mark_paid(uuid, date, text) from public, anon;
grant execute on function public.civil_penalty_mark_paid(uuid, date, text) to authenticated;

-- 7. Storage: <home>/civil_penalty/ in facility-documents ---------------------------------------------------------
drop policy if exists facility_documents_civil_penalty_read on storage.objects;
create policy facility_documents_civil_penalty_read on storage.objects
  as restrictive for select to authenticated
  using ((bucket_id is distinct from 'facility-documents') or ((storage.foldername(name))[2] is distinct from 'civil_penalty')
         or public.is_facility_licensing_access() or public.can_pay_civil_penalties() or public.overseer_folder_home_ok(name));
drop policy if exists facility_documents_civil_penalty_add on storage.objects;
create policy facility_documents_civil_penalty_add on storage.objects
  as restrictive for insert to authenticated
  with check ((bucket_id is distinct from 'facility-documents') or ((storage.foldername(name))[2] is distinct from 'civil_penalty')
              or public.is_facility_licensing_access() or public.can_pay_civil_penalties() or public.overseer_folder_home_ok(name));
drop policy if exists facility_documents_civil_penalty_change on storage.objects;
create policy facility_documents_civil_penalty_change on storage.objects
  as restrictive for update to authenticated
  using ((bucket_id is distinct from 'facility-documents') or ((storage.foldername(name))[2] is distinct from 'civil_penalty')
         or public.is_facility_licensing_access() or public.can_pay_civil_penalties())
  with check ((bucket_id is distinct from 'facility-documents') or ((storage.foldername(name))[2] is distinct from 'civil_penalty')
              or public.is_facility_licensing_access() or public.can_pay_civil_penalties());
drop policy if exists facility_documents_civil_penalty_remove on storage.objects;
create policy facility_documents_civil_penalty_remove on storage.objects
  as restrictive for delete to authenticated
  using ((bucket_id is distinct from 'facility-documents') or ((storage.foldername(name))[2] is distinct from 'civil_penalty')
         or public.is_facility_licensing_access() or public.can_pay_civil_penalties());
