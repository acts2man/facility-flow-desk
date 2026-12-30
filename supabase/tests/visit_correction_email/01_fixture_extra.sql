-- Added after the visit chain (20261222093100 .. 20261230161700): the shapes 20261230235500 / 235600 read.
-- Column types copied from live (communication_message.thread_id and communication_attachment.message_id are TEXT,
-- communication_thread.id and facility_id-as-text match live). Nothing here is live data.
alter table public.facility add column if not exists address text;
alter table public.facility add column if not exists care_home_license_number text;
alter table public.facility_licensing_visit add column if not exists lpa_phone text;
create table if not exists public.llc_sender (id uuid primary key default gen_random_uuid(), llc_id text, from_address text,
  display_name text, domain_verified boolean, is_active boolean, general_local_parts text[] not null default '{}',
  updated_at timestamptz default now());
create table if not exists public.communication_thread (id uuid primary key default gen_random_uuid(), inbox_type text,
  department_key text, department_inbox_id text, source_channel text, subject text, normalized_subject text, status text,
  assigned_to text, facility_id text, from_email text, contact_email text, to_email text, last_inbound_email text,
  last_message_at timestamptz, last_message_preview text, message_count int, created_by text, is_deleted boolean default false,
  created_at timestamptz default now());
create table if not exists public.communication_message (id uuid primary key default gen_random_uuid(), thread_id text,
  channel text, direction text, from_email text, from_name text, to_email text, cc_email text, subject text, body_text text,
  body_html text, resend_email_id text, attachment_count int, created_at timestamptz default now());
create table if not exists public.communication_attachment (id uuid primary key default gen_random_uuid(), filename text,
  message_id text, storage_path text, created_at timestamptz default now());
alter table public.communication_thread enable row level security;
alter table public.communication_message enable row level security;
create or replace function public.add_work_days(p_date date, p_n integer) returns date language sql immutable as $$
  select (select d::date from generate_series(p_date + 1, p_date + 30, interval '1 day') d
           where extract(isodow from d) < 6 order by d offset greatest(p_n, 1) - 1 limit 1) $$;
