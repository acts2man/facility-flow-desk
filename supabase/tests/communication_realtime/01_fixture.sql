-- Reproduce the LIVE preconditions this migration lands on (read 2026-11-24):
--   • publication `supabase_realtime` exists and holds ONLY `ticket_message`
--     (added by 20260714213750_support_realtime_unread_tracking.sql),
--   • `communication_message` exists with REPLICA IDENTITY at the default and
--     one permissive `authenticated_all` policy whose USING is literally `true`,
--   • `communication_thread` likewise.
-- Only the columns and properties this proof reasons about are reproduced; this
-- is a publication-membership change, not a data change.

create table public.ticket_message (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid,
  body text
);

create table public.communication_thread (
  id uuid primary key default gen_random_uuid(),
  inbox_type text,
  department_key text,
  is_junk boolean default false,
  is_deleted boolean default false
);

create table public.communication_message (
  id uuid primary key default gen_random_uuid(),
  thread_id text,            -- NOTE: text on live, while thread.id is uuid
  channel text,
  direction text,
  from_email text,
  from_name text,
  subject text,
  created_at timestamptz default now()
);

-- Live carries exactly one permissive policy per table, predicate `true`.
create role authenticated;
alter table public.communication_message enable row level security;
alter table public.communication_thread  enable row level security;
create policy authenticated_all on public.communication_message for all to authenticated using (true);
create policy authenticated_all on public.communication_thread  for all to authenticated using (true);

create publication supabase_realtime for table public.ticket_message;
