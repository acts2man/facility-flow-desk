-- Extra fixture for 20261220060000 (lead link + legacy partners): the parts of lead, lead_event and resident it reads.
set timezone = 'America/Los_Angeles';
create table public.lead (id uuid primary key default gen_random_uuid(), first_name text, last_name text, status text,
  assigned_agent text, expected_move_in_date date, converted_resident_id uuid, stage_entered_at timestamptz,
  last_activity_at timestamptz, snooze_until date, updated_at timestamptz default now());
create table public.lead_event (id uuid primary key default gen_random_uuid(), lead_id uuid, event_type text, from_stage text,
  to_stage text, reason_code text, detail text, severity text check (severity in ('info','watch','high')),
  actor_user_id text, actor_role text, occurred_at timestamptz, created_at timestamptz default now());
create table public.resident (id uuid primary key default gen_random_uuid(), source_lead_id uuid, is_soft_deleted boolean default false,
  move_in_date date);
revoke all on public.lead, public.lead_event, public.resident from authenticated, anon;
insert into public.lead (id, first_name, last_name, status, assigned_agent, expected_move_in_date) values
 ('10000000-0000-0000-0000-000000000001', 'Mary', 'Lead', 'decision', 'Jose Aranda', current_date - 2),
 ('10000000-0000-0000-0000-000000000002', 'Rex', 'Converted', 'placed', 'Mike Her', current_date - 2),
 ('10000000-0000-0000-0000-000000000003', 'Lou', 'Lost', 'closed_lost', null, null),
 ('10000000-0000-0000-0000-000000000004', 'Gap', 'Inhouse', 'placed', null, null);
insert into public.resident (id, source_lead_id, move_in_date) values
 ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', current_date - 2);
update public.lead set converted_resident_id = '20000000-0000-0000-0000-000000000002' where id = '10000000-0000-0000-0000-000000000002';
-- can_access_pipeline() lives in live; here only the Outside Placements seats pass the ids reader.
create or replace function public.can_access_pipeline() returns boolean language sql stable as $$ select false $$;
