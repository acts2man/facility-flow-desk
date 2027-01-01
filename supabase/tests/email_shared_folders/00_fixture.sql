create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema if not exists extensions;
create table public.communication_thread (
  id uuid primary key default gen_random_uuid(), inbox_type text, department_key text, department_inbox_id text,
  source_channel text, subject text, assigned_to text, notes text, created_by text, last_message_at timestamptz,
  last_message_preview text, from_email text, contact_email text, to_email text, is_deleted boolean default false);
create table public.communication_message (
  id uuid primary key default gen_random_uuid(), thread_id text, from_name text, from_email text, to_email text,
  cc_email text, subject text, body_text text);
-- stand-ins for the live access functions: the caller's scope says which department they may open
create function public.session_is_aal2() returns boolean language sql stable as $$ select true $$;
create function public.can_file_incident_report() returns boolean language sql stable as $$ select true $$;
create function public.email_my_scope() returns jsonb language sql stable as $$
  select jsonb_build_object('dept', nullif(current_setting('app.dept', true), '')) $$;
create function public.email_thread_visible(a text, dept text, b text, c text, d text, e text, s jsonb) returns boolean language sql stable security definer as $$
  select dept = s->>'dept' $$;
create function public.email_thread_id_visible(p text, s jsonb) returns boolean language sql stable security definer as $$
  select exists (select 1 from public.communication_thread t where t.id::text = p and t.department_key = s->>'dept') $$;
create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true),'')::uuid $$;
grant usage on schema auth to authenticated, anon;
alter table public.communication_thread enable row level security;
create policy t_sel on public.communication_thread for select to authenticated using (department_key = (select public.email_my_scope()->>'dept'));
alter table public.communication_message enable row level security;
create policy m_sel on public.communication_message for select to authenticated using (public.email_thread_id_visible(thread_id, (select public.email_my_scope())));
grant usage on schema public to authenticated, anon;
grant select on public.communication_thread, public.communication_message to authenticated;
grant execute on all functions in schema public to authenticated;
alter table public.communication_thread add column is_junk boolean default false;
alter table public.communication_message add column direction text, add column created_at timestamptz default now();
create index idx_comm_msg_thread on public.communication_message(thread_id);
create table public.communication_folder (id uuid primary key default gen_random_uuid(), name text, created_by uuid, created_at timestamptz default now(), unique(created_by,name));
create table public.communication_thread_folder (id uuid primary key default gen_random_uuid(), thread_id uuid, user_id uuid, folder_id uuid, created_at timestamptz default now(), unique(thread_id,user_id));
grant execute on all functions in schema public to authenticated;
