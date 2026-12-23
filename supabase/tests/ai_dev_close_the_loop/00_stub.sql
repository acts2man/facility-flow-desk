create schema if not exists auth;
create function auth.role() returns text language sql as $$ select null::text $$;
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create role anon; create role authenticated; create role service_role;
create table resident (id uuid default gen_random_uuid(), first_name text, last_name text);
create table user_profile (id uuid primary key, is_active boolean);
create table support_ticket (id uuid primary key default gen_random_uuid(), ticket_number text, subject text, description text, status text, priority text, category text, created_at timestamptz default now(), page_context jsonb default '{}', reporter_id uuid, archived_at timestamptz, resolved_at timestamptz, resolution_summary text, updated_at timestamptz);
create table ticket_message (id uuid primary key default gen_random_uuid(), ticket_id uuid, author_kind text, author_name text, kind text, body text, is_internal boolean, metadata jsonb default '{}', created_at timestamptz default now());
create table ai_developer_thread (id uuid primary key default gen_random_uuid(), ticket_id uuid, title text, module_id text, engineering_status text, request_text text, created_at timestamptz default now(), updated_at timestamptz, assess_blocked_at timestamptz, assess_blocked_reason text, awaiting_reporter_since timestamptz);
create table ai_developer_assessment (id uuid primary key default gen_random_uuid(), thread_id uuid, revision int, questions text[], updated_at timestamptz);
create table ai_developer_github_link (id uuid primary key default gen_random_uuid(), thread_id uuid, pr_number int, pr_merged boolean default false);
create table ai_developer_github_config (id boolean primary key default true, report_to_reporter boolean);
insert into ai_developer_github_config values (true, true);
create table ai_developer_message (id uuid primary key default gen_random_uuid(), thread_id uuid, author_kind text, kind text, body text);
create function ai_developer_redact(p text) returns text language sql immutable as $$ select coalesce(p,'') $$;
create function ai_developer_is_admin() returns boolean language sql as $$ select false $$;
create function ai_dev_ask_reporter(p_thread_id uuid, p_dry_run boolean) returns jsonb language plpgsql as $$
begin
  insert into ticket_message(ticket_id, author_kind, kind, body, is_internal, metadata)
   select t.ticket_id,'ai','message','Q',false, jsonb_build_object('ai_developer_question',true,'assessment_revision',(select max(revision) from ai_developer_assessment where thread_id=t.id)) from ai_developer_thread t where t.id=p_thread_id;
  update ai_developer_thread set awaiting_reporter_since=now() where id=p_thread_id;
  return jsonb_build_object('asked', true);
end $$;
