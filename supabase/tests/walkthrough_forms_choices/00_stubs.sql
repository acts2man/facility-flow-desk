drop schema if exists public cascade; drop schema if exists auth cascade;
create schema public; create schema auth;
do $$ begin if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.facility (id uuid primary key default gen_random_uuid(), home_number text);
create table public.user_profile (id uuid primary key, email text, is_active boolean, exclude_from_task_assignment boolean default false, created_at timestamptz default now(), first_name text);
create table public.functional_assignment (user_email text, assigned_role text);
create table public.maintenance_group_member (user_id uuid, is_primary boolean, active boolean);
create table public.holidays (holiday_date date);
create table public.walkthrough_item (id uuid primary key default gen_random_uuid(), code text unique, label text, category text, find_it_first boolean default false, section text, section_label text, ask_urgent boolean, per_resident boolean, force_urgent boolean, bucket text, looks_like text, check_text text, then_text text,
  photo_requirement text default 'optional', sort int default 0, active boolean default true);
create table public.walkthrough (id uuid primary key default gen_random_uuid(), facility_id uuid, is_practice boolean default false, overseer_id uuid, client_key uuid,
  walkthrough_date date, week_start date, status text default 'draft', arrival_at timestamptz, arrival_photo_path text, departure_at timestamptz,
  departure_photo_path text, submitted_at timestamptz, created_at timestamptz default now());
create table public.walkthrough_answer (id uuid primary key default gen_random_uuid(), walkthrough_id uuid, item_id uuid, status text, note text, urgent boolean default false,
  photo_paths text[] default '{}', resident_label text, task_id uuid, created_at timestamptz default now(), updated_at timestamptz default now(), maintenance_route text);
create unique index on public.walkthrough_answer (walkthrough_id, item_id, (coalesce(lower(btrim(resident_label)), '')));
create table public.task (id uuid primary key default gen_random_uuid(), task_type text, title text, description text, acceptance_criteria text, due_date date,
  assigned_to uuid, assigned_by uuid, priority text, source text, status text, facility_id uuid);
create table public.task_event (task_id uuid, event text, to_status text, actor_id uuid, detail text);
create table public.overseer_repair_state (task_id uuid, answer_id uuid);
create table public.system_alert (id serial, alert_type text, alert_domain text, severity text, assigned_role text, notify_roles text[], assigned_to_user_id text, facility_id uuid,
  triggered_at timestamptz, context_key text, title text, description text, source_entity_type text, source_entity_id text, resolved_at timestamptz);
create unique index on public.system_alert (context_key) where resolved_at is null;
create table public.overseer_urgent_outbox (answer_id uuid, facility_id uuid, recipient_user_id uuid, subject text, body text, unique (answer_id, recipient_user_id));
create function public.effective_actor_uuid(u uuid) returns uuid language sql as $$ select u $$;
create function public.overseer__today() returns date language sql as $$ select date '2026-12-21' $$;
create function public.overseer__week_start(d date) returns date language sql as $$ select (d - (extract(isodow from d)::int - 1)) $$;
create function public.overseer__thursday(d date) returns date language sql as $$ select public.overseer__week_start(d) + 3 $$;
create function public.overseer__home_ok(f uuid) returns boolean language sql as $$ select true $$;
create function public.overseer__portal_open() returns boolean language sql as $$ select true $$;
create function public.overseer__setting(k text) returns text language sql as $$ select '2026-12-21' $$;
create function public.overseer__repair_owner() returns uuid language sql as $$ select '00000000-0000-0000-0000-0000000000a1'::uuid $$;
create function public.overseer__photo_ok(p text, w uuid) returns boolean language sql as $$ select true $$;
create function public.overseer__is_leadership() returns boolean language sql as $$ select false $$;
create function public.overseer__wt_json(w public.walkthrough) returns jsonb language sql as $$ select jsonb_build_object('id', w.id) $$;
