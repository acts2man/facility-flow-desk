-- Minimal copies of what the migration relies on. Invented logins only.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
-- Supabase grants new public tables and functions to these roles by default; the migration has to take that back.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create table public.user_profile (id uuid primary key default gen_random_uuid(), email text, is_active boolean);
create table public.functional_assignment (user_email text, assigned_role text);
create table public.system_alert (
  id uuid primary key default gen_random_uuid(), alert_domain text, alert_type text, severity text, assigned_role text,
  notify_roles text[], triggered_at timestamptz, context_key text, title text, description text, resolved_at timestamptz, resolved_by text
);
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;
-- Everyone here has a phone signed up (the real lookup is part of the calendar notification proof).
create function public.push_devices_of(p_user uuid) returns jsonb language sql stable as $$ select '[{"endpoint":"x"}]'::jsonb $$;
insert into public.user_profile (email, is_active) values
  ('exec@example.com', true), ('Manager@example.com', true), ('gone-exec@example.com', false), ('caregiver@example.com', true);
insert into public.functional_assignment values
  ('exec@example.com', 'executive_director'), ('manager@example.com', 'app_manager'),
  ('gone-exec@example.com', 'executive_director'), ('caregiver@example.com', 'caregiver');
create schema t;
create table t.out (ord serial, name text, pass boolean, detail text);
create function t.ok(p_name text, p_pass boolean, p_detail text default null) returns void language sql as
$$ insert into t.out (name, pass, detail) values (p_name, coalesce(p_pass, false), p_detail) $$;
