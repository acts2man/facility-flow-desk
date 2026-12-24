-- Fixture for 20261226214700_level10_playbook_safety_checks (throwaway cluster only; never run against live).
-- Column shapes and CHECKs read from live (read-only, 2026-12-24). Gates are stand-ins driven by proof_scope.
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

-- storage, the parts the migration touches
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated, anon;
grant select, insert on storage.objects to authenticated, anon;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, created_at timestamptz default now(),
  exclude_from_task_assignment boolean default false);
create table public.functional_assignment (user_email text, assigned_role text);
create table public.facility (id uuid primary key default gen_random_uuid(), name text, home_number text, status text default 'active',
  facility_type text default 'main');
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text,
  due_date date, priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  status text, source_entity_type text, source_entity_id uuid, facility_id uuid, last_activity_at timestamptz);
create unique index uq_task_overseer_filter_change_once on public.task (source_entity_id, assigned_to) where task_type = 'overseer_filter_change';

create table public.walkthrough_item (
  id uuid primary key default gen_random_uuid(), code text unique, section text, section_label text, sort integer, label text,
  category text check (category = any (array['maintenance','medications','shopping','cleaning','safety','files','resident_care','training'])),
  ask_urgent boolean, photo_requirement text check (photo_requirement = any (array['optional','required','required_if_problem'])),
  find_it_first boolean, per_resident boolean, looks_like text, check_text text, then_text text, active boolean default true,
  created_at timestamptz default now(), updated_at timestamptz default now(), force_urgent boolean default false,
  bucket text check (bucket = any (array['health_safety','licensing_compliance','other'])),
  constraint walkthrough_item_section_check check (section = any (array['physical_plant','forms','resident_care','resident_check','room_sheet',
    'exterior','bathrooms','bedroom_1','bedroom_10','bedroom_2','bedroom_3','bedroom_4','bedroom_5','bedroom_6','bedroom_7','bedroom_8',
    'bedroom_9','compliance','exterior_front','exterior_rear','garage','hallways','kitchen_dining','laundry','living_room','living_room_2',
    'staff_room','toxins'])));
insert into public.walkthrough_item (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, bucket, check_text)
values ('EF07', 'exterior_front', 'Exterior Front of home', 1070, 'Working doorbell at the front door', 'maintenance', false, 'required_if_problem', 'other', 'old'),
       ('HW04', 'hallways', 'Hallway(s)', 1340, 'Filters changed this month', 'maintenance', false, 'required_if_problem', 'other', 'old');

create table public.maintenance_vendor (id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80), specialty text, payment_note text, contact_email text,
  contact_phone text check (contact_phone is null or length(contact_phone) <= 40), vendor_id uuid, is_active boolean not null default true,
  sort_order integer not null default 100, created_at timestamptz default now(), updated_at timestamptz default now());
create unique index maintenance_vendor_name_uniq on public.maintenance_vendor (lower(btrim(name)));
insert into public.maintenance_vendor (name, specialty, payment_note, sort_order) values
  ('CJ the bug guy', 'Pest control', 'Paid by Zelle', 10), ('Tru Solution Pest Control', 'Pest control', 'Paid by Zelle', 20),
  ('Jose Resendiz', null, 'Zelle', 30), ('Cesar Salas', 'Appliance repair and replacement', 'Only paid by check', 40);

create table public.kb_category (id uuid primary key default gen_random_uuid(), slug text unique, name text);
create table public.kb_article (id uuid primary key default gen_random_uuid(), category_id uuid references public.kb_category(id), title text,
  slug text unique, body_markdown text, target_roles text[], version integer default 1, status text, pinned boolean default false,
  requires_acknowledgment boolean default false, created_by uuid, updated_by uuid, created_at timestamptz default now(),
  updated_at timestamptz default now(), also_in_category_ids uuid[]);
insert into public.kb_category (slug, name) values ('level-10-playbook', 'Level 10 Caregiver Playbook');
insert into public.kb_article (category_id, title, slug, body_markdown, status)
select c.id, s, s, 'old body', 'published' from public.kb_category c, unnest(array[
  'level-10-03-respond-according-to-risk','level-10-05-the-overseer-toolkit','level-10-08-monthly-hvac-filter-check',
  'level-10-10-know-the-main-shutoffs','level-10-13-kitchen-and-bathroom-gfcis','level-10-14-smoke-alarm-chirps-batteries',
  'level-10-15-door-exit-alarms-chimes','level-10-16-laundry-kitchen-appliances','level-10-30-what-else-to-check-at-every-rcfe',
  'level-10-31-approved-vendor-directory','level-10-32-maintenance-licensing-references']) s;

-- stand-ins for the helpers the migration calls (their real bodies are unchanged by it)
create table public.proof_scope (user_id uuid, facility_id uuid);
create function public.maintenance_review_scope_ok(p uuid) returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from public.proof_scope where user_id = auth.uid() and facility_id = p) $$;
revoke all on function public.maintenance_review_scope_ok(uuid) from public, anon, authenticated;
create function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create function public.recurring_task_occurs_on(c text, a int, b int, d date, e date) returns boolean language sql stable as $$
  select d = date '2027-01-04' $$;
create function public.add_work_days(d date, n int) returns date language sql stable as $$ select d + n $$;
create function public.overseer__duty_homes(p uuid) returns table (facility_id uuid, home_number text, home_name text) language sql stable as $$
  select f.id, f.home_number, f.name from public.facility f where f.home_number in ('16', '28', '5') $$;
