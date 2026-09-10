-- Fixture for 20260909120000 (ack / reassignment / departments) and
-- 20260909120100 (insurance verification). Runs AFTER 02_behaviour.sql, on the
-- same throwaway cluster, so the task table here is exactly what production
-- carries after the Error Found migration. Only the objects the two new
-- migrations touch are stood up; column names copied from the live database
-- (ntkmjjfjlipdqxkykrtw) on 2026-09-09.

-- app_config: the routing seats (keyed on `key`, like production).
create table public.app_config (
  key text primary key,
  value text,
  updated_at timestamptz default now());

-- Read by the verification view + generator.
create table public.payer_alias (
  id uuid primary key default gen_random_uuid(),
  alias text, canonical text);
create table public.resident (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, status text, is_soft_deleted boolean default false,
  assigned_facility_id uuid);
create table public.billing_profile (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references public.resident(id),
  payer_alias_id uuid references public.payer_alias(id),
  billing_active boolean default true, status text default 'active',
  is_soft_deleted boolean default false);
create table public.insurance_policy (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references public.resident(id),
  policy_name text, status text default 'active');
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid);
create table public.bed  (id uuid primary key default gen_random_uuid(), room_id uuid references public.room(id));
create table public.assignment (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references public.resident(id), bed_id uuid references public.bed(id),
  status text, start_date date);

-- Written by the generator (created / routing_warning rows).
create table public.task_event (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.task(id) on delete cascade,
  event text not null, from_status text, to_status text, actor_id uuid, detail text,
  created_at timestamptz default now());

-- Written by the generator (the assignee's in-app alert). Same unique indexes
-- as production so the guards are exercised for real.
create table public.system_alert (
  id uuid primary key default gen_random_uuid(),
  alert_type text, alert_domain text, severity text, assigned_to_user_id text,
  title text, description text, action_url text, context_key text,
  source_entity_type text, source_entity_id uuid, triggered_by_action text,
  escalation_status text, task_id uuid, resident_id uuid, facility_id uuid,
  promotable boolean not null default true,
  resolved_at timestamptz, notified_at timestamptz, created_at timestamptz default now());
create unique index idx_system_alert_task_once on public.system_alert (task_id) where task_id is not null;
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;

-- Verbatim from 20260904133000_ach_enrollment_task_sync (live helper the
-- verification migration builds on).
create or replace function public.add_business_days(p_from date, p_n integer)
returns date language plpgsql immutable as $$
declare
  v_date date := p_from;
  v_left int  := greatest(coalesce(p_n, 0), 0);
begin
  if p_from is null then return null; end if;
  while v_left > 0 loop
    v_date := v_date + 1;
    if extract(isodow from v_date) < 6 then v_left := v_left - 1; end if;
  end loop;
  return v_date;
end;
$$;

-- ── Seed ────────────────────────────────────────────────────────────────────
-- The three seats the migration seeds, so its guard runs (it is scoped to a
-- database that has the Resident Services account) and passes.
insert into public.user_profile (id, email, first_name, last_name, role, is_active) values
  ('aaaaaaaa-0000-0000-0000-000000000011', 'sacramentoseniorcare1@gmail.com',   'Alyssa',  'Kerswell', 'user',  true),
  ('aaaaaaaa-0000-0000-0000-000000000012', 'bookkeeping.department02@gmail.com', 'Desiree', 'Morales',  'user',  true),
  ('aaaaaaaa-0000-0000-0000-000000000013', 'tikotikocaesther@gmail.com',         'Esther',  'Waqalala', 'user',  true),
  ('aaaaaaaa-0000-0000-0000-000000000014', 'troy@example.com',                   'Troy',    'Johnson',  'admin', true);
insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('sacramentoseniorcare1@gmail.com',   'resident_services_coordinator', '[]'::jsonb),
  ('bookkeeping.department02@gmail.com', 'accounting_manager',            '[]'::jsonb),
  ('tikotikocaesther@gmail.com',         'accounting_manager',            '["office_manager"]'::jsonb),
  ('troy@example.com',                   'app_manager',                   '[]'::jsonb);

insert into public.payer_alias (id, alias, canonical) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'MasterCare Long-Term',    'mastercare_long_term'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'MasterCare Recuperative', 'mastercare_recuperative'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'Private Pay (Resident''s Portion)', 'private_pay');

-- Ten active MasterCare residents WITH Anthem (r01..r10), one MasterCare
-- resident WITHOUT (r11), one discharged with Anthem (r12), one private-pay
-- with Anthem (r13). Only r01..r10 are verification targets.
insert into public.resident (id, first_name, last_name, status)
select ('cccccccc-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid, 'Res', 'Ident' || lpad(i::text, 2, '0'), 'active'
  from generate_series(1, 11) i;
insert into public.resident (id, first_name, last_name, status) values
  ('cccccccc-0000-0000-0000-000000000012', 'Gone', 'Discharged', 'discharged'),
  ('cccccccc-0000-0000-0000-000000000013', 'Priv', 'Payer',      'active');

insert into public.billing_profile (id, resident_id, payer_alias_id)
select ('dddddddd-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       ('cccccccc-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid,
       case when i % 2 = 0 then 'bbbbbbbb-0000-0000-0000-000000000001'::uuid else 'bbbbbbbb-0000-0000-0000-000000000002'::uuid end
  from generate_series(1, 12) i;
insert into public.billing_profile (id, resident_id, payer_alias_id) values
  ('dddddddd-0000-0000-0000-000000000013', 'cccccccc-0000-0000-0000-000000000013', 'bbbbbbbb-0000-0000-0000-000000000003');

insert into public.insurance_policy (resident_id, policy_name, status)
select ('cccccccc-0000-0000-0000-0000000000' || lpad(i::text, 2, '0'))::uuid, 'Anthem Blue Cross (Medi-Cal)',
       case when i = 3 then 'renewed' else 'active' end
  from generate_series(1, 10) i;
insert into public.insurance_policy (resident_id, policy_name, status) values
  ('cccccccc-0000-0000-0000-000000000011', 'Health Net (Medi-Cal)',        'active'),
  ('cccccccc-0000-0000-0000-000000000012', 'Anthem Blue Cross (Medi-Cal)', 'active'),
  ('cccccccc-0000-0000-0000-000000000013', 'Anthem Blue Cross (Medi-Cal)', 'active'),
  -- an EXPIRED Anthem policy on r05 alongside its active one must not matter
  ('cccccccc-0000-0000-0000-000000000005', 'Anthem Blue Cross (Medi-Cal)', 'expired');

-- Placement chain for r01 only: facility comes from Assignment → Bed → Room.
insert into public.room (id, facility_id) values ('eeeeeeee-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-000000000001');
insert into public.bed  (id, room_id)     values ('eeeeeeee-0000-0000-0000-000000000002', 'eeeeeeee-0000-0000-0000-000000000001');
insert into public.assignment (resident_id, bed_id, status, start_date) values
  ('cccccccc-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000002', 'active', '2026-01-01');
