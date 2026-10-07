-- Throwaway fixture for 20261007000439_pin_locked_sensitive_documents.sql.
-- is_exec() and normalize_role() are VERBATIM from live (ntkmjjfjlipdqxkykrtw,
-- pg_get_functiondef, 2026-10-07). resident_document carries the live columns
-- and the live authenticated_all policy. Supabase's default privileges (read
-- from live pg_default_acl 2026-10-07: ALL on new tables and EXECUTE on new
-- functions in public go to anon, authenticated and service_role) are
-- reproduced so a missing REVOKE fails here.
--
--   bash scripts/verify-pin-locked-documents-sql.sh
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;

create schema extensions;
create extension pgcrypto schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);

create table user_profile (id uuid primary key, email text, first_name text, last_name text,
  role text, is_active boolean default true);
create table functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text);
create table audit_log (id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null default now(),
  actor_id uuid, actor_email text, actor_name text, source text not null default 'user',
  event_category text not null default 'mutation', action text not null, entity_type text, entity_id text,
  resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);
create table resident (id uuid primary key default gen_random_uuid(), first_name text);
create table resident_document (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references resident(id) on delete cascade,
  document_type text, document_name text, file_url text,
  uploaded_at timestamptz default now(), uploaded_by text,
  created_at timestamptz default now(), updated_at timestamptz default now(),
  legacy_base44_id text);
alter table resident_document enable row level security;
create policy authenticated_all on resident_document for all to authenticated using (true) with check (true);

CREATE OR REPLACE FUNCTION public.normalize_role(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$function$;

CREATE OR REPLACE FUNCTION public.is_exec()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from user_profile up
                 where up.id = auth.uid() and up.is_active and up.role = 'admin');
$function$;

-- People
--   a1 accounting_manager   -> may unlock
--   c1 caregiver            -> may not
--   m1 compliance_manager   -> may not (decided 2026-10-07)
--   x1 admin (exec)         -> may unlock + reset PINs
insert into user_profile (id, email, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'acct@test', 'user'),
  ('00000000-0000-0000-0000-0000000000c1', 'cg@test',   'user'),
  ('00000000-0000-0000-0000-0000000000d1', 'comp@test', 'user'),
  ('00000000-0000-0000-0000-0000000000e1', 'exec@test', 'admin');
insert into functional_assignment (user_email, assigned_role) values
  ('acct@test', 'accounting_manager'), ('cg@test', 'care_home_staff'), ('comp@test', 'compliance_manager');
insert into resident (id, first_name) values ('00000000-0000-0000-0000-00000000aaaa', 'Test');
