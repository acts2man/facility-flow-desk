-- Rollback for 20261127182000 (user_facility_access write gate). NOT in supabase/migrations on purpose: a merge must never apply it.
-- Puts the table back to the single open "any signed-in login can do anything" policy it had on live 2026-11-27
-- (authenticated_all, FOR ALL, using true / with check true). Idempotent. It changes no row and no privilege.
-- Only run it if a screen is proven broken by the gate and a fix-forward is slower than reopening. Reopening lets a home-limited login
-- insert a row giving itself another home: tell the owner first.
alter table public.user_facility_access enable row level security;
drop policy if exists user_facility_access_read   on public.user_facility_access;
drop policy if exists user_facility_access_insert on public.user_facility_access;
drop policy if exists user_facility_access_update on public.user_facility_access;
drop policy if exists user_facility_access_delete on public.user_facility_access;
drop policy if exists authenticated_all           on public.user_facility_access;
create policy authenticated_all on public.user_facility_access
  as permissive for all to authenticated using (true) with check (true);
