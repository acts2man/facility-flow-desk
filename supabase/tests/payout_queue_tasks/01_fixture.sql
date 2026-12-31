-- Minimal stand-in schema for the payout-queue task proof (throwaway cluster only).
create extension if not exists pgcrypto;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, is_active boolean,
  exclude_from_task_assignment boolean default false, created_at timestamptz default now());
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create table public.payout_page_grant (user_id uuid, page text);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text,
  due_date date, priority text default 'normal', source text default 'manual', task_type text, department text,
  assigned_to uuid, assigned_by uuid, reviewer_id uuid, status text default 'pending', source_entity_type text,
  source_entity_id uuid, facility_id uuid, last_activity_at timestamptz, closed_at timestamptz, reviewed_at timestamptz,
  review_note text, created_at timestamptz default now(), updated_at timestamptz default now());
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text,
  to_status text, actor_id uuid, detail text);
create table public.system_alert (id uuid primary key default gen_random_uuid(), source_entity_type text, source_entity_id text,
  task_id uuid, resolved_at timestamptz, resolved_by text);
create table public.llc (llc_id text primary key, name text not null);
create table public.facility (id uuid primary key, home_number text, name text);
create table public.vendor (id uuid primary key, name text);
create table public.resident (id uuid primary key, first_name text, last_name text);
create table public.placement_payout (id uuid primary key default gen_random_uuid(), resident_id uuid, move_in_date date,
  status text, created_at timestamptz default now());
create table public.placement_payout_line (id uuid primary key default gen_random_uuid(), payout_id uuid, payee text,
  amount numeric, check_register_id uuid, contractor_payment_id uuid);
create table public.placement_company_item (id uuid primary key default gen_random_uuid(), payout_id uuid, company_name text,
  amount numeric, state text);
create table public.placement_fee_item (id uuid primary key default gen_random_uuid(), payout_id uuid, facility_id uuid,
  facility_name text, home_number text, payer_llc_id text, state text, fee_amount numeric, created_at timestamptz default now());
create table public.outside_placement_partner (id uuid primary key, name text);
create table public.outside_placement (id uuid primary key, partner_id uuid, resident_name text, move_in_date date);
create table public.outside_placement_bill (id uuid primary key default gen_random_uuid(), placement_id uuid, number text,
  installment_no int, amount numeric, balance numeric, due_date date, status text, sent_at timestamptz);
create table public.facility_maintenance (id uuid primary key default gen_random_uuid(), facility_id uuid not null,
  status text not null default 'open', vendor_name text, vendor_id uuid, item_equipment text, invoice_number text,
  invoice_amount numeric, paid boolean not null default false, pay_task_id uuid, payment_method text, funding_source text);
create table public.resident_transportation (id uuid primary key default gen_random_uuid(), appointment_date date,
  status text default 'scheduled', who_pays text, contractor_payment_id uuid, driver_pay_amount numeric, calculated_total numeric,
  payout_amount numeric generated always as (coalesce(driver_pay_amount, calculated_total)) stored,
  payout_status text generated always as (case when contractor_payment_id is not null then 'paid'
    when status = 'cancelled' then 'excluded' when who_pays is null then 'payer_not_set'
    when who_pays = 'llc' then 'unpaid' else 'excluded' end) stored);
create table public.recurring_task_template (id uuid primary key, is_paused boolean);
insert into public.recurring_task_template values ('9bc3f61b-c905-4ae6-9215-d4690aa8704e', false);

create function public.normalize_role(p text) returns text language sql immutable as $$ select p $$;
create function public.placement_payout_hold_days() returns integer language sql immutable as $$ select 8 $$;
create function public.coverage_lapse_accounting_assignee() returns table(user_id uuid, is_fallback boolean) language sql as
  $$ select '00000000-0000-0000-0000-0000000000ff'::uuid, true $$;
create function public.can_use_facility_ops_records() returns boolean language sql as $$ select true $$;
create function public.effective_actor_uuid(p uuid) returns uuid language sql as $$ select p $$;
create function public.generate_transportation_payment_tasks(p_dry_run boolean default false, p_date date default null)
  returns table(action text, title text, due_date date) language sql as $$ select 'old'::text, 'x'::text, null::date $$;
create function public.transport_payout_period(p_date date)
returns table(period_start date, period_end date, available_on date, pay_on date) language sql immutable as $$
  select
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date else date_trunc('month', p_date)::date + 15 end,
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date + 14
         else (date_trunc('month', p_date) + interval '1 month - 1 day')::date end,
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date + 15
         else (date_trunc('month', p_date) + interval '1 month')::date end,
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date + 19
         else (date_trunc('month', p_date) + interval '1 month')::date + 4 end
  where p_date is not null;
$$;

-- People: Desiree (accounting primary + placement/transport/maintenance grants), Esther (office_manager, accounting backup),
-- Sophia (RSC, accounting backup, no payout page), an inactive accountant, a caregiver.
insert into public.user_profile (id, email, first_name, last_name, is_active) values
 ('00000000-0000-0000-0000-000000000001','d@x','Desiree','M',true),
 ('00000000-0000-0000-0000-000000000002','e@x','Esther','W',true),
 ('00000000-0000-0000-0000-000000000003','s@x','Sophia','C',true),
 ('00000000-0000-0000-0000-000000000004','old@x','Old','A',false),
 ('00000000-0000-0000-0000-000000000005','c@x','Care','G',true);
insert into public.functional_assignment values
 ('d@x','accounting_manager','["resident_services_coordinator"]'),
 ('e@x','office_manager','["accounting_manager"]'),
 ('s@x','resident_services_coordinator','["accounting_manager"]'),
 ('old@x','accounting_manager','[]'),
 ('c@x','caregiver','[]');
insert into public.payout_page_grant values ('00000000-0000-0000-0000-000000000001','placement'),
 ('00000000-0000-0000-0000-000000000001','transportation'),('00000000-0000-0000-0000-000000000001','maintenance');
insert into public.llc values ('LLC-0001','Golden Test LLC');
insert into public.facility values ('10000000-0000-0000-0000-000000000001','7','#7 Test Home');
insert into public.resident values ('20000000-0000-0000-0000-000000000001','Ann','Able'),('20000000-0000-0000-0000-000000000002','Bob','Bee');
-- One placement already in the queue before the migration (catch-up), one transport ride already unpaid.
insert into public.placement_payout (id, resident_id, move_in_date, status) values
 ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001', current_date - 3, 'active');
insert into public.placement_payout_line (payout_id, payee, amount) values ('30000000-0000-0000-0000-000000000001','Mike Her',250);
insert into public.resident_transportation (appointment_date, who_pays, calculated_total) values ('2026-12-20','llc',80);
