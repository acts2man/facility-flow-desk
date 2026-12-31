-- Restores the 30-day rule for every window. Fails (by design) if a training window longer than 30 days exists: end or shorten it first.
set local lock_timeout = '3s';
alter table public.overseer_cover drop constraint if exists overseer_cover_window_check;
alter table public.overseer_cover add constraint overseer_cover_window_check check (ends_on >= starts_on and ends_on - starts_on <= 29);
-- then re-apply the overseer_cover_set body from 20261212191000_overseer_cover.sql
