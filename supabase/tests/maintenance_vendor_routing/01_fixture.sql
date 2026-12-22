-- Fixture for 20261221201500_maintenance_vendor_routing (throwaway cluster only; never run against live).
-- Column shapes read from live (read-only, 2026-12-21). The gate functions are stand-ins driven by proof_member / proof_leader / proof_scope.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon, service_role;
grant execute on function auth.uid() to authenticated, anon, service_role;
grant usage on schema public to authenticated, anon, service_role;

create table public.user_profile (id uuid primary key, first_name text, last_name text);
create table public.vendor (id uuid primary key, name text);
create table public.facility (id uuid primary key default gen_random_uuid(), name text, home_number text, address text, phone text);
create table public.task (id uuid primary key default gen_random_uuid(), task_type text, status text default 'pending', title text,
  due_date date default current_date, created_at timestamptz default now(), assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  requested_approver_id uuid, escalated_to uuid, facility_id uuid references public.facility(id), description text,
  acceptance_criteria text not null default 'done', priority text default 'normal' check (priority in ('low','normal','high')),
  source text default 'manual' check (source in ('manual','auto','timecard_reject','system_alert')), source_entity_type text, source_entity_id uuid);
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid references public.task(id), event text,
  actor_id uuid, detail text, to_status text, created_at timestamptz default now());
create table public.task_comment (id uuid primary key default gen_random_uuid(), task_id uuid, author_id uuid, body text, kind text,
  created_at timestamptz default now());
create table public.walkthrough_item (id uuid primary key default gen_random_uuid(), code text, label text);
create table public.walkthrough_answer (id uuid primary key default gen_random_uuid(), item_id uuid references public.walkthrough_item(id),
  task_id uuid references public.task(id), note text, urgent boolean default false, photo_paths text[] default '{}');
create table public.overseer_repair_state (task_id uuid primary key references public.task(id), answer_id uuid not null, on_it_at timestamptz,
  on_it_by uuid, escalated_at timestamptz, closed_note text, closed_photo_path text, large_item boolean default false, large_due date,
  plan text, plan_note text, purchase_task_id uuid);

-- stand-in gates
create table public.proof_member (user_id uuid primary key);
create table public.proof_leader (user_id uuid primary key);
create table public.proof_scope (user_id uuid, facility_id uuid);
create function public.overseer__is_member(p uuid default null) returns boolean language sql stable as $$
  select exists (select 1 from public.proof_member where user_id = coalesce(p, auth.uid())) $$;
create function public.overseer__is_leadership() returns boolean language sql stable as $$
  select exists (select 1 from public.proof_leader where user_id = auth.uid()) $$;
create function public.maintenance_review_scope_ok(p uuid) returns boolean language sql stable as $$
  select public.overseer__is_leadership() or exists (select 1 from public.proof_scope where user_id = auth.uid() and facility_id = p) $$;
create function public.can_see_task(a uuid, b uuid, c uuid, d uuid, e uuid) returns boolean language sql stable as $$
  select auth.uid() in (a, b, c, d, e) or public.overseer__is_leadership() $$;
create function public.coverage_lapse_accounting_assignee() returns table (user_id uuid, is_fallback boolean) language sql stable as $$
  select '00000000-0000-0000-0000-0000000000e1'::uuid, false $$;
create function public.effective_actor_uuid(p uuid) returns uuid language sql stable as $$ select p $$;
grant select on all tables in schema public to authenticated;
insert into public.vendor values ('5da38684-9837-4460-bb05-336472645915', 'Cesar Salas');
