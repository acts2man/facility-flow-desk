-- Link an email thread to a lead (like resident_id / facility_id), so the link is saved instead of lasting only until the
-- person leaves the email, and the lead's page can list its emails. Additive: one nullable column, no default, no row rewritten.
-- communication_thread is read on every inbox load, so fail fast rather than queue behind a long query.
set local lock_timeout = '3s';

alter table public.communication_thread add column if not exists lead_id text;
create index if not exists communication_thread_lead_id_idx on public.communication_thread (lead_id) where lead_id is not null;
