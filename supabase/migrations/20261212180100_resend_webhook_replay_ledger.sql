-- resend-inbound: replay protection for signed webhooks.
--
-- A Svix-signed request stays valid for as long as its timestamp is inside the tolerance window, so a captured request
-- could be re-sent and processed again (a second copy of an inbound email, a second delivery-event row). The function
-- now claims each svix-id here before processing it; a second claim of the same id is a replay and is acknowledged
-- without being processed again. A failed attempt releases its claim so Svix's own retry still goes through. A run that DIES
-- (timeout, kill) leaves the claim unfinished (completed_at null); after 3 minutes a later delivery may take it over, so the
-- email is not lost to the replay guard.
--
-- WHO CAN READ / WRITE: nobody but service_role (the edge function's key). RLS is on with NO policy; anon, authenticated
-- and PUBLIC have no privilege on the table. Tested with real roles in supabase/tests/resend_webhook_replay/.
-- Retention: the function prunes rows older than 48 hours; a replay older than the 5-minute timestamp tolerance is
-- refused before this table is consulted, so 48 hours is far more than needed.
--
-- DEPLOY ORDER: this migration applies on merge. Deploy the new resend-inbound AFTER it is applied; the new function
-- answers 503 (Svix retries) while the table is missing, it never processes unclaimed.

create table if not exists public.resend_webhook_seen (
  svix_id       text primary key,
  event_type    text,
  first_seen_at timestamptz not null default now(),
  completed_at  timestamptz
);

comment on table public.resend_webhook_seen is
  'Svix message ids already accepted by resend-inbound (replay ledger). Service-role only; rows older than 48 hours are pruned by the function.';

create index if not exists resend_webhook_seen_first_seen_idx on public.resend_webhook_seen (first_seen_at);

alter table public.resend_webhook_seen enable row level security;

revoke all on table public.resend_webhook_seen from public;
revoke all on table public.resend_webhook_seen from anon;
revoke all on table public.resend_webhook_seen from authenticated;
-- Supabase's default privileges also hand service_role everything BY NAME; take it back, then give only what the
-- function uses (claim = insert, finish and take-over = update, release and prune = delete, select). No truncate / references / trigger.
revoke all on table public.resend_webhook_seen from service_role;
grant select, insert, update, delete on table public.resend_webhook_seen to service_role;
