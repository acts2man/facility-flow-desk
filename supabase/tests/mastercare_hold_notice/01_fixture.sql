-- Minimal stand-ins for the live tables and helpers the migration touches
-- (column names and types copied from live, 2026-10-21). Local throwaway
-- cluster only.
create schema if not exists auth;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create or replace function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

create table public.app_config (key text primary key, value text not null, updated_at timestamptz default now());
create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, role text,
  is_active boolean, created_at timestamptz default now(), exclude_from_task_assignment boolean default false);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text,
  assigned_role text, additional_roles text[]);
create table public.payer_alias (id uuid primary key, alias text not null, canonical text not null,
  hold_notification_email text, invoice_email text, wrap_packet_submission_email text, move_in_notification_email text,
  notify_for_hold_reasons text[] not null default array['emergency_room','admitted_hospital','discharged_snf']);
create table public.resident (id uuid primary key, first_name text not null, last_name text not null);
create table public.facility (id uuid primary key, name text not null, address text, llc_id text not null);
create table public.room (id uuid primary key, facility_id uuid not null);
create table public.bed (id uuid primary key, room_id uuid not null);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid not null, bed_id uuid not null,
  start_date date not null, status text not null default 'active');
create table public.billing_profile (id uuid primary key, resident_id uuid not null, payer_alias_id uuid);
create table public.resident_hold_event (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references public.resident(id) on delete cascade,
  hold_start timestamptz not null, hold_end timestamptz, hold_reason text,
  status text not null default 'active' check (status in ('active','returned','closed')),
  notification_sent boolean not null default false, notification_sent_at timestamptz,
  return_notification_sent boolean not null default false, return_notification_sent_at timestamptz,
  billing_profile_id uuid references public.billing_profile(id), discharge_pending_doc boolean not null default false,
  payer_alias_id uuid, payer_alias_canonical text, discharge_document_url text);
create table public.task (
  id uuid primary key default gen_random_uuid(), task_type text, due_date date, status text not null default 'pending'
    check (status in ('pending','submitted','approved','rework','cancelled')),
  title text, description text, acceptance_criteria text,
  assigned_to uuid references public.user_profile(id), assigned_by uuid references public.user_profile(id),
  reviewer_id uuid references public.user_profile(id), priority text check (priority in ('low','normal','high')),
  source text, submitted_at timestamptz, reviewed_at timestamptz, review_note text, resident_id uuid, facility_id uuid,
  closed_at timestamptz, last_activity_at timestamptz, source_entity_type text, source_entity_id uuid,
  first_submitted_at timestamptz, completed_flag boolean, completed_datetime timestamptz, updated_at timestamptz,
  reminder_stage text, last_reminder_at timestamptz, escalated_to uuid, escalated_at timestamptz, snoozed_until timestamptz);
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid references public.task(id) on delete cascade,
  event text, from_status text, to_status text, actor_id uuid references public.user_profile(id), detail text,
  created_at timestamptz default now());
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text,
  severity text, assigned_role text, notify_roles text[], assigned_to_user_id text, resident_id uuid, facility_id uuid,
  triggered_at timestamptz, triggered_by_action text, context_key text, title text, description text, action_url text,
  source_entity_type text, source_entity_id text, resolved_at timestamptz, resolved_by text, task_id uuid,
  promotable boolean not null default true);
create table public.resident_note (id uuid primary key default gen_random_uuid(),
  resident_id uuid references public.resident(id) on delete cascade, llc_id text, note_type text not null, body text,
  author_user_id uuid references public.user_profile(id), source_task_id uuid references public.task(id) on delete set null,
  created_at timestamptz default now());

-- live task_sync_completed_flag Rule 1 (self-approval collapse) + completed sync
create or replace function public.task_sync_completed_flag() returns trigger language plpgsql as $$
begin
  if new.status = 'submitted' and new.reviewer_id is not null and new.reviewer_id = new.assigned_to then
    new.status := 'approved'; new.reviewed_at := now(); new.closed_at := coalesce(new.closed_at, now());
  end if;
  new.completed_flag := (new.status = 'approved');
  new.updated_at := now();
  return new;
end $$;
create trigger trg_task_sync_completed_flag before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- live is_role_admin()
create or replace function public.is_role_admin() returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active and up.role = 'admin')
      or exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and up.is_active and fa.assigned_role = 'app_manager');
$$;

-- people (live ids)
insert into public.user_profile (id, email, first_name, last_name, role, is_active, created_at) values
 ('41e48971-5109-4b7f-b81c-02177f6cf06a','troy@example.test','Troy','Johnson','admin',true,'2026-01-01'),
 ('115f6bc1-ba33-400d-9dc2-c4a0e1c842e0','desiree@example.test','Desiree','Morales','user',true,'2026-02-01'),
 ('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de','esther@example.test','Esther','Waqalala','user',true,'2026-02-01'),
 ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0','nina@example.test','Nina','Johnson','admin',true,'2026-02-01'),
 ('56e8c703-491b-4d22-98b5-cb982d92dd1a','una@example.test','Una','Waqalala','user',true,'2026-02-01');
insert into public.functional_assignment (user_email, assigned_role) values
 ('troy@example.test','app_manager'),('desiree@example.test','accounting_manager'),
 ('esther@example.test','office_manager'),('nina@example.test','executive_director'),('una@example.test','home_director');

insert into public.payer_alias (id, alias, canonical, hold_notification_email, invoice_email, wrap_packet_submission_email, notify_for_hold_reasons) values
 ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','MasterCare Long-Term','mastercare_long_term','billing@mastercareplan.com','billing@mastercareplan.com','notification@mastercareplan.com',array['emergency_room','admitted_hospital','discharged_snf']),
 ('4ed10c09-bb96-4097-a3a7-c1602e15a875','MasterCare Recuperative','mastercare_recuperative','billing@mastercareplan.com','billing@mastercareplan.com',null,array['emergency_room','admitted_hospital','discharged_snf']),
 ('8b9b9573-03e5-488f-80c8-a750ce08d6f2','Private Pay (Resident''s Portion)','private_pay',null,null,null,array['emergency_room']);

insert into public.resident values ('aaaaaaaa-0000-4000-8000-000000000001','Test','Resident');
insert into public.facility values ('bbbbbbbb-0000-4000-8000-000000000001','#23 Test Home','1 Test St, Sacramento, CA','LLC-0001');
insert into public.room values ('cccccccc-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001');
insert into public.bed values ('dddddddd-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001');
insert into public.assignment (resident_id, bed_id, start_date) values
 ('aaaaaaaa-0000-4000-8000-000000000001','dddddddd-0000-4000-8000-000000000001','2026-01-01');
-- an old hold, before go-live
insert into public.resident_hold_event (resident_id, hold_start, hold_reason, payer_alias_id)
 values ('aaaaaaaa-0000-4000-8000-000000000001','2026-10-19 12:38-07','emergency_room','70391de7-21d5-4c81-b4b4-7f87b6a7b02b');

-- live system_alert unique indexes
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;
create unique index idx_system_alert_task_once on public.system_alert (task_id) where task_id is not null;

-- live resolve_alert_tasks() as it is BEFORE this migration (no task_type filter)
create or replace function public.resolve_alert_tasks()
 returns integer language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_closed integer := 0;
begin
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(
                              nullif(trim(a.resolved_notes), ''),
                              'Closed automatically: the system alert that raised this task was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled');
  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;
alter table public.system_alert add column if not exists resolved_notes text;
