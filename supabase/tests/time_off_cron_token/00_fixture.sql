-- Throwaway model: just enough schema for the three functions to run, a stub net.http_post that records every call, and a stub
-- vault. The ORIGINAL (live) function bodies are installed first from the rollback file, so the proof starts from live's text.
\set ON_ERROR_STOP 1
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists extensions; create schema if not exists net; create schema if not exists vault;
create table net.calls(id serial primary key, url text, headers jsonb, body jsonb);
create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}') returns bigint language plpgsql as
$$ begin insert into net.calls(url, headers, body) values (url, headers, body); return currval('net.calls_id_seq'); end $$;
create table vault.secrets(name text primary key, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create function public.normalize_role(r text) returns text language sql immutable as $$ select r $$;
create table public.staff(id int primary key, first_name text, last_name text, contact_email text);
create table public.facility(id int primary key, name text, llc_id text);
create table public.schedule_assignment(staff_id int, facility_id int, service_date date);
create table public.llc(llc_id text primary key, name text, dba_name text);
create table public.llc_sender(llc_id text, from_address text);
create table public.user_profile(email text, first_name text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
create table public.time_off(id serial primary key, staff_id int, status text, scope text, starts_on date, ends_on date, reason text,
  requested_at timestamptz, created_at timestamptz default now(), escalated_at timestamptz, lead_notified_at timestamptz);
