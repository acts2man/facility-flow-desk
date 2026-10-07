-- Security S2: rate-limit ledger for the ai-triage-ticket edge function.
--
-- ai-triage-ticket now requires a logged-in caller who is the ticket's
-- reporter or a support admin, and limits how often triage may start:
--   per user  : 20 runs / trailing hour
--   per ticket: 3 runs / trailing 10 minutes
--   global    : 120 runs / trailing hour
-- (constants in supabase/functions/_shared/triageAccess.ts). Each request is
-- recorded here; only rows with outcome = 'started' count toward the limits.
--
-- Service-role only. The project's default privileges grant every new public
-- table to anon and authenticated BY NAME, so those grants are revoked
-- explicitly (a bare "revoke ... from public" would not remove them), and RLS is
-- enabled with NO policies so a stray grant still reads nothing.
--
-- Must be applied BEFORE the new ai-triage-ticket version is deployed. If the
-- table is missing, the function fails closed (503, no triage) rather than
-- running unthrottled.

create table if not exists public.ai_triage_request (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  user_id     uuid not null,
  ticket_id   uuid not null,
  outcome     text not null check (outcome in (
                'started', 'rate_limited_user', 'rate_limited_ticket', 'rate_limited_global'))
);

comment on table public.ai_triage_request is
  'One row per accepted-or-throttled ai-triage-ticket request. Service-role only. Read by the edge function to enforce rate limits.';

create index if not exists ai_triage_request_user_time_idx   on public.ai_triage_request (user_id, created_at desc);
create index if not exists ai_triage_request_ticket_time_idx on public.ai_triage_request (ticket_id, created_at desc);
create index if not exists ai_triage_request_time_idx        on public.ai_triage_request (created_at desc);

alter table public.ai_triage_request enable row level security;

revoke all on table public.ai_triage_request from public;
revoke all on table public.ai_triage_request from anon;
revoke all on table public.ai_triage_request from authenticated;
grant select, insert on table public.ai_triage_request to service_role;
